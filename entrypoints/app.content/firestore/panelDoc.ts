import type { Value } from './store'
import { dataRouteIndex } from './util'
import { exactInteger } from './value'

// Reads the **selected document** in Panel view (the default screen of the Data tab). It is the counterpart of util.ts,
// which scrapes the query builder's table, but both the DOM it reads and the shape of the values belong to another
// screen, so it is a separate file.
//
// **Written after measuring the real console on 2026-09-23** (`firexport-test`, Chrome 153.0.8010.53, Korean, dark).
// Until then this repository scraped nothing in Panel view, and the DOM of this screen had never been measured
// (docs/console-export-survey.md only listed three component names).
//
// ## The measured structure
//
// With one document in the path there are four `f7e-panel` elements, with two there are seven. There is one rule: **one
// document makes two panels**, a header + subcollection list panel and, right after it, a field panel **without a
// header**.
//
//   [collection list] [document list] [document pa header] [fields of pa] [subcollection list] [document pa_g1 header] [fields of pa_g1]
//
// So "the one panel without a header" cannot pick the right one: with two documents there are two such panels. A field
// panel comes **right after the header panel of its own document**.
//
// A document header looks like this (the one with the icon `drive_document` is a document, `collections_bookmark` is a
// collection).
//
//   f7e-panel > f7e-panel-header > div.panel-header
//     div.left-container   → div.icon-container(mat-icon `drive_document`), span.label(document ID)
//     div.right-container  → mat-menu, button.panel-actions-button(⋮)
//
// One field looks like this.
//
//   div.database-node.type-<type>
//     div.database-node-click-target
//       div.database-key-value      → span.database-key, span.database-leaf-value
//       div.database-buttons        → div.database-type (text including the parentheses, as in `(string)`)
//     div.database-children         → f7e-data-tree > div.database-node (nested map or array)
//
// ## Four things confirmed the same day: why the document is complete even from the values on screen
//
//  1. **Collapsed fields stay in the DOM too.** Collapsing `f_map` only removes `state-expanded`; the child nodes stay
//     as they are. The problem of not being able to read collapsed fields does not exist here.
//  2. **All nesting is expanded on the first load** (confirmed down to three levels, `v.a.b.c`).
//  3. **The field panel does not use virtual scrolling**: fields outside the screen are in the DOM too.
//  4. **Long values are not cut** (a string of 300 characters, `9007199254740993`).
//
// **Even so, the default is the intercepted network values** (the cache of `store.ts`). The values on screen are the
// fallback for when there is no cache, and only then do the three types timestamp, reference and geopoint become the
// text drawn by the console.

/** The text the console draws in `div.database-type`, without the parentheses. These are the measured values. */
type FieldKind =
  | 'string'
  | 'int64'
  | 'double'
  | 'boolean'
  | 'null'
  | 'timestamp'
  | 'geopoint'
  | 'reference'
  | 'blob'
  | 'map'
  | 'array'

const PANEL = 'f7e-panel'
const PANEL_HEADER = ':scope > f7e-panel-header'
const HEADER_ICON = ':scope > f7e-panel-header mat-icon'
const HEADER_LABEL = ':scope > f7e-panel-header span.label'
/** Where the copy icon sits. It is the box with the ⋮ button, and we attach **before** it. */
export const HEADER_ACTIONS = ':scope > f7e-panel-header .right-container'
const DOCUMENT_ICON = 'drive_document'

const COLLECTION_ICON = 'collections_bookmark'

const NODE = 'div.database-node'
const NODE_KEY = ':scope > .database-node-click-target > .database-key-value > .database-key'
const NODE_LEAF = ':scope > .database-node-click-target > .database-key-value > .database-leaf-value'
const NODE_TYPE = ':scope > .database-node-click-target > .database-buttons .database-type'
const NODE_CHILDREN = ':scope > .database-children > f7e-data-tree > div.database-node'

export type PanelDocument = {
  /** The document path under the database, like `fx_parent/pa`. The cache key is made from it. */
  path: string
  /** The last segment of the path. It is compared with the label on screen. */
  documentId: string
}

/**
 * **All** the documents the current URL points to. When the path is deep, the ancestor documents are on screen as
 * panels too.
 *
 * `~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1` → `fx_parent/pa`, `fx_parent/pa/fx_group/pa_g1`.
 *
 * The console path is `/project/{p}/firestore/databases/{db}/data/~2F{collection}~2F{document}...`. The separator is
 * not percent-encoding but **literally `~2F`**, so the path is cut at that first and then each segment is decoded (in
 * the other order, a `%2F` inside a name would turn into a path separator). Documents are the even-numbered segments.
 */
