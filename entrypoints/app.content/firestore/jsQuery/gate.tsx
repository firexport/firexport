import { createShadowRootUi } from '#imports'
import type { ShadowRootContentScriptUi } from '#imports'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { isFeatureOn, subscribeFeatureSwitches } from '../../../../utils/featureSwitchStore'
import { hasGoogleApiPermission } from '../../../../utils/googleApi'
import { getMessages } from '../../../../utils/i18n/current'
import { routeConsole } from '../../consoleRouter'
import type { CheckAndRender } from '../../type'
import { isLogoHidden } from '../../ui/FirexportLogo'
import { logoUrl } from '../../ui/logoUrl'
import { isUserGesture } from '../../ui/userGesture'
import { readDataTabGate } from '../checkAndRender'
import { EDITOR_ROOT_SELECTOR } from '../consoleEditor'
import { JsQueryScreen } from './JsQueryScreen'
import {
  isJsQueryUrl,
  jsQueryHref,
  jsQueryTargetKey,
  jsQueryTargetOf,
  panelViewHref,
  viewedCollectionOf,
} from './route'
import { preloadJsQueryCode, setJsQueryEnteredFrom, setJsQueryScreenTarget } from './screenState'

// The entry point of the script feature and the place of its screen (2026-12-16, stage 2).
//
// **Entry point**: "Script" at the end of the view switch at the top right of the data screen ("Panel view | Query
// builder", or "Panel view | Query editor" on Enterprise). A `mat-button-toggle` with the same classes as the console's
// toggles is appended to the console's group in the **light DOM** (the same way as ui/consoleMenu.ts, so it takes on
// the console's styles as is). Measured 2026-12-16 (Chrome, Korean, dark): the added segment was drawn with the same
// height (38px), font and divider as the console's segments. The `_ngcontent-*` and `color` attributes the console puts
// on the elements of that template are copied from the neighboring segment (there are rules that look at them; without
// them the background color was different). A small logo before the text shows that it is ours (absent if hidden in the
// display settings).
//  - The console's group does not know this segment, so we set the selected mark from the URL (on for `view=script`).
//    The console turns off its own two segments then (measured 2026-12-15).
//  - A click does a `pushState` and then fires `popstate`, like `consoleRouter`, so that the console's router goes to
//    this URL. Only then does the router go to its own URL when another console segment is clicked (with `pushState`
//    alone the router thinks it is still in the Panel view, and clicking "Panel view" does nothing). It is in the light
//    DOM, so the page can click it: only user input (`isUserGesture`) is accepted.
//  - Keyboard: the arrow key movement of the console's group does not visit this segment. It is reached with Tab.
//  - **These are selectors that Tier 1 does not cover.** If Google changes them, the segment silently does not appear.
//
// **Screen**: opens when `view=script` and the view switch is there (MongoDB compatible databases have no view switch,
// so they are left out by themselves). At that URL the console empties the data area and leaves only the view switch
// bar (`fire-canvas-bar`); the shadow UI is attached right after it. If a console view (Panel view, query builder,
// editor) is still there, it waits, so that the two do not show in the same place for a frame. This one rule handles
// refresh, back, forward and changing the database.
//
// **Attached without a layout shift** (the same way as chart/gate.tsx): the shadow UI is built once in advance, and
// attaching only calls the synchronous `mount()`. A `MutationObserver` on the data area makes the decision inside the
// very task in which the console changes the view (before painting). The 500ms loop builds the UI, moves the observer
// when the area is redrawn, and picks up missed changes.

const SCREEN_NAME = 'firexport-firestore-js-query'
/** The mark of the segment we attached. */
const SEGMENT_ATTR = 'data-firexport-js-query'
/** The console's views. While any of these is there, the screen is not attached. */
const CONSOLE_VIEWS = 'f7e-multiple-panel-data-viewer, f7e-query-view, f7e-single-panel-data-explorer'
const WATCH_INTERVAL_MS = 500

type Mounted = { root: Root }

let screenUi: ShadowRootContentScriptUi<Mounted> | undefined
let creating: Promise<void> | null = null
let isWatching = false
/**
 * Whether we are listening for the feature being turned on and off. Once per page is enough (`resync` checks the
 * context).
 */
let isFollowingSwitches = false
let watchedCtx: Parameters<CheckAndRender>[2] | null = null
let observer: MutationObserver | null = null
let observed: Element | null = null
/** The view switch bar the screen is attached to. */
let anchor: Element | null = null

/**
 * The script gate: watches over the whole Data tab. The watching is not awaited (`Promise.all` of the entry point).
 * Outside the Data tab it removes the screen, disconnects the observer and stops (the segment disappears together with
 * the console's group).
 */
