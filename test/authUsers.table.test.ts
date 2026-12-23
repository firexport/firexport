/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  AUTH_ADVANCED_COLUMNS,
  AUTH_BASIC_COLUMNS,
  authFallbackEntity,
  authUserEntity,
  projectOfConsoleUrl,
  readAuthUserRow,
  readAuthUsersPresence,
  recordMatchesRow,
  scrapAuthUsersTable,
} from '../entrypoints/app.content/auth/users'
import type { AuthUsersRow } from '../entrypoints/app.content/auth/users'
import { readAuthUserRecords } from '../utils/authUsers'
import type { AuthUserRecord } from '../utils/authUsers'

// **regression test** (2026-09-29, the Export of Authentication > Users). Not a characterization test: it is the
// specification of new behavior. It pins the rules by which entrypoints/app.content/auth/users.ts scrapes the user
// table into basic rows, reads whether there is a table, takes the project from the console URL, decides whether a
// stored record matches the row on screen, turns a record into an advanced row, and builds the fallback row when there
// is no record:
// - basic finds cells by their class (`cdk-column-*`) and keeps the text exactly as the console drew it (dates in the
//   console language, providers from the aria-label of the icon). The column order is AUTH_BASIC_COLUMNS. A line
//   without a UID cell is not a row.
// - advanced holds the original values the console received: times are ISO 8601 UTC (createdAt and lastLoginAt from
//   milliseconds, validSince from seconds, lastRefreshAt and enrolledAt from RFC 3339), custom claims are an object,
//   and providers and second factors use the Admin SDK names. A value that cannot be converted stays as its original
//   text, and nothing throws.
// - (2026-09-30) advanced got two more columns: `passwordUpdatedTime` (passwordUpdatedAt, epoch milliseconds → ISO) and
//   `expirationTime` (expireTime, RFC 3339 → ISO). They came in together with the user details card. The row of the
//   anonymous u15 now carries expirationTime: an expectation changed on purpose. Also, readAuthUserRow, which reads a
//   single row, became its own function (the card reads that row again when it is clicked), and it must give the same
//   row as scraping.
//
// Half of the input is **real**: the user table DOM captured on 2026-09-29 from the 67 seeded users of firexport-test,
// in the Korean console, on the second page (51–67) (test/fixtures/auth-users/users-page2.ko.html), and the body of the
// `accounts:query` response that filled that page (accounts-query-offset50.response.json). The response becomes records
// through readAuthUserRecords, the same as at runtime. A pass here does not mean that it works in the real console: the
// class and tag names are Google's, and this only pins how our code reads the shape we measured. The hand-made DOM is a
// reduced form of that real one.
//
// In happy-dom import.meta.url is not a path, so the fixtures are read with process.cwd(). Do not edit the fixtures.

function readFixture(name: string): string {
  return readFileSync(join(process.cwd(), 'test/fixtures/auth-users', name), 'utf8')
}

function realRecords(): AuthUserRecord[] {
  const records = readAuthUserRecords(JSON.parse(readFixture('accounts-query-offset50.response.json')))

  if (!records) {
    throw new Error('fixture has no userInfo')
  }

  return records
}

function recordOf(records: AuthUserRecord[], uid: string): AuthUserRecord {
  const record = records.find((item) => item.localId === uid)

  if (!record) {
    throw new Error(`no record ${uid}`)
  }

  return record
}

/**
 * One row of the same shape as the real one. The cells are in the real order too: identifier → providers → created →
 * last sign-in → UID.
 */
type RowSpec = {
  uid?: string
  identifier?: string
  disabled?: boolean
  providers?: string[]
  created?: string
  lastLogin?: string
}

function tr({
  uid,
  identifier = 'a@fx-seed.invalid',
  disabled = false,
  providers = [],
  created = '2026. 8. 24.',
  lastLogin = '2026. 8. 31.',
}: RowSpec): string {
  const chip = disabled
    ? '<fire-chip><div class="chip-content"><span class="content">사용 중지됨</span></div></fire-chip>'
    : ''
  const icons = providers.map((label) => `<auth-provider-icon aria-label="${label}"></auth-provider-icon>`).join('')
  const uidCell =
    uid === undefined ? '' : `<td class="cdk-cell cdk-column-uid"><div class="mat-cell-wrapper"> ${uid} </div></td>`

  return `<tr class="cdk-row">
    <td class="cdk-cell cdk-column-identifier"><div class="mat-cell-wrapper"><div class="auth-user-identifier-content"><div class="identifier-text"> ${identifier} </div></div>${chip}</div></td>
    <td class="cdk-cell cdk-column-providers"><div class="mat-cell-wrapper">${icons}</div></td>
    <td class="cdk-cell cdk-column-created-at"><div class="mat-cell-wrapper"> ${created} </div></td>
    <td class="cdk-cell cdk-column-last-login"><div class="mat-cell-wrapper"> ${lastLogin} </div></td>
    ${uidCell}
  </tr>`
}

