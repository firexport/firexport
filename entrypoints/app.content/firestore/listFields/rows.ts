import { documentById, subscribeToDocuments } from '../store'
import type { CachedDocument } from '../store'
import { MISSING_VALUE, compareCodeUnits, formatListValue } from './format'

// Draws the values of the chosen fields in each row of the Panel view document list, **in exactly the place and form
// the console uses when a filter is set** (since 2026-12-10).
//
// The console's row (read from the bundle of 2026-12-10, `f7e-panel-list-item`):
//
//   f7e-panel-list-item[.is-selected][.has-filter-value]        ← host classes. With a filter or sort, every row has has-filter-value
//     div.panel-list-item                                        ← the whole row is the click target (the click listener is here)
//       div.left-container > div.item-display-container         ← vertical flex, min-width 0
//         div.filter-value                                       ← the filter value. 12px/16px, weight 500, ink-1, ellipsis
//         button.item-label-button                               ← the document ID (' ' + ID + ' '). 10px/12px when there is a filter value
//
// Our line stands **in the place of the console's filter value** (right before the label) in the same form. The row
// height is fixed at 32px (virtual scrolling), so the label has to shrink as in the console for both to fit (16 + 12).
// The **text of the label is left alone**: the way a document is opened from the list (`clickListItem` of panelList.ts)
// finds the row by that text.
//
// **In rows where the console draws its own value because of a filter or sort, the chosen fields follow that value**
// (2026-12-15: added to the console's value, not in place of it). Three lines (the console's value, ours and the label)
// do not fit in 32px, so the console's line is hidden and its text is written at the very front of our line. With no
// chosen fields (null to draw) we have no line, so the console's line shows as it is. If the sorted or filtered field
// is also a chosen one, the same value appears twice: which field the sort uses is known only inside the console, and
// removing a value because the text is the same would drop the value of another field that happens to be equal. Even
// with a filter or sort, Listen sends the values with all the fields (the header comment of PanelListFields.tsx).
//
// Virtual scrolling **reuses** the rows: the ID of another document comes into the same element. So what was drawn is
// not remembered; every time the panel changes (MutationObserver) and every time the cache changes (the subscription of
// store.ts), all visible rows are matched again. This happens once per frame, and rows that are the same are not
// touched.

const LIST_ITEM = 'f7e-panel-list-item'
const DISPLAY = '.item-display-container'
const LABEL = '.item-label-button'
/**
 * The console's own value, drawn with a filter or sort. In rows that have our line it is hidden, and its text is
 * written at the very front of our line.
 */
const CONSOLE_VALUE = '.filter-value'

/**
 * The class of our line, different from the console's `.filter-value` on purpose (the console's styles are scoped by
 * Angular attributes and do not apply to our elements, and if mixed, the two could not be told apart).
 */
export const LINE_CLASS = 'firexport-list-values'
/** The mark put on the host of a row that has our line. The style that shrinks the label looks at it. */
export const ROW_ATTRIBUTE = 'data-firexport-list-values'
const STYLE_ID = 'firexport-list-values-style'

// INFO: The console DOM is outside the shadow root, so our style.scss (which goes only into the shadow root) does not
// reach it; this is put into `<head>` once (the same way as `hideConsoleForms` of edit/console.ts). The numbers are
// exactly those of the console's `.has-filter-value` rule. The specificity of the label rule (0,2,1) never has to
// compete with the console's label rule (which sets no font size). The rule that hides the console's value (0,2,1) is
// stronger than the console's attribute-scoped rule (`.filter-value[_ngcontent-…]`, 0,2,0).
const STYLE = `
.${LINE_CLASS} {
  display: block;
  height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--theme-color-ink-1, #202124);
}
.${LINE_CLASS} > .sep,
.${LINE_CLASS} > .missing {
  color: var(--theme-color-ink-2, #5f6368);
  font-weight: 400;
}
${LIST_ITEM}[${ROW_ATTRIBUTE}] ${LABEL} {
  font-size: 10px;
  line-height: 12px;
}
${LIST_ITEM}[${ROW_ATTRIBUTE}] ${CONSOLE_VALUE} {
  display: none;
}
`

/** Between values. */
const SEPARATOR = ' · '

