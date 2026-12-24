import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'

import { alertFailure } from '../reportFailure'
import { getMessages, useMessages } from '../../../utils/i18n/current'
import { langProps } from '../i18n'
import { CheckIcon, CopyIcon } from '../ui/icons'
import { FirexportBrand, useLogoHidden } from '../ui/FirexportLogo'
import { useTopLayer } from '../ui/useTopLayer'
import { allowInProject } from '../plan/projectPlan'
import { trackUiView } from '../views'
import { consoleHref } from '../consoleLocation'
import { copyToClipboard, documentKeyOf, readDatabasePrefix } from './util'
import { fieldsPanelAfter, findPanelShowing, scrapPanelDocument } from './panelDoc'
import type { PanelDocument } from './panelDoc'
import { readAccountUserId } from './identity'
import { documentById as cache } from './store'
import type { Value } from './store'
import { plainDocument } from './value'

// A **single copy icon** in the document header of Panel view.
//
// It is attached **right before** the ⋮ button that the console has at the right of that header. At first there was a
// blue button above the field list, but it became the most noticeable thing on screen and looked bigger than the
// console's "Add field". A single icon has the same weight as the other controls the console puts there (decided
// 2026-09-23).
//
// **If the path has several documents, there are several icons.** Ancestor documents are on screen as panels too, and
// each icon copies its own document. `target` holds which document that is, and on a press it is checked again that the
// screen shows exactly that path. **Copying the wrong document is a silent data error**, so here above all no value is
// made up.
//
// **The intercepted network values come first** (for basic and advanced alike, by design). If the cache is empty, it
// falls back to the values on screen, as for a document opened before the extension was installed. Only then do the
// three types timestamp, reference and geopoint become the text drawn by the console. `source` measures how often.
//
// **A copy shows a toast that looks like a tooltip** (since 2026-09-23). The icon turning into a check mark alone does
// not show what happened or who did it, and `title` appears only on hover. So "Copied by [logo] Firexport" is shown on
// the same **inverse surface** as the console's tooltips. Why both the name and the logo: on this screen the inverse
// surface is the console's own way of speaking, so without a mark it would read as a notification from Firebase. The
// logo is read before the text.
const COPIED_MS = 1_800

