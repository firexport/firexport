import { looseCsvValue } from '../../firestore/import/fields'
import type { ImportRow, ParsedFile } from '../../import/parse'
import { AUTH_BASIC_COLUMNS } from '../users'

// Authentication import: from the columns of the file to user fields (2026-10-12, for the import of Authentication >
// Users). Pure functions.
//
// **The shape our own Auth export writes is the first reference** (auth/users.ts: advanced uses the names of the Admin
// SDK `UserRecord`, basic the cells on screen). The next is the JSON of firebase-tools `auth:export`
// (`{ "users": [ … ] }`, with the REST names `localId`, `createdAt`, `lastSignedInAt`, `providerUserInfo`). Fields are
// matched to column names case-insensitively through the aliases below. The user can choose a different field for each
// column (the column table in AuthImport.tsx). One field takes one column.
//
// - **Columns that are known and dropped** start as "Don't import" and show the reason: values Firebase sets by itself
//   (`providers`, which is the same thing as `providerData`, and `lastRefreshTime`, `tokensValidAfterTime`,
//   `passwordUpdatedTime`, `expirationTime`) and password hashes (`passwordHash`, `salt`: not accepted, see
//   `AuthUserInfo` in utils/googleApi.ts).
// - In a **basic file** (its columns equal `AUTH_BASIC_COLUMNS`), `creationTime` and `lastSignInTime` are date text in
//   the console language (`2026. 8. 24.`), so the time cannot be recovered. They start as "Don't import".
// - **A flattened CSV is folded back.** A CSV exported with the "Flatten" setting on has split columns such as
//   `customClaims.role`, `providerData.0.providerId` and `multiFactor.0.uid` (flattenInto in firestore/csv.ts: `.key`
//   for a map, `.0` for an array). Those columns are gathered into the one parent field. The parent's own column (the
//   value of rows that had nothing to flatten, such as `[]`) belongs to the same group. The leaves of claims are read
//   with `looseCsvValue` (it cannot tell `"2"` from `2`; the screen says so). The leaves of providers and second
//   factors stay as text: all of those fields are strings, so a rawId such as `12345` must not become a number. A claim
//   whose key contains `.`, or a numeric key such as `"0"`, makes the path ambiguous (a map with only numeric keys is
//   read as an array).

/**
 * The user fields: the values of the select in the column table. The names are the column names of our advanced export
 * and are not translated (they are the column names of the file).
 */
export const AUTH_IMPORT_FIELDS = [
  'uid',
  'email',
  'emailVerified',
  'displayName',
  'phoneNumber',
  'photoURL',
  'disabled',
  'creationTime',
  'lastSignInTime',
  'customClaims',
  'providerData',
  'multiFactor',
  'identifier',
] as const

export type AuthImportField = (typeof AUTH_IMPORT_FIELDS)[number]

export type AuthColumnChoice = AuthImportField | 'skip'

/**
 * Why a column starts out not imported. `derived`: Firebase sets it by itself; `password_hash`: a password hash;
 * `console_date`: the console's date text in a basic file; `unknown`: not a user field.
 */
export type AuthSkipReason = 'derived' | 'password_hash' | 'console_date' | 'unknown'

/** Column name (lowercase) → field. */
const FIELD_ALIASES: ReadonlyMap<string, AuthImportField> = new Map([
  ['uid', 'uid'],
  ['localid', 'uid'],
  ['email', 'email'],
  ['emailverified', 'emailVerified'],
  ['displayname', 'displayName'],
  ['phonenumber', 'phoneNumber'],
  ['photourl', 'photoURL'],
  ['disabled', 'disabled'],
  ['creationtime', 'creationTime'],
  ['createdat', 'creationTime'],
  ['lastsignintime', 'lastSignInTime'],
  ['lastloginat', 'lastSignInTime'],
  ['lastsignedinat', 'lastSignInTime'],
  ['customclaims', 'customClaims'],
  ['customattributes', 'customClaims'],
  ['providerdata', 'providerData'],
  ['provideruserinfo', 'providerData'],
  ['multifactor', 'multiFactor'],
  ['mfainfo', 'multiFactor'],
  ['identifier', 'identifier'],
])

