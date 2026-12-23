import type { QuickFilter, QuickOp, QuickQuery, QuickQueryDraft } from '../../../../utils/quickQuery'
import { completeFilter, DOCUMENT_ID_FIELD, FILTER_OPS, isFieldNameFor } from '../editorQuery'
import type { CompleteFilter, EditorDialect, FilterOp } from '../editorQuery'

// **Where a quick query works** (2026-10-23). One quick query is used in three places, but each place takes a different
// shape from the console: the filter of Panel view, the query builder and the query editor support different things, so
// some quick queries cannot run in Panel view. Where one cannot run, it is not removed but **turned off** (a dimmed
// pill that gives the reason).
//
// ## The filter card of Panel view, measured 2026-10-23 (Chrome 155, Korean, dark, `fx_basic` in `(default)` of
// `firexport-test`)
//
// The card opened by the filter icon in the collection header (`f7e-document-filter`) has only 'Add condition' (one
// operator + value) and 'Sort results' (ascending or descending by that field) for **one field**. The value types are
// string, number and boolean (no null), and a list operator takes 'up to 10 values'. Sorting depends on the operator:
// with `==`, `!=`, `in`, `not-in`, `array-contains` or `array-contains-any` the sort radios are **disabled**; with `<`,
// `<=`, `>` or `>=` an ascending sort on that field is added automatically (it can be changed to descending); without a
// condition only the sort remains (choosing a field adds ascending). There is no limit (the list is loaded in pages).
// So **the panel drops the limit and runs** (2026-11-17. Before that it was dimmed with `panel_limit`). With the same
// conditions and sorts, the first N are the same as the limited result, and the panel only shows more after them. A
// quick query with only a limit has nothing to put into the card, so it is still `panel_no_field`. 'Apply' is not
// enabled for a condition on the document ID (`__name__`) (measured 2026-10-06). Sorting by `__name__` alone was not
// measured.
//
// ## The query builder, the same day
//
// It takes several conditions and sorts, and a limit. The value types of WHERE are string, boolean, number and null,
// and the operators are the same ten as in the panel. We put them in through `query` in the URL (run.ts): `NIN` and
// `ACA` were seen to be restored with that meaning and to run. Lists follow the limits of Firestore Standard: 10 values
// for `not-in`, and 30 disjunctions (the product of the list lengths) for `in` and `array-contains-any`. Over that, the
// console drew an empty failure screen ('No matching results'), which looked as if there were no data (measured
// 2026-10-27 with 31 asked values; the console's own run did the same). Exactly 30 was not run in the real console (it
// is the documented limit).
//
// ## The query editor: the code generator of the editor builder (editorQuery, editorNative, editorMongo)
//
// Native can do everything (it is Enterprise, so the list limits above do not apply). MongoDB compatibility has no
// `array_contains` or `array_contains_any` (`MONGO_OPS` of editorQuery: `==` and `$in` of Mongo already mean that, so
// there are no separate operators). It has no fields starting with `$` either, because they are read as operators
// (`isFieldNameFor` of editorQuery; run.ts also blocks them once more at run time through the generator's check).

/** A place where a quick query appears. For the editor it differs by dialect. */
export type QuickSurface = 'panel' | 'builder' | 'editor_native' | 'editor_mongo'

/** Why it does not work in that place. The text on screen is `quickQuery.block` (utils/i18n). */
export type QuickBlock =
  /** Panel: there is no field at all (a quick query with only a limit). The card starts with choosing a field. */
  | 'panel_no_field'
  /** Panel: there are two or more fields, or two or more conditions or sorts. */
  | 'panel_many'
  /** Panel: the value is null. */
  | 'panel_null'
  /** Panel: a sort is attached to an equality, list or array condition (the card disables sorting). */
  | 'panel_sort'
  /** Panel: the list has more than 10 values. */
  | 'panel_values'
  /** Panel: the condition is on the document ID (`__name__`) (the card does not enable Apply). */
  | 'panel_document_id'
  /** Query builder: the list values exceed the limits of Standard (10 for `not-in`, 30 disjunctions). */
  | 'builder_values'
  /**
   * Query builder: a combination of operators that the console (Firestore SDK) rejects (two or more of `not-in` or of
   * `!=`, or `not-in` with `in`, `array-contains-any` or `!=`).
   */
  | 'builder_combo'
  /** MongoDB compatibility editor: there are no array operators. */
  | 'mongo_array'
  /** MongoDB compatibility editor: the field starts with `$`. */
  | 'mongo_dollar'