export function readPanelDocumentPaths(url: URL): PanelDocument[] {
  const segments = url.pathname.split('/')
  const dataAt = dataRouteIndex(segments)
  const encoded = dataAt >= 0 ? segments[dataAt + 1] : undefined

  if (!encoded) {
    return []
  }

  const parts = encoded
    .split('~2F')
    .filter((part) => part !== '')
    .map((part) => {
      try {
        return decodeURIComponent(part)
      } catch {
        // INFO: If a name contains a half-finished escape, decoding throws. Using the original text is better: backing
        // off here would mean no icon at all on that document.
        return part
      }
    })

  const documents: PanelDocument[] = []

  for (let i = 1; i < parts.length; i += 2) {
    const documentId = parts[i]

    if (documentId === undefined) {
      break
    }

    documents.push({ path: parts.slice(0, i + 1).join('/'), documentId })
  }

  return documents
}

export type DocumentPanel = {
  /** The ⋮ box in the header. The anchor of the copy icon. */
  actions: HTMLElement
  /** The document ID the screen states. It is compared with what the URL states. */
  label: string
  /** The field panel of this document. It is the panel right after, and may be missing (not drawn yet). */
  fieldsPanel: HTMLElement | null
}

/**
 * The **document** panels on screen, in DOM order, which must be the same as the order of the documents the URL states.
 *
 * Documents and collections are told apart by the header icon (`drive_document` / `collections_bookmark`). The field
 * panel is "the very next panel, without a header"; that rule comes from the structure in the header comment of this
 * file.
 */
export function findDocumentPanels(): DocumentPanel[] {
  const panels = Array.from(document.querySelectorAll<HTMLElement>(PANEL))
  const found: DocumentPanel[] = []

  for (const [index, panel] of panels.entries()) {
    const icon = panel.querySelector(HEADER_ICON)?.textContent?.trim()

    if (icon !== DOCUMENT_ICON) {
      continue
    }

    const actions = panel.querySelector<HTMLElement>(HEADER_ACTIONS)

    if (!actions) {
      continue
    }

    const next = panels[index + 1]

    found.push({
      actions,
      label: readHeaderLabel(panel),
      fieldsPanel: next && next.querySelector(PANEL_HEADER) === null ? next : null,
    })
  }

  return found
}

export type CollectionPanel = {
  /** The ⋮ box in the header. The anchor of our control (it stands before the console's document filter button). */
  actions: HTMLElement
  /** The collection id the screen states. */
  label: string
}

/**
 * The **collection** panels on screen. They are told apart by the header icon, by the same rule as document panels
 * (`collections_bookmark` / `drive_document`).
 *
 * The "collection list" panel at the very front (the one whose label is the database name) has no icon, so it drops out
 * by itself: measured 2026-09-23, the header `mat-icon` of that panel was an empty string.
 */
export function findCollectionPanels(): CollectionPanel[] {
  const found: CollectionPanel[] = []

  for (const panel of document.querySelectorAll<HTMLElement>(PANEL)) {
    if (panel.querySelector(HEADER_ICON)?.textContent?.trim() !== COLLECTION_ICON) {
      continue
    }

    const actions = panel.querySelector<HTMLElement>(HEADER_ACTIONS)

    if (!actions) {
      continue
    }

    found.push({ actions, label: readHeaderLabel(panel) })
  }

  return found
}

/**
 * The **database panel** at the very front (the list of root collections), only when its header label is that database
 * ID (`(default)`) and its header icon is not that of a collection or a document. Otherwise null.
 *
 * Measured 2026-11-09 (Chrome, Korean, dark, `firexport-test` `(default)`): the header `mat-icon` of the first
 * `f7e-panel` has empty text and `fonticon="gmp_firestore"`, the label is `' (default) '`, and the header has no ⋮. The
 * rows of that list have the same ⋮ as the document list (`bigcoll에 대한 작업`, "Actions for bigcoll"), and its menu has
 * only "Delete collection" (for changing a collection ID, see rename/collectionMenu.ts).
 */
export function findDatabasePanel(databaseId: string): HTMLElement | null {
  const panel = document.querySelector<HTMLElement>(PANEL)
  const icon = panel?.querySelector(HEADER_ICON)?.textContent?.trim()

  if (!panel || icon === COLLECTION_ICON || icon === DOCUMENT_ICON || readHeaderLabel(panel) !== databaseId) {
    return null
  }

  return panel
}

type ShownPanel = { element: HTMLElement; label: string }

