import type { QuickFilter, QuickOp, QuickQuery, QuickSort } from '../../../../utils/quickQuery'
import { hideConsoleForms, setText } from '../edit/console'
import { findCollectionPanels } from '../panelDoc'
import type { CompleteFilter, FilterOp, Scalar } from '../editorQuery'
import { geminiPanelInset, isGeminiPanelOpen, watchGeminiPanel } from './consoleGemini'
import { isQuickQueryUpgradeOpen } from './dialogStore'
import { quickFilterOf } from './encode'
import type { QuickScalar } from './encode'
import { isListOp, OP_SYMBOLS } from './support'

// In the Panel view, runs a quick query **with the console's own filter card** (2026-10-23). It fills in the card's
// fields for the user and presses 'Apply', the same approach as editing a whole document at once, which presses the
// console's field edit form for the user (edit/console.ts). So the panel is exactly as the console filtered it: the dot
// on the filter icon, the list, and even the conditions left in the card. We do not call Firestore.
//
// ## Measurements: 2026-10-23 (Chrome 155, Korean, dark, `fx_basic` in `(default)` of `firexport-test`, our own
// background tab in the shared development browser)
//
//   In the header of f7e-panel … f7e-document-filter > button[data-test-id="document-filter-trigger-button"] (when applied, `.query-menu.has-query` and `.dot`)
//   Pressing it shows, in a cdk overlay (transparent backdrop):
//   fire-card.f7e-query-menu > mat-card > div > form
//     mat-accordion
//       mat-expansion-panel.view-by-field   field: when empty, `.field-input input` (placeholder 'Enter field') and suggested field pills
//                                            (`.suggested-fields fire-chip .content`); when chosen, `fire-chip.selected-field-name` (× is `.dismiss-button`)
//       mat-expansion-panel.add-condition    `.operator-input mat-select`: the first option is 'No condition', the others **start with a symbol in
//                                            parentheses**, like `(==) equal to` (the symbol is not translated; the Japanese console uses full-width
//                                            parentheses, measured 2026-10-27, so they are compared after NFKC). Once a condition is chosen, each
//                                            `.filter-value-input-wrapper` row has, in `f7e-filter-value-input`, a `.type-selector mat-select` (string,
//                                            number, boolean; chosen by **position**) and a `.value-input input` (for a boolean `.value-input mat-select`
//                                            with `true` and `false`, measured 2026-10-27). List operators add rows with `.add-filter-value-button`
//                                            ('Add value'). The delete button of each row (`.delete-button-wrapper button`) was **not measured**.
//       mat-expansion-panel.sort-results     `mat-radio-group`: `input[value="2"]` ascending, `"3"` descending
//     .query-reflector code                  the text of the query made (`.where("name", "==", "item 1")`)
//     .query-buttons                         Clear · Cancel · `.apply-filter-button` (Apply)
//
// - A field is filled with an `input` event, and the field name becomes a pill with an Enter keydown in that input
//   (synthetic events worked, also for names not among the suggestions). For options, the trigger was `click()`ed and
//   then the `mat-option` was `click()`ed. Pressing Apply closed the card and the panel was drawn again with those
//   conditions: the URL stayed the same and there was no refresh.
// - The card **keeps fields that were not applied** when it is closed and opened again (measured). So every field is
//   always overwritten with our value: the operator stayed even after pressing the × of the field.
// - **These are selectors that Tier 1 does not cover.** If Google changes them, this returns the step where it stopped
//   (`PanelStep`) and does not press Apply: a half-filled card is left behind, but nothing is filtered by wrong
//   conditions.

export const FILTER_TRIGGER = 'f7e-document-filter button'
export const FILTER_CARD = 'fire-card.f7e-query-menu'
/** Where our row goes: the body of the card (it is placed before its first child). */
export const FILTER_CARD_BODY = `${FILTER_CARD} > mat-card`

const FIELD_INPUT = '.field-input input'
const FIELD_CHIP = '.selected-field-name'
const FIELD_CHIP_TEXT = '.content'
const FIELD_CHIP_DISMISS = '.dismiss-button'
const SUGGESTED_FIELDS = '.suggested-fields fire-chip .content'
const CONDITION_PANEL = '.add-condition'
const SORT_PANEL = '.sort-results'
const PANEL_HEADER = ':scope > mat-expansion-panel-header'
const OPERATOR_SELECT = '.operator-input mat-select'
const VALUE_ROW = '.filter-value-input-wrapper'
const VALUE_TYPE_SELECT = '.type-selector mat-select'
const VALUE_INPUT = '.value-input input'
const VALUE_SELECT = '.value-input mat-select'
const ADD_VALUE = '.add-filter-value-button'
const REMOVE_VALUE = '.delete-button-wrapper button'
const APPLY = '.apply-filter-button'
/**
 * The element to send Escape from when closing the card the console's way: the first accordion header inside the
 * console's form (`closeFilterCard`).
 */
