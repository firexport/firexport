// Columns added to the Authentication > Users table (2026-12-10): information that only the user details card had can
// be seen right in the list. The setting is stored on the device and also in the cloud of the account. This file is the
// stored shape, which is a contract. Our columns box in the console (app.content/auth/table/) reads and writes it, and
// cloud save (utils/cloudBackup.ts) puts it in the settings document. That is why the key, the shape and the pure
// functions live here (the same as utils/listFields.ts for Panel view).
//
// **The columns to choose from are the fields only the user details card (app.content/auth/UserDetails.tsx) had**: the
// same names as the card (the column names of an advanced row, `AUTH_ADVANCED_COLUMNS` in auth/users.ts), in the order
// of the card. Fields already in the console's table (providers, created, last sign-in) are not offered. So the value
// holds **only fixed words**: it is not user data such as field names, so it is not separated by account and goes into
// the settings document as is (the same as the display settings, `displayOptions`).
//
// The columns are **always in the order of the list below** (not the order in which they were chosen). In the table
// they go after the console's UID column and before the actions cell.

/**
 * The key in `storage.local`, a contract from the moment it ships. The value is `{ columns: column name[] }`, and when
 * nothing is chosen the key itself is absent.
 */
export const AUTH_USERS_TABLE_KEY = 'authUsersTable'

/**
 * The Web Locks name that queues a write across tabs: if two read-modify-writes overlap, one of them is lost. Our
 * columns box in the console shares it with the clearing done when a Free user changes the active project
 * (background/google/projectSwitch.ts, 2026-12-13).
 */
export const AUTH_USERS_TABLE_WRITE_LOCK = 'firexport:authUsersTable'

/**
 * The columns to choose from, in the order of the table and the box. The names are the column names of an advanced row,
 * **a contract from the moment they ship** (the stored value uses these words).
 */
export const AUTH_TABLE_COLUMNS = [
  'displayName',
  'email',
  'emailVerified',
  'phoneNumber',
  'photoURL',
  'lastRefreshTime',
  'tokensValidAfterTime',
  'passwordUpdatedTime',
  'expirationTime',
  'customClaims',
  'multiFactor',
] as const

export type AuthTableColumn = (typeof AUTH_TABLE_COLUMNS)[number]

export type AuthUsersTable = { columns: readonly AuthTableColumn[] }

/**
 * Does not trust the stored value: only known column names, without duplicates, in the order of the list above. When it
 * is not an object, nothing is chosen.
 */
export function toAuthUsersTable(stored: unknown): AuthUsersTable {
  const record = isRecord(stored) ? stored : {}
  const picked: unknown[] = Array.isArray(record.columns) ? record.columns : []

  return { columns: AUTH_TABLE_COLUMNS.filter((column) => picked.includes(column)) }
}

/** The list with one column added or removed, in the order of the list above. A pure function. */
export function toggleAuthTableColumn(columns: readonly AuthTableColumn[], column: AuthTableColumn): AuthTableColumn[] {
  const next = columns.includes(column) ? columns.filter((name) => name !== column) : [...columns, column]

  return AUTH_TABLE_COLUMNS.filter((name) => next.includes(name))
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