/** Operators for which the panel card disables sorting (measured, see the header comment above). */
const PANEL_UNSORTABLE_OPS: QuickOp[] = ['eq', 'ne', 'in', 'not_in', 'array_contains', 'array_contains_any']

/** The panel card's limit on list values ('Enter up to 10 values'). */
export const PANEL_LIST_LIMIT = 10

/** The query builder's (Standard) limit on `not-in` values. */
export const BUILDER_NOT_IN_LIMIT = 10

/**
 * The query builder's (Standard) limit on disjunctions: the product of the `in` and `array-contains-any` list lengths.
 */
export const BUILDER_DISJUNCTION_LIMIT = 30

/**
 * null if it works in that place, otherwise the reason. Asked values (`ask`) are not known yet, so the list length is
 * not checked for them; that is checked again when running (`panelValueBlock`, `builderValueBlock`). The document ID
 * and `$` fields are checked with the spaces around the name stripped (the form's draft is not trimmed yet).
 */
export function blockOf(query: Pick<QuickQuery, 'filters' | 'sorts'>, surface: QuickSurface): QuickBlock | null {
  if (surface === 'editor_native') {
    return null
  }

  if (surface === 'builder') {
    return builderComboBlock(query.filters) ?? builderValueBlock(storedFilters(query))
  }

  if (surface === 'editor_mongo') {
    if (query.filters.some((filter) => filter.op === 'array_contains' || filter.op === 'array_contains_any')) {
      return 'mongo_array'
    }

    const fields = [...query.filters.map((filter) => filter.field), ...query.sorts.map((sort) => sort.field)]

    return fields.some((field) => !isFieldNameFor(field.trim(), 'mongo')) ? 'mongo_dollar' : null
  }

  const fields = new Set([...query.filters.map((filter) => filter.field), ...query.sorts.map((sort) => sort.field)])

  if (fields.size === 0) {
    return 'panel_no_field'
  }

  if (query.filters.some((filter) => filter.field.trim() === DOCUMENT_ID_FIELD)) {
    return 'panel_document_id'
  }

  if (fields.size > 1 || query.filters.length > 1 || query.sorts.length > 1) {
    return 'panel_many'
  }

  // INFO: The limit is not checked: the card has no limit field and the panel loads the list in pages (see the header
  // comment). `panelPlanOf` does not read the limit either.
  const filter = query.filters[0]

  if (filter === undefined) {
    return null
  }

  if (filter.type === 'null') {
    return 'panel_null'
  }

  if (query.sorts.length > 0 && PANEL_UNSORTABLE_OPS.includes(filter.op)) {
    return 'panel_sort'
  }

  return filter.ask === true ? null : panelValueBlock(filter)
}

/**
 * Whether the value cannot go into the panel card: the list has more than 10 values. null if the value cannot be read
 * (that is the form's business).
 */
export function panelValueBlock(filter: QuickFilter): QuickBlock | null {
  const complete = completeOf(filter, filter.value)

  return complete !== null && complete.values.length > PANEL_LIST_LIMIT ? 'panel_values' : null
}

/**
 * About `builderValueBlock` (below `builderComboBlock`): whether the lists cannot go into the query builder: more than
 * 10 `not-in` values, or more than 30 disjunctions of `in` and `array-contains-any`. Not checked for the editor
 * (Enterprise).
 */