const ESCAPE_TARGET = 'form mat-expansion-panel-header'

/**
 * The heads of the operator options: the symbols the console writes in parentheses (not translated; `operatorLabel`
 * normalizes the full-width parentheses of the Japanese console).
 */
const OPERATOR_PREFIXES: { [op in FilterOp]?: string } = {
  eq: '(==)',
  ne: '(!=)',
  lt: '(<)',
  lte: '(<=)',
  gt: '(>)',
  gte: '(>=)',
  in: '(in)',
  not_in: '(not-in)',
  array_contains: '(array-contains)',
  array_contains_any: '(array-contains-any)',
}

/** The order of the value type options (string, number, boolean; their text is translated). */
const VALUE_TYPE_ORDER = ['string', 'number', 'boolean'] as const

/** The values of the sort radios. */
const SORT_VALUES = { asc: '2', desc: '3' } as const

/**
 * How long to wait for the console to render. When measured, it appeared within the same task (the header comment of
 * edit/console.ts); this is a margin for a slow day.
 */
const STEP_WAIT_MS = 1_000
const STEP_POLL_MS = 20

/**
 * How long to swallow the rest of a double-click after applying: the second press comes within this time (the OS
 * double-click interval is around 500ms by default).
 */
const DOUBLE_CLICK_TAIL_MS = 600
const DOUBLE_CLICK_EVENTS = ['mousedown', 'mouseup', 'click', 'dblclick'] as const

/** What to put into the card. There is one field (support.ts: the panel takes only one field). */
export type PanelPlan = {
  field: string
  filter: CompleteFilter | null
  sort: 'asc' | 'desc' | null
}

/** Where it stopped. It is the `failure_reason` of the event, and one sentence for the user. */
export type PanelStep = 'field' | 'operator' | 'value_type' | 'value' | 'sort' | 'apply'

export type PanelOutcome = { ok: true } | { ok: false; step: PanelStep }

/**
 * Turns one quick query into the shape to put into the card. `filters` already has the asked values filled in
 * (`resolveFilters` in support.ts). A range condition (`<` and so on) without a sort is ascending: the card adds
 * ascending order on that field by itself (measured). We write it explicitly to clear a descending order left from
 * before.
 */
export function panelPlanOf(query: Pick<QuickQuery, 'filters' | 'sorts'>, filters: CompleteFilter[]): PanelPlan | null {
  const filter = filters[0] ?? null
  const sort = query.sorts[0] ?? null
  const field = filter?.field ?? sort?.field

  if (field === undefined) {
    return null
  }

  const isRange = filter !== null && ['lt', 'lte', 'gt', 'gte'].includes(filter.op)

  return { field, filter, sort: sort?.direction ?? (isRange ? 'asc' : null) }
}

/**
 * The suggested fields of the card (visible only while no field has been chosen). The field input of the quick query
 * form uses them as suggestions.
 */
export function readSuggestedFields(card: Element): string[] {
  const fields: string[] = []

  for (const chip of Array.from(card.querySelectorAll(SUGGESTED_FIELDS))) {
    const name = (chip.textContent ?? '').trim()

    if (name !== '' && !fields.includes(name)) {
      fields.push(name)
    }
  }

  return fields
}

/** The suggested fields of the last card seen, per collection (`fieldHintsOf`). A refresh forgets them. */
const suggestedByCollection = new Map<string, string[]>()

/**
 * The field suggestions of the quick query form. The card's suggested fields are visible only while no field has been
 * chosen: a card where a pill was run once or a filter is applied holds only the field pill, so `+` and the pencil
 * after that had empty suggestions (2026-10-27 QA, measured). So the visible suggestions are remembered per `key`
 * (project, database, collection) and used when none are visible. The chosen field is added too.
 */
export function fieldHintsOf(card: Element, key: string | null): string[] {
  const shown = readSuggestedFields(card)

  if (shown.length > 0 && key !== null) {
    suggestedByCollection.set(key, shown)
  }

  const remembered = key === null ? undefined : suggestedByCollection.get(key)
  const fields = [...(shown.length > 0 ? shown : (remembered ?? []))]
  const chosen = chipText(card.querySelector(FIELD_CHIP))

  if (chosen !== null && chosen !== '' && !fields.includes(chosen)) {
    fields.push(chosen)
  }

  return fields
}