export function PanelDocCopy({ target }: { target: PanelDocument }) {
  const t = useMessages()
  // INFO: When the logo is hidden in the display settings, the toast says 'Copied', not 'Copied by Firexport'
  // (2026-11-20, ui/FirexportLogo.tsx).
  const isLogoHidden = useLogoHidden()
  const copiedText = isLogoHidden ? t.panelDoc.copiedPlain : t.panelDoc.copied
  // A moment after the press. The check icon and the toast use the same state. Announcing success with an alert would
  // mean one more window to close.
  const [isCopied, setIsCopied] = useState(false)

  const buttonRef = useRef<HTMLButtonElement>(null)
  // INFO: The toast goes on the top layer too. The console's panel and tab boxes clip overflow and create a stacking
  // context, so with plain absolute positioning the same thing would happen as when only a 16px sliver of the more menu
  // was visible (measured; see ui/useTopLayer.ts).
  const toastRef = useTopLayer(isCopied)
  const [placement, setPlacement] = useState<{ up: boolean; right: number; top: number; bottom: number } | null>(null)

  const timerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    },
    [],
  )

  // INFO: The toast is placed by the viewport coordinates of the icon (the same way as the more menu). If there is no
  // room below and more room above, it flips up. This icon is near the top of the screen, so it is normally below.
  useLayoutEffect(() => {
    const button = buttonRef.current

    if (!isCopied || !button) {
      return
    }

    const anchor = button.getBoundingClientRect()
    const spaceBelow = window.innerHeight - anchor.bottom

    setPlacement({
      up: spaceBelow < 48 && anchor.top > spaceBelow,
      right: window.innerWidth - anchor.right,
      top: anchor.bottom + 6,
      bottom: window.innerHeight - anchor.top + 6,
    })
  }, [isCopied])

  const copy = async () => {
    const startTime = Date.now()

    let accountEmail: string | null = null
    let plan: 'basic' | 'advanced' = 'basic'

    const track = (outcome: { [key: string]: any }) => {
      requestTrack(
        'copy',
        {
          plan,
          screen: 'firestore_panel',
          format: 'json',
          duration: (Date.now() - startTime) / 1000,
          ...langProps(),
          ...outcome,
        },
        accountEmail,
      ).catch((e) => console.log(e))
    }

    try {
      accountEmail = readAccountUserId()

      // INFO: **`requestGetValidatedLicense` is not called.** It really sends a validation request to LemonSqueezy, and
      // on this screen the control is mounted again on every press of a document and there are several icons, so one
      // click could send several validations. The license here is only **one analytics property** and does not decide
      // any feature (both plans use the same values), so only the stored one is read.
      plan = (await requestGetLicense()) ? 'advanced' : 'basic'

      const url = new URL(consoleHref())

      // INFO: **The screen is checked again on the press** (2026-10-06): the document panel that shows exactly that
      // path is looked up now. If it were kept from the time of mounting, the old node would be read after the console
      // redraws the panel. The gate attaches the icon only when there is such a panel, but the screen may have changed
      // since; if there is none, nothing is copied. The cache is looked up by `target.path`, so going ahead would put
      // **a document that is not on screen** in the clipboard. The label (document ID) alone is not used for the
      // lookup: the same ID exists in other collections, and in ancestors as in `users/u1/friends/u1`. If there are
      // **no console panels at all** (as in the mirror of the onboarding demo, removed on 2026-11-23), there is no
      // screen to compare with, so the cache is used as before.
      const panel = findPanelShowing(target.path)

      if (panel === null && document.querySelector('f7e-panel') !== null) {
        alert(getMessages().panelDoc.readError)
        track({ success: false, failure_reason: 'screen_mismatch' })
        return
      }

      const key = documentKeyOf(readDatabasePrefix(url), target.path)
      const cached = key !== null && Object.hasOwn(cache, key) ? cache[key] : undefined
      // INFO: A cached document holds the wire Value JSON (`CachedDocument` of store.ts). A copy does not follow the
      // value format of the export settings; the values are the same as before.
      const document_: { [key: string]: Value } | null = cached
        ? plainDocument(cached)
        : scrapPanelDocument(panel ? fieldsPanelAfter(panel) : null)

      if (document_ === null) {
        alert(getMessages().panelDoc.readError)
        track({ success: false, failure_reason: 'no_fields_panel' })
        return
      }

      await copyToClipboard(JSON.stringify(document_, null, 2))

      setIsCopied(true)

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }

      timerRef.current = window.setTimeout(() => {
        setIsCopied(false)
      }, COPIED_MS)

      track({ success: true, source: cached ? 'cache' : 'dom', count_fields: Object.keys(document_).length })
    } catch (e) {
      console.log(e)
      alertFailure(getMessages().panelDoc.copyFailed, 'Firestore, panel view', 'Copy', e)

      track({ success: false, failure_reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e) })
    }
  }

  const toastStyle: CSSProperties | undefined = placement
    ? placement.up
      ? { right: placement.right, bottom: placement.bottom }
      : { right: placement.right, top: placement.top }
    : undefined

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="panel-doc-copy"
        // INFO: this is only an icon, so it has no name of its own. The screen reader and the tooltip use the same
        // sentence.
        title={isCopied ? copiedText : t.panelDoc.copy}
        aria-label={isCopied ? copiedText : t.panelDoc.copy}
        onClick={(event) => {
          // INFO: **Stops the bubbling.** The header our button sits in is itself a click target of the console, so
          // without this the console selects that document at the same moment as the copy and changes the URL: the
          // screen moves back one level and our icon is mounted again. Added after seeing it behave that way in the
          // real console on 2026-09-23.
          event.stopPropagation()

          // INFO: The active project (2026-12-13, plan/projectPlan.ts): when a free user presses this in another
          // project, the pricing dialog opens and nothing is copied.
          if (allowInProject('doc_copy')) {
            copy()
          }
        }}
      >
        <span className="icon">{isCopied ? <CheckIcon /> : <CopyIcon />}</span>
      </button>

      {/* The copy toast. It is the same inverse surface as the console's tooltips and lets clicks through
          (pointer-events: none). With `role="status"` a screen reader reads it once too; the logo is decoration, so
          it is left out of the reading. */}
      <div
        ref={toastRef}
        popover="manual"
        role="status"
        className={`copied-toast${isCopied ? ' open' : ''}`}
        style={toastStyle}
      >
        <span className="label">{isLogoHidden ? t.panelDoc.copiedPlain : t.panelDoc.copiedBy}</span>
        <FirexportBrand size={14} />
      </div>
    </>
  )
}

/**
 * `ui_view` (`panel_doc`) fires **once per tab.**
 *
 * This control is mounted again on every press of a document and there are several icons, so firing on every mount
 * would turn the event count into the user's click count. It is the same problem that gave `page_view` a daily cap (the
 * console changes the URL on every click on a document). What we want to know is "has this install ever seen this
 * icon", so once is enough.
 */
let isViewTracked = false

export function trackPanelDocView() {
  if (isViewTracked) {
    return
  }

  isViewTracked = true
  trackUiView('panel_doc')
}
