import { consoleHref, loadConsoleHref } from '../../consoleLocation'
import { findPanelShowing, isShowingPath, readShownPath } from '../panelDoc'
import { buildDocumentUrl, buildPathUrl, clickListItem, openDocumentInList } from '../panelList'
import { submitConsolePath } from '../pathEditor'
import { renamedRoot } from './plan'
import type { CollectionRenameRequest, DocRenameRequest } from './dialogStore'

// After an ID change, **opens the document with the new ID** (2026-10-23), by the same route as the go-to-document-ID
// box (`openDocumentInList` of panelList.ts: press it in the list → scroll → the console's path editor → URL). If that
// collection panel is not on screen (the user went elsewhere in the meantime), it does nothing: it does not move the
// user away from the screen they went to.

/**
 * The scrolling box of that collection's list panel (header comment of panelList.ts, measured
 * `.cdk-virtual-scrollable`).
 */
const LIST_SCROLLER = '.cdk-virtual-scrollable'

export async function showRenamedDocument(request: DocRenameRequest, newId: string): Promise<void> {
  const panel = findPanelShowing(request.collectionPath)

  if (panel === null) {
    return
  }

  await openDocumentInList({
    list: panel,
    scroller: panel.querySelector<HTMLElement>(LIST_SCROLLER),
    // INFO: the new ID is not yet in the list the console has loaded. Its position is unknown, so go to the path editor
    // without scrolling (if it is already drawn, press it).
    index: -1,
    collectionPath: request.collectionPath,
    documentId: newId,
    href: buildDocumentUrl(new URL(consoleHref()), request.collectionPath, newId),
  })
}

/**
 * How long to wait, after reopening the parent document, for the console to fetch its subcollection list again and draw
 * the new ID.
 */
const LIST_REFRESH_TIMEOUT_MS = 3_000
/**
 * How long to wait for the screen to show the new collection after submitting the path edit field (same value as
 * `PATH_ARRIVAL_TIMEOUT_MS` in panelList.ts).
 */
const PATH_ARRIVAL_TIMEOUT_MS = 1_500

/**
 * After a collection ID change, **opens the collection with the new ID** (2026-11-09): without a refresh for a
 * subcollection, with a refresh for a root collection. The console's collection list (`listCollectionIds`) is not live,
 * so simply navigating leaves the old ID in the list and the new ID missing (measured). At first that day it always
 * refreshed, which was withdrawn because the screen flickered after the change. When the root list was then seen to
 * keep the old ID, the choice was made again (refresh for the root only).
 *
 * - **Subcollection**: the console fetches a document's subcollection list when the document is **newly opened**.
 *   Pressing an already open document does not fetch it again (measured). So we press the header label of that
 *   collection panel to clear the document selection and, **within the same task**, press the parent document's row.
 *   One list request goes out, and the screen without a selection was not drawn for even one frame (measured; putting a
 *   single `setTimeout` in between was enough for it to be drawn). When the new ID appears in the refetched list, its
 *   row is pressed. The list becomes accurate and the screen makes an ordinary console navigation.
 * - **Root collection**: **refresh** to the URL of the new ID. The list of the database panel is a per-panel store that
 *   is fetched once when the panel appears (when the data view first appears). Even the console's own "Start
 *   collection" and "Delete collection" do not refetch; they only add to and remove from that store (seen in the
 *   bundle). Focus, scrolling, Home, pressing another collection and "Start collection" did not refetch it, and the
 *   routes that do (toggling query builder ↔ Panel view, rules tab → data tab) replace the whole screen (measured).
 *   There is also no way to reach that store from outside the page (`__ngContext__` is a number and there is no
 *   `ng.getComponent`). So only the root case refreshes.
 * - For a subcollection whose parent document row is not drawn (virtual scrolling), it goes through the path edit field
 *   (the subcollection list then keeps the old entry). If that field fails too, it goes to the URL (a refresh, the last
 *   resort). If the parent (the document panel) is not on screen (the user went elsewhere in the meantime), it does not
 *   navigate.
 *
 * The return value says which route was taken (`list` | `path` | `navigate` | `none`), for the tests.
 */
export async function showRenamedCollection(
  request: CollectionRenameRequest,
  newId: string,
): Promise<'list' | 'path' | 'navigate' | 'none'> {
  const parts = request.path.split('/')
  const parent = parts.slice(0, -1).join('/')
  const segments = renamedRoot(request.path, newId).split('/')

  if (parent === '') {
    loadConsoleHref(buildPathUrl(new URL(consoleHref()), segments))

    return 'navigate'
  }

  if (findPanelShowing(parent) === null) {
    return 'none'
  }

  if (await reopenParentAndClick(parent, newId)) {
    return 'list'
  }

  if (
    submitConsolePath(segments) &&
    (await waitUntil(() => isShowingPath(readShownPath(), segments.join('/')), PATH_ARRIVAL_TIMEOUT_MS))
  ) {
    return 'path'
  }

  loadConsoleHref(buildPathUrl(new URL(consoleHref()), segments))

  return 'navigate'
}

/**
 * The header label of a collection panel. Pressing it makes the console show only that collection (the document
 * selection is cleared). Same element as `HEADER_LABEL` in panelDoc.ts.
 */
const HEADER_LABEL = ':scope > f7e-panel-header span.label'
const LIST_LABEL = '.item-label-button'

/**
 * Reopens the parent document (`fx_parent/pa`) so that the console fetches its subcollection list again, and presses
 * the row of `newId` when it appears in that list. Returns false if it cannot. If the parent document's row is not
 * drawn (virtual scrolling), it presses nothing and returns false (pressing only the header label would leave the
 * screen collapsed to the collection).
 */
async function reopenParentAndClick(parent: string, newId: string): Promise<boolean> {
  const slash = parent.lastIndexOf('/')
  const collectionPanel = findPanelShowing(parent.slice(0, slash))
  const documentLabel = ` ${parent.slice(slash + 1)} `
  const header = collectionPanel?.querySelector<HTMLElement>(HEADER_LABEL)
  const documentRow = collectionPanel
    ? Array.from(collectionPanel.querySelectorAll<HTMLElement>(LIST_LABEL)).find(
        (button) => button.textContent === documentLabel,
      )
    : undefined

  if (!header || !documentRow) {
    return false
  }

  // INFO: no await between the two. They must be in the same task so that the screen without a selection is never drawn
  // (see the comment above).
  header.click()
  documentRow.click()

  // INFO: the console rebuilds the parent document's panel, so look it up again every time.
  return waitUntil(() => {
    const panel = findPanelShowing(parent)

    return panel !== null && clickListItem(panel, newId)
  }, LIST_REFRESH_TIMEOUT_MS)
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