/** @internal For tests only. */
export function resetPanelFieldHints(): void {
  suggestedByCollection.clear()
}

/**
 * Closes the card **the console's way**: puts the focus on an element inside the console's form and sends Escape from
 * there. If that element is not found (the console's shape changed), returns false and leaves the card open.
 *
 * Measured 2026-10-27: when an Escape that did not pass through the console's form (`mat-card > div > form`) reaches
 * the cdk overlay (our row is the first child of the card's body, so it is outside the form; the same happens with the
 * focus on `<body>`), the card is removed, but **the console's filter icon did not open again until a refresh.**
 * Sending the same Escape from a header inside the form closed the card, and the icon opened the card again (all four
 * times).
 */
export function closeFilterCard(card: Element): boolean {
  const target = card.querySelector<HTMLElement>(ESCAPE_TARGET)

  if (target === null) {
    return false
  }

  target.focus({ preventScroll: true })
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }),
  )

  return true
}

/**
 * While the card is open, **makes the console's Gemini panel usable** (2026-12-11; before that, asking in the natural
 * language field closed the quick queries). The card closes when a query is applied. While asking, the card stays open
 * and the Gemini panel opens next to it: the user must be able to press send, read the answer and close the panel. It
 * is on while our row is in the card, and the returned function removes it. Measured on 2026-12-11 in the development
 * browser (Chrome 159, console in ko):
 *
 * - The card's overlay is a cdk popover (top layer: one `.cdk-overlay-popover` holds the backdrop and the pane side by
 *   side). Its transparent backdrop (`.cdk-overlay-backdrop`) covers the whole screen, so pressing the Gemini panel
 *   only closed the card and the press did not reach the panel. So **while the panel is open, the panel's area is cut
 *   out of the backdrop** (`clip-path`; the cut-out part does not receive presses either). Pressing there left the card
 *   open (the card does not listen for outside presses separately). Pressing anywhere else closes it, as the console
 *   does. When the panel closes, the backdrop is restored.
 * - When the panel opens, the console gives the focus to its input. **With Escape there, cdk removed the card and the
 *   icon was dead until a refresh** (the path described in `closeFilterCard`). So an Escape inside the panel goes no
 *   further than the panel, and the card stays open (the panel did nothing on Escape). Pressing an empty part of the
 *   panel moves the focus to `<body>`; an Escape from there closes the card the console's way. If the pricing dialog is
 *   up, the Escape belongs to that dialog (the same as in QuickQueryBar.tsx).
 * - The card stays where the console drew it: it does not follow when the panel opens and the console gets narrower
 *   (the header comment of `openFilterCard`). Simulating a window resize makes cdk place it again, but the card was
 *   pushed up over the icon and covered it, so it is left alone.
 */
export function shareCardWithGemini(card: Element): () => void {
  const backdrop = cardBackdrop(card)
  const panel = document.querySelector<HTMLElement>(GEMINI_PANEL)
  const clipBefore = backdrop?.style.getPropertyValue('clip-path') ?? ''

  const restoreClip = () => {
    if (backdrop === null) {
      return
    }

    if (clipBefore === '') {
      backdrop.style.removeProperty('clip-path')
    } else {
      backdrop.style.setProperty('clip-path', clipBefore)
    }
  }

  const clip = () => {
    const inset = isGeminiPanelOpen() ? geminiPanelInset() : 0

    if (backdrop === null) {
      return
    }

    if (inset > 0) {
      backdrop.style.setProperty('clip-path', `inset(0 ${inset}px 0 0)`)
    } else {
      restoreClip()
    }
  }

  const onPanelKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && card.isConnected) {
      event.stopPropagation()
    }
  }

  // INFO: cdk listens on `<body>`. When the focus is on `<body>`, that is the target itself, so we look in the capture
  // phase of document to see the key before it.
  const onBodyKeyDown = (event: KeyboardEvent) => {
    if (
      event.key !== 'Escape' ||
      event.target !== document.body ||
      !card.isConnected ||
      event.isComposing ||
      isQuickQueryUpgradeOpen()
    ) {
      return
    }

    event.stopPropagation()
    event.preventDefault()
    closeFilterCard(card)
  }

  clip()

  const stopWatching = watchGeminiPanel(clip)

  window.addEventListener('resize', clip)
  panel?.addEventListener('keydown', onPanelKeyDown)
  document.addEventListener('keydown', onBodyKeyDown, true)

  return () => {
    stopWatching()
    window.removeEventListener('resize', clip)
    panel?.removeEventListener('keydown', onPanelKeyDown)
    document.removeEventListener('keydown', onBodyKeyDown, true)
    restoreClip()
  }
}