/**
 * What to draw in one panel. null if there is nothing to draw (real-time off, no chosen fields), which removes our
 * lines from that panel.
 */
export type ListValuesTarget = {
  /**
   * The cache key of the collection this panel shows (`projects/p/databases/d/documents/users`). The document key of a
   * row is that followed by `/ID`.
   */
  collectionKey: string
  /** The chosen fields, in the order chosen. */
  fields: readonly string[]
  /** The language for drawing a timestamp (the console's `<html lang>`). */
  locale: string
}

/**
 * The text last drawn in each row. If it is the same, the row is not touched (our own changes wake the observer too).
 */
const drawnLines = new WeakMap<Element, string>()

/** Matches all visible rows now. */
export function drawListValues(panel: Element, target: ListValuesTarget | null): void {
  if (target === null) {
    clearListValues(panel)
    return
  }

  for (const row of panel.querySelectorAll(LIST_ITEM)) {
    drawRow(row, target)
  }
}

/** Removes all our lines from that panel. */
export function clearListValues(panel: Element): void {
  for (const line of panel.querySelectorAll(`.${LINE_CLASS}`)) {
    line.remove()
  }

  for (const row of panel.querySelectorAll(`[${ROW_ATTRIBUTE}]`)) {
    row.removeAttribute(ROW_ATTRIBUTE)
  }
}

function drawRow(row: Element, target: ListValuesTarget): void {
  const display = row.querySelector(DISPLAY)
  const label = display?.querySelector(LABEL)
  const existing = display?.querySelector(`.${LINE_CLASS}`) ?? null

  if (!display || !label) {
    existing?.remove()
    row.removeAttribute(ROW_ATTRIBUTE)
    return
  }

  const cached = documentById[`${target.collectionKey}/${readItemId(label.textContent ?? '')}`]
  const consoleText = display.querySelector(CONSOLE_VALUE)?.textContent?.trim() ?? ''
  const parts = [
    ...(consoleText === '' ? [] : [{ text: consoleText, missing: false, field: null }]),
    ...partsOf(cached, target),
  ]
  const signature = JSON.stringify(parts)
  const line = existing ?? document.createElement('div')

  if (!existing) {
    line.className = LINE_CLASS
  }

  // INFO: The place of the console's filter value, right before the label. This is checked every time, not only at the
  // first insert (so it comes back to its place even if the console moves the children when a row is reused).
  if (line.nextElementSibling !== label) {
    label.before(line)
  }

  if (drawnLines.get(line) !== signature) {
    fillLine(line, parts)
    drawnLines.set(line, signature)
  }

  if (!row.hasAttribute(ROW_ATTRIBUTE)) {
    row.setAttribute(ROW_ATTRIBUTE, '')
  }
}

/**
 * One value in a row. If `field` is null, it is the filter or sort value drawn by the console, and we do not know which
 * field it is.
 */
type Part = { text: string; missing: boolean; field: string | null }

/**
 * The values of the chosen fields of that document. None if the document is not in the cache yet, and the line is left
 * empty (the list is first drawn with IDs alone, and Listen brings the values after that).
 */
function partsOf(cached: CachedDocument | undefined, target: ListValuesTarget): Part[] {
  if (!cached) {
    return []
  }

  return target.fields.map((field) => {
    // INFO: Only own keys are checked. If a field with a name like `constructor` is chosen, a document without it would
    // otherwise read the one from Object.prototype.
    const value = Object.hasOwn(cached.fields, field) ? cached.fields[field] : undefined

    return value === undefined
      ? { text: MISSING_VALUE, missing: true, field }
      : { text: formatListValue(value, target.locale), missing: false, field }
  })
}

function fillLine(line: Element, parts: Part[]): void {
  const children: Node[] = []

  for (const [index, part] of parts.entries()) {
    if (index > 0) {
      const separator = document.createElement('span')
      separator.className = 'sep'
      separator.textContent = SEPARATOR
      children.push(separator)
    }

    const value = document.createElement('span')

    if (part.missing) {
      value.className = 'missing'
    }

    value.textContent = part.text
    children.push(value)
  }

  line.replaceChildren(...children)

  // INFO: Which value belongs to which field, and the whole of a value that was cut, are in the tooltip. The row has
  // only the values, as in the console.
  if (parts.length > 0) {
    line.setAttribute(
      'title',
      parts.map((part) => (part.field === null ? part.text : `${part.field}: ${part.text}`)).join('\n'),
    )
  } else {
    line.removeAttribute('title')
  }
}

