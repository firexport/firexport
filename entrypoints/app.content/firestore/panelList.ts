// The rules for handling the **collection list** of Panel view. It is the counterpart of panelDoc.ts, which reads one
// document; this side knows only "which document to go to".
//
// It is kept apart from what the console already has. The collection panel header has the console's own filter button
// (`f7e-document-filter`, `data-test-id="document-filter-trigger-button"`), but when opened on 2026-09-23 it turned out
// to **filter by field** ("Filter by field": it builds conditions and a sort and runs the query again). **Finding by
// document ID** among those already in the list is not in the console. So the two do not overlap.

import { consoleHref, loadConsoleHref } from '../consoleLocation'
import { isShowingPath, readShownPath } from './panelDoc'
import { submitConsolePath } from './pathEditor'
import { dataRouteIndex, normalizeCollectionPath } from './util'

/**
 * The path separator of console URLs. It is not percent-encoding but literal text (the header comment of panelDoc.ts).
 */
const PATH_SEPARATOR = '~2F'

/**
 * The **collection** paths the current URL points to. They alternate exactly with documents: the even segments
 * (0-based) are collections and the odd ones documents (`fx_parent` / `fx_parent/pa` / `fx_parent/pa/fx_group` / …).
 *
 * **This is what the URL says, not what the screen says**: Back in Panel view changes only the URL. The gate attaches a
 * control to a panel only when the screen shows exactly that path (`findPanelShowing` of panelDoc.ts), since taking the
 * user to the wrong collection is a silent data error.
 */
export function readPanelCollectionPaths(url: URL): Array<{ path: string; collectionId: string }> {
  const parts = readPathParts(url)
  const collections: Array<{ path: string; collectionId: string }> = []

  for (let i = 0; i < parts.length; i += 2) {
    const collectionId = parts[i]

    if (collectionId === undefined) {
      break
    }

    collections.push({ path: parts.slice(0, i + 1).join('/'), collectionId })
  }

  return collections
}

/** @internal Exported for tests only. */
export function readPathParts(url: URL): string[] {
  const segments = url.pathname.split('/')
  const dataAt = dataRouteIndex(segments)
  const encoded = dataAt >= 0 ? segments[dataAt + 1] : undefined

  if (!encoded) {
    return []
  }

  return encoded
    .split(PATH_SEPARATOR)
    .filter((part) => part !== '')
    .map((part) => {
      try {
        return decodeURIComponent(part)
      } catch {
        return part
      }
    })
}

/**
 * The console URL that points to one document under a collection. The inverse of `readPanelDocumentPaths`.
 *
 * The query is **left as it is**: Panel view has no `view`, and other parameters (such as `hl`) are the user's, so we
 * have no reason to remove them.
 */
export function buildDocumentUrl(url: URL, collectionPath: string, documentId: string): string {
  return buildPathUrl(url, documentSegments(collectionPath, documentId))
}

/**
 * The console URL that points to path segments in the database (a collection or a document). The inverse of
 * `readPathParts`; the query is left as it is (`buildDocumentUrl`).
 */
export function buildPathUrl(url: URL, parts: string[]): string {
  const encoded = parts.map((part) => `${PATH_SEPARATOR}${encodePathPart(part)}`).join('')

  const segments = url.pathname.split('/')
  const dataAt = dataRouteIndex(segments)

  if (dataAt < 0) {
    return url.href
  }

  const next = new URL(url.href)
  next.pathname = [...segments.slice(0, dataAt + 1), encoded].join('/')

  return next.href
}

/**
 * The path segments of one document in the database. The URL (`buildDocumentUrl`) and the Edit path field
 * (pathEditor.ts) use the same segments.
 */
export function documentSegments(collectionPath: string, documentId: string): string[] {
  return [...normalizeCollectionPath(collectionPath).split('/').filter(Boolean), documentId]
}