/** The outer element of the Gemini panel (including the rail), the same as `isInGeminiPanel` in consoleGemini.ts. */
const GEMINI_PANEL = 'helios-modal'

/**
 * The backdrop of the card's overlay. The console uses cdk popover overlays, so the backdrop is a preceding sibling of
 * the pane (`.cdk-overlay-pane`, which holds the card) (measured 2026-12-11). In a cdk without popover it is a
 * preceding sibling of the box around the pane. If there is none, null: the card does not use a backdrop.
 */
function cardBackdrop(card: Element): HTMLElement | null {
  const pane = card.closest('.cdk-overlay-pane')

  for (const sibling of [pane?.previousElementSibling, pane?.parentElement?.previousElementSibling]) {
    if (sibling instanceof HTMLElement && sibling.classList.contains('cdk-overlay-backdrop')) {
      return sibling
    }
  }

  return null
}

/**
 * Keeps the card **inside the window** (2026-12-13: when the filter card was taller than the page, the overflowing part
 * could not be seen). It is on while our row is in the card, and the returned function removes it. Measured on
 * 2026-12-13 in the development browser (console in ko, `fx_basic`):
 *
 * - cdk places the card by its **height before our row appears** (422px). The pane is positioned with `top` (347px in
 *   an 806px window), and in a short window it is pushed up so that this height exactly reaches the bottom of the
 *   window (55px in a 477px window). Then our row (207px) was added, the card became 629px, and it went out of the
 *   window by that much. The overlay is `position: fixed`, so scrolling could not reach it either.
 * - So the height of the card (`fire-card`) is limited to the space from its top to the bottom of the window, and it
 *   scrolls vertically inside. The body (`mat-card`) is a vertical flex box, and a limit there could shrink the
 *   console's fields, so it is set on the element outside it. When the window size changes, cdk places the pane again,
 *   so it is measured again every time the pane moves.
 * - We do not tell cdk to place it again: simulating a window resize made the card cover the icon (the header comment
 *   of `shareCardWithGemini`).
 */
export function fitCardToViewport(card: Element): () => void {
  if (!(card instanceof HTMLElement)) {
    return () => {}
  }

  const pane = card.closest('.cdk-overlay-pane')
  const before = ['max-height', 'overflow-y'].map((name) => [name, card.style.getPropertyValue(name)] as const)

  const fit = () => {
    card.style.setProperty('max-height', `${Math.max(window.innerHeight - card.getBoundingClientRect().top, 0)}px`)
  }

  card.style.setProperty('overflow-y', 'auto')
  fit()

  const observer = new MutationObserver(fit)

  if (pane !== null) {
    observer.observe(pane, { attributes: true, attributeFilter: ['style'] })
  }

  window.addEventListener('resize', fit)

  return () => {
    observer.disconnect()
    window.removeEventListener('resize', fit)

    for (const [name, value] of before) {
      if (value === '') {
        card.style.removeProperty(name)
      } else {
        card.style.setProperty(name, value)
      }
    }
  }
}

/**
 * The query text at the bottom of the card: one element per clause (`.where(…)`, `.orderBy(…)`). The first one,
 * `.collection(…)`, is not a clause (measured 2026-12-11).
 */
const REFLECTOR_CLAUSE = '.query-reflector code.clause'

/**
 * Maps the operators of the query text (the SDK's text: `"=="`, `"not-in"`) to those of quick queries. The text is the
 * same as the symbols of quick queries (`OP_SYMBOLS` in support.ts).
 */
const REFLECTOR_OPS = new Map<string, QuickOp>(
  (Object.entries(OP_SYMBOLS) as [QuickOp, string][]).map(([op, symbol]) => [symbol, op]),
)

/** The text of a number, in the shape that `parseScalar` of editorQuery accepts. */
const NUMBER_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/

/**
 * The **current filter** of the card, for "Save current filter" (currentFilter.ts). It is what the card holds, applied
 * or not (the card also keeps fields that were not applied; see the header comment). The field comes from the chosen
 * pill, and the condition and sort from the query text at the bottom of the card (what the console will apply). That
 * text does not escape strings (measured 2026-12-11: `.where("price", "in", ["a"b\c", "c,d"])`), so strings are matched
 * at their position against the text of the value fields, and the query text only tells the type (a string if wrapped
 * in quotes, otherwise a number or boolean). With only a field chosen and no condition, the console applies ascending
 * order on that field (`.orderBy("price", "asc")`, measured the same day), which is one sort. Null if there is no field
 * or if the text does not match the fields (the console changed, or is still rendering).
 */
