// **Quick queries** (since 2026-10-23). A frequently used sort and filter is kept under one name, and in three places
// of the console (the filter card of the Panel view, the query builder box, the Enterprise query editor) **two or three
// presses run that query.** Examples: to look at the newest first often, [Filter → "Newest first"]; to filter by name
// often, [Filter → "Name search" → type the name]. So a value can be saved (fixed, as in `Newest first`) or **asked for
// at run time** (`ask`, as in `Name search`).
//
// They are **per project, database and collection** (2026-11-02: a quick query made in project A, database B,
// collection C does not show in the A/B/D collection; before that, they were per project and database). Collections are
// told apart by **ID** (the last segment of the path, `quickCollectionOf`): the panel header has only the ID, a
// collection group in the query builder is an ID too, and a subcollection has a different path for each parent
// document. Entries made before that have no `collection`. We do not know where they were made, so they are not hidden
// and still show in every collection of that database.
//
// **One quick query is used in all three places, and it is turned off where the place cannot do its shape** (some quick
// queries are off in the filter of the Panel view). `firestore/quickQuery/support.ts` decides what works where (the
// console's filter card has only one field and one condition, measured 2026-10-23).
//
// **Up to 1 per install is free, and beyond that is paid** (3 on 2026-10-23, 1 since 2026-11-17). The number counts all
// projects together: `storage.local` is the install. Only **creating** is blocked: even if the license ends or the free
// number goes down, what was already made still runs and can be edited and deleted. However, since 2026-11-20, when a
// free user changes the active project of the Google permission features, the quick queries of the previous project are
// deleted (after a warning). Since 2026-12-13, only those of the new active project are kept
// (`removeQuickQueriesExcept`).
//
// **It is not `sync`**: field names and values are the user's data, so they are not spread over the whole browser
// account (the same reason as for the old query history). Events carry only the fact that one was run, and which way.
// **While a Google account is signed in to Firexport** (cloud save, 2026-11-03, utils/cloudBackup.ts), the saved entries
// go as they are to Firexport's Firestore, under the email path of that account, in plain text. Without a sign-in they
// go nowhere.
//
// **The key name (`quickQueries`) and the field names of the entries are a contract from the moment they ship**:
// changing them would make existing quick queries silently disappear. Entries of an unknown shape are hidden when
// reading (entry by entry, so that the list does not become empty) and left as stored when writing, because another
// build may use the same storage (a development profile, a rolled-back release). A failed read for the screen is an
// empty list, while writes (create, edit, delete) throw, including for the read inside them: the user who pressed has
// to see the result, and writing after taking a failed read for an empty list would delete every quick query
// (2026-10-27 QA).
//
// **Writes line up across tabs** (Web Locks `firexport:quickQueries`; all tabs of the console's origin see the same
// lock). get/set of storage.local is not atomic (the same reason as in analytics/queue.ts), so when writes of two tabs
// overlapped within one round trip, one of them was lost (measured 2026-10-27). Without Web Locks it writes without a
// lock. An incognito window shares storage.local but has its own locks.

export const QUICK_QUERIES_KEY = 'quickQueries'

/** The number that can be made without a license: per install, all projects together. */
export const FREE_QUICK_QUERY_LIMIT = 1

/**
 * The maximum number of characters of a name. It was 40 at first, but names made by rules (autoName.ts, joining the
 * conditions, sort and limit) were cut and lost the limit. Rule-based names were removed on 2026-12-10 (now the user
 * types it, or the console's Gemini makes it in 1 to 4 words). It is not reduced, because long names are already saved.
 * Pills and the rows of the box use an ellipsis when it does not fit (style.scss).
 */
export const QUICK_QUERY_NAME_MAX = 60

/**
 * Condition operators: the ten that both the query builder and the panel filter have (measured 2026-10-23). The names
 * are the same text as in the editor builder (`FilterOp` in editorQuery.ts), so its code generator is used as it is.
 */
export const QUICK_OPS = [
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'in',
  'not_in',
  'array_contains',
  'array_contains_any',
] as const

export type QuickOp = (typeof QUICK_OPS)[number]

/**
 * Value types: the four of the query builder (string, boolean, number, null; measured). The panel filter has no null
 * (support.ts).
 */
export const QUICK_VALUE_TYPES = ['string', 'number', 'boolean', 'null'] as const

export type QuickValueType = (typeof QUICK_VALUE_TYPES)[number]

export type QuickFilter = {
  field: string
  op: QuickOp
  type: QuickValueType
  /**
   * The text exactly as the user typed it, by the same rules as the condition field of the editor builder (a list
   * operator has text separated by commas, boolean is `'true'` or `'false'`, null is not looked at). With `ask` it is
   * empty.
   */
  value: string
  /** Asks for the value at run time. Present only when on, as `true`. */
  ask?: true
}

