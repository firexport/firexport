import { GOOGLE_PROJECT_PATTERN } from './googleApi'

// The storage shape of the fields whose values are shown in the Panel view list (2026-12-10). It is a contract. The box
// in the console where they are chosen (app.content/firestore/listFields/selection.ts) reads and writes it, and cloud
// save (utils/cloudBackup.ts) includes it in the settings document. That is why the key, the shape and the pure
// functions are here (the same as utils/quickQuery.ts for quick queries).
//
// Collections are told apart by **ID** (the last segment of the path), for the same reason as quick queries (the header
// comment of utils/quickQuery.ts): a subcollection has a different path for each parent document, and what was chosen
// in `users/u1/orders` must also show in `users/u2/orders`. The text of a scope is
// `projects/{p}/databases/{db}/{collection ID}`. None of the three can contain `/`, so scopes cannot collide. The
// **order of choosing is the order in the row** (the order of the array).

/**
 * The key in `storage.local`, a contract from the moment it ships. The value is `{ [scope]: field names[] }`, and a
 * scope with nothing chosen has no key at all.
 */
export const LIST_FIELDS_KEY = 'panelListFields'

/**
 * The Web Locks name that lines up writes between tabs: when read-modify-writes overlap, one side's change is lost. The
 * box in the console where fields are chosen and the deletion when a free user changes the active project
 * (background/google/projectSwitch.ts, 2026-12-13) both use it.
 */
export const LIST_FIELDS_WRITE_LOCK = 'firexport:panelListFields'

/**
 * How many fields can be chosen for one collection (decided 2026-12-10). With three values in a row, a narrow panel
 * already cuts them off.
 */
export const MAX_LIST_FIELDS = 3

export type StoredListFields = { [scope: string]: string[] }

/** The text of a scope. null if the database is unknown (not the Data tab); nothing can be chosen then. */
export function listFieldsScopeOf(databasePrefix: string | null, collectionId: string): string | null {
  return databasePrefix === null || collectionId === '' ? null : `${databasePrefix}/${collectionId}`
}

/**
 * The project of a scope. Cloud save includes that project only in the settings document of the account that opened it
 * in the console (utils/cloudBackup.ts). null if the shape differs.
 */
export function listFieldsProjectOf(scope: string): string | null {
  const project = /^projects\/([^/]+)\/databases\/[^/]+\/[^/]+$/.exec(scope)?.[1]

  return project !== undefined && GOOGLE_PROJECT_PATTERN.test(project) ? project : null
}

/**
 * Does not trust the stored value: if it is not an object it counts as empty, and each scope keeps only strings,
 * without duplicates, up to the limit.
 */
export function toStoredListFields(raw: unknown): StoredListFields {
  const stored: StoredListFields = {}

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return stored
  }

  for (const [scope, fields] of Object.entries(raw)) {
    const normalized = Array.isArray(fields) ? normalizeListFields(fields) : []

    if (normalized.length > 0) {
      stored[scope] = normalized
    }
  }

  return stored
}

export function normalizeListFields(fields: readonly unknown[]): string[] {
  const unique: string[] = []

  for (const field of fields) {
    if (typeof field === 'string' && field !== '' && !unique.includes(field)) {
      unique.push(field)
    }
  }

  return unique.slice(0, MAX_LIST_FIELDS)
}