export function readPanelFilter(card: Element): { filters: QuickFilter[]; sorts: QuickSort[] } | null {
  const field = chipText(card.querySelector(FIELD_CHIP))

  if (!field) {
    return null
  }

  const clauses = Array.from(card.querySelectorAll(REFLECTOR_CLAUSE), (code) => (code.textContent ?? '').trim())
  const filters: QuickFilter[] = []
  const sorts: QuickSort[] = []

  for (const clause of clauses) {
    if (clause.startsWith('.where(')) {
      const filter = filterOfClause(clause, field, rowTexts(card))

      if (filter === null) {
        return null
      }

      filters.push(filter)
    } else if (clause.startsWith('.orderBy(')) {
      const direction =
        clause === `.orderBy("${field}", "desc")` ? 'desc' : clause === `.orderBy("${field}", "asc")` ? 'asc' : null

      if (direction === null) {
        return null
      }

      sorts.push({ field, direction })
    } else {
      return null
    }
  }

  return filters.length === 0 && sorts.length === 0 ? null : { filters, sorts }
}

/** The text typed in each value row: the input, or the selection for a boolean (`true`, `false`). */
function rowTexts(card: Element): string[] {
  return Array.from(card.querySelectorAll(VALUE_ROW), (row) => {
    const input = row.querySelector<HTMLInputElement>(VALUE_INPUT)

    return input !== null ? input.value : (row.querySelector(VALUE_SELECT)?.textContent ?? '').trim()
  })
}

/**
 * `.where("field", "op", value)`: the value is read by matching it against the text of the fields (`raws`)
 * (`readPanelFilter`).
 */
function filterOfClause(clause: string, field: string, raws: string[]): QuickFilter | null {
  const head = `.where("${field}", "`

  if (!clause.startsWith(head) || !clause.endsWith(')')) {
    return null
  }

  const rest = clause.slice(head.length, -1)
  const opEnd = rest.indexOf('", ')
  const op = opEnd < 0 ? undefined : REFLECTOR_OPS.get(rest.slice(0, opEnd))

  if (op === undefined) {
    return null
  }

  const valueText = rest.slice(opEnd + 3)

  if (!isListOp(op)) {
    const value = scalarAt(valueText, 0, raws[0] ?? null)

    return value === null || value.end !== valueText.length ? null : quickFilterOf(field, op, [value.scalar])
  }

  if (!valueText.startsWith('[') || !valueText.endsWith(']')) {
    return null
  }

  const inner = valueText.slice(1, -1)
  const values: QuickScalar[] = []
  let at = 0

  for (const [i, raw] of raws.entries()) {
    if (i > 0) {
      if (!inner.startsWith(', ', at)) {
        return null
      }

      at += 2
    }

    const value = scalarAt(inner, at, raw)

    if (value === null) {
      return null
    }

    values.push(value.scalar)
    at = value.end
  }

  return at === inner.length ? quickFilterOf(field, op, values) : null
}

/**
 * One value at `at`: a string if it is the text of the field (`raw`) wrapped in quotes, otherwise a number or boolean
 * up to the next `, `.
 */
function scalarAt(text: string, at: number, raw: string | null): { scalar: QuickScalar; end: number } | null {
  if (raw !== null && text.startsWith(`"${raw}"`, at)) {
    return { scalar: { type: 'string', text: raw }, end: at + raw.length + 2 }
  }

  const next = text.indexOf(', ', at)
  const token = text.slice(at, next < 0 ? text.length : next)

  if (token === 'true' || token === 'false') {
    return { scalar: { type: 'boolean', text: token }, end: at + token.length }
  }

  return NUMBER_TEXT.test(token) ? { scalar: { type: 'number', text: token }, end: at + token.length } : null
}

/**
 * How long to wait for the card to appear after the icon is pressed. When measured, it appeared right away (the same
 * value as in panelBar.tsx).
 */
const CARD_OPEN_WAIT_MS = 1_000
/** How long to wait for an open card to close. */
const CARD_CLOSE_WAIT_MS = 1_000
/**
 * How long to wait for the icon to settle in its place, while the Gemini panel closes and the console gets wider. After
 * that it is pressed anyway.
 */
const TRIGGER_SETTLE_MS = 800
const CARD_POLL_MS = 20
const SETTLE_POLL_MS = 50