/** Known columns that are dropped (lowercase) → reason. */
const KNOWN_SKIPS: ReadonlyMap<string, AuthSkipReason> = new Map([
  ['providers', 'derived'],
  ['lastrefreshtime', 'derived'],
  ['tokensvalidaftertime', 'derived'],
  ['passwordupdatedtime', 'derived'],
  ['expirationtime', 'derived'],
  ['passwordhash', 'password_hash'],
  ['salt', 'password_hash'],
])

/**
 * Parents that are folded back from a flattened CSV (lowercase). `providers` is a dropped column, but its flattened
 * pieces are gathered into one row too.
 */
const FOLDABLE = new Set([
  'customclaims',
  'customattributes',
  'providerdata',
  'provideruserinfo',
  'multifactor',
  'mfainfo',
  'providers',
])

/** Parents whose leaves are read with `looseCsvValue` (lowercase): only claims (see the header comment). */
const LOOSE_LEAVES = new Set(['customclaims', 'customattributes'])

/** One row of the column table. */
export type AuthFileColumn = {
  /**
   * The key and also the visible name: the column name of the file. For a folded column, its leading part
   * (`customClaims`).
   */
  name: string
  /** For a folded column, its flattened child columns (in file order). Otherwise an empty array. */
  parts: string[]
  /** The field chosen at first. */
  suggested: AuthColumnChoice
  /** Why it starts out not imported. Null when a field was chosen. */
  skipReason: AuthSkipReason | null
  /** The number of rows that have a value. */
  count: number
  /** The first value (for a folded column, the folded value). Undefined when there is none. */
  sample: unknown
}

/**
 * The column table of a file that was read. It gathers the columns to fold, suggests fields, and goes over the values
 * of the rows once for the count and the sample.
 */
export function authColumnsOf(file: ParsedFile): AuthFileColumn[] {
  const groups = new Map<string, string[]>()
  const order: string[] = []

  for (const name of file.columns) {
    const prefix = file.source === 'csv' ? foldPrefixOf(name) : null
    const key = prefix ?? name

    if (!groups.has(key)) {
      groups.set(key, [])
      order.push(key)
    }

    if (prefix !== null) {
      groups.get(key)?.push(name)
    }
  }

  const isBasic = isBasicAuthFile(order)
  const taken = new Set<AuthImportField>()
  const columns: AuthFileColumn[] = []

  for (const name of order) {
    const lower = name.toLowerCase()
    const parts = groups.get(name) ?? []
    let suggested: AuthColumnChoice = 'skip'
    let skipReason: AuthSkipReason | null = null
    const field = FIELD_ALIASES.get(lower)

    if (isBasic && (field === 'creationTime' || field === 'lastSignInTime')) {
      skipReason = 'console_date'
    } else if (KNOWN_SKIPS.has(lower)) {
      skipReason = KNOWN_SKIPS.get(lower) ?? null
    } else if (field === undefined) {
      skipReason = 'unknown'
    } else if (!taken.has(field)) {
      // INFO: When two columns are aliases of the same field (`uid` and `localId`), only the first is chosen; the later
      // one is "Don't import" without a reason.
      taken.add(field)
      suggested = field
    }

    const column: AuthFileColumn = { name, parts, suggested, skipReason, count: 0, sample: undefined }

    for (const row of file.rows) {
      const value = authColumnValue(row, column)

      if (isEmptyValue(value)) {
        continue
      }

      if (column.count === 0) {
        column.sample = value
      }

      column.count += 1
    }

    columns.push(column)
  }

  return columns
}