export type QuickSort = { field: string; direction: 'asc' | 'desc' }

export type QuickQuery = {
  /**
   * A random value. When cloud save is on, it is the key that identifies the same quick query across devices (merging
   * with the remote, `mergeForPush` in utils/cloudBackup.ts).
   */
  id: string
  /** The project id in the console URL. */
  project: string
  /** `(default)` or the id of a named database. The `-default-` in the URL is turned into `(default)`. */
  database: string
  /**
   * The collection ID (`quickCollectionOf`). If missing, it was made before 2026-11-02 and shows in every collection of
   * that database.
   */
  collection?: string
  name: string
  /** Joined with AND. */
  filters: QuickFilter[]
  /** The earlier one takes precedence. */
  sorts: QuickSort[]
  /**
   * Without it, the query builder and editor use 100 (`DEFAULT_LIMIT` in editorQuery, the console's default). It does
   * not inherit the limit of the place: with a build that did, in the real console another quick query run after a
   * `limit 2` one showed only 2 results (run.ts). The panel card has no limit field: the panel drops the limit and runs
   * (since 2026-11-17; before that, a quick query with a limit could not run in the panel).
   */
  limit?: number
  /** epoch ms. It is the order of the list (the one made first comes first). */
  createdAt: number
}

/**
 * What the form passes on creating or editing. The place (`project`, `database`, `collection`), `id` and `createdAt`
 * are added by the side that saves.
 */
export type QuickQueryDraft = Pick<QuickQuery, 'name' | 'filters' | 'sorts' | 'limit'>

/**
 * Turns the stored value into a list. Entries of an unknown shape are dropped, and of those with the same `id` only the
 * first is kept.
 */
export function toQuickQueries(stored: unknown): QuickQuery[] {
  if (!Array.isArray(stored)) {
    return []
  }

  const seen = new Set<string>()
  const queries: QuickQuery[] = []

  for (const item of stored) {
    const query = toQuickQuery(item)

    if (query === null || seen.has(query.id)) {
      continue
    }

    seen.add(query.id)
    queries.push(query)
  }

  return queries
}

function toQuickQuery(item: unknown): QuickQuery | null {
  if (typeof item !== 'object' || item === null) {
    return null
  }

  const { id, project, database, collection, name, filters, sorts, limit, createdAt } = item as {
    [key: string]: unknown
  }

  if (
    typeof id !== 'string' ||
    id === '' ||
    typeof project !== 'string' ||
    typeof database !== 'string' ||
    (collection !== undefined && (typeof collection !== 'string' || collection === '')) ||
    typeof name !== 'string' ||
    !Array.isArray(filters) ||
    !Array.isArray(sorts) ||
    (limit !== undefined && !isLimit(limit)) ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt)
  ) {
    return null
  }

  const quickFilters: QuickFilter[] = []

  for (const filter of filters) {
    const parsed = toFilter(filter)

    if (parsed === null) {
      return null
    }

    quickFilters.push(parsed)
  }

  const quickSorts: QuickSort[] = []

  for (const sort of sorts) {
    const parsed = toSort(sort)

    if (parsed === null) {
      return null
    }

    quickSorts.push(parsed)
  }

  return {
    id,
    project,
    database,
    ...(collection === undefined ? {} : { collection: collection as string }),
    name,
    filters: quickFilters,
    sorts: quickSorts,
    ...(limit === undefined ? {} : { limit: limit as number }),
    createdAt,
  }
}

function toFilter(item: unknown): QuickFilter | null {
  if (typeof item !== 'object' || item === null) {
    return null
  }

  const { field, op, type, value, ask } = item as { [key: string]: unknown }

  if (
    typeof field !== 'string' ||
    !(QUICK_OPS as readonly unknown[]).includes(op) ||
    !(QUICK_VALUE_TYPES as readonly unknown[]).includes(type) ||
    typeof value !== 'string'
  ) {
    return null
  }

  return {
    field,
    op: op as QuickOp,
    type: type as QuickValueType,
    value,
    // A value that is not a boolean is not read as 'on' (the same rule as in exportOptions.ts).
    ...(ask === true ? { ask: true as const } : {}),
  }
}

function toSort(item: unknown): QuickSort | null {
  if (typeof item !== 'object' || item === null) {
    return null
  }

  const { field, direction } = item as { [key: string]: unknown }

  if (typeof field !== 'string' || (direction !== 'asc' && direction !== 'desc')) {
    return null
  }

  return { field, direction }
}

