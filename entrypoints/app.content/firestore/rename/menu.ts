import type { ContentScriptContext } from '#imports'

import { isFeatureOn } from '../../../../utils/featureSwitchStore'
import { hasGoogleApiPermission } from '../../../../utils/googleApi'
import { getMessages } from '../../../../utils/i18n/current'
import { consoleHref } from '../../consoleLocation'
import { prependConsoleMenuItem, waitForConsoleMenu } from '../../ui/consoleMenu'
import { allowInProject } from '../../plan/projectPlan'
import { isUserGesture } from '../../ui/userGesture'
import { isPipelineEditorOnScreen, readDataTabGate } from '../checkAndRender'
import { findPanelShowing, readPanelDocumentPaths } from '../panelDoc'
import { readPanelCollectionPaths } from '../panelList'
import { readDatabasePrefix } from '../util'
import { openDocRenameDialog, setDocRenameContext } from './dialogHost'
import type { DocRenameRequest } from './dialogStore'

// The entry point for changing a document ID (2026-10-23). It adds one item to **the console's own ⋮** (row menu),
// which appears on the left when the mouse is over a row of the document list in Panel view.
//
// **Measured 2026-10-23** (Chrome 155.0.8059.86, Korean, dark, `fx_basic` in `(default)` of `firexport-test`, in a
// background tab of its own in the shared development browser):
//   f7e-panel-list-item > div.panel-list-item > div.left-container
//     div.item-actions-button-container > button.mat-mdc-menu-trigger.item-actions-button[aria-haspopup=menu](mat-icon `more_vert`)
//     div.item-display-container > button.item-label-button(` ${ID} `, the `clickListItem` of panelList.ts)
// Pressing ⋮ gives the trigger `aria-expanded="true"` and `aria-controls="mat-menu-panel-N"`, and
// `div.mat-mdc-menu-panel > div.mat-mdc-menu-content` with that id appears inside the cdk overlay
// (`.cdk-overlay-popover`, together with a transparent backdrop). A document row has two items, both
// `button.mat-mdc-menu-item` ("Delete document" and "Delete document fields"; the text is translated). A `<button>`
// with the console's classes, inserted at the very front, was drawn with the same size, font and color as the console's
// items (32px, 14px Google Sans).
//
// - **The row menu item is only added to rows of the document list**: only when the `f7e-panel` that holds the ⋮ is the
//   panel showing exactly the collection path of the URL (`findPanelShowing`, when the screen and the URL agree. The
//   collection list at the root and the subcollection list of a document panel are left out). It is not added outside
//   Panel view (query builder, query editor). For the ⋮ in the header of a document panel, see below.
// - **Only in builds whose manifest has `identity`** (`hasGoogleApiPermission`, the same switch as the import icon,
//   scripts/google-api-release.mjs). The connection state does not matter: the item is always there, and without a
//   connection the dialog offers to connect.
// - The item is **in the console's light DOM** (to pick up the console's menu styles as they are. The inserting part is
//   ui/consoleMenu.ts, extracted on 2026-10-26 to share it with Authentication's "Edit user"). The page is able to
//   press it, so the dialog only opens on user input (`isUserGesture`), and at the moment of the press it checks again
//   that the row is still the same document: the list uses virtual scrolling, so a row can be recycled for another
//   document. Opening the dialog is not a write (for the write, the dialog's button checks for user input again).
// - The console closes the menu: a click on the item bubbles up to the menu panel and the console's mat-menu closes
//   (same as the console's own items).
// - **Tier 1 does not capture these selectors.** If Google changes them, the item silently stops appearing (it never
//   picks the wrong document: when the comparison fails, the item is not added).
//
// **Since 2026-11-07 it is also added to the ⋮ in the header of a document panel.** That is the header of the document
// panel that appears on the right when a document is selected (`button.panel-actions-button` in
// `f7e-panel-header .right-container`, see the header comment of panelDoc.ts). It is added for that document only when
// the panel shows exactly one document path of the URL (`findPanelShowing`, the same comparison as the row menu). On a
// deep path the headers of the ancestor documents get it too, each for its own document. Same dialog, same item.

/** The ⋮ of a row in the document list. */
const LIST_TRIGGER = 'button.item-actions-button'
/**
 * The ⋮ in a panel header. Only the one of a document panel is used (collection and database panel headers have the
 * same button).
 */
const HEADER_TRIGGER = 'f7e-panel-header button.panel-actions-button'
const TRIGGER = `${LIST_TRIGGER}, ${HEADER_TRIGGER}`
const LIST_ITEM = 'f7e-panel-list-item'
const ITEM_LABEL = '.item-label-button'
/** The name of the item we insert (`data-firexport-item`). */
const ITEM_NAME = 'doc-rename'