/**
 * **We** open the filter card: for the natural language field to insert Gemini's answer, or to say that it could not
 * (questionStore.ts). The card appears where the icon is at the moment of opening and does not follow when the console
 * gets narrower or wider (measured 2026-12-11: it stayed in place even when the Gemini panel opened and narrowed the
 * console). So this waits for the icon to stop moving and then presses it.
 *
 * What it presses is the icon that opened that card (`trigger`). If that was detached because the panel was drawn
 * again, it is the icon of the collection panel with the same name, and if there is none either (the user has moved to
 * another screen), null. If a card is open, it is first closed the console's way, because we do not know which icon it
 * belongs to. After the press, panelBar.tsx attaches our row again.
 */
export async function openFilterCard(trigger: Element, collection: string): Promise<Element | null> {
  const open = document.querySelector(FILTER_CARD)

  if (open !== null && (!closeFilterCard(open) || !(await waitUntil(() => !open.isConnected, CARD_CLOSE_WAIT_MS)))) {
    return null
  }

  const button = liveTrigger(trigger, collection)

  if (button === null) {
    return null
  }

  await waitForSettled(button)

  if (!isShown(button)) {
    return null
  }

  button.click()

  let body: Element | null = null

  await waitUntil(() => {
    body = document.querySelector(FILTER_CARD_BODY)

    return body !== null
  }, CARD_OPEN_WAIT_MS)

  return (body as Element | null)?.closest(FILTER_CARD) ?? null
}

function liveTrigger(trigger: Element, collection: string): HTMLElement | null {
  if (trigger instanceof HTMLElement && isShown(trigger)) {
    return trigger
  }

  const panel = findCollectionPanels().find((found) => found.label === collection)
  const again = panel?.actions.querySelector<HTMLElement>(FILTER_TRIGGER) ?? null

  return again !== null && isShown(again) ? again : null
}

function isShown(element: Element): boolean {
  return element.isConnected && element.getClientRects().length > 0
}

/** Waits until the position of the icon is the same twice in a row (past the time limit it just goes on). */
async function waitForSettled(element: Element): Promise<void> {
  const deadline = Date.now() + TRIGGER_SETTLE_MS
  let last = element.getBoundingClientRect()

  while (Date.now() < deadline) {
    await sleep(SETTLE_POLL_MS)

    const next = element.getBoundingClientRect()

    if (next.left === last.left && next.top === last.top) {
      return
    }

    last = next
  }
}

async function waitUntil(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms

  for (;;) {
    if (check()) {
      return true
    }

    if (Date.now() >= deadline) {
      return false
    }

    await sleep(CARD_POLL_MS)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Fills in the card and presses 'Apply'. On failure returns the step where it stopped; Apply is not pressed then. While
 * it runs, the console's option lists (the panels of `mat-select`) are hidden so that their opening and closing does
 * not flicker. A synthetic `click()` still reaches them when hidden (`hideConsoleForms` in edit/console.ts). It counts
 * as run only when the card closes after applying: the console closes the card on apply (measured 2026-10-27, after
 * about 10ms).
 */
export async function applyToFilterCard(card: Element, plan: PanelPlan): Promise<PanelOutcome> {
  const restore = hideConsoleForms(['.mat-mdc-select-panel'])

  try {
    if (!(await setField(card, plan.field))) {
      return { ok: false, step: 'field' }
    }

    const filterStep = await setCondition(card, plan.filter)

    if (filterStep !== null) {
      return { ok: false, step: filterStep }
    }

    if (plan.sort !== null && !(await setSort(card, plan.sort))) {
      return { ok: false, step: 'sort' }
    }

    const apply = await waitFor(() => {
      const button = card.querySelector<HTMLButtonElement>(APPLY)

      return button !== null && !button.disabled ? button : null
    })

    if (apply === null) {
      return { ok: false, step: 'apply' }
    }

    apply.click()
    swallowDoubleClickTail()

    if ((await waitFor(() => (card.isConnected ? null : true))) === null) {
      return { ok: false, step: 'apply' }
    }

    return { ok: true }
  } finally {
    restore()
  }
}

/**
 * For a moment after applying, swallows **the rest of the user's double-click** (`detail` of 2 or more). Measured
 * 2026-10-27 (three times): the first press on the pill went all the way through applying, the console closed the card
 * together with its backdrop, and the second press landed under the card. On the three-column screen, that place is the
 * collection list in the database column, so it moved to another collection and the filter just applied was gone. The
 * rectangle of a closed card is 0, so position cannot tell them apart. It is the capture phase of window, ahead of the
 * console's listeners. A new press (a mousedown with `detail` 1) ends this at once. Synthetic presses (`click()` by us
 * or the console; `isTrusted` is false) are not touched.
 */
function swallowDoubleClickTail(): void {
  const swallow = (event: Event) => {
    if (!(event instanceof MouseEvent) || !event.isTrusted) {
      return
    }

    if (event.detail >= 2) {
      event.preventDefault()
      event.stopImmediatePropagation()
    } else if (event.type === 'mousedown') {
      release()
    }
  }
  const release = () => {
    clearTimeout(timer)

    for (const type of DOUBLE_CLICK_EVENTS) {
      window.removeEventListener(type, swallow, { capture: true })
    }
  }
  const timer = setTimeout(release, DOUBLE_CLICK_TAIL_MS)

  for (const type of DOUBLE_CLICK_EVENTS) {
    window.addEventListener(type, swallow, { capture: true })
  }
}

async function setField(card: Element, field: string): Promise<boolean> {
  const chip = card.querySelector(FIELD_CHIP)

  if (chip !== null) {
    if (chipText(chip) === field) {
      return true
    }

    chip.querySelector<HTMLElement>(FIELD_CHIP_DISMISS)?.click()
  }

  const input = await waitFor(() => card.querySelector<HTMLInputElement>(FIELD_INPUT))

  if (input === null || !setText(input, field)) {
    return false
  }

  for (const type of ['keydown', 'keyup'] as const) {
    input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }))
  }

  return (await waitFor(() => (chipText(card.querySelector(FIELD_CHIP)) === field ? true : null))) === true
}

