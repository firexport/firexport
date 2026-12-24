import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, ReactNode } from 'react'

import { alertFailure } from '../reportFailure'
import { getMessages, useMessages } from '../../../utils/i18n/current'
import type { Messages } from '../../../utils/i18n/messages/en'
import { consoleHref } from '../consoleLocation'
import { readAccountUserId } from '../firestore/identity'
import { copyToClipboard } from '../firestore/util'
import { langProps } from '../i18n'
import { CheckIcon, CopyIcon, InfoIcon } from '../ui/icons'
import { FirexportBrand, useLogoHidden } from '../ui/FirexportLogo'
import { useTopLayer } from '../ui/useTopLayer'
import { trackUiView } from '../views'
import { capturedAuthUser, capturedAuthUsersVersion, subscribeCapturedAuthUsers } from './capture'
import { authUserEntity, projectOfConsoleUrl, readAuthUserRow, recordMatchesRow } from './users'
import type { AuthUsersRow } from './users'
import { allowInProject } from '../plan/projectPlan'

// The **user details icon on every row, and its card,** in Authentication > Users (2026-09-30). They show, on the
// screen and to basic and advanced users alike, data that is in the network response but not on the console's screen.
// One icon sits leftmost among the icons that appear on the right when the mouse is over a row, and clicking it shows
// the extra information.
//
// - **Place**: the very front of the row's actions cell (`Copy UID`, `View more options`). Like the console's icons it
//   is visible **only while the mouse is over the row or focus is inside it**. The console hides those two with
//   `opacity: 0` and sets them back to 1 on the row's `:hover` and `:focus-within` (measured); our host is in a shadow
//   root that the console's CSS does not reach, so we imitate this with events on the row. On a narrow screen (below
//   600px) it is always visible, as in the console (userDetailsButton.scss).
// - **Split in two**: the icon (AuthUserDetailsButton) is per row, the card (AuthUserCard) is **one per page**. The row
//   hosts carry only the icon's small stylesheet, and the single card host carries the whole content script stylesheet
//   (auth/checkAndRender.tsx; carrying all of it on every row piled up with each page move, review of the same day).
//   The two are linked only by the 'open row' below.
// - **Values**: the record this tab received (capture.ts), converted with **the same function** as the advanced file
//   (authUserEntity in users.ts). The card shows exactly how that row would come out in the advanced file (times are
//   shown in the console's language, with the original value in a tooltip). It does not depend on the plan (by design,
//   like copying a document in Panel view). If there is no record, or it does not match the row on the screen
//   (recordMatchesRow in users.ts), the card does not make up values and tells the user to click Refresh. When a
//   refresh brings the record, the open card changes right away.
// - **Copy as JSON** (since 2026-09-30, on every plan): the copy icon in the card's header. The text equals that user's
//   one entry in the advanced JSON file (the same authUserEntity). The copy notice is 'Copied by Firexport' on the
//   inverse surface, the same as copying a document in Panel view (firestore/PanelDocCopy.tsx). Without a record there
//   is no icon either: values are never made up.
// - **One card at a time.** Clicking another row's icon closes the previous card. Clicking outside, Esc, or clicking
//   the icon again closes it.
// - **Keyboard**: opening moves focus to the card (the card is away from the icon in the DOM, so Tab cannot reach it).
//   Tab goes to the button in the card (copy), and the next Tab, Shift+Tab or Esc closes it and returns to the row's
//   icon, because the Tab position after the card is the end of the page, not the row.
// - **Nothing is sent anywhere.** `ui_view` (`auth_user_details`) is sent once per open and carries only whether there
//   was a record (`record`). Copying sends `copy` (`screen: 'auth_users'`) with only the success flag and the number of
//   fields; the user's values go to the clipboard only.
// - **Editing is not here.** From 2026-10-24 to 10-26 a pencil next to the claims field opened a dialog that edited
//   claims only. On 2026-10-26 it became 'Edit user' in the row menu (the console's ⋮), which edits every field
//   (auth/editUser/; the place to edit is the options shown when the mouse is over the row, not inside this card). The
//   card is for viewing only.

/**
 * The card that is open now: which icon opened it (the owner is a unique object of that one component), and for which
 * row. One at a time.
 */
type OpenDetails = { owner: object; row: Element; button: HTMLButtonElement }

let openDetails: OpenDetails | null = null
const openListeners = new Set<() => void>()

function setOpenDetails(next: OpenDetails | null): void {
  openDetails = next

  for (const listener of openListeners) {
    listener()
  }
}

function subscribeOpenDetails(listener: () => void): () => void {
  openListeners.add(listener)

  return () => {
    openListeners.delete(listener)
  }
}

