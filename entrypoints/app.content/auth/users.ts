import type { AuthUserRecord } from '../../../utils/authUsers'
import type { TimestampFormat } from '../../../utils/exportOptions'
import { formatTimestamp } from '../firestore/value'

// The users table of Authentication > Users: how basic scrapes it, and how advanced turns a record into a row
// (2026-09-29).
//
// **The column names in the file are fixed English** (not translated). The console's headers change with the console's
// language (measured: `Identifier` in the English console, a Korean word in the Korean one), so using that text as
// column names would give the same user a different file each time the language changes. So columns are found by **the
// class of the cell** (`cdk-column-*`), **not by the header text**: that name does not depend on the language (measured
// in Korean and English).
//
// The names come from the Admin SDK's `UserRecord` (`uid`, `photoURL`, `customClaims`, `providerData`, `creationTime`,
// `lastSignInTime` and `lastRefreshTime` of metadata, `tokensValidAfterTime`, the enrolled factors of `multiFactor`),
// because developers have seen those names most. However, **metadata and multiFactor are flattened by one level, and
// times are ISO 8601 UTC** (UserRecord is nested and its times are `toUTCString()` text). basic and advanced use **the
// same name for a column with the same meaning** (`uid`, `disabled`, `providers`, `creationTime`, `lastSignInTime`).
// What differs is the value: basic has the text the console drew (dates in the console's language, providers as the
// names of the icons), advanced has the original values the console received (ISO 8601 UTC, provider IDs). It is the
// same relation as between basic and advanced in the Firestore export.

/** The users table: the one table inside the console's `<user-table>` (measured: this screen has only one table). */
const USERS_TABLE_SELECTOR = 'user-table table'

/** The columns of a basic row, in the order they go into the file (UID first, since it is the key of the row). */
export const AUTH_BASIC_COLUMNS = ['uid', 'identifier', 'disabled', 'providers', 'creationTime', 'lastSignInTime']

/**
 * The columns of an advanced row, in the order they go into the file. In JSON, **a column without a value is left out
 * of the row** (like the Admin SDK; `providers` and `providerData` are always there, as `[]` when empty). In CSV every
 * row has all these columns in this order (a missing value is an empty cell): if the header changed with the users that
 * happen to be in it, the column mappings of spreadsheets and mailing tools would break on every export (the same
 * reason as withAllColumns in pipelineEntity.ts).
 */
export const AUTH_ADVANCED_COLUMNS = [
  'uid',
  'email',
  'emailVerified',
  'displayName',
  'phoneNumber',
  'photoURL',
  'disabled',
  'providers',
  'creationTime',
  'lastSignInTime',
  'lastRefreshTime',
  'tokensValidAfterTime',
  'passwordUpdatedTime',
  'expirationTime',
  'customClaims',
  'providerData',
  'multiFactor',
]

export type AuthUsersRow = { [key: string]: unknown }

/**
 * The rows of the one page drawn in the table now (basic). A line without a UID cell (such as the placeholder line of
 * an empty result) is not a row.
 *
 * - `uid`: the text of the UID cell.
 * - `identifier`: the text of the identifier cell (`.identifier-text`: an email, a phone number, or the name the
 *   console draws). The badge is outside it.
 * - `disabled`: whether the identifier cell has a badge (`fire-chip`). **The only badge observed is 'Disabled'**
 *   (translated in the Korean console; 2026-09-29: unverified, anonymous and second-factor users had no badge). If the
 *   console adds another badge, this check reads that user as disabled.
 * - `providers`: the `aria-label`s of the provider icons (`Email`, `Google`, `Phone`, `Github`; they were in English in
 *   the Korean console too). There are only icons, no text.
 * - `creationTime`, `lastSignInTime`: the text of the two date cells as is (a date in the console's language, no time).
 *   `''` when empty.
 *
 * It goes in the `scrap` slot of `streamQueryResult` and does not use the argument (ScrapeTrace): no verdict samples
 * are made from Auth rows.
 */