function renderUserTable(rows: string[]): void {
  document.body.innerHTML = `<user-table><table><thead><tr><th>식별자</th></tr></thead><tbody>${rows.join('')}</tbody></table></user-table>`
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('scrapAuthUsersTable: the real table (Korean console, second page)', () => {
  beforeEach(() => {
    document.body.innerHTML = readFixture('users-page2.ko.html')
  })

  it('reads the 17 seeded users in screen order', () => {
    const rows = scrapAuthUsersTable()

    expect(rows).toHaveLength(17)
    expect(rows.map((row) => row.uid)).toEqual([
      'fx-seed-p49',
      'fx-seed-p50',
      'fx-seed-u01-verified',
      'fx-seed-u02-unverified',
      'fx-seed-u03-disabled',
      'fx-seed-u04-phone-only',
      'fx-seed-u05-google',
      'fx-seed-u06-multi',
      'fx-seed-u07-comma',
      'fx-seed-u08-unicode',
      'fx-seed-u09-long',
      'fx-seed-u10-no-name',
      'fx-seed-u11-photo',
      'fx-seed-u13-claims',
      'fx-seed-u14-mfa',
      'fx-seed-u15-anonymous',
      'fx-seed-u12-old',
    ])
  })

  it('the columns of every row are in the order of AUTH_BASIC_COLUMNS', () => {
    for (const row of scrapAuthUsersTable()) {
      expect(Object.keys(row)).toEqual(AUTH_BASIC_COLUMNS)
    }
  })

  it('dates are the text the console drew (console language, no time)', () => {
    const byUid = new Map(scrapAuthUsersTable().map((row) => [row.uid, row]))

    expect(byUid.get('fx-seed-p49')).toEqual({
      uid: 'fx-seed-p49',
      identifier: 'p49@fx-seed.invalid',
      disabled: false,
      providers: [],
      creationTime: '2026. 8. 24.',
      lastSignInTime: '2026. 8. 31.',
    })
    expect(byUid.get('fx-seed-u12-old')).toMatchObject({ creationTime: '2020. 1. 1.', lastSignInTime: '2020. 1. 2.' })
  })

  it('a row with the disabled badge is disabled, and the badge text does not get into the identifier', () => {
    const row = scrapAuthUsersTable().find((item) => item.uid === 'fx-seed-u03-disabled')

    expect(row).toEqual({
      uid: 'fx-seed-u03-disabled',
      identifier: 'u03@fx-seed.invalid',
      disabled: true,
      providers: [],
      creationTime: '2026. 8. 24.',
      lastSignInTime: '2026. 8. 31.',
    })
    expect(scrapAuthUsersTable().filter((item) => item.disabled === true)).toHaveLength(1)
  })

  it('for a phone user, the identifier is the E.164 number as is and the provider is the aria-label of the icon', () => {
    const byUid = new Map(scrapAuthUsersTable().map((row) => [row.uid, row]))

    expect(byUid.get('fx-seed-u04-phone-only')).toEqual({
      uid: 'fx-seed-u04-phone-only',
      identifier: '+15005550401',
      disabled: false,
      providers: ['Phone'],
      creationTime: '2026. 8. 24.',
      lastSignInTime: '2026. 8. 31.',
    })
    expect(byUid.get('fx-seed-u05-google')).toMatchObject({ identifier: 'u05@fx-seed.invalid', providers: ['Google'] })
    expect(byUid.get('fx-seed-u06-multi')).toMatchObject({
      identifier: 'u06@fx-seed.invalid',
      providers: ['Google', 'Github'],
    })
  })

  it('an anonymous user has the name the console drew (`(익명)` in Korean) and the Anonymous icon', () => {
    const row = scrapAuthUsersTable().find((item) => item.uid === 'fx-seed-u15-anonymous')

    expect(row).toEqual({
      uid: 'fx-seed-u15-anonymous',
      identifier: '(익명)',
      disabled: false,
      providers: ['Anonymous'],
      creationTime: '2026. 8. 24.',
      lastSignInTime: '2026. 8. 31.',
    })
  })

  it('readAuthUserRow gives the same row as scrapAuthUsersTable for every line: the card and scraping follow the same rules', () => {
    const scraped = scrapAuthUsersTable()
    const rows = [...document.querySelectorAll('user-table table > tbody > tr')]
      .map((row) => readAuthUserRow(row))
      .filter((row) => row !== null)

    expect(rows).toEqual(scraped)
    expect(rows).toHaveLength(17)
  })

  it('readAuthUserRow: the single row of the real u15', () => {
    const cell = [...document.querySelectorAll('user-table table > tbody > tr > .cdk-column-uid')].find(
      (td) => td.textContent?.trim() === 'fx-seed-u15-anonymous',
    )

    expect(cell?.parentElement).toBeTruthy()
    expect(readAuthUserRow(cell?.parentElement as Element)).toEqual({
      uid: 'fx-seed-u15-anonymous',
      identifier: '(익명)',
      disabled: false,
      providers: ['Anonymous'],
      creationTime: '2026. 8. 24.',
      lastSignInTime: '2026. 8. 31.',
    })
  })

  it('readAuthUsersPresence gives rows', () => {
    expect(readAuthUsersPresence()).toBe('rows')
  })

  it('judges that every real row matches its record in the response of that page', () => {
    const records = realRecords()

    for (const row of scrapAuthUsersTable()) {
      expect(recordMatchesRow(recordOf(records, String(row.uid)), row)).toBe(true)
    }
  })
})

describe('scrapAuthUsersTable: hand-made tables', () => {
  it('throws no users table when there is no user table', () => {
    expect(() => scrapAuthUsersTable()).toThrow('no users table')
  })

  it('a table outside user-table is not the user table', () => {
    document.body.innerHTML = `<table><tbody>${tr({ uid: 'x' })}</tbody></table>`

    expect(() => scrapAuthUsersTable()).toThrow('no users table')
  })

  it('an empty tbody gives an empty array', () => {
    renderUserTable([])

    expect(scrapAuthUsersTable()).toEqual([])
  })

  it('skips a line without a UID cell', () => {
    renderUserTable([
      tr({ uid: 'fx-a', identifier: 'a@fx-seed.invalid' }),
      tr({ identifier: 'placeholder' }),
      tr({ uid: 'fx-b', identifier: 'b@fx-seed.invalid' }),
    ])

    expect(scrapAuthUsersTable().map((row) => row.uid)).toEqual(['fx-a', 'fx-b'])
  })

  it('an empty last sign-in gives an empty string', () => {
    renderUserTable([tr({ uid: 'fx-a', lastLogin: '' })])

    expect(scrapAuthUsersTable()).toEqual([
      {
        uid: 'fx-a',
        identifier: 'a@fx-seed.invalid',
        disabled: false,
        providers: [],
        creationTime: '2026. 8. 24.',
        lastSignInTime: '',
      },
    ])
  })

  it('readAuthUserRow: null for a line without a UID cell, and reads only the given line when it has one', () => {
    renderUserTable([
      tr({ identifier: 'placeholder' }),
      tr({ uid: 'fx-b', identifier: 'b@fx-seed.invalid', disabled: true }),
    ])
    const [placeholder, row] = [...document.querySelectorAll('user-table tbody > tr')] as [Element, Element]

    expect(readAuthUserRow(placeholder)).toBeNull()
    expect(readAuthUserRow(row)).toEqual({
      uid: 'fx-b',
      identifier: 'b@fx-seed.invalid',
      disabled: true,
      providers: [],
      creationTime: '2026. 8. 24.',
      lastSignInTime: '2026. 8. 31.',
    })
  })

  it('readAuthUserRow: looks only at the direct child cells of the line (the values are the same even with the card host inside the actions cell)', () => {
    renderUserTable([tr({ uid: 'fx-a' })])
    const row = document.querySelector('user-table tbody > tr') as Element
    // Even if something shaped like another row gets inside, cells are looked up only with `:scope >`.
    const nested = document.createElement('td')
    nested.className = 'cdk-cell cdk-column-actions'
    nested.innerHTML = '<div><span class="cdk-column-uid">SHOULD-NOT-READ</span></div>'
    row.append(nested)

    expect(readAuthUserRow(row)).toMatchObject({ uid: 'fx-a' })
  })

  it('an icon with a missing or empty aria-label does not count as a provider', () => {
    renderUserTable([tr({ uid: 'fx-a', providers: ['Google', ' ', 'Github'] })])
    document
      .querySelector('.cdk-column-providers .mat-cell-wrapper')
      ?.append(document.createElement('auth-provider-icon'))

    expect(scrapAuthUsersTable().map((row) => row.providers)).toEqual([['Google', 'Github']])
  })
})

describe('readAuthUsersPresence: hand-made tables', () => {
  it('unknown when there is no table', () => {
    expect(readAuthUsersPresence()).toBe('unknown')
  })

  it('empty when the tbody is empty', () => {
    renderUserTable([])

    expect(readAuthUsersPresence()).toBe('empty')
  })

  it('empty when there are only lines without a UID cell', () => {
    renderUserTable([tr({ identifier: 'placeholder' })])

    expect(readAuthUsersPresence()).toBe('empty')
  })

  it('rows when at least one line has a UID cell', () => {
    renderUserTable([tr({ uid: 'fx-a' })])

    expect(readAuthUsersPresence()).toBe('rows')
  })
})

describe('projectOfConsoleUrl', () => {
  it('takes p from /project/{p}/authentication/users', () => {
    expect(
      projectOfConsoleUrl(new URL('https://console.firebase.google.com/project/firexport-test/authentication/users')),
    ).toBe('firexport-test')
  })

  it('gives the same result with a /u/1/ prefix', () => {
    expect(
      projectOfConsoleUrl(
        new URL('https://console.firebase.google.com/u/1/project/firexport-test/authentication/users'),
      ),
    ).toBe('firexport-test')
  })

  it('decodes % encoding', () => {
    expect(
      projectOfConsoleUrl(new URL('https://console.firebase.google.com/project/my%2Dproj/authentication/users')),
    ).toBe('my-proj')
  })

  it('gives null for invalid % encoding', () => {
    expect(
      projectOfConsoleUrl(new URL('https://console.firebase.google.com/project/bad%E0%A4/authentication/users')),
    ).toBe(null)
  })

  it('gives null when the project segment is missing or nothing follows it', () => {
    expect(projectOfConsoleUrl(new URL('https://console.firebase.google.com/'))).toBe(null)
    expect(projectOfConsoleUrl(new URL('https://console.firebase.google.com/project'))).toBe(null)
    expect(projectOfConsoleUrl(new URL('https://console.firebase.google.com/project//authentication/users'))).toBe(null)
  })
})

describe('AUTH_ADVANCED_COLUMNS', () => {
  // Changed on purpose on 2026-09-30: passwordUpdatedTime and expirationTime were added after tokensValidAfterTime. The
  // CSV header has this order.
  it('the columns of the advanced file and their order', () => {
    expect(AUTH_ADVANCED_COLUMNS).toEqual([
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
    ])
  })
})

describe('authUserEntity: records of the real response', () => {
  it('the columns of every user follow the order of AUTH_ADVANCED_COLUMNS, and providers and providerData are always arrays', () => {
    const records = realRecords()

    expect(records).toHaveLength(17)

    for (const record of records) {
      const entity = authUserEntity(record)
      const keys = Object.keys(entity)

      expect(keys.every((key) => AUTH_ADVANCED_COLUMNS.includes(key))).toBe(true)
      expect(keys).toEqual(AUTH_ADVANCED_COLUMNS.filter((column) => keys.includes(column)))
      expect(Array.isArray(entity.providers)).toBe(true)
      expect(Array.isArray(entity.providerData)).toBe(true)
      expect(typeof entity.emailVerified).toBe('boolean')
      expect(typeof entity.disabled).toBe('boolean')
    }
  })

  it('the whole row of one email user: createdAt and lastLoginAt go to ISO from milliseconds, validSince from seconds', () => {
    expect(authUserEntity(recordOf(realRecords(), 'fx-seed-p49'))).toEqual({
      uid: 'fx-seed-p49',
      email: 'p49@fx-seed.invalid',
      emailVerified: true,
      displayName: '페이징 49',
      disabled: false,
      providers: [],
      creationTime: '2026-08-24T04:16:09.000Z',
      lastSignInTime: '2026-08-31T09:00:00.000Z',
      tokensValidAfterTime: '2026-09-29T07:23:40.000Z',
      providerData: [],
    })
  })

  it('the times of an old account follow the same rule', () => {
    expect(authUserEntity(recordOf(realRecords(), 'fx-seed-u12-old'))).toMatchObject({
      creationTime: '2020-01-01T00:00:00.000Z',
      lastSignInTime: '2020-01-02T00:00:00.000Z',
    })
  })

  it('a disabled user has disabled true', () => {
    expect(authUserEntity(recordOf(realRecords(), 'fx-seed-u03-disabled'))).toMatchObject({ disabled: true })
  })

  it('a phone user: phoneNumber, and rawId → uid in providerData', () => {
    const entity = authUserEntity(recordOf(realRecords(), 'fx-seed-u04-phone-only'))

    expect(Object.keys(entity)).not.toContain('email')
    expect(entity).toMatchObject({
      uid: 'fx-seed-u04-phone-only',
      phoneNumber: '+15005550401',
      providers: ['phone'],
      providerData: [{ providerId: 'phone', uid: '+15005550401', phoneNumber: '+15005550401' }],
    })
  })

  it('providers are IDs (not the names of the icons), and federatedId is not included', () => {
    const records = realRecords()

    expect(authUserEntity(recordOf(records, 'fx-seed-u05-google'))).toMatchObject({
      providers: ['google.com'],
      providerData: [{ providerId: 'google.com', uid: 'fx-seed-u05-raw', email: 'u05@fx-seed.invalid' }],
    })
    expect(authUserEntity(recordOf(records, 'fx-seed-u06-multi')).providerData).toEqual([
      { providerId: 'google.com', uid: 'fx-seed-u06-raw', email: 'u06@fx-seed.invalid' },
      { providerId: 'github.com', uid: 'fx-seed-u06-gh', email: 'u06@fx-seed.invalid' },
    ])
    expect(authUserEntity(recordOf(records, 'fx-seed-u06-multi')).providers).toEqual(['google.com', 'github.com'])
  })

  it('photoUrl becomes photoURL', () => {
    expect(authUserEntity(recordOf(realRecords(), 'fx-seed-u11-photo'))).toMatchObject({
      photoURL: 'https://example.invalid/p.png',
    })
  })

  it('custom claims are an object, not a JSON string', () => {
    expect(authUserEntity(recordOf(realRecords(), 'fx-seed-u13-claims')).customClaims).toEqual({
      role: 'admin',
      tier: 2,
    })
  })

  it('second factor: the whole entry of multiFactor', () => {
    expect(authUserEntity(recordOf(realRecords(), 'fx-seed-u14-mfa')).multiFactor).toEqual([
      {
        uid: 'fx-seed-u14-factor',
        factorId: 'phone',
        displayName: '업무 전화',
        enrollmentTime: '2026-08-24T04:16:09.000Z',
        phoneNumber: '+15005550414',
      },
    ])
  })

  it('a user without a second factor has no multiFactor', () => {
    expect(Object.keys(authUserEntity(recordOf(realRecords(), 'fx-seed-p49')))).not.toContain('multiFactor')
  })

  // Changed on purpose on 2026-09-30: expireTime used to be left out. It is now the expirationTime column (after
  // tokensValidAfterTime).
  it('an anonymous user: the minimal row carries expireTime as expirationTime', () => {
    const entity = authUserEntity(recordOf(realRecords(), 'fx-seed-u15-anonymous'))

    expect(entity).toEqual({
      uid: 'fx-seed-u15-anonymous',
      emailVerified: false,
      disabled: false,
      providers: [],
      creationTime: '2026-08-24T04:16:09.000Z',
      lastSignInTime: '2026-08-31T09:00:00.000Z',
      tokensValidAfterTime: '2026-09-29T07:23:40.000Z',
      expirationTime: '2026-10-29T07:23:40.089Z',
      providerData: [],
    })
    expect(Object.keys(entity)).toEqual([
      'uid',
      'emailVerified',
      'disabled',
      'providers',
      'creationTime',
      'lastSignInTime',
      'tokensValidAfterTime',
      'expirationTime',
      'providerData',
    ])
  })

  it('in the real data only the row of u15 has expirationTime, and no row has passwordUpdatedTime (it is not in this capture)', () => {
    const entities = realRecords().map((record) => authUserEntity(record))

    expect(entities.filter((entity) => 'expirationTime' in entity).map((entity) => entity.uid)).toEqual([
      'fx-seed-u15-anonymous',
    ])
    expect(entities.filter((entity) => 'passwordUpdatedTime' in entity)).toEqual([])
  })
})

describe('authUserEntity: hand-made records', () => {
  it('with only localId, there are only uid, emailVerified, disabled, providers and providerData', () => {
    expect(authUserEntity({ localId: 'fx-a' })).toEqual({
      uid: 'fx-a',
      emailVerified: false,
      disabled: false,
      providers: [],
      providerData: [],
    })
  })

  it('unreadable claims stay as their original text', () => {
    expect(authUserEntity({ localId: 'fx-a', customAttributes: '{role:admin' }).customClaims).toBe('{role:admin')
  })

  it('JSON claims that are not an object stay as their original text too', () => {
    for (const text of ['"admin"', '42', 'true', 'null']) {
      expect(authUserEntity({ localId: 'fx-a', customAttributes: text }).customClaims).toBe(text)
    }
  })

  it('an epoch string that is not a number stays as its original text and does not throw', () => {
    for (const text of ['abc', '-5', '1.5', '1e3', ' 1787544969000', '']) {
      expect(() => authUserEntity({ localId: 'fx-a', createdAt: text, validSince: text })).not.toThrow()
      expect(authUserEntity({ localId: 'fx-a', createdAt: text, validSince: text })).toMatchObject({
        creationTime: text,
        tokensValidAfterTime: text,
      })
    }
  })

  it('an epoch outside the range of Date stays as its original text and does not throw', () => {
    const huge = '99999999999999999999'
    // Seconds are multiplied by 1000 (×1000), so a number that is in range as milliseconds can overflow too (9e15 >
    // 8.64e15).
    const hugeSeconds = '9000000000000'
    const record: AuthUserRecord = { localId: 'fx-a', createdAt: huge, lastLoginAt: huge, validSince: hugeSeconds }

    expect(() => authUserEntity(record)).not.toThrow()
    expect(authUserEntity(record)).toMatchObject({
      creationTime: huge,
      lastSignInTime: huge,
      tokensValidAfterTime: hugeSeconds,
    })
  })

  it('passwordUpdatedAt goes from epoch milliseconds to ISO 8601 UTC, as passwordUpdatedTime', () => {
    expect(authUserEntity({ localId: 'fx-a', passwordUpdatedAt: '1788166800123' }).passwordUpdatedTime).toBe(
      '2026-08-31T09:00:00.123Z',
    )
    expect(authUserEntity({ localId: 'fx-a', passwordUpdatedAt: '0' }).passwordUpdatedTime).toBe(
      '1970-01-01T00:00:00.000Z',
    )
  })

  it('a passwordUpdatedAt that is not a number or is out of range stays as its original text and does not throw', () => {
    // The receiving side has already turned numbers into strings with String(), so decimals and exponent notation can
    // arrive here.
    for (const text of ['abc', '1.5', '1e21', '-5', '', '99999999999999999999']) {
      expect(() => authUserEntity({ localId: 'fx-a', passwordUpdatedAt: text })).not.toThrow()
      expect(authUserEntity({ localId: 'fx-a', passwordUpdatedAt: text }).passwordUpdatedTime).toBe(text)
    }
  })

  it('expireTime goes from RFC 3339 to ISO 8601 UTC (the same instant), as expirationTime', () => {
    expect(authUserEntity({ localId: 'fx-a', expireTime: '2026-10-29T16:23:40.089+09:00' }).expirationTime).toBe(
      '2026-10-29T07:23:40.089Z',
    )
    expect(authUserEntity({ localId: 'fx-a', expireTime: '2026-10-29T07:23:40Z' }).expirationTime).toBe(
      '2026-10-29T07:23:40.000Z',
    )
  })

  it('an unreadable expireTime stays as its original text and does not throw', () => {
    for (const text of ['soon', 'not a date', '']) {
      expect(() => authUserEntity({ localId: 'fx-a', expireTime: text })).not.toThrow()
      expect(authUserEntity({ localId: 'fx-a', expireTime: text }).expirationTime).toBe(text)
    }
  })

  it('without passwordUpdatedAt and expireTime, the row does not have the two columns', () => {
    const keys = Object.keys(authUserEntity({ localId: 'fx-a', createdAt: '1787544969000' }))

    expect(keys).not.toContain('passwordUpdatedTime')
    expect(keys).not.toContain('expirationTime')
  })

  it('lastRefreshAt goes from RFC 3339 to ISO 8601 UTC (the same instant)', () => {
    expect(authUserEntity({ localId: 'fx-a', lastRefreshAt: '2026-09-29T16:23:40.089+09:00' }).lastRefreshTime).toBe(
      '2026-09-29T07:23:40.089Z',
    )
    expect(authUserEntity({ localId: 'fx-a', lastRefreshAt: '2026-09-29T07:23:40Z' }).lastRefreshTime).toBe(
      '2026-09-29T07:23:40.000Z',
    )
  })

  it('an unreadable lastRefreshAt or enrolledAt stays as its original text', () => {
    const entity = authUserEntity({
      localId: 'fx-a',
      lastRefreshAt: 'yesterday',
      mfaInfo: [{ mfaEnrollmentId: 'f1', phoneInfo: '+1', enrolledAt: 'not a date' }],
    })

    expect(entity.lastRefreshTime).toBe('yesterday')
    expect(entity.multiFactor).toEqual([
      { uid: 'f1', factorId: 'phone', enrollmentTime: 'not a date', phoneNumber: '+1' },
    ])
  })

  it('factorId: TOTP gives totp, email gives email (the address goes in email), phone comes first, and with none of them it is left out', () => {
    const entity = authUserEntity({
      localId: 'fx-a',
      mfaInfo: [
        { mfaEnrollmentId: 't1', totp: true, enrolledAt: '2026-08-24T04:16:09Z' },
        { mfaEnrollmentId: 'e1', emailAddress: 'mfa@fx-seed.invalid' },
        { mfaEnrollmentId: 'p1', phoneInfo: '+15005550414', totp: true },
        { mfaEnrollmentId: 'n1', displayName: 'Name only' },
      ],
    })

    expect(entity.multiFactor).toEqual([
      { uid: 't1', factorId: 'totp', enrollmentTime: '2026-08-24T04:16:09.000Z' },
      { uid: 'e1', factorId: 'email', email: 'mfa@fx-seed.invalid' },
      { uid: 'p1', factorId: 'phone', phoneNumber: '+15005550414' },
      { uid: 'n1', displayName: 'Name only' },
    ])
  })

  it('an empty mfaInfo leaves multiFactor out', () => {
    expect(Object.keys(authUserEntity({ localId: 'fx-a', mfaInfo: [] }))).not.toContain('multiFactor')
  })

  it('photoUrl → photoURL, and in providers rawId → uid and photoUrl → photoURL, with the column order unchanged', () => {
    const entity = authUserEntity({
      localId: 'fx-a',
      photoUrl: 'https://example.invalid/a.png',
      phoneNumber: '+15005550401',
      displayName: 'A',
      email: 'a@fx-seed.invalid',
      emailVerified: true,
      disabled: true,
      lastRefreshAt: '2026-09-29T07:23:40Z',
      expireTime: '2026-10-29T07:23:40Z',
      passwordUpdatedAt: '1788166800123',
      customAttributes: '{"a":1}',
      providerUserInfo: [
        {
          providerId: 'google.com',
          rawId: 'g-raw',
          email: 'a@fx-seed.invalid',
          displayName: 'A G',
          photoUrl: 'https://example.invalid/g.png',
          phoneNumber: '+15005550401',
        },
      ],
    })

    expect(Object.keys(entity)).toEqual([
      'uid',
      'email',
      'emailVerified',
      'displayName',
      'phoneNumber',
      'photoURL',
      'disabled',
      'providers',
      'lastRefreshTime',
      'passwordUpdatedTime',
      'expirationTime',
      'customClaims',
      'providerData',
    ])
    expect(entity.photoURL).toBe('https://example.invalid/a.png')
    expect(entity.providerData).toEqual([
      {
        providerId: 'google.com',
        uid: 'g-raw',
        email: 'a@fx-seed.invalid',
        displayName: 'A G',
        photoURL: 'https://example.invalid/g.png',
        phoneNumber: '+15005550401',
      },
    ])
  })
})

describe('recordMatchesRow', () => {
  const row = (identifier: unknown, disabled = false): AuthUsersRow => ({ uid: 'fx-a', identifier, disabled })

  it('false when disabled differs, even if the identifier is the same', () => {
    expect(recordMatchesRow({ localId: 'fx-a', email: 'a@x.invalid', disabled: true }, row('a@x.invalid', false))).toBe(
      false,
    )
    expect(recordMatchesRow({ localId: 'fx-a', email: 'a@x.invalid' }, row('a@x.invalid', true))).toBe(false)
  })

  it('a missing disabled in the record counts as false', () => {
    expect(recordMatchesRow({ localId: 'fx-a', email: 'a@x.invalid' }, row('a@x.invalid', false))).toBe(true)
  })

  it('an identifier shaped like an email is compared with the email of the record, ignoring case', () => {
    expect(recordMatchesRow({ localId: 'fx-a', email: 'A@X.invalid' }, row('a@x.INVALID'))).toBe(true)
    expect(recordMatchesRow({ localId: 'fx-a', email: 'b@x.invalid' }, row('a@x.invalid'))).toBe(false)
  })

  // 2026-09-29 code review: the first version took a record **without** an email or phone number as a match, so a
  // forged record could dodge the check by leaving that field out. Now, when the identifier has that shape, the record
  // (or one of its providers) must hold the same value.
  it('false when the identifier is shaped like an email but neither the record nor a provider has that email', () => {
    expect(recordMatchesRow({ localId: 'fx-a' }, row('a@x.invalid'))).toBe(false)
    expect(
      recordMatchesRow({ localId: 'fx-a', providerUserInfo: [{ providerId: 'google.com' }] }, row('a@x.invalid')),
    ).toBe(false)
  })

  it('when the identifier is shaped like an email and the record has no email, compares with the email of the providers', () => {
    const record: AuthUserRecord = {
      localId: 'fx-a',
      providerUserInfo: [{ providerId: 'google.com', email: 'A@x.invalid' }],
    }

    expect(recordMatchesRow(record, row('a@x.invalid'))).toBe(true)
    expect(recordMatchesRow(record, row('b@x.invalid'))).toBe(false)
  })

  it('an identifier shaped like a phone number is compared exactly with the phone number of the record (or of a provider)', () => {
    expect(recordMatchesRow({ localId: 'fx-a', phoneNumber: '+15005550401' }, row('+15005550401'))).toBe(true)
    expect(recordMatchesRow({ localId: 'fx-a', phoneNumber: '+15005550402' }, row('+15005550401'))).toBe(false)
    expect(recordMatchesRow({ localId: 'fx-a' }, row('+15005550401'))).toBe(false)
    expect(
      recordMatchesRow(
        { localId: 'fx-a', providerUserInfo: [{ providerId: 'phone', phoneNumber: '+15005550401' }] },
        row('+15005550401'),
      ),
    ).toBe(true)
  })

  it('for an identifier shaped like neither an email nor a phone number (`(익명)` of an anonymous user), true when disabled matches', () => {
    const record: AuthUserRecord = { localId: 'fx-a', email: 'a@x.invalid', phoneNumber: '+15005550401' }

    expect(recordMatchesRow(record, row('(익명)'))).toBe(true)
    expect(recordMatchesRow(record, row('(익명)', true))).toBe(false)
    expect(recordMatchesRow(record, row(undefined))).toBe(true)
  })

  it('the real u03: a row whose badge is gone does not match the old record', () => {
    const record = recordOf(realRecords(), 'fx-seed-u03-disabled')

    expect(recordMatchesRow(record, row('u03@fx-seed.invalid', true))).toBe(true)
    expect(recordMatchesRow(record, row('u03@fx-seed.invalid', false))).toBe(false)
  })
})

describe('authFallbackEntity', () => {
  it('an identifier shaped like an email goes to email (in the order uid, email, disabled)', () => {
    const entity = authFallbackEntity({
      uid: 'fx-a',
      identifier: 'A@fx-seed.invalid',
      disabled: true,
      providers: ['Google'],
      creationTime: '2026. 8. 24.',
      lastSignInTime: '2026. 8. 31.',
    })

    expect(entity).toEqual({ uid: 'fx-a', email: 'A@fx-seed.invalid', disabled: true })
    expect(Object.keys(entity)).toEqual(['uid', 'email', 'disabled'])
  })

  it('an identifier shaped like a phone number goes to phoneNumber', () => {
    const entity = authFallbackEntity({ uid: 'fx-a', identifier: '+15005550401', disabled: false })

    expect(entity).toEqual({ uid: 'fx-a', phoneNumber: '+15005550401', disabled: false })
    expect(Object.keys(entity)).toEqual(['uid', 'phoneNumber', 'disabled'])
  })

  it('any other identifier gives only uid and disabled: screen text does not go into the advanced columns', () => {
    expect(
      authFallbackEntity({ uid: 'fx-a', identifier: '(익명)', disabled: false, providers: ['Anonymous'] }),
    ).toEqual({
      uid: 'fx-a',
      disabled: false,
    })
    expect(authFallbackEntity({ uid: 'fx-a', identifier: '+1 500 555', disabled: false })).toEqual({
      uid: 'fx-a',
      disabled: false,
    })
    expect(authFallbackEntity({ uid: 'fx-a', identifier: 42, disabled: 'true' })).toEqual({
      uid: 'fx-a',
      disabled: false,
    })
  })

  it('from rows of the real table', () => {
    document.body.innerHTML = readFixture('users-page2.ko.html')
    const byUid = new Map(scrapAuthUsersTable().map((item) => [item.uid, item]))

    expect(authFallbackEntity(byUid.get('fx-seed-u03-disabled') as AuthUsersRow)).toEqual({
      uid: 'fx-seed-u03-disabled',
      email: 'u03@fx-seed.invalid',
      disabled: true,
    })
    expect(authFallbackEntity(byUid.get('fx-seed-u04-phone-only') as AuthUsersRow)).toEqual({
      uid: 'fx-seed-u04-phone-only',
      phoneNumber: '+15005550401',
      disabled: false,
    })
    expect(authFallbackEntity(byUid.get('fx-seed-u15-anonymous') as AuthUsersRow)).toEqual({
      uid: 'fx-seed-u15-anonymous',
      disabled: false,
    })
  })
})