export const checkAndRenderFirestoreJsQuery: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  // Scripts read and write only with a Google account. In a build without that sign-in (an unofficial build that was
  // not given its own OAuth client) the segment does not appear.
  if (!readDataTabGate(newUrl).isDataTab || !hasGoogleApiPermission()) {
    stop()
    return
  }

  // The database was changed or the user came back: adjusts now without waiting for the loop.
  resync()

  if (isWatching) {
    return
  }

  isWatching = true

  watch(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatching = false
    })
}

async function watch(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  watchedCtx = ctx

  if (!isFollowingSwitches) {
    isFollowingSwitches = true
    subscribeFeatureSwitches(resync)
  }

  while (!ctx.isInvalid && isDataTabNow()) {
    await ensureUi(ctx)
    observeDataArea()
    sync()

    await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS))
  }

  stop()
}

/**
 * Decides again; called by the observer and the entry point. Does nothing after the context is dead (so that an
 * orphaned content script does not bring the segment back).
 */
function resync(): void {
  if (watchedCtx?.isInvalid) {
    return
  }

  try {
    sync()
  } catch (e) {
    console.log(e)
  }
}

function isDataTabNow(): boolean {
  try {
    return readDataTabGate(new URL(location.href)).isDataTab
  } catch {
    return false
  }
}

async function ensureUi(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  if (screenUi) {
    return
  }

  creating ??= createShadowRootUi(ctx, {
    name: SCREEN_NAME,
    position: 'inline',
    anchor: () => anchor,
    append: 'after',
    onMount(shadowBody: HTMLElement): Mounted {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      // Rendered synchronously to be drawn in the same frame: attached within the very task in which the console took
      // its view down.
      flushSync(() => {
        root.render(<JsQueryScreen />)
      })

      return { root }
    },
    onRemove(mounted?: Mounted) {
      mounted?.root.unmount()
    },
  })
    .then((ui) => {
      screenUi = ui
    })
    .finally(() => {
      creating = null
    })

  await creating
}

/**
 * The console's view switch group, not a toggle inside the editor (choosing the dialect, …). null if there is none (a
 * MongoDB compatible database, or still being drawn).
 */
function findViewToggleGroup(): Element | null {
  return (
    Array.from(document.querySelectorAll('fire-canvas-bar mat-button-toggle-group')).find(
      (group) => group.closest(EDITOR_ROOT_SELECTOR) === null && group.closest('fire-canvas-bar.card-level') === null,
    ) ?? null
  )
}

/**
 * Puts the observer on the data area (what contains both the view switch bar and the view). Moves it if the area was
 * redrawn.
 */
function observeDataArea(): void {
  const area = findViewToggleGroup()?.closest('fire-canvas-bar')?.parentElement ?? null

  if (area === observed) {
    return
  }

  observer?.disconnect()
  observed = area

  if (area === null) {
    return
  }

  observer ??= new MutationObserver(() => resync())
  observer.observe(area, { childList: true, subtree: true })
}

/**
 * One decision: adds the segment, turns it on according to the URL, and attaches or removes the screen. Synchronous.
 */
function sync(): void {
  const url = new URL(location.href)

  if (!readDataTabGate(url).isDataTab) {
    return
  }

  if (!isFeatureOn('firestore/view-switch/script')) {
    leaveJsQuery(url)
    return
  }

  const target = jsQueryTargetOf(url)

  if (target !== null) {
    void preloadJsQueryCode(jsQueryTargetKey(target))
  }

  const group = findViewToggleGroup()
  const isOn = isJsQueryUrl(url)

  if (group !== null) {
    syncSegment(group, isOn)
  }

  const bar = group?.closest('fire-canvas-bar') ?? null
  const shouldShow = isOn && bar !== null && target !== null

  if (!shouldShow) {
    unmountScreen()
    return
  }

  setJsQueryScreenTarget(target)

  if (screenUi === undefined) {
    return
  }

  const host = screenUi.shadowHost
  const isPlaced = host.isConnected && bar.nextElementSibling === host

  if (isPlaced) {
    return
  }

  // If a console view is still there, waits: the observer calls this again within the task in which the console takes
  // it down.
  if (bar.parentElement?.querySelector(CONSOLE_VIEWS)) {
    return
  }

  anchor = bar

  if (host.isConnected) {
    screenUi.remove()
  }

  screenUi.mount()
}

/**
 * Script was turned off (2026-12-20, utils/featureSwitches.ts): removes the segment and the screen. At a script URL it
 * goes to the Panel view, because the console leaves the data area empty for a view it does not know (see the header
 * comment of route.ts), so removing only the screen would leave an empty page. The URL is replaced, so going back does
 * not return to an empty page.
 */