export function scrapAuthUsersTable(): AuthUsersRow[] {
  const table = document.querySelector(USERS_TABLE_SELECTOR)

  if (!table) {
    throw new Error('no users table')
  }

  const rows: AuthUsersRow[] = []

  for (const tr of table.querySelectorAll(':scope > tbody > tr')) {
    const row = readAuthUserRow(tr)

    if (row) {
      rows.push(row)
    }
  }

  return rows
}

/**
 * Turns one row of the table (`<tr>`) into a basic row; null if it has no UID cell. The scrape and the user details
 * card (UserDetails.tsx) share it: the card reads the row again on click to see whether it matches the record.
 */
export function readAuthUserRow(tr: Element): AuthUsersRow | null {
  const uidCell = tr.querySelector(':scope > .cdk-column-uid')

  if (!uidCell) {
    return null
  }

  const identifierCell = tr.querySelector(':scope > .cdk-column-identifier')

  return {
    uid: textOf(uidCell),
    identifier: textOf(identifierCell?.querySelector('.identifier-text')),
    disabled: Boolean(identifierCell?.querySelector('.mat-cell-wrapper > fire-chip')),
    providers: [...tr.querySelectorAll(':scope > .cdk-column-providers auth-provider-icon')].flatMap((icon) => {
      const label = icon.getAttribute('aria-label')?.trim()
      return label ? [label] : []
    }),
    creationTime: textOf(tr.querySelector(':scope > .cdk-column-created-at')),
    lastSignInTime: textOf(tr.querySelector(':scope > .cdk-column-last-login')),
  }
}

/**
 * Whether the table has rows. For an empty result (no user matches the search) the tbody is empty and the whole
 * paginator disappears (measured). Without a table it is 'unknown', and when we do not know, Export stays enabled (the
 * same rule as useResultPresence in Firestore).
 */
export function readAuthUsersPresence(): 'rows' | 'empty' | 'unknown' {
  const table = document.querySelector(USERS_TABLE_SELECTOR)

  if (!table) {
    return 'unknown'
  }

  return table.querySelector(':scope > tbody > tr > .cdk-column-uid') ? 'rows' : 'empty'
}

/**
 * The project ID in the console URL (`/project/{p}/authentication/users`, including the `/u/1/` prefix). It is half of
 * the key used to find a record, so that in a tab that showed another project before, the same UID does not point to a
 * different user. The console calls the user lookup with this ID (measured: `projects/{p}` in the path is the same).
 */
export function projectOfConsoleUrl(url: URL): string | null {
  const segments = url.pathname.split('/')
  const index = segments.indexOf('project')
  const project = index === -1 ? undefined : segments[index + 1]

  if (!project) {
    return null
  }

  try {
    return decodeURIComponent(project)
  } catch {
    return null
  }
}

/**
 * Whether a received record matches **that row on the screen now**. The disabled badge and the record's `disabled` must
 * agree. If the identifier cell looks like an email, it must equal the record's email (or, if there is none, one of the
 * providers' emails), ignoring case; if it looks like a phone number, it must equal the phone number of the record (or
 * of a provider). **A record without that value is a mismatch too** (so that a forged record cannot get past the check
 * by leaving out the email). If the identifier is neither (anonymous and so on), only the badge is checked. A mismatch
 * means the record is stale or someone else's: the console redrew only that row of the table without calling the lookup
 * again, or the message was forged. The check exists so that such values are not exported silently (useApp waits
 * briefly and looks again).
 */
export function recordMatchesRow(record: AuthUserRecord, row: AuthUsersRow): boolean {
  if ((record.disabled === true) !== (row.disabled === true)) {
    return false
  }

  const identifier = typeof row.identifier === 'string' ? row.identifier : ''
  const providers = record.providerUserInfo ?? []

  if (identifier.includes('@')) {
    const wanted = identifier.toLowerCase()
    const emails = [record.email, ...providers.map((provider) => provider.email)]

    return emails.some((email) => email !== undefined && email.toLowerCase() === wanted)
  }

  if (PHONE_PATTERN.test(identifier)) {
    return [record.phoneNumber, ...providers.map((provider) => provider.phoneNumber)].includes(identifier)
  }

  return true
}