function currentOpenDetails(): OpenDetails | null {
  return openDetails
}

/** Between the card and the icon, and between the card and the screen edge. */
const GAP = 4
const EDGE = 8

/** How often the position is measured again while the card is open. */
const LAYOUT_POLL_MS = 250

type Placement = { up: boolean; right: number; top: number; bottom: number; maxHeight: number }

/** The icon of one row. It does not draw the card: a click only changes the 'open row' (the card is AuthUserCard). */
export function AuthUserDetailsButton({ row }: { row: Element }) {
  const t = useMessages()
  const [owner] = useState(() => ({}))
  const isOpen = useSyncExternalStore(subscribeOpenDetails, () => openDetails?.owner === owner)
  const [isRowActive, setIsRowActive] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  // INFO: Visible while the mouse is over the row or focus is inside it (the same rule as the console's icons).
  useEffect(() => {
    const activate = () => {
      setIsRowActive(true)
    }
    const deactivate = () => {
      setIsRowActive(false)
    }
    const onFocusOut = (event: Event) => {
      const next = (event as FocusEvent).relatedTarget

      if (!(next instanceof Node) || !row.contains(next)) {
        deactivate()
      }
    }

    row.addEventListener('mouseenter', activate)
    row.addEventListener('mouseleave', deactivate)
    row.addEventListener('focusin', activate)
    row.addEventListener('focusout', onFocusOut)

    return () => {
      row.removeEventListener('mouseenter', activate)
      row.removeEventListener('mouseleave', deactivate)
      row.removeEventListener('focusin', activate)
      row.removeEventListener('focusout', onFocusOut)
    }
  }, [row])

  // INFO: On unmount, close the card it had open. When the console redraws the rows (page move, search), this component
  // unmounts.
  useEffect(
    () => () => {
      if (openDetails?.owner === owner) {
        setOpenDetails(null)
      }
    },
    [owner],
  )

  const rowData = readAuthUserRow(row)
  const identifier = typeof rowData?.identifier === 'string' ? rowData.identifier : ''

  const toggle = () => {
    const button = buttonRef.current

    if (isOpen || !button) {
      setOpenDetails(null)
      return
    }

    // INFO: Active project (2026-12-13, plan/projectPlan.ts). When a free user clicks in another project, the pricing
    // dialog opens instead of the card.
    if (!allowInProject('auth_user_details')) {
      return
    }

    setOpenDetails({ owner, row, button })
    trackUiView('auth_user_details', { record: readEntity(readAuthUserRow(row)) ? 'found' : 'missing' })
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`auth-user-details-button${isRowActive || isOpen ? ' visible' : ''}${isOpen ? ' open' : ''}`}
      title={t.authUserDetails.open}
      aria-label={t.authUserDetails.ariaLabel(identifier)}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onClick={(event) => {
        // INFO: Stop the bubbling. The row our icon sits in can be a click target of the console itself (the same
        // reason as the copy icon in Panel view).
        event.stopPropagation()
        toggle()
      }}
    >
      <span className="icon">
        <InfoIcon />
      </span>
    </button>
  )
}