function leaveJsQuery(url: URL): void {
  for (const segment of document.querySelectorAll(`[${SEGMENT_ATTR}]`)) {
    segment.remove()
  }

  unmountScreen()
  setJsQueryScreenTarget(null)

  if (isJsQueryUrl(url)) {
    routeConsole(panelViewHref(url), { replace: true }).catch((e) => console.log(e))
  }
}

function unmountScreen(): void {
  if (screenUi?.shadowHost.isConnected) {
    screenUi.remove()
  }

  anchor = null
}

function stop(): void {
  observer?.disconnect()
  observer = null
  observed = null
  unmountScreen()
  setJsQueryScreenTarget(null)
}

/**
 * Puts our segment at the end of the group and turns it on according to the URL. The text and logo follow the language
 * and display settings.
 */
function syncSegment(group: Element, isOn: boolean): void {
  let segment = group.querySelector<HTMLElement>(`:scope > [${SEGMENT_ATTR}]`)

  if (segment === null) {
    const sibling = group.querySelector(':scope > mat-button-toggle')

    if (sibling === null) {
      return
    }

    segment = createSegment(sibling)
  }

  // If the console redrew its segments and ours is no longer last, moves it to the end.
  if (group.lastElementChild !== segment) {
    group.append(segment)
  }

  segment.classList.toggle('mat-button-toggle-checked', isOn)

  const button = segment.querySelector('button')

  button?.setAttribute('aria-checked', String(isOn))

  const label = segment.querySelector('.mat-button-toggle-label-content')
  const text = getMessages().jsQuery.entry
  const logo = isLogoHidden() ? '' : logoUrl()
  const image = label?.querySelector('img') ?? null

  if (label === null) {
    return
  }

  if (label.lastChild?.textContent !== text || (image === null) !== (logo === '')) {
    label.replaceChildren(...(logo === '' ? [] : [logoImage(logo)]), text)
  }
}

function logoImage(src: string): HTMLImageElement {
  const image = document.createElement('img')

  image.src = src
  image.alt = ''
  image.setAttribute('aria-hidden', 'true')
  // INFO: This is in the light DOM, out of reach of our sheet (inside the shadow), so the styles are set through CSSOM
  // (not an inline `style` attribute).
  image.style.width = '16px'
  image.style.height = '16px'
  image.style.marginRight = '6px'
  image.style.verticalAlign = '-3px'

  return image
}

/**
 * A segment with the same look as the console's: the template attributes (`_ngcontent-*`, `color`) are copied from that
 * segment.
 */
function createSegment(sibling: Element): HTMLElement {
  const segment = document.createElement('mat-button-toggle')

  for (const attribute of Array.from(sibling.attributes)) {
    if (attribute.name.startsWith('_ngcontent') || attribute.name === 'color') {
      segment.setAttribute(attribute.name, attribute.value)
    }
  }

  segment.className = Array.from(sibling.classList)
    .filter((name) => name === 'mat-button-toggle' || name === 'mat-button-toggle-animations-enabled')
    .join(' ')
  segment.setAttribute('role', 'presentation')
  segment.setAttribute(SEGMENT_ATTR, '')

  const button = document.createElement('button')

  button.type = 'button'
  button.className = 'mat-button-toggle-button mat-focus-indicator'
  button.setAttribute('role', 'radio')
  button.setAttribute('aria-checked', 'false')

  const label = document.createElement('span')

  label.className = 'mat-button-toggle-label-content'
  button.append(label)

  const overlay = document.createElement('span')

  overlay.className = 'mat-button-toggle-focus-overlay'

  const ripple = document.createElement('span')

  ripple.className = 'mat-ripple mat-button-toggle-ripple'
  segment.append(button, overlay, ripple)

  button.addEventListener('click', (event) => {
    if (!isUserGesture(event)) {
      return
    }

    enterJsQuery()
  })

  return segment
}

/**
 * "Script" was clicked: notes down the collection being viewed and goes to the script URL with the console's router.
 */
function enterJsQuery(): void {
  const url = new URL(location.href)
  const href = jsQueryHref(url)
  const target = jsQueryTargetOf(url)

  if (href === null || isJsQueryUrl(url)) {
    return
  }

  if (target !== null) {
    setJsQueryEnteredFrom(jsQueryTargetKey(target), viewedCollectionOf(url))
  }

  routeConsole(href)
    .then(() => resync())
    .catch((e) => console.log(e))

  // The segment is turned on right away; the screen appears after the console takes its view down (the observer).
  resync()
}