/** The shape of a phone number in the identifier cell (the console drew E.164 as is, measured `+15005550401`). */
const PHONE_PATTERN = /^\+\d+$/

/**
 * Turns one record into an advanced row. The column order is exactly AUTH_ADVANCED_COLUMNS. It does not throw: a value
 * it cannot convert stays as the original text.
 */
export function authUserEntity(record: AuthUserRecord): AuthUsersRow {
  const providers = record.providerUserInfo ?? []
  const row: AuthUsersRow = { uid: record.localId }

  setIf(row, 'email', record.email)
  row.emailVerified = record.emailVerified === true
  setIf(row, 'displayName', record.displayName)
  setIf(row, 'phoneNumber', record.phoneNumber)
  setIf(row, 'photoURL', record.photoUrl)
  row.disabled = record.disabled === true
  row.providers = providers.map((provider) => provider.providerId)
  // INFO: The unit differs per time field (measured, and per the REST documentation): createdAt, lastLoginAt and
  // passwordUpdatedAt are epoch **milliseconds** (passwordUpdatedAt was a number in the response), validSince is text
  // in epoch **seconds**, and lastRefreshAt, expireTime and the enrolledAt of mfaInfo are RFC 3339 text.
  setIf(row, 'creationTime', isoOfEpoch(record.createdAt, 1))
  setIf(row, 'lastSignInTime', isoOfEpoch(record.lastLoginAt, 1))
  setIf(row, 'lastRefreshTime', isoOfText(record.lastRefreshAt))
  setIf(row, 'tokensValidAfterTime', isoOfEpoch(record.validSince, 1000))
  // 2026-09-30: two values that are not in the console's table but are in the response (added together with the user
  // details card). The Admin SDK has no such fields, so the names follow the `…Time` ones above.
  setIf(row, 'passwordUpdatedTime', isoOfEpoch(record.passwordUpdatedAt, 1))
  setIf(row, 'expirationTime', isoOfText(record.expireTime))
  setIf(row, 'customClaims', claimsOf(record.customAttributes))
  row.providerData = providers.map((provider) => {
    const item: AuthUsersRow = { providerId: provider.providerId }

    setIf(item, 'uid', provider.rawId)
    setIf(item, 'email', provider.email)
    setIf(item, 'displayName', provider.displayName)
    setIf(item, 'photoURL', provider.photoUrl)
    setIf(item, 'phoneNumber', provider.phoneNumber)

    return item
  })

  if (record.mfaInfo && record.mfaInfo.length > 0) {
    row.multiFactor = record.mfaInfo.map((factor) => {
      const item: AuthUsersRow = {}

      setIf(item, 'uid', factor.mfaEnrollmentId)
      setIf(item, 'factorId', factorIdOf(factor))
      setIf(item, 'displayName', factor.displayName)
      setIf(item, 'enrollmentTime', isoOfText(factor.enrolledAt))
      setIf(item, 'phoneNumber', factor.phoneInfo)
      setIf(item, 'email', factor.emailAddress)

      return item
    })
  }

  return row
}

/**
 * The time columns of an advanced row: the six that `authUserEntity` writes as ISO 8601 UTC. The `enrollmentTime` of
 * each `multiFactor` entry is a time too.
 */
const AUTH_TIME_COLUMNS = [
  'creationTime',
  'lastSignInTime',
  'lastRefreshTime',
  'tokensValidAfterTime',
  'passwordUpdatedTime',
  'expirationTime',
]