/** The one card per page: draws the values of the open row next to that row's icon. */
export function AuthUserCard() {
  const t = useMessages()
  const open = useSyncExternalStore(subscribeOpenDetails, currentOpenDetails)
  // INFO: Redraw when the records change (refresh, page move). The version number is the snapshot. There is only one
  // card, so it listens even while closed.
  const version = useSyncExternalStore(subscribeCapturedAuthUsers, capturedAuthUsersVersion)
  const cardRef = useTopLayer(open !== null)
  const [placement, setPlacement] = useState<Placement | null>(null)

  // INFO: Positions the card by the icon's viewport coordinates (the same way as the more menu, ui/ExportButton.tsx).
  // The right edge aligns with the icon and the card opens downward. If there is not enough room below and there is
  // more above, it opens upward. If it is taller than the room left, it scrolls inside the card. The height measured is
  // the one before shrinking (scrollHeight). If the position is the same, the previous object is returned as is, so
  // nothing is redrawn.
  const place = useCallback(() => {
    const button = openDetails?.button
    const card = cardRef.current

    if (!button || !card) {
      return
    }

    const anchor = button.getBoundingClientRect()
    const height = card.scrollHeight
    const spaceBelow = window.innerHeight - anchor.bottom - GAP - EDGE
    const spaceAbove = anchor.top - GAP - EDGE
    const up = height > spaceBelow && spaceAbove > spaceBelow

    // Aligns the right edge with the icon but keeps the card from going past the left edge of the screen. In a narrow
    // window with the icon on the left, the card (at most 380px) was cut off beyond the left side of the window
    // (measured 2026-09-30 in the onboarding demo at 375; the same thing happened to the go-to box, PanelGoTo).
    const next: Placement = {
      up,
      right: Math.max(EDGE, Math.min(window.innerWidth - anchor.right, window.innerWidth - card.offsetWidth - EDGE)),
      top: anchor.bottom + GAP,
      bottom: window.innerHeight - anchor.top + GAP,
      maxHeight: Math.max(0, up ? spaceAbove : spaceBelow),
    }

    setPlacement((previous) => (previous && samePlacement(previous, next) ? previous : next))
  }, [cardRef])

  // INFO: Measures on opening and when the body changes (version). On opening, moves focus to the card, since the icon
  // and the card are apart in the DOM.
  useLayoutEffect(() => {
    if (open === null) {
      return
    }

    place()
  }, [open, version, place])

  useEffect(() => {
    if (open === null) {
      return
    }

    cardRef.current?.focus({ preventScroll: true })
  }, [open, cardRef])

  // INFO: While open: clicking outside closes it, Esc and Tab close it and return to the icon, and scrolling or
  // resizing the window measures the position again.
  useEffect(() => {
    if (open === null) {
      return
    }

    const closeToButton = () => {
      setOpenDetails(null)
      open.button.focus()
    }
    const onPointerDown = (event: PointerEvent) => {
      const path = event.composedPath()

      if (path.includes(open.button) || (cardRef.current && path.includes(cardRef.current))) {
        return
      }

      setOpenDetails(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeToButton()
        return
      }

      // Tab inside the card goes to the button in the card (copy). Tab after the last button, and Shift+Tab, close the
      // card and return to the row. The position after the card is the end of the page.
      const card = cardRef.current
      const path = event.composedPath()

      if (event.key === 'Tab' && card && path.includes(card)) {
        const buttons = [...card.querySelectorAll<HTMLElement>('button:not([disabled])')]
        const current = path[0]

        if (!event.shiftKey && buttons.length > 0 && current !== buttons.at(-1)) {
          const next = current === card ? buttons[0] : buttons[buttons.indexOf(current as HTMLElement) + 1]

          if (next) {
            event.preventDefault()
            next.focus()
            return
          }
        }

        event.preventDefault()
        closeToButton()
      }
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    // INFO: The console's screen moves even without scrolling or resizing (measured: right after a page move the table
    // shifted sideways by 96px). Only while open, measure again at a short interval. If the position is the same the
    // state does not change, so nothing is redrawn (place).
    const timer = window.setInterval(place, LAYOUT_POLL_MS)

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      window.clearInterval(timer)
    }
  }, [open, cardRef, place])

  const rowData = open ? readAuthUserRow(open.row) : null
  const identifier = typeof rowData?.identifier === 'string' ? rowData.identifier : ''
  const entity = open ? readEntity(rowData) : null

  const cardStyle: CSSProperties | undefined =
    open && placement
      ? placement.up
        ? { right: placement.right, bottom: placement.bottom, maxHeight: placement.maxHeight }
        : { right: placement.right, top: placement.top, maxHeight: placement.maxHeight }
      : undefined

  return (
    <div
      ref={cardRef}
      popover="manual"
      role="dialog"
      tabIndex={-1}
      aria-label={t.authUserDetails.open}
      className={`auth-user-card${open ? ' open' : ''}${open && placement?.up ? ' up' : ''}`}
      style={cardStyle}
    >
      {open ? <CardBody t={t} identifier={identifier} entity={entity} /> : null}
    </div>
  )
}

function samePlacement(a: Placement, b: Placement): boolean {
  return a.up === b.up && a.right === b.right && a.top === b.top && a.bottom === b.bottom && a.maxHeight === b.maxHeight
}

/** Turns that row's record into an advanced row; null if it is missing or does not match the screen. */
function readEntity(rowData: AuthUsersRow | null): AuthUsersRow | null {
  // The address is read through consoleLocation (see its header comment).
  const project = projectOfConsoleUrl(new URL(consoleHref()))

  if (project === null || rowData === null) {
    return null
  }

  const record = capturedAuthUser(project, String(rowData.uid))

  return record && recordMatchesRow(record, rowData) ? authUserEntity(record) : null
}