/** The fields chosen at first: column name → field. The screen holds this and the user changes it. */
export function defaultAuthChoices(columns: AuthFileColumn[]): Map<string, AuthColumnChoice> {
  return new Map(columns.map((column) => [column.name, column.suggested]))
}

/**
 * Chooses a field for a column. **One field takes one column**: if another column had that field, that column becomes
 * "Don't import" (if two columns were read into the same field, the screen would have no way to say which one wins).
 * Returns a new Map.
 */
export function chooseAuthField(
  choices: ReadonlyMap<string, AuthColumnChoice>,
  column: string,
  choice: AuthColumnChoice,
): Map<string, AuthColumnChoice> {
  const next = new Map(choices)

  if (choice !== 'skip') {
    for (const [name, current] of next) {
      if (current === choice && name !== column) {
        next.set(name, 'skip')
      }
    }
  }

  next.set(column, choice)

  return next
}

/**
 * A file whose columns equal `AUTH_BASIC_COLUMNS` (our basic export). A flattened `providers.0` is checked after
 * folding.
 */
export function isBasicAuthFile(columnNames: string[]): boolean {
  const names = new Set(columnNames)

  return names.size === AUTH_BASIC_COLUMNS.length && AUTH_BASIC_COLUMNS.every((name) => names.has(name))
}

/**
 * The value of that column in one row. For a folded column, the flattened pieces are built back into a map or an array;
 * a row without pieces gives the value of its own column (`[]` and so on, as text, which the screen reads as JSON). An
 * empty CSV cell is not in the row (parse.ts), so that column is undefined.
 */
export function authColumnValue(row: ImportRow, column: AuthFileColumn): unknown {
  if (column.parts.length === 0) {
    return row.fields.get(column.name)
  }

  const isLoose = LOOSE_LEAVES.has(column.name.toLowerCase())
  const entries: Array<[string[], unknown]> = []

  for (const part of column.parts) {
    const cell = row.fields.get(part)

    if (typeof cell === 'string') {
      entries.push([part.slice(column.name.length + 1).split('.'), isLoose ? looseCsvValue(cell) : cell])
    }
  }

  return entries.length > 0 ? unflatten(entries) : row.fields.get(column.name)
}

/** There is no value: it is not in the row (an empty CSV cell), or it is null or an empty string. */
export function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || value === ''
}

/** For a flattened piece column, the name of its parent (in the letter case used in the file), otherwise null. */
function foldPrefixOf(name: string): string | null {
  const dot = name.indexOf('.')

  if (dot <= 0 || dot === name.length - 1) {
    return null
  }

  const prefix = name.slice(0, dot)

  return FOLDABLE.has(prefix.toLowerCase()) ? prefix : null
}

/**
 * Turns a list of path segments → value into maps and arrays. A map whose keys are exactly `0`…`n-1` is an array (that
 * is how flattenInto flattens arrays). If the same place is both a leaf and a map, the map wins (our export does not
 * produce such columns).
 */
function unflatten(entries: Array<[string[], unknown]>): unknown {
  const root: Record<string, unknown> = Object.create(null)

  for (const [path, value] of entries) {
    let node = root

    for (const [index, segment] of path.entries()) {
      if (index === path.length - 1) {
        if (!isContainer(node[segment])) {
          node[segment] = value
        }

        break
      }

      if (!isContainer(node[segment])) {
        node[segment] = Object.create(null)
      }

      node = node[segment] as Record<string, unknown>
    }
  }

  return toArrays(root)
}

function isContainer(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === null
}

function toArrays(node: unknown): unknown {
  if (!isContainer(node)) {
    return node
  }

  const keys = Object.keys(node)

  if (keys.length > 0 && keys.every((key, index) => key === String(index))) {
    return keys.map((key) => toArrays(node[key]))
  }

  const object: Record<string, unknown> = Object.create(null)

  for (const key of keys) {
    object[key] = toArrays(node[key])
  }

  return object
}