/**
 * Combinations of operators that the console does not run. Only the operators are checked, not the values (conditions
 * that ask count too). Measured 2026-10-27 (two conditions put in through the query builder URL, Korean console): there
 * were five for which the console's Firestore SDK showed a warning in place of the result, such as 'Invalid query. You
 * cannot use more than one 'not-in' filter.', and did not run: two `not-in`, two `!=`, `not-in` + `in`, `not-in` +
 * `array-contains-any`, and `not-in` + `!=`. The ones the documentation used to forbid now run: two `array-contains`,
 * `array-contains` + `array-contains-any`, two `array-contains-any`, `in` + `array-contains-any`, two `in`, `not-in` +
 * `array-contains`, `!=` + `in`, `array-contains-any` or `array-contains`, and `not-in` + `==` or a range (the same
 * day: 'No matching results'). So only these five are blocked. This is also used to refuse saving (they cannot run
 * anywhere).
 */
export function builderComboBlock(filters: Pick<QuickFilter, 'op'>[]): QuickBlock | null {
  const count = (op: QuickFilter['op']) => filters.filter((filter) => filter.op === op).length
  const notIn = count('not_in')
  const notEqual = count('ne')

  if (notIn > 1 || notEqual > 1) {
    return 'builder_combo'
  }

  if (notIn === 1 && (count('in') > 0 || count('array_contains_any') > 0 || notEqual > 0)) {
    return 'builder_combo'
  }

  return null
}

export function builderValueBlock(filters: CompleteFilter[]): QuickBlock | null {
  let disjunctions = 1

  for (const filter of filters) {
    if (filter.op === 'not_in' && filter.values.length > BUILDER_NOT_IN_LIMIT) {
      return 'builder_values'
    }

    if (filter.op === 'in' || filter.op === 'array_contains_any') {
      disjunctions *= filter.values.length
    }
  }

  return disjunctions > BUILDER_DISJUNCTION_LIMIT ? 'builder_values' : null
}

/** Only the conditions with stored values, read: conditions that ask and values that cannot be read are left out. */
function storedFilters(query: Pick<QuickQuery, 'filters'>): CompleteFilter[] {
  const filters: CompleteFilter[] = []

  for (const filter of query.filters) {
    const complete = filter.ask === true ? null : completeOf(filter, filter.value)

    if (complete !== null) {
      filters.push(complete)
    }
  }

  return filters
}

/** The editor's dialect as a place. */
export function editorSurfaceOf(dialect: EditorDialect): QuickSurface {
  return dialect === 'mongo' ? 'editor_mongo' : 'editor_native'
}

/** What is missing in the form, so that each field can be marked. `ok` when everything is done. */
export type DraftCheck = {
  name: boolean
  /**
   * For each condition: the field is empty (`field`), the value cannot be read as its type (`value`), or it is complete
   * (null).
   */
  filters: ('field' | 'value' | null)[]
  /** For each sort: whether the field is empty. */
  sorts: boolean[]
  /** There is no condition, sort or limit at all. */
  empty: boolean
  /**
   * Everything but the name is done: the query is complete. The name is the bottom field and typed last (or asked from
   * the console's Gemini, autoName.ts). "Works in" and 'Ask Gemini' look at this.
   */
  shapeOk: boolean
  ok: boolean
}

export function checkDraft(draft: QuickQueryDraft): DraftCheck {
  const name = draft.name.trim() === ''
  const filters = draft.filters.map((filter) => {
    if (filter.field.trim() === '') {
      return 'field' as const
    }

    // Asked values are read when running. On saving, only the field and the operator are checked.
    if (filter.ask === true) {
      return null
    }

    return completeOf(filter, filter.value) === null ? ('value' as const) : null
  })
  const sorts = draft.sorts.map((sort) => sort.field.trim() === '')
  const empty = draft.filters.length === 0 && draft.sorts.length === 0 && draft.limit === undefined
  const shapeOk = !empty && filters.every((issue) => issue === null) && sorts.every((issue) => !issue)

  return { name, filters, sorts, empty, shapeOk, ok: !name && shapeOk }
}

/**
 * Turns one condition, with the given value text, into a value to put into the console. null if it cannot be read. Read
 * by the rules of Native (the four value types are the same in both dialects).
 */