function CardBody({ t, identifier, entity }: { t: Messages; identifier: string; entity: AuthUsersRow | null }) {
  const labels = t.authUserDetails
  const isLogoHidden = useLogoHidden()

  return (
    <>
      <div className="head">
        <div className="who">
          <div className="name">{typeof entity?.displayName === 'string' ? entity.displayName : identifier}</div>
          {entity ? <div className="uid">{String(entity.uid)}</div> : null}
        </div>
        {/* A new one per user, so that the copied mark does not carry over when the card changes to another row. */}
        {entity ? <CopyUserButton key={String(entity.uid)} entity={entity} /> : null}
      </div>

      {entity ? (
        <dl className="fields">
          <Field label={labels.displayName}>{textOr(entity.displayName, labels.none)}</Field>
          {typeof entity.email === 'string' ? <Field label={labels.email}>{entity.email}</Field> : null}
          <Field label={labels.emailVerified}>{entity.emailVerified === true ? labels.yes : labels.no}</Field>
          {typeof entity.phoneNumber === 'string' ? (
            <Field label={labels.phoneNumber}>{entity.phoneNumber}</Field>
          ) : null}
          {typeof entity.photoURL === 'string' ? (
            <Field label={labels.photoURL}>
              <span className="breakable">{entity.photoURL}</span>
            </Field>
          ) : null}
          <Field label={labels.providers}>
            <ProviderList entity={entity} none={labels.none} />
          </Field>
          <TimeField label={labels.creationTime} value={entity.creationTime} intl={t.intl} />
          <TimeField label={labels.lastSignInTime} value={entity.lastSignInTime} intl={t.intl} />
          <TimeField label={labels.lastRefreshTime} value={entity.lastRefreshTime} intl={t.intl} />
          <TimeField label={labels.tokensValidAfterTime} value={entity.tokensValidAfterTime} intl={t.intl} />
          <TimeField label={labels.passwordUpdatedTime} value={entity.passwordUpdatedTime} intl={t.intl} />
          <TimeField label={labels.expirationTime} value={entity.expirationTime} intl={t.intl} />
          <Field label={labels.customClaims}>
            {entity.customClaims === undefined ? (
              labels.none
            ) : (
              <pre className="code">
                {typeof entity.customClaims === 'string'
                  ? entity.customClaims
                  : JSON.stringify(entity.customClaims, null, 2)}
              </pre>
            )}
          </Field>
          <Field label={labels.multiFactor}>
            <FactorList entity={entity} t={t} />
          </Field>
        </dl>
      ) : (
        <p className="missing">{labels.notReceived}</p>
      )}

      {/* Who drew this card: only the logo and the name (a brand, so not translated). Without it the card reads as
          one the console opened (the same reason as the copy notice in Panel view). If the logo is hidden in the
          display settings, this whole line is gone (2026-11-20). */}
      {isLogoHidden ? null : (
        <div className="by">
          <FirexportBrand size={14} nameClassName="brand" />
        </div>
      )}
    </>
  )
}

/**
 * How long the copied mark (the check icon and the notice) stays. The same as copying a document in Panel view
 * (COPIED_MS in PanelDocCopy.tsx).
 */
const COPIED_MS = 1_800

/**
 * The copy icon in the card's header. Puts the user on the clipboard as the same text as one entry of the advanced JSON
 * file (indented JSON). The notice is the same `.copied-toast` as the Panel view copy and goes in the top layer: the
 * card is in the top layer too, so the notice added later is drawn above it.
 *
 * The `copy` event has the same shape as the Panel view one: `screen: 'auth_users'`, the number of fields
 * (`count_fields`), whether it succeeded, and the failure reason. There is no `source` (the values are always the
 * record this tab received). The plan is only an analytics property, so only the stored one is read (no verification
 * request is sent, for the same reason as in PanelDocCopy).
 */