/**
 * The panels of the path the screen is **showing** now: the collection and document panels that have a header, in DOM
 * order, as far as collections and documents alternate. The database panel at the very front (its header icon is empty)
 * and the field panels, which have no header, are left out.
 *
 * **It exists so that the URL does not have to be trusted** (2026-10-06). In Panel view the browser's Back and Forward
 * change only the URL and leave the screen on the last document pressed. This was measured in a tab where the extension
 * had never run; it is a property of the console itself. In the meantime a control that takes its target from the URL
 * points to **a document that is not on screen**. So whether to attach (the gate), where to attach (the anchor) and
 * what to do on a press (the copy) are all decided with this.
 *
 * It **stops** where they do not alternate: up to that point the path was matched in order and can be trusted, and
 * after it the shape is unknown (controls after it are not attached). null if not even one can be read: there is no
 * collection or document panel at all (as in the mirror of the onboarding demo, removed on 2026-11-23), or the very
 * first panel already has an unknown shape.
 */
function readShownPanels(): ShownPanel[] | null {
  const shown: ShownPanel[] = []

  for (const panel of document.querySelectorAll<HTMLElement>(PANEL)) {
    const icon = panel.querySelector(HEADER_ICON)?.textContent?.trim()

    if (icon !== COLLECTION_ICON && icon !== DOCUMENT_ICON) {
      continue
    }

    if (icon !== (shown.length % 2 === 0 ? COLLECTION_ICON : DOCUMENT_ICON)) {
      break
    }

    shown.push({ element: panel, label: readHeaderLabel(panel) })
  }

  return shown.length === 0 ? null : shown
}

/**
 * The path the screen shows (`['fx_parent', 'pa', 'fx_group', 'pa_g1']`). These are the labels of `readShownPanels`;
 * null if it cannot be read.
 */
export function readShownPath(): string[] | null {
  return readShownPanels()?.map((panel) => panel.label) ?? null
}

/**
 * Whether the screen shows `path` (a path under the database, like `fx_parent/pa`) **as exactly that path**, that is,
 * whether the start of the shown path is exactly it. Only the last segment (the document ID) being the same is not
 * enough: it is the same ID in another collection. false if `shown` is null (nothing to compare).
 */
export function isShowingPath(shown: string[] | null, path: string): boolean {
  if (shown === null) {
    return false
  }

  // INFO: Segments are cut at `/`. A Firestore ID cannot contain `/`; with a `%2F` typed into the URL by hand, the
  // number of segments grows and it does not match (nothing is attached).
  const parts = path.split('/')

  return parts.length <= shown.length && parts.every((part, i) => part === shown[i])
}

/**
 * The header panel (`f7e-panel`) that shows `path` **as exactly that path**: for a collection path the panel of that
 * collection, for a document path the header panel of that document. null if there is none. The gate decides **where**
 * to attach a control with the same walk that did the comparison. If the comparison were by path and the place were
 * counted separately as "the nth document panel", then on a screen where the two counts disagree it would attach to a
 * panel other than the one that was matched (review of 2026-10-06).
 */
export function findPanelShowing(path: string): HTMLElement | null {
  const shown = readShownPanels()

  if (
    !shown ||
    !isShowingPath(
      shown.map((panel) => panel.label),
      path,
    )
  ) {
    return null
  }

  return shown[path.split('/').length - 1]?.element ?? null
}

/**
 * The field panel **without a header** right after the header panel of a document. null if there is none (not drawn
 * yet). The same rule as `findDocumentPanels`.
 */
export function fieldsPanelAfter(documentPanel: HTMLElement): HTMLElement | null {
  const panels = Array.from(document.querySelectorAll<HTMLElement>(PANEL))
  const next = panels[panels.indexOf(documentPanel) + 1]

  return next && next.querySelector(PANEL_HEADER) === null ? next : null
}

/**
 * The label of the panel header. As with list items, the console draws the label as `' ' + ID + ' '`, and **only that
 * one pair of spaces is stripped** (2026-10-06). `trim()` would also strip the leading and trailing spaces of the ID
 * itself, so `' 186'`, `'186 '` and `'186'` would become the same text (clickListItem of panelList.ts was fixed for the
 * same reason).
 */
function readHeaderLabel(panel: HTMLElement): string {
  const text = panel.querySelector(HEADER_LABEL)?.textContent ?? ''

  return text.length >= 2 && text.startsWith(' ') && text.endsWith(' ') ? text.slice(1, -1) : text
}