/**
 * Applies the timestamp format of the export options to the times of an advanced row (2026-10-10,
 * `appliedAuthTimestampFormat` in utils/exportOptions.ts). The rule is the same `formatTimestamp` as for Firestore
 * timestamps: the `toISOString()` text of `authUserEntity` has the same shape as a wire timestamp, so it is read as is
 * (with `unixMillis` it becomes exactly the epoch milliseconds of the record). Text that cannot be read (original text
 * that could not be converted) stays as is.
 *
 * Why this is not in `authUserEntity`: the user details card and its JSON copy use that function too, and those two are
 * not exports (the same rule by which the Panel view's JSON copy does not follow the value formats). So only the export
 * goes through this extra step. With `iso` it returns the given row as is.
 */
export function formatAuthUserTimes(entity: AuthUsersRow, format: TimestampFormat): AuthUsersRow {
  if (format === 'iso') {
    return entity
  }

  const next: AuthUsersRow = { ...entity }

  for (const column of AUTH_TIME_COLUMNS) {
    const value = next[column]

    if (typeof value === 'string') {
      next[column] = formatTimestamp(value, format)
    }
  }

  if (Array.isArray(next.multiFactor)) {
    next.multiFactor = next.multiFactor.map((factor: AuthUsersRow) =>
      typeof factor.enrollmentTime === 'string'
        ? { ...factor, enrollmentTime: formatTimestamp(factor.enrollmentTime, format) }
        : factor,
    )
  }

  return next
}

/**
 * An advanced row whose record is missing or stale: it keeps **only the values that mean the same in both files**
 * (`uid`, `disabled`, and, if the identifier cell looks like an email or a phone number, that value as `email` or
 * `phoneNumber`). Putting the screen's date text or icon names into the advanced columns would mix two vocabularies in
 * one column (ISO and `2026. 8. 24.`, `password` and `Email`). That UID goes into the error file (useApp).
 */
export function authFallbackEntity(row: AuthUsersRow): AuthUsersRow {
  const identifier = typeof row.identifier === 'string' ? row.identifier : ''
  const entity: AuthUsersRow = { uid: row.uid }

  if (identifier.includes('@')) {
    entity.email = identifier
  } else if (PHONE_PATTERN.test(identifier)) {
    entity.phoneNumber = identifier
  }

  entity.disabled = row.disabled === true

  return entity
}

function factorIdOf(factor: NonNullable<AuthUserRecord['mfaInfo']>[number]): string | undefined {
  if (factor.phoneInfo !== undefined) {
    return 'phone'
  }

  if (factor.totp) {
    return 'totp'
  }

  return factor.emailAddress !== undefined ? 'email' : undefined
}

/**
 * Turns epoch text (`scale` 1 for milliseconds, 1000 for seconds) into ISO 8601 UTC. If it is not a number or is out of
 * range, the original text stays: a value that cannot be read is neither dropped nor a reason to throw (the same rule
 * as the editor export).
 */
function isoOfEpoch(text: string | undefined, scale: number): string | undefined {
  if (text === undefined) {
    return undefined
  }

  if (!/^\d+$/.test(text)) {
    return text
  }

  const date = new Date(Number(text) * scale)

  return Number.isFinite(date.getTime()) ? date.toISOString() : text
}

/**
 * Turns RFC 3339 text into ISO 8601 UTC (the same instant, only the notation is unified). If it cannot be read, returns
 * the original text.
 */
function isoOfText(text: string | undefined): string | undefined {
  if (text === undefined) {
    return undefined
  }

  const date = new Date(text)

  return Number.isFinite(date.getTime()) ? date.toISOString() : text
}

/**
 * Custom claims: REST gives them as JSON text. An object is returned as an object; if it cannot be read, the original
 * text is returned as is.
 */
function claimsOf(text: string | undefined): unknown {
  if (text === undefined) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? parsed : text
  } catch {
    return text
  }
}

function setIf(row: AuthUsersRow, key: string, value: unknown): void {
  if (value !== undefined) {
    row[key] = value
  }
}

function textOf(element: Element | null | undefined): string {
  return element?.textContent?.trim() ?? ''
}
