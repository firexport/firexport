import type { ContentScriptContext } from '#imports'

import { isFeatureOn } from '../../../../utils/featureSwitchStore'
import { hasGoogleApiPermission } from '../../../../utils/googleApi'
import { getMessages } from '../../../../utils/i18n/current'
import { consoleHref } from '../../consoleLocation'
import { prependConsoleMenuItem, waitForConsoleMenu } from '../../ui/consoleMenu'
import { allowInProject } from '../../plan/projectPlan'
import { isUserGesture } from '../../ui/userGesture'
import { isPipelineEditorOnScreen, readDataTabGate } from '../checkAndRender'
import { findDatabasePanel, findPanelShowing, readPanelDocumentPaths } from '../panelDoc'
import { readPanelCollectionPaths } from '../panelList'
import { databaseIdOfConsoleUrl, readDatabasePrefix } from '../util'
import { openDocRenameDialog, setDocRenameContext } from './dialogHost'
import type { CollectionRenameRequest } from './dialogStore'

// The entry point for changing a collection ID (2026-11-09). In the same way as changing a document ID (menu.ts), it
// inserts one item at the very front of **the console's own ⋮ menu**. It uses the same dialog shell, host and store
// (dialogStore.ts, with `kind: 'collection'` in the request).
//
// **Measured 2026-11-09** (Chrome, Korean, dark, `/fx_parent/pa` in `(default)` of `firexport-test`; in a background
// tab of its own in a `pnpm dev` started by an agent, the menus opened with DOM `click()` and closed by the backdrop;
// the item was not clicked). Three ⋮ point at a collection, and in all three the menu is the single item
// `Delete collection` (its shape is that of a document row's menu:
// `div.mat-mdc-menu-panel > div.mat-mdc-menu-content > button.mat-mdc-menu-item`, 32px, width 112px):
//   1. The row ⋮ in the **database panel** (the first `f7e-panel`: header label `' (default) '`, no header icon text):
//      a root collection (labeled as the actions for `bigcoll`). The header of that panel has no ⋮.
//   2. The row ⋮ in a **document panel** (header icon `drive_document`): a subcollection of that document (labeled as
//      the actions for `fx_group`).
//   3. The header ⋮ of a **collection panel** (header icon `collections_bookmark`, labeled as the collection's
//      actions): that collection.
//
// - The target is decided only when the screen and the URL agree: for document and collection panels,
//   `findPanelShowing` (the panel that shows exactly that path of the URL); for the database panel, when the header
//   label is the database ID of the URL (`findDatabasePanel`). The ID of a row is the label with exactly one space
//   stripped from each end (if it does not have that shape, nothing is inserted). Outside Panel view (query builder,
//   query editor) nothing is inserted.
// - The rest is the same as changing a document ID: only in builds that have `identity`; whether an account is
//   connected does not matter (the dialog asks for it); it is an item in the console's light DOM, so it opens only on
//   real user input and checks again at the moment of the click; the console closes the menu; and Tier 1 does not
//   record these selectors (if they change, the item silently does not appear, but it never picks the wrong
//   collection).

const LIST_TRIGGER = 'button.item-actions-button'
const HEADER_TRIGGER = 'f7e-panel-header button.panel-actions-button'
const TRIGGER = `${LIST_TRIGGER}, ${HEADER_TRIGGER}`
const LIST_ITEM = 'f7e-panel-list-item'
const ITEM_LABEL = '.item-label-button'
/** The name of the item we insert (`data-firexport-item`). */
const ITEM_NAME = 'collection-rename'

/** Called once by the content script (index.ts). Does nothing when this build has no `identity`. */
export function startCollectionRenameMenu(ctx: ContentScriptContext): void {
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
 * The collection to change that this ⋮ points at, only in Panel view. For a header ⋮ it is the collection of that
 * collection panel; for a row ⋮ it is the collection of that row (a root collection in the database panel, a
 * subcollection of that document in a document panel). Otherwise null.
 *
 * @internal Exported for tests only.
 */
export function collectionRenameTargetOf(trigger: Element, url: URL): CollectionRenameRequest | null {
  const { isDataTab, isQueryView, isEditorView } = readDataTabGate(url)
  const databasePrefix = readDatabasePrefix(url)

  if (!isDataTab || isQueryView || isEditorView || isPipelineEditorOnScreen() || databasePrefix === null) {
    return null
  }

  const panel = trigger.closest('f7e-panel')

  if (panel === null) {
    return null
  }

  if (trigger.matches(HEADER_TRIGGER)) {
    const collection = readPanelCollectionPaths(url).find((current) => findPanelShowing(current.path) === panel)

    return collection === undefined
      ? null
      : { kind: 'collection', path: collection.path, collectionId: collection.collectionId, databasePrefix }
  }

  const label = trigger.closest(LIST_ITEM)?.querySelector(ITEM_LABEL)?.textContent

  // INFO: The label is exactly `' ' + ID + ' '`. If it does not have that shape the ID is unknown, and nothing is
  // stripped.
  if (typeof label !== 'string' || label.length < 3 || !label.startsWith(' ') || !label.endsWith(' ')) {
    return null
  }

  const collectionId = label.slice(1, -1)
  const databaseId = databaseIdOfConsoleUrl(url)

  if (databaseId !== null && findDatabasePanel(databaseId) === panel) {
    return { kind: 'collection', path: collectionId, collectionId, databasePrefix }
  }

  const parent = readPanelDocumentPaths(url).find((current) => findPanelShowing(current.path) === panel)

  return parent === undefined
    ? null
    : { kind: 'collection', path: `${parent.path}/${collectionId}`, collectionId, databasePrefix }
}

async function addMenuItemAfter(event: Event): Promise<void> {
  const target = event.target
  const trigger = target instanceof Element ? target.closest(TRIGGER) : null

  if (trigger === null || !isFeatureOn('firestore/collection/collection-rename')) {
    return
  }

  const request = collectionRenameTargetOf(trigger, new URL(consoleHref()))

  if (request === null) {
    return
  }

  const content = await waitForConsoleMenu(trigger)

  if (content === null) {
    return
  }

  prependConsoleMenuItem(content, ITEM_NAME, getMessages().collectionRename.menuItem, (click) => {
    if (!isUserGesture(click)) {
      return
    }

    // Checks again at the moment of the click: it opens only if that row still points at the same collection.
    const now = collectionRenameTargetOf(trigger, new URL(consoleHref()))

    if (now === null || now.path !== request.path || now.databasePrefix !== request.databasePrefix) {
      return
    }

    // INFO: active project (2026-12-13, plan/projectPlan.ts). When a free user presses this in another project, the
    // pricing dialog opens instead of this dialog.
    if (!allowInProject('collection_rename')) {
      return
    }

    openDocRenameDialog(request, trigger instanceof HTMLElement ? trigger : null).catch((e) => console.log(e))
  })
}