/**
 * One path segment. On top of `encodeURIComponent`, `(` and `)` are written as `%28` and `%29`.
 *
 * `encodeURIComponent` leaves parentheses as they are, but in Angular's URL parser `(` starts an **auxiliary outlet**:
 * the console reads `…/data/~2Ffx_idshapes~2Fa(b)` as the document `a` (measured 2026-10-06). The console itself writes
 * `%28` and `%29` (its serializer restores `@ : $ , &` after `encodeURIComponent` and escapes parentheses). The other
 * characters the parser treats specially (`/ ; ? #`) are already encoded by `encodeURIComponent`. `decodeURIComponent`
 * in `readPathParts` turns it back as it was.
 */
function encodePathPart(part: string): string {
  return encodeURIComponent(part).replace(/\(/g, '%28').replace(/\)/g, '%29')
}

/**
 * The label button of a list item. Pressing it makes the console open that document (the mirror of the onboarding demo,
 * removed on 2026-11-23, used the same class).
 */
const LIST_ITEM = '.item-label-button'

/**
 * The **collection panel** the control sits in. The go-to control looks for list items only inside it (the comment of
 * `openDocumentInList`, 2026-10-06).
 *
 * In the console it is the `f7e-panel`: the go-to control's host is attached inside `.right-container` of that panel's
 * header (checkAndRender.tsx). Without that tag, it falls back to the first ancestor that contains list items (as in
 * the mirror console of the onboarding tour, deleted on 2026-11-23). **In the console this branch is never taken**,
 * because the gate has to find an `f7e-panel` to attach this control. null if nothing is found, and then nothing is
 * pressed.
 */
export function closestListPanel(from: Element | null): Element | null {
  const panel = from?.closest('f7e-panel')

  if (panel) {
    return panel
  }

  for (let element = from; element; element = element.parentElement) {
    if (element.querySelector(LIST_ITEM)) {
      return element
    }
  }

  return null
}

/** The height of one list item (px). Measured 2026-09-23: `f7e-panel-list-item` had an inline `height: 32px`. */
const FALLBACK_ITEM_HEIGHT = 32

/**
 * How long to wait, after submitting through Edit path, for the URL to point to that document. As measured
 * (2026-10-06), it had already changed when the submit returned.
 */
const PATH_ARRIVAL_TIMEOUT_MS = 1_500

/**
 * Opens one document from the list.
 *
 * **Pressing the console's own item comes first.** That makes it an SPA navigation and the screen does not flicker: an
 * `Export…` button once placed in the Panel view hint was removed because "pressing it caused a full reload". But the
 * list uses **virtual scrolling, so items outside the screen are not in the DOM** (measured 2026-09-23: 63 in the DOM
 * with 300 documents loaded). So these are tried in order.
 *
 *  1. If it is already drawn, press it.
 *  2. If not, scroll to its place (index) in the list so that the console draws that row, then look again.
 *  3. If it is still missing (a document the console has not fetched yet, past the 300th), **go through the console's
 *     "Edit path" field** (2026-10-06, pathEditor.ts). This is an SPA navigation too, the same as pressing the list
 *     item (deeper panels, if any, are folded away). 1 and 2 come first because only they show that row of the list on
 *     screen (Edit path does not scroll the list).
 *  4. If that field is missing (a screen other than Panel view, or the console changed) or the URL does not change to
 *     that document, **go by URL.** It is a full reload. Before 3 existed (2026-10-06) this was the only way past the
 *     300th.
 *
 * **Changing the URL and firing popstate (consoleRouter.ts) is not used here.** Panel view reads the path from the URL
 * only once at the start, so only the URL would change to that document while the screen stays on the old one (measured
 * 2026-10-06), and the arrival check of that way (pathname) would read it as a success.
 *
 * **1 and 2 look only inside `list` (the panel of this collection)** (2026-10-06). Panel view has several lists on
 * screen (the collection list of the root, the document list of the parent collection, the document list of the
 * subcollection, …) and the same ID can be in more than one. The lookup used to cover the whole page, so typing `pb`
 * into the go-to control of `fx_group` **pressed `pb` in the parent list** and opened `/fx_parent/pb` (measured).
 * Without `list`, 1 and 2 are skipped; Edit path and the URL go by `collectionPath`, so they reach the right document.
 *
 * The return value tells which way was taken; telemetry counts the shares.
 */