/**
 * The document ID from the label text. The console draws it as `' ' + ID + ' '` (`clickListItem` of panelList.ts looks
 * for the same text). Only one space at each end is stripped.
 */
export function readItemId(text: string): string {
  return text.length >= 2 && text.startsWith(' ') && text.endsWith(' ') ? text.slice(1, -1) : text
}

/**
 * The names of the top-level fields in the cached documents of that collection, which are the choices in the box the
 * icon opens. Only documents directly under it count (documents of a subcollection belong to another collection). They
 * are in character order (by code unit).
 */
export function loadedFieldNames(collectionKey: string): string[] {
  const prefix = `${collectionKey}/`
  const names = new Set<string>()

  for (const [name, cached] of Object.entries(documentById)) {
    if (!name.startsWith(prefix) || name.includes('/', prefix.length)) {
      continue
    }

    for (const field of Object.keys(cached.fields)) {
      names.add(field)
    }
  }

  return [...names].sort(compareCodeUnits)
}

/** Watches one panel and draws. `refresh` is called when what to draw (`read`) has changed. */
export type ListValuesWatch = { refresh: () => void; stop: () => void }

/** How many are watching each panel now. */
const owners = new WeakMap<Element, number>()
/** The scheduled removal for a panel that nothing watches any more. */
const pendingClears = new WeakMap<Element, ReturnType<typeof setTimeout>>()

/**
 * The time from when nothing watches a panel to removing its lines (ms). **They are not removed right away**: when the
 * path gets deeper or shallower, the gate removes all collection controls and attaches them again (checkAndRender.tsx),
 * and removing the lines in between would make the labels grow and shrink and the list jump once. If a new control
 * takes the same panel, the schedule is canceled.
 */
const ORPHAN_CLEAR_MS = 1_000

export function watchListValues(panel: Element, read: () => ListValuesTarget | null): ListValuesWatch {
  ensureStyle()
  claimPanel(panel)

  let cancelFrame: (() => void) | null = null
  let isStopped = false

  const draw = () => {
    cancelFrame = null

    if (!isStopped) {
      drawListValues(panel, read())
    }
  }

  const schedule = () => {
    if (cancelFrame === null && !isStopped) {
      cancelFrame = nextFrame(draw)
    }
  }

  // INFO: Watches rows coming and going (childList) and the text of the ID and the console's filter value in reused
  // rows (characterData). Classes are not watched, since drawing does not use them.
  const observer = new MutationObserver(schedule)
  observer.observe(panel, { subtree: true, childList: true, characterData: true })

  const unsubscribe = subscribeToDocuments(schedule)

  schedule()

  return {
    refresh: schedule,
    stop() {
      if (isStopped) {
        return
      }

      isStopped = true
      cancelFrame?.()
      cancelFrame = null
      observer.disconnect()
      unsubscribe()
      releasePanel(panel)
    },
  }
}

function claimPanel(panel: Element): void {
  owners.set(panel, (owners.get(panel) ?? 0) + 1)

  const pending = pendingClears.get(panel)

  if (pending !== undefined) {
    clearTimeout(pending)
    pendingClears.delete(panel)
  }
}

function releasePanel(panel: Element): void {
  const count = (owners.get(panel) ?? 1) - 1

  if (count > 0) {
    owners.set(panel, count)
    return
  }

  owners.delete(panel)
  pendingClears.set(
    panel,
    setTimeout(() => {
      pendingClears.delete(panel)

      if (!owners.has(panel)) {
        clearListValues(panel)
      }
    }, ORPHAN_CLEAR_MS),
  )
}

/**
 * Once, at the next paint. The returned function cancels it. In a hidden tab it waits until the tab is visible, and
 * what changed in the meantime is then drawn all at once.
 */
function nextFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(callback)

    return () => cancelAnimationFrame(id)
  }

  const id = setTimeout(callback, 16)

  return () => clearTimeout(id)
}

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) {
    return
  }

  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = STYLE

  const parent = document.head ?? document.documentElement
  parent.append(style)
}