function chipText(chip: Element | null): string | null {
  return chip?.querySelector(FIELD_CHIP_TEXT)?.textContent?.trim() ?? null
}

/** Sets the condition ('No condition' for `null`). On failure returns the step where it stopped. */
async function setCondition(card: Element, filter: CompleteFilter | null): Promise<PanelStep | null> {
  if (!(await expand(card, CONDITION_PANEL))) {
    return 'operator'
  }

  const operator = card.querySelector<HTMLElement>(OPERATOR_SELECT)

  if (operator === null) {
    return 'operator'
  }

  const prefix = filter === null ? null : OPERATOR_PREFIXES[filter.op]

  if (prefix === undefined) {
    return 'operator'
  }

  // 'No condition' is the first option: it is the only one whose text does not start with a parenthesis.
  const picked = await chooseOption(operator, (options) =>
    prefix === null ? options[0] : options.find((option) => operatorLabel(option).startsWith(prefix)),
  )

  if (!picked) {
    return 'operator'
  }

  if (filter === null) {
    return null
  }

  const count = isListOp(filter.op) ? filter.values.length : 1

  if (!(await valueRows(card, count))) {
    return 'value'
  }

  for (let i = 0; i < count; i += 1) {
    const value = filter.values[i]

    if (value === undefined) {
      return 'value'
    }

    const step = await setValue(card, i, value)

    if (step !== null) {
      return step
    }
  }

  return null
}

/**
 * The text of an operator option, with its parentheses normalized to half width. **The Japanese console uses full-width
 * parentheses** (measured 2026-10-27, `hl=ja`: `（==）次に等しい`, U+FF08 and U+FF09). NFKC turns full-width parentheses into
 * half-width ones and leaves the symbols (`==`, `not-in`) alone. Without this, every quick query with a condition
 * stopped at 'operator'.
 */
function operatorLabel(option: Element): string {
  return (option.textContent ?? '').normalize('NFKC').trim()
}

/**
 * Makes the number of value rows exactly `count`: presses 'Add value' if there are too few, and deletes from the end if
 * there are too many. When the same operator is picked again, the console (`mat-select`) emits no change, so the rows
 * applied before stay. When a list with fewer rows is run again, the delete button is pressed.
 */
async function valueRows(card: Element, count: number): Promise<boolean> {
  for (let guard = 0; guard < 20; guard += 1) {
    const rows = Array.from(card.querySelectorAll<HTMLElement>(VALUE_ROW))

    if (rows.length === count) {
      return true
    }

    const before = rows.length

    if (rows.length < count) {
      const add = card.querySelector<HTMLElement>(ADD_VALUE)

      if (add === null) {
        return false
      }

      add.click()
    } else {
      const remove = rows[rows.length - 1]?.querySelector<HTMLElement>(REMOVE_VALUE)

      if (!remove) {
        return false
      }

      remove.click()
    }

    if ((await waitFor(() => (card.querySelectorAll(VALUE_ROW).length !== before ? true : null))) === null) {
      return false
    }
  }

  return false
}

/** One value row. It is looked up again at every step (the console may redraw the row when a type is picked). */
function valueRow(card: Element, index: number): HTMLElement | null {
  return card.querySelectorAll<HTMLElement>(VALUE_ROW)[index] ?? null
}