/** A safe integer of 1 or more: the shape that the limit field of the query builder accepts. */
export function isLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export async function readQuickQueries(): Promise<QuickQuery[]> {
  try {
    const stored = await browser.storage.local.get(QUICK_QUERIES_KEY)

    return toQuickQueries(stored?.[QUICK_QUERIES_KEY])
  } catch (e) {
    console.log(e)
    return []
  }
}

/**
 * The collection ID of a path: its last segment. `/users` → `users`, `users/u1/posts` → `posts`, `posts` of a
 * collection group → `posts`. Null if empty. Whether it is a document path is not checked: that is up to the caller
 * (the collection field of the editor checks first with `sourceIssue` of editorQuery).
 */
export function quickCollectionOf(path: string): string | null {
  const segments = path
    .trim()
    .split('/')
    .filter((segment) => segment !== '')

  return segments[segments.length - 1] ?? null
}

/**
 * The place being looked at. `collection` is the collection ID, or null when it is not known (the query builder has no
 * scope, the collection field of the editor is empty).
 */
export type QuickQueryWhere = { project: string; database: string; collection: string | null }

function isHere(query: QuickQuery, where: QuickQueryWhere): boolean {
  return (
    query.project === where.project &&
    query.database === where.database &&
    (query.collection === undefined || query.collection === where.collection)
  )
}

/**
 * Only those of the collection being looked at and old entries without a collection (see the header comment), in the
 * order they were made. When the collection is not known, only old entries.
 */
export function quickQueriesOf(queries: QuickQuery[], where: QuickQueryWhere | null): QuickQuery[] {
  if (where === null) {
    return []
  }

  return queries.filter((query) => isHere(query, where))
}

/**
 * Those outside the place being looked at: other collections, projects and databases. The free number counts these too
 * (`canCreateQuickQuery`), so when it is used up, this shows where they are (decided 2026-10-27). If the place cannot
 * be read (null), all of them.
 */
export function quickQueriesElsewhere(queries: QuickQuery[], where: QuickQueryWhere | null): QuickQuery[] {
  return queries.filter((query) => where === null || !isHere(query, where))
}

/**
 * Whether one more can be made: always with a license, otherwise when the quick queries on this device (all projects)
 * are fewer than the free number. It is pure. Editing does not look at this: what was made stays the user's even if the
 * plan changes.
 */
export function canCreateQuickQuery(total: number, isLicensed: boolean): boolean {
  return isLicensed || total < FREE_QUICK_QUERY_LIMIT
}

/**
 * There is no quick query to edit: it was deleted in another tab while the form was open. Pressing again gives the same
 * result, so the form does not tell the user to try again.
 */
export class QuickQueryGoneError extends Error {
  constructor() {
    super('quick query not found')
    this.name = 'QuickQueryGoneError'
  }
}

const WRITE_LOCK = 'firexport:quickQueries'

/**
 * Runs one read-modify-write inside the lock between tabs (see the header comment). Without Web Locks (tests on Node
 * 22) it just runs.
 */
async function withWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks

  if (!locks) {
    return task()
  }

  return locks.request(WRITE_LOCK, task)
}

/**
 * The base for writing: the stored array as it is (including unknown entries). **Throws on failure** (unlike
 * `readQuickQueries`). An empty array if it is not an array.
 */
async function readStoredItems(): Promise<unknown[]> {
  const stored = await browser.storage.local.get(QUICK_QUERIES_KEY)
  const items = stored?.[QUICK_QUERIES_KEY]

  return Array.isArray(items) ? items : []
}

/**
 * Adds entries loaded from the cloud save (2026-11-03, app.content/cloudBackupVisit.ts). Reads the stored array inside
 * the lock and adds at the end only the entries whose `id` is not there yet, **exactly as received** (including fields
 * and shapes unknown to this build, since another build may have made them). An entry whose `id` cannot be read is not
 * added. The free number is not checked: only creating is blocked. Returns the number added. **Throws on failure.**
 */
export async function mergeQuickQueries(items: unknown[]): Promise<number> {
  const idOf = (item: unknown) =>
    typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string'
      ? ((item as { id: string }).id as string)
      : ''

  return withWriteLock(async () => {
    const stored = await readStoredItems()
    const seen = new Set(stored.map(idOf))
    const added: unknown[] = []

    for (const item of items) {
      const id = idOf(item)

      if (id !== '' && !seen.has(id)) {
        seen.add(id)
        added.push(item)
      }
    }

    if (added.length > 0) {
      await browser.storage.local.set({ [QUICK_QUERIES_KEY]: [...stored, ...added] })
    }

    return added.length
  })
}