/** Called once by the content script (index.ts). Does nothing when this build has no `identity`. */
export function startDocRenameMenu(ctx: ContentScriptContext): void {
  if (!hasGoogleApiPermission()) {
    return
  }

  setDocRenameContext(ctx)

  // INFO: capture: we see the event first even if the console's trigger stops it in its own listener. We do not block
  // it, we only look.
  ctx.addEventListener(
    document,
    'click',
    (event) => {
      addMenuItemAfter(event).catch((e) => console.log(e))
    },
    { capture: true },
  )
}

/**
 * The document to change that this ⋮ points at, only in Panel view. For the ⋮ of a row it is that row's document
 * (`listTargetOf`), for the ⋮ in a document panel header it is that panel's document (`headerTargetOf`). Otherwise
 * null.
 *
 * @internal Exported for tests only.
 */
export function docRenameTargetOf(trigger: Element, url: URL): DocRenameRequest | null {
  const { isDataTab, isQueryView, isEditorView } = readDataTabGate(url)

  if (!isDataTab || isQueryView || isEditorView || isPipelineEditorOnScreen()) {
    return null
  }

  return trigger.matches(HEADER_TRIGGER) ? headerTargetOf(trigger, url) : listTargetOf(trigger, url)
}

/**
 * The ⋮ in a document panel header: that document, only when the panel shows one of the URL's document paths **exactly
 * as that path**. Headers of collection and database panels drop out because they are not the panel of any document
 * path. The ID is the URL segment; the comparison (`findPanelShowing`) has already checked that it equals the label on
 * screen.
 */
function headerTargetOf(trigger: Element, url: URL): DocRenameRequest | null {
  const panel = trigger.closest('f7e-panel')
  const document_ =
    panel === null ? undefined : readPanelDocumentPaths(url).find((current) => findPanelShowing(current.path) === panel)
  const databasePrefix = readDatabasePrefix(url)

  if (document_ === undefined || databasePrefix === null) {
    return null
  }

  return {
    path: document_.path,
    collectionPath: document_.path.slice(0, document_.path.length - document_.documentId.length - 1),
    documentId: document_.documentId,
    databasePrefix,
  }
}

/**
 * The ⋮ of a row in the document list: that row's document, only when the panel holding the ⋮ shows exactly the
 * collection path of the URL and the row's label has the console's shape (` ${ID} `).
 */
function listTargetOf(trigger: Element, url: URL): DocRenameRequest | null {
  const panel = trigger.closest('f7e-panel')
  const collection =
    panel === null
      ? undefined
      : readPanelCollectionPaths(url).find((current) => findPanelShowing(current.path) === panel)
  const label = trigger.closest(LIST_ITEM)?.querySelector(ITEM_LABEL)?.textContent
  const databasePrefix = readDatabasePrefix(url)

  // INFO: The label is exactly `' ' + ID + ' '`. If it does not have that shape the ID is unknown, and nothing is
  // stripped.
  if (
    collection === undefined ||
    databasePrefix === null ||
    typeof label !== 'string' ||
    label.length < 3 ||
    !label.startsWith(' ') ||
    !label.endsWith(' ')
  ) {
    return null
  }

  const documentId = label.slice(1, -1)

  return { path: `${collection.path}/${documentId}`, collectionPath: collection.path, documentId, databasePrefix }
}

async function addMenuItemAfter(event: Event): Promise<void> {
  const target = event.target
  const trigger = target instanceof Element ? target.closest(TRIGGER) : null

  if (trigger === null || !isFeatureOn('firestore/document/doc-rename')) {
    return
  }

  const request = docRenameTargetOf(trigger, new URL(consoleHref()))

  if (request === null) {
    return
  }

  const content = await waitForConsoleMenu(trigger)

  if (content === null) {
    return
  }

  prependConsoleMenuItem(content, ITEM_NAME, getMessages().docRename.menuItem, (click) => {
    if (!isUserGesture(click)) {
      return
    }

    // Check again at the moment of the press: open only if the row still points at the same document.
    const now = docRenameTargetOf(trigger, new URL(consoleHref()))

    if (now === null || now.path !== request.path || now.databasePrefix !== request.databasePrefix) {
      return
    }

    // INFO: active project (2026-12-13, plan/projectPlan.ts). When a free user presses this in another project, the
    // pricing dialog opens instead of this dialog.
    if (!allowInProject('doc_rename')) {
      return
    }

    openDocRenameDialog(request, trigger instanceof HTMLElement ? trigger : null).catch((e) => console.log(e))
  })
}
