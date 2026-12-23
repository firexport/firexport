import type { AuthTableColumn } from '../../../../utils/authUsersTable'
import type { Messages } from '../../../../utils/i18n/messages/en'
import type { AuthUsersRow } from '../users'

// The cell text of the added columns (2026-12-10). The values come from **the same row** as the user details card
// (UserDetails.tsx): the record this tab received, converted by the same function as the advanced file (authUserEntity
// in users.ts). Being one table cell, the text is reduced to one line:
//
// - No value gives an empty cell (the card's "None" is not repeated on every row). A missing record, or one that does
//   not match the row on screen, gives an empty cell too: we do not make up values.
// - Email verified is yes or no only when there is an email.
// - Times are the date in the console language down to the minute; the original value (ISO 8601 UTC) is the tooltip.
// - Custom claims are one line of JSON, with indented JSON in the tooltip. A second factor joins its method with the
//   number or email (the same order as the list on the card).

export type AuthCell = { text: string; title: string }

const EMPTY: AuthCell = { text: '', title: '' }

export function authCellOf(entity: AuthUsersRow | null, column: AuthTableColumn, t: Messages): AuthCell {
  if (entity === null) {
    return EMPTY
  }

  const labels = t.authUserDetails

  switch (column) {
    case 'displayName':
    case 'email':
    case 'phoneNumber':
    case 'photoURL':
      return plain(entity[column])
    case 'emailVerified':
      return typeof entity.email === 'string' ? plain(entity.emailVerified === true ? labels.yes : labels.no) : EMPTY
    case 'lastRefreshTime':
    case 'tokensValidAfterTime':
    case 'passwordUpdatedTime':
    case 'expirationTime':
      return time(entity[column], t.intl)
    case 'customClaims':
      return claims(entity.customClaims)
    case 'multiFactor':
      return factors(entity.multiFactor, t)
  }
}

function plain(value: unknown): AuthCell {
  return typeof value === 'string' && value !== '' ? { text: value, title: value } : EMPTY
}

function time(value: unknown, intl: string): AuthCell {
  return typeof value === 'string' ? { text: shortTime(value, intl), title: value } : EMPTY
}

function claims(value: unknown): AuthCell {
  if (value === undefined || value === null) {
    return EMPTY
  }

  // INFO: Claims that could not be read as an object arrive as their original text (claimsOf in users.ts).
  if (typeof value === 'string') {
    return plain(value)
  }

  return { text: JSON.stringify(value), title: JSON.stringify(value, null, 2) }
}

function factors(value: unknown, t: Messages): AuthCell {
  const list = Array.isArray(value) ? (value as AuthUsersRow[]) : []
  const labels = t.authUserDetails

  const parts = list.map((factor) => {
    const kind =
      factor.factorId === 'phone'
        ? labels.factorPhone
        : factor.factorId === 'totp'
          ? labels.factorTotp
          : factor.factorId === 'email'
            ? labels.factorEmail
            : null
    // When the app passes the number as the name, the name and the number are the same, so it is written only once (the
    // same as on the card).
    const details = [factor.displayName, factor.phoneNumber, factor.email].filter(
      (detail, position, all): detail is string => typeof detail === 'string' && all.indexOf(detail) === position,
    )

    return [kind, ...details].filter((part) => part !== null && part !== '').join(' ')
  })

  const text = parts.filter((part) => part !== '').join(', ')

  return text === '' ? EMPTY : { text, title: text }
}

const formatters = new Map<string, Intl.DateTimeFormat>()

/**
 * An ISO time as a date in the console language, down to the minute (in this device's time zone). The original text
 * when it cannot be read.
 */
function shortTime(iso: string, intl: string): string {
  const date = new Date(iso)

  if (!Number.isFinite(date.getTime())) {
    return iso
  }

  try {
    let format = formatters.get(intl)

    if (format === undefined) {
      format = new Intl.DateTimeFormat(intl, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
      formatters.set(intl, format)
    }

    return format.format(date)
  } catch {
    return iso
  }
}