/**
 * Adds a new quick query at the end. **Throws on failure.** The free number is not checked here: the form knows the
 * license and blocks with `canCreateQuickQuery` (when `+` is pressed and on saving; the license has to be asked from
 * the background, which is not a job for a storage module).
 */
export async function addQuickQuery(
  where: { project: string; database: string; collection: string },
  draft: QuickQueryDraft,
  now: number = Date.now(),
): Promise<QuickQuery> {
  return withWriteLock(async () => {
    const items = await readStoredItems()
    const query: QuickQuery = {
      id: newQuickQueryId(),
      project: where.project,
      database: where.database,
      collection: where.collection,
      ...normalizeDraft(draft),
      createdAt: now,
    }

    await browser.storage.local.set({ [QUICK_QUERIES_KEY]: [...items, query] })

    return query
  })
}

/**
 * Edits one. The place (`project`, `database`, `collection`), `id`, `createdAt` and fields unknown to this build stay
 * as they are. What is edited is the entry shown in the list (the first readable entry with that `id`). If there is
 * none (deleted in another tab), `QuickQueryGoneError`.
 */
export async function updateQuickQuery(id: string, draft: QuickQueryDraft): Promise<void> {
  await withWriteLock(async () => {
    const items = await readStoredItems()
    const index = items.findIndex((item) => toQuickQuery(item)?.id === id)

    if (index === -1) {
      throw new QuickQueryGoneError()
    }

    const { limit: _limit, ...rest } = items[index] as { [key: string]: unknown }
    const next = [...items]

    next[index] = { ...rest, ...normalizeDraft(draft) }

    await browser.storage.local.set({ [QUICK_QUERIES_KEY]: next })
  })
}

/**
 * Deletes one (all readable entries with that `id`, so that a hidden duplicate does not come up instead). **Throws on
 * failure.**
 */
export async function removeQuickQuery(id: string): Promise<void> {
  await withWriteLock(async () => {
    const items = await readStoredItems()

    await browser.storage.local.set({ [QUICK_QUERIES_KEY]: items.filter((item) => toQuickQuery(item)?.id !== id) })
  })
}

/**
 * Deletes all quick queries except those of one project (background/google/projectSwitch.ts: when a free user changes
 * the active project, only those of the new active project are kept. On 2026-11-20 only those of the previous project
 * were deleted, and since 2026-12-13 all those of other projects are). It goes by the `project` field of the stored
 * entry: an entry of that project is kept even if its shape is unknown to this build, and an entry whose `project`
 * cannot be read is deleted. Returns the number deleted. **Throws on failure.** The remote is deleted separately
 * (`requestCloudPurgeExcept`; the usual upload removes only what this install sent).
 */
export async function removeQuickQueriesExcept(project: string): Promise<number> {
  return withWriteLock(async () => {
    const items = await readStoredItems()
    const kept = items.filter(
      (item) => typeof item === 'object' && item !== null && (item as { project?: unknown }).project === project,
    )

    if (kept.length !== items.length) {
      await browser.storage.local.set({ [QUICK_QUERIES_KEY]: kept })
    }

    return items.length - kept.length
  })
}

/**
 * Turns the text of the form into the shape to save: strips spaces around the name and fields, empties the value of a
 * condition with `ask`, and leaves out the key when there is no limit. The value text is not trimmed (leading and
 * trailing spaces are part of a string value; the same rule as `parseScalar` in editorQuery).
 */
export function normalizeDraft(draft: QuickQueryDraft): QuickQueryDraft {
  return {
    name: draft.name.trim(),
    filters: draft.filters.map((filter) =>
      filter.ask === true
        ? { field: filter.field.trim(), op: filter.op, type: filter.type, value: '', ask: true as const }
        : { field: filter.field.trim(), op: filter.op, type: filter.type, value: filter.value },
    ),
    sorts: draft.sorts.map((sort) => ({ field: sort.field.trim(), direction: sort.direction })),
    ...(draft.limit === undefined ? {} : { limit: draft.limit }),
  }
}

function newQuickQueryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

/**
 * Listens to changes made by another screen (created in one tab → the list in another tab). Calling the returned
 * function stops listening. Does nothing where `storage.onChanged` does not exist (the same as in exportOptions.ts).
 */
export function watchQuickQueries(listener: (queries: QuickQuery[]) => void): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handle = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = changes[QUICK_QUERIES_KEY]

    if (areaName === 'local' && change !== undefined) {
      listener(toQuickQueries(change.newValue))
    }
  }

  onChanged.addListener(handle)

  return () => {
    onChanged.removeListener(handle)
  }
}