export async function openDocumentInList({
  list,
  scroller,
  index,
  collectionPath,
  documentId,
  href,
}: {
  list: ParentNode | null
  scroller: HTMLElement | null
  index: number
  collectionPath: string
  documentId: string
  href: string
}): Promise<'click' | 'scroll' | 'path' | 'navigate'> {
  if (list && clickListItem(list, documentId)) {
    return 'click'
  }

  if (list && scroller && index >= 0) {
    scroller.scrollTop = index * itemHeight(scroller)

    // Wait until the console draws that row. Virtual scrolling reacts to the scroll event, so one frame is not enough:
    // look again a few times at short intervals.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50))

      if (clickListItem(list, documentId)) {
        return 'scroll'
      }
    }
  }

  const segments = documentSegments(collectionPath, documentId)

  // The arrival is checked on screen (`isAtDocument`). If it is not seen, the full navigation below puts it right, so
  // it never stays silently on the wrong document.
  if (submitConsolePath(segments) && (await waitUntil(() => isAtDocument(segments), PATH_ARRIVAL_TIMEOUT_MS))) {
    return 'path'
  }

  loadConsoleHref(href)

  return 'navigate'
}

/**
 * Whether that document was reached. It was reached **if the screen shows exactly that path, down to that depth**
 * (2026-10-06).
 *
 * At first the URL was checked: through the Edit path field, the console's store writes to the router **after** moving
 * the document, so if the URL had changed, the screen had too. But when, after Back, the URL already points to that
 * document and only the screen stays on another one (a property of the console itself), it says "arrived" even if the
 * field does nothing: the screen is unchanged, yet it is counted as `path` and does not fall back to a full navigation.
 * If the screen cannot be read (there are no console panels), the URL is checked as before, comparing the decoded
 * segments. The console's encoding differs from encodeURIComponent in a few characters (it leaves `:` as is).
 */
function isAtDocument(segments: string[]): boolean {
  const shown = readShownPath()

  if (shown !== null) {
    return shown.length === segments.length && isShowingPath(shown, segments.join('/'))
  }

  let here: URL

  try {
    here = new URL(consoleHref())
  } catch {
    return false
  }

  const parts = readPathParts(here)

  return parts.length === segments.length && parts.every((part, i) => part === segments[i])
}

async function waitUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs

  while (!check()) {
    if (Date.now() >= deadline) {
      return false
    }

    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  return true
}

/**
 * Presses the list item drawn inside `list` whose label is exactly the same. false if there is none. Not the whole
 * page; see the comment of `openDocumentInList`.
 *
 * The console draws the label as **`' ' + ID + ' '`**, with one ASCII space on each side (measured 2026-10-06 by
 * character code: `' 186'`, `'186 '`, a single NBSP, a Korean ID; Korean and English consoles). So it is compared in
 * exactly that shape. `trim()` will not do: it also strips the leading and trailing spaces and NBSP of the ID itself,
 * so `' 186'`, `'186 '` and `'186'` become the same text and **another document is pressed.** If the console changes
 * how it draws the label, no row matches and it goes through Edit path or by URL: slower, but it never opens the wrong
 * document.
 */
export function clickListItem(list: ParentNode, documentId: string): boolean {
  const label = ` ${documentId} `

  for (const button of list.querySelectorAll<HTMLElement>(LIST_ITEM)) {
    if (button.textContent === label) {
      button.click()
      return true
    }
  }

  return false
}

/**
 * The height of one item row. Measured from a drawn item, falling back to the known measured value if that fails. If
 * the height changes, the scroll misses, but then step 2 above fails and step 3 (Edit path) or 4 (going by URL) takes
 * over, so it never silently opens the wrong document.
 */
function itemHeight(scroller: HTMLElement): number {
  const item = scroller.querySelector<HTMLElement>('f7e-panel-list-item')
  const measured = item ? Math.round(item.getBoundingClientRect().height) : 0

  return measured > 0 ? measured : FALLBACK_ITEM_HEIGHT
}
