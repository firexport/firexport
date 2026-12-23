import type { AuthUserInfo } from '../../../../utils/googleApi'
import type { ParsedFile } from '../../import/parse'
import { authColumnValue, isEmptyValue } from './columns'
import type { AuthColumnChoice, AuthFileColumn, AuthImportField } from './columns'
import { convertAuthUser, textOf } from './convert'
import type { AuthValueProblem } from './convert'

// Authentication import: from rows to the users to send (2026-10-12). A pure function. It takes what was chosen on
// screen (the field of each column, columns.ts) and gives **the users to send, the rows not to send with their
// reasons**, and the counts the screen should tell. run.ts does the sending.
//
// **Duplicates within the file are filtered out before sending**: UID, email (lowercase), phone number, and (provider,
// rawId). A duplicate within one request makes Identity Toolkit reject the whole request with 400
// (`DUPLICATE_LOCAL_ID`, `DUPLICATE_EMAIL`, `DUPLICATE_RAW_ID`; measured on the emulator 2026-10-12). The later row is
// not sent. The emulator did not reject two emails that differ only in case, but Firebase treats emails as
// case-insensitive, so they are compared in lowercase (prod rejected an email that differed only in case from that of
// an existing account with `email exists in other account in database`, 2026-10-13; two within one request were not
// measured on prod). **Prod did not reject a duplicate phone number either** (2026-10-13: a second account was created
// with the number of an existing account). Only duplicates within the file are filtered here.

/**
 * One user to send. `row` is the row number in the file (from 1). `resent`: a request carrying this user has failed
 * ambiguously before (run.ts).
 */
export type AuthPlannedUser = { row: number; uid: string; user: AuthUserInfo; resent?: boolean }

export type AuthProblemCode =
  | AuthValueProblem['code']
  | 'duplicate_uid'
  | 'duplicate_email'
  | 'duplicate_phone'
  | 'duplicate_provider'

/**
 * Why a row is not sent: a closed set. One row can have several (one for each wrong field). `uid` is the text of the
 * UID cell of that row (even when it is wrong, so that the row can be found), or null when there is none. `column` is
 * the column of the file that field was read from (the column table counts by it), and `claim` is the name of the
 * reserved claim.
 */
export type AuthRowProblem = {
  row: number
  uid: string | null
  code: AuthProblemCode
  field: AuthImportField | null
  column: string | null
  claim?: string
}

export type AuthPlan = {
  users: AuthPlannedUser[]
  problems: AuthRowProblem[]
  /** The number of rows that will not be sent. */
  skippedRows: number
  /**
   * Among the users to send, the number of users with dropped TOTP or email factors, users who go in as anonymous,
   * users with a time read in this browser's time zone, and users with a phone number. The last one is there **because
   * prod does not reject a phone number that already exists in the project** (measured 2026-10-13: sanityCheck rejects
   * emails and provider rawIds, but for a phone number it creates one more account with the same number). Only
   * duplicates within the file are filtered here; whether to look them up beforehand and block them is an open
   * decision.
   */
  notices: { droppedFactors: number; anonymous: number; localTime: number; phone: number }
  /**
   * No column was chosen for the UID field: every row is `uid_missing`. The screen asks the user to choose a column.
   */
  missingUid: boolean
}

/** The plan. Columns without a chosen field (`skip`) are not read. */
export function planAuthImport(
  file: ParsedFile,
  columns: AuthFileColumn[],
  choices: ReadonlyMap<string, AuthColumnChoice>,
): AuthPlan {
  const chosen: Array<{ column: AuthFileColumn; field: AuthImportField }> = []

  for (const column of columns) {
    const choice = choices.get(column.name) ?? 'skip'

    if (choice !== 'skip' && !chosen.some((item) => item.field === choice)) {
      chosen.push({ column, field: choice })
    }
  }

  const users: AuthPlannedUser[] = []
  const problems: AuthRowProblem[] = []
  const skipped = new Set<number>()
  const notices = { droppedFactors: 0, anonymous: 0, localTime: 0, phone: 0 }
  const seen = {
    uid: new Set<string>(),
    email: new Set<string>(),
    phone: new Set<string>(),
    provider: new Set<string>(),
  }

  file.rows.forEach((fileRow, index) => {
    const row = index + 1
    const values = new Map<AuthImportField, unknown>()
    const sources = new Map<AuthImportField, string>()

    for (const { column, field } of chosen) {
      const value = authColumnValue(fileRow, column)

      if (!isEmptyValue(value)) {
        values.set(field, value)
        sources.set(field, column.name)
      }
    }

    const uid = textOf(values.get('uid'))
    const result = convertAuthUser(values)

    if (!result.ok) {
      skipped.add(row)

      for (const problem of result.problems) {
        problems.push({
          row,
          uid,
          code: problem.code,
          field: problem.field,
          column: sources.get(problem.field) ?? null,
          ...('claim' in problem ? { claim: problem.claim } : {}),
        })
      }

      return
    }

    const { user, notes } = result
    const duplicate = duplicateOf(user, seen)

    if (duplicate !== null) {
      skipped.add(row)
      problems.push({ row, uid: user.localId, code: duplicate, field: null, column: null })
      return
    }

    remember(user, seen)
    users.push({ row, uid: user.localId, user })

    notices.droppedFactors += notes.droppedFactors > 0 ? 1 : 0
    notices.anonymous += notes.anonymous ? 1 : 0
    notices.localTime += notes.localTime ? 1 : 0
    notices.phone += user.phoneNumber !== undefined ? 1 : 0
  })

  return {
    users,
    problems,
    skippedRows: skipped.size,
    notices,
    missingUid: !chosen.some((item) => item.field === 'uid'),
  }
}

type Seen = { uid: Set<string>; email: Set<string>; phone: Set<string>; provider: Set<string> }

function duplicateOf(user: AuthUserInfo, seen: Seen): AuthProblemCode | null {
  if (seen.uid.has(user.localId)) {
    return 'duplicate_uid'
  }

  if (user.email !== undefined && seen.email.has(user.email.toLowerCase())) {
    return 'duplicate_email'
  }

  if (user.phoneNumber !== undefined && seen.phone.has(user.phoneNumber)) {
    return 'duplicate_phone'
  }

  for (const provider of user.providerUserInfo ?? []) {
    if (seen.provider.has(providerKey(provider))) {
      return 'duplicate_provider'
    }
  }

  return null
}

function remember(user: AuthUserInfo, seen: Seen): void {
  seen.uid.add(user.localId)

  if (user.email !== undefined) {
    seen.email.add(user.email.toLowerCase())
  }

  if (user.phoneNumber !== undefined) {
    seen.phone.add(user.phoneNumber)
  }

  for (const provider of user.providerUserInfo ?? []) {
    seen.provider.add(providerKey(provider))
  }
}

function providerKey(provider: { providerId: string; rawId: string }): string {
  return JSON.stringify([provider.providerId, provider.rawId])
}
