import { describe, expect, it } from 'vitest'

import { AUTH_ADVANCED_COLUMNS } from '../entrypoints/app.content/auth/users'
import {
  AUTH_TABLE_COLUMNS,
  AUTH_USERS_TABLE_KEY,
  toAuthUsersTable,
  toggleAuthTableColumn,
} from '../utils/authUsersTable'
import { CLOUD_BACKUP_SETTINGS_KEYS } from '../utils/cloudBackup'
import { MESSAGES } from '../utils/i18n/messages'

// The stored shape of the columns added to the Authentication > Users table (2026-12-10, utils/authUsersTable.ts). The
// key and the column names are a contract from the moment they ship: the stored value and the settings document in the
// cloud use these words.

describe('the authUsersTable contract', () => {
  it('the key and the columns to choose from: the fields only the user details card had, in the order of the card', () => {
    expect(AUTH_USERS_TABLE_KEY).toBe('authUsersTable')
    expect(AUTH_TABLE_COLUMNS).toEqual([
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
    ])
    // The names are the column names of an advanced row: the value of the cell is read from that row.
    for (const column of AUTH_TABLE_COLUMNS) {
      expect(AUTH_ADVANCED_COLUMNS).toContain(column)
    }
    // Fields already in the console's table are not something to choose.
    for (const shown of ['uid', 'providers', 'creationTime', 'lastSignInTime', 'disabled']) {
      expect(AUTH_TABLE_COLUMNS).not.toContain(shown)
    }
  })

  it('does not trust the stored value: only known columns, without duplicates, in the order of the list', () => {
    expect(toAuthUsersTable(undefined)).toEqual({ columns: [] })
    expect(toAuthUsersTable(null)).toEqual({ columns: [] })
    expect(toAuthUsersTable(['email'])).toEqual({ columns: [] })
    expect(toAuthUsersTable({ columns: 'email' })).toEqual({ columns: [] })
    expect(
      toAuthUsersTable({ columns: ['multiFactor', 'email', 'nope', 'email', 3, 'displayName'], future: true }),
    ).toEqual({ columns: ['displayName', 'email', 'multiFactor'] })
  })

  it('keeps the order of the list whenever a column is added or removed', () => {
    expect(toggleAuthTableColumn([], 'customClaims')).toEqual(['customClaims'])
    expect(toggleAuthTableColumn(['customClaims'], 'email')).toEqual(['email', 'customClaims'])
    expect(toggleAuthTableColumn(['email', 'customClaims'], 'email')).toEqual(['customClaims'])
  })

  it('is a settings key of cloud save', () => {
    expect(CLOUD_BACKUP_SETTINGS_KEYS).toContain(AUTH_USERS_TABLE_KEY)
  })

  it('all nine languages have the button names and the column header names', () => {
    for (const [locale, messages] of Object.entries(MESSAGES)) {
      for (const key of ['columns', 'expand', 'collapse'] as const) {
        expect(messages.authTable[key], `${locale} authTable.${key}`).not.toBe('')
      }

      for (const column of AUTH_TABLE_COLUMNS) {
        expect(messages.authUserDetails[column], `${locale} authUserDetails.${column}`).not.toBe('')
      }
    }
  })
})