function CopyUserButton({ entity }: { entity: AuthUsersRow }) {
  const t = useMessages()
  // INFO: If the logo is hidden in the display settings, it says 'Copied' instead of 'Copied by Firexport' (2026-11-20,
  // same as the Panel view copy).
  const isLogoHidden = useLogoHidden()
  const copiedText = isLogoHidden ? t.panelDoc.copiedPlain : t.panelDoc.copied
  const [isCopied, setIsCopied] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const toastRef = useTopLayer(isCopied)
  const [placement, setPlacement] = useState<{ right: number; top: number } | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    },
    [],
  )

  // The notice goes right below the icon, with the right edges aligned. It is inside the card, so there is always room
  // below.
  useLayoutEffect(() => {
    const button = buttonRef.current

    if (!isCopied || !button) {
      return
    }

    const anchor = button.getBoundingClientRect()

    setPlacement({ right: window.innerWidth - anchor.right, top: anchor.bottom + 6 })
  }, [isCopied])

  const copy = async () => {
    const startTime = Date.now()
    let accountEmail: string | null = null
    let plan: 'basic' | 'advanced' = 'basic'

    const track = (outcome: { [key: string]: string | number | boolean }) => {
      requestTrack(
        'copy',
        {
          plan,
          screen: 'auth_users',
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
      plan = (await requestGetLicense()) ? 'advanced' : 'basic'

      await copyToClipboard(JSON.stringify(entity, null, 2))

      setIsCopied(true)

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }

      timerRef.current = window.setTimeout(() => {
        setIsCopied(false)
      }, COPIED_MS)

      track({ success: true, count_fields: Object.keys(entity).length })
    } catch (e) {
      console.log(e)
      alertFailure(getMessages().panelDoc.copyFailed, 'Authentication', 'Copy', e)

      // The failure reason is only the name of the error: values from this screen (an end user's email, …) can end up
      // in the message (the same idea as failureReasonOf in useApp.tsx).
      track({
        success: false,
        failure_reason: e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'unknown',
      })
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="copy"
        title={isCopied ? copiedText : t.authUserDetails.copy}
        aria-label={isCopied ? copiedText : t.authUserDetails.copy}
        onClick={() => {
          copy()
        }}
      >
        <span className="icon">{isCopied ? <CheckIcon /> : <CopyIcon />}</span>
      </button>

      <div
        ref={toastRef}
        popover="manual"
        role="status"
        className={`copied-toast${isCopied ? ' open' : ''}`}
        style={placement ? { right: placement.right, top: placement.top } : undefined}
      >
        <span className="label">{isLogoHidden ? t.panelDoc.copiedPlain : t.panelDoc.copiedBy}</span>
        <FirexportBrand size={14} />
      </div>
    </>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/**
 * A time field, only when there is a value. It shows the date and time in the console's language (with seconds and time
 * zone), and the original value (ISO 8601 UTC) is the tooltip.
 */
function TimeField({ label, value, intl }: { label: string; value: unknown; intl: string }) {
  if (typeof value !== 'string') {
    return null
  }

  return (
    <Field label={label}>
      <span title={value}>{localTime(value, intl)}</span>
    </Field>
  )
}

function ProviderList({ entity, none }: { entity: AuthUsersRow; none: string }) {
  const providers = Array.isArray(entity.providerData) ? (entity.providerData as AuthUsersRow[]) : []

  if (providers.length === 0) {
    return <>{none}</>
  }

  return (
    <ul className="list">
      {providers.map((provider, index) => (
        // The list keeps the order of the record and is never reordered, so the position is used as the key.
        <li key={index}>
          <span className="tag">{String(provider.providerId)}</span>
          {[provider.email, provider.phoneNumber, provider.uid]
            .filter((value, position, all) => typeof value === 'string' && all.indexOf(value) === position)
            .map((value) => (
              <span key={String(value)} className="detail">
                {String(value)}
              </span>
            ))}
        </li>
      ))}
    </ul>
  )
}

function FactorList({ entity, t }: { entity: AuthUsersRow; t: Messages }) {
  const factors = Array.isArray(entity.multiFactor) ? (entity.multiFactor as AuthUsersRow[]) : []
  const labels = t.authUserDetails

  if (factors.length === 0) {
    return <>{labels.none}</>
  }

  const kindOf = (factorId: unknown): string | null =>
    factorId === 'phone'
      ? labels.factorPhone
      : factorId === 'totp'
        ? labels.factorTotp
        : factorId === 'email'
          ? labels.factorEmail
          : null

  return (
    <ul className="list">
      {factors.map((factor, index) => (
        // The list keeps the order of the record and is never reordered, so the position is used as the key.
        <li key={index}>
          {kindOf(factor.factorId) ? <span className="tag">{kindOf(factor.factorId)}</span> : null}
          {[factor.displayName, factor.phoneNumber, factor.email]
            .filter((value, position, all) => typeof value === 'string' && all.indexOf(value) === position)
            .map((value) => (
              // If the app passes the number as the name, the name and the number are the same, so it is written only
              // once (same as the provider list).
              <span key={String(value)} className="detail">
                {String(value)}
              </span>
            ))}
          {typeof factor.enrollmentTime === 'string' ? (
            <span className="detail" title={factor.enrollmentTime}>
              {localTime(factor.enrollmentTime, t.intl)}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

function textOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback
}

/**
 * Turns an ISO time into a date and time in the console's language (in this device's time zone, including the zone
 * name). If it cannot be read, returns the original text.
 */
function localTime(iso: string, intl: string): string {
  const date = new Date(iso)

  if (!Number.isFinite(date.getTime())) {
    return iso
  }

  try {
    return new Intl.DateTimeFormat(intl, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'short',
    }).format(date)
  } catch {
    return iso
  }
}