async function setValue(card: Element, index: number, value: Scalar): Promise<PanelStep | null> {
  const typeIndex = VALUE_TYPE_ORDER.indexOf(value.type as (typeof VALUE_TYPE_ORDER)[number])
  const typeSelect = valueRow(card, index)?.querySelector<HTMLElement>(VALUE_TYPE_SELECT) ?? null

  if (typeIndex < 0 || typeSelect === null) {
    return 'value_type'
  }

  const picked = await chooseOption(typeSelect, (options) =>
    options.length === VALUE_TYPE_ORDER.length ? options[typeIndex] : undefined,
  )

  if (!picked) {
    return 'value_type'
  }

  // INFO: For a boolean the control is a select (measured 2026-10-27: two options, `true` and `false`; picking 0 made
  // the reflector `.where("active", "==", true)`). It is picked by position rather than by text (0 is true), and if
  // there are not exactly two options, that order is not trusted.
  const control = await waitFor(
    () => valueRow(card, index)?.querySelector<HTMLElement>(`${VALUE_SELECT}, ${VALUE_INPUT}`) ?? null,
  )

  if (control === null) {
    return 'value'
  }

  if (control.matches(VALUE_SELECT)) {
    const isTrue = value.type === 'boolean' && value.value

    return (await chooseOption(control, (options) => (options.length === 2 ? options[isTrue ? 0 : 1] : undefined)))
      ? null
      : 'value'
  }

  return setText(control as HTMLInputElement, valueText(value)) ? null : 'value'
}

/** The text to type into the field: a string as it is, a number as its trimmed text, a boolean as `true` or `false`. */
function valueText(value: Scalar): string {
  switch (value.type) {
    case 'string':
      return value.value
    case 'number':
      return value.raw
    case 'boolean':
      return String(value.value)
    default:
      return ''
  }
}

async function setSort(card: Element, direction: 'asc' | 'desc'): Promise<boolean> {
  if (!(await expand(card, SORT_PANEL))) {
    return false
  }

  const radio = card.querySelector<HTMLInputElement>(
    `${SORT_PANEL} input[type="radio"][value="${SORT_VALUES[direction]}"]`,
  )

  if (radio === null || radio.disabled) {
    return false
  }

  if (!radio.checked) {
    radio.click()
  }

  return (await waitFor(() => (radio.checked ? true : null))) === true
}

/**
 * Expands a collapsed section: the body of a collapsed section is `inert`. If it is already expanded, it is not
 * pressed.
 */
async function expand(card: Element, panel: string): Promise<boolean> {
  const header = card.querySelector(panel)?.querySelector<HTMLElement>(PANEL_HEADER)

  if (!header) {
    return false
  }

  if (header.getAttribute('aria-expanded') !== 'true') {
    header.click()
  }

  return (await waitFor(() => (header.getAttribute('aria-expanded') === 'true' ? true : null))) === true
}

/**
 * Opens a `mat-select` and picks an option. The open option list is what `aria-controls` of the select points to (the
 * same as `chooseOption` in edit/console.ts). If the option is already selected, this only closes the list. If it
 * cannot pick, it closes the list and returns false.
 */
async function chooseOption(
  select: HTMLElement,
  pick: (options: HTMLElement[]) => HTMLElement | undefined,
): Promise<boolean> {
  const trigger = select.querySelector<HTMLElement>('.mat-mdc-select-trigger')

  if (trigger === null) {
    return false
  }

  trigger.click()

  const options = await waitFor(() => {
    const id = select.getAttribute('aria-controls')
    const panel = id === null ? null : document.getElementById(id)
    const list = panel === null ? [] : Array.from(panel.querySelectorAll<HTMLElement>('mat-option'))

    return list.length > 0 ? list : null
  })
  const option = options === null ? undefined : pick(options)

  if (option === undefined) {
    // If the open list were left as it is, the press of the next step would be swallowed by its backdrop. Pressing the
    // option already selected closes it.
    options?.find((candidate) => candidate.getAttribute('aria-selected') === 'true')?.click()
    return false
  }

  option.click()

  return (await waitFor(() => (select.getAttribute('aria-expanded') !== 'true' ? true : null))) === true
}

async function waitFor<T>(find: () => T | null): Promise<T | null> {
  const deadline = Date.now() + STEP_WAIT_MS

  for (;;) {
    const found = find()

    if (found !== null) {
      return found
    }

    if (Date.now() >= deadline) {
      return null
    }

    await new Promise((resolve) => setTimeout(resolve, STEP_POLL_MS))
  }
}