/**
 * Reads the DOM of the field panel and makes one document. null if there is no panel, `{}` if there are no fields.
 *
 * **This is the fallback for when the cache is empty** (PanelDocCopy.tsx). The values are the text **drawn** by the
 * console, and types are not guessed. In the query builder table `detect()` has to work out the type from the cell text
 * alone (which is why there is a trap where a value like `'0123'` becomes a number), but here the console writes the
 * type as text in `div.database-type`. That is trusted as is.
 */
export function scrapPanelDocument(fieldsPanel: HTMLElement | null): { [key: string]: Value } | null {
  if (!fieldsPanel) {
    return null
  }

  const document_: { [key: string]: Value } = {}

  for (const node of rootFieldNodes(fieldsPanel)) {
    const key = readKey(node)

    if (key === null) {
      continue
    }

    document_[key] = readValue(node)
  }

  return document_
}

/**
 * The top-level field nodes of the field panel (in DOM order; the console draws them by name). Document editing
 * (edit/console.ts) finds its nodes with this too.
 */
export function rootFieldNodes(fieldsPanel: HTMLElement): HTMLElement[] {
  return Array.from(fieldsPanel.querySelectorAll<HTMLElement>(NODE)).filter(
    (node) => node.parentElement?.closest('.database-children') == null,
  )
}

/** The direct child nodes of a map or array node. The keys of array elements are `0`, `1`, …. */
export function childFieldNodes(node: HTMLElement): HTMLElement[] {
  return Array.from(node.querySelectorAll<HTMLElement>(NODE_CHILDREN))
}

/** The key text a node draws. null if there is none. */
export function fieldNodeKey(node: HTMLElement): string | null {
  return readKey(node)
}

/** The type text a node draws, without the parentheses (`(string)` → `string`). '' if the shape is unknown. */
export function fieldNodeType(node: HTMLElement): string {
  const text = node.querySelector(NODE_TYPE)?.textContent?.trim() ?? ''

  return text.startsWith('(') && text.endsWith(')') ? text.slice(1, -1) : ''
}

function readKey(node: HTMLElement): string | null {
  const key = node.querySelector(NODE_KEY)?.textContent

  return key == null || key === '' ? null : key
}

function readValue(node: HTMLElement): Value {
  const kind = readKind(node)
  const children = childFieldNodes(node)

  if (kind === 'array') {
    return children.map((child) => readValue(child))
  }

  if (kind === 'map') {
    const map: { [key: string]: Value } = {}

    for (const child of children) {
      const key = readKey(child)

      if (key !== null) {
        map[key] = readValue(child)
      }
    }

    return map
  }

  const leaf = node.querySelector(NODE_LEAF)?.textContent ?? ''

  switch (kind) {
    case 'string': {
      // INFO: The console draws a string wrapped in quotes and **does not escape the quotes inside** (the same as
      // measured in the table). So only the outer pair is stripped.
      return leaf.startsWith('"') && leaf.endsWith('"') && leaf.length >= 2 ? leaf.slice(1, -1) : leaf
    }

    case 'int64':
    case 'double': {
      const value = Number(leaf)

      if (Number.isNaN(value)) {
        return leaf
      }

      // INFO: An int64 over 2^53 is kept as the original text (2026-10-09, `exactInteger` of value.ts). `parse()` of
      // the table path and `valueObjToValue()` of the network path use the same check: all three giving the same value
      // is the contract. For a double, the console gives the type, so no check is made.
      return kind === 'int64' ? exactInteger(leaf, value) : value
    }

    case 'boolean': {
      return leaf === 'true'
    }

    case 'null': {
      return null
    }

    // INFO: The four below are the text drawn by the console, as is. timestamp is text converted to the browser's
    // language and time zone, reference is what the console shortened at the front (`.../fx_basic/b2`), geopoint is
    // `[0° N, 0° E]`, and blob is base64. The first three are the values that differ from when there is a cache.
    default: {
      return leaf
    }
  }
}

function readKind(node: HTMLElement): FieldKind | null {
  const kind = fieldNodeType(node)

  // INFO: The text is read, not the class (`type-map`). Both belong to the console, but if just the `type-` prefix of
  // the class changed, everything would silently become unknown, while with the text the name of the type remains even
  // when a type we do not know arrives. For an unknown type the leaf text is used as is (returning null goes to
  // default).
  return isFieldKind(kind) ? kind : null
}

function isFieldKind(kind: string): kind is FieldKind {
  return (
    kind === 'string' ||
    kind === 'int64' ||
    kind === 'double' ||
    kind === 'boolean' ||
    kind === 'null' ||
    kind === 'timestamp' ||
    kind === 'geopoint' ||
    kind === 'reference' ||
    kind === 'blob' ||
    kind === 'map' ||
    kind === 'array'
  )
}