export function completeOf(filter: QuickFilter, value: string): CompleteFilter | null {
  return completeFilter({ id: '', field: filter.field, op: filter.op, type: filter.type, value }, 'native')
}

/** Whether the operator takes a list (`in` and so on); the hint of the ask field differs. */
export function isListOp(op: FilterOp): boolean {
  return FILTER_OPS[op].arity === 'list'
}

/** The conditions whose values have to be asked for when running (in order). */
export function askedFilters(query: Pick<QuickQuery, 'filters'>): QuickFilter[] {
  return query.filters.filter((filter) => filter.ask === true)
}

/**
 * All the values to run with: reads the stored values together with the ones just typed (`asked`, in the order of
 * `askedFilters`). If a field cannot be read, the result is the index of that ask field.
 */
export function resolveFilters(
  query: Pick<QuickQuery, 'filters'>,
  asked: string[],
): { ok: true; filters: CompleteFilter[] } | { ok: false; askedIndex: number } {
  const filters: CompleteFilter[] = []
  let askedIndex = 0

  for (const filter of query.filters) {
    const isAsked = filter.ask === true
    const complete = completeOf(filter, isAsked ? (asked[askedIndex] ?? '') : filter.value)

    if (complete === null) {
      return { ok: false, askedIndex: isAsked ? askedIndex : -1 }
    }

    filters.push(complete)

    if (isAsked) {
      askedIndex += 1
    }
  }

  return { ok: true, filters }
}

/**
 * The symbols of the operators: the text the console's filter card writes in parentheses. It is close to code, so it is
 * not translated (the same rule as the builder's operators).
 */
export const OP_SYMBOLS: { [op in QuickOp]: string } = {
  eq: '==',
  ne: '!=',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
  in: 'in',
  not_in: 'not-in',
  array_contains: 'array-contains',
  array_contains_any: 'array-contains-any',
}

/**
 * The short texts of a quick query: `name == ?` (an asked value), `status in ["a", "b"]`, `order by createdAt desc`,
 * `limit 50`. Used by the list and the pills. The same style as the condition pills of the old query history, and not
 * translated for the same reason.
 */
export function describeQuick(query: Pick<QuickQuery, 'filters' | 'sorts' | 'limit'>): string[] {
  const parts: string[] = []

  for (const filter of query.filters) {
    parts.push(`${filter.field} ${OP_SYMBOLS[filter.op]} ${filter.ask === true ? '?' : valueLabel(filter)}`)
  }

  for (const sort of query.sorts) {
    parts.push(`order by ${sort.field} ${sort.direction}`)
  }

  if (query.limit !== undefined) {
    parts.push(`limit ${query.limit}`)
  }

  return parts
}

/**
 * The title of a pill or row: the name, the short texts (`describeQuick`) and the reason it cannot run, one per line.
 * Long names and list values are cut off in pills and rows, so all of it can be read here (2026-10-27 QA).
 */
export function quickTitle(name: string, parts: string[], why: string | null): string {
  return [name, ...parts, ...(why === null ? [] : [why])].join('\n')
}

/**
 * Where the quick query lives: `project · database · collection` (the console's IDs as they are, including
 * `(default)`). An old entry without a collection has the first two. Not translated.
 */
export function quickPlaceLabel(query: Pick<QuickQuery, 'project' | 'database' | 'collection'>): string {
  return [query.project, query.database, ...(query.collection === undefined ? [] : [query.collection])].join(' · ')
}

/**
 * The text of a stored value: strings in quotes, lists in brackets (used by `describeQuick` and automatic naming). If
 * it cannot be read, the text as typed.
 */
export function valueLabel(filter: QuickFilter): string {
  const complete = completeOf(filter, filter.value)

  if (complete === null) {
    return filter.value
  }

  const labels = complete.values.map((value) => {
    switch (value.type) {
      case 'string':
        return JSON.stringify(value.value)
      case 'number':
        return value.raw
      case 'boolean':
        return String(value.value)
      default:
        return 'null'
    }
  })

  return isListOp(filter.op) ? `[${labels.join(', ')}]` : (labels[0] ?? '')
}
