import { describe, expect, it } from 'vitest'

import {
  authColumnValue,
  authColumnsOf,
  chooseAuthField,
  defaultAuthChoices,
  isBasicAuthFile,
} from '../entrypoints/app.content/auth/import/columns'
import type { AuthFileColumn } from '../entrypoints/app.content/auth/import/columns'
import { AUTH_ADVANCED_COLUMNS, AUTH_BASIC_COLUMNS } from '../entrypoints/app.content/auth/users'
import { ImportParseError, parseImportFile } from '../entrypoints/app.content/import/parse'

// **This is a regression test.** Column recognition of the Authentication import
// (entrypoints/app.content/auth/import/columns.ts, 2026-10-12): a specification of new behavior. What it pins: aliases
// (case-insensitive: the names of our advanced export and the REST names of firebase-tools), columns that are known and
// dropped with the reason, the console dates of a basic file, one column per field, folding a flattened CSV back
// (claims with `looseCsvValue`, providers and second factors as text, numeric keys → array, own cell `[]`), and
// `{ "users": [] }`.

function columnsOf(text: string, name = 'x.csv') {
  const file = parseImportFile(text, name, { arrayKey: 'users' })

  return { file, columns: authColumnsOf(file) }
}

function summary(columns: AuthFileColumn[]) {
  return columns.map((column) => [column.name, column.suggested, column.skipReason])
}

describe('authColumnsOf: column → user field', () => {
  it('the columns of our advanced file become the fields of those names; the four that Firebase decides and providers are not imported, with the reason', () => {
    const header = AUTH_ADVANCED_COLUMNS.map((name) => `"${name}"`).join(',')
    const { columns } = columnsOf(`${header}\n"u1"${',""'.repeat(AUTH_ADVANCED_COLUMNS.length - 1)}`)

    expect(summary(columns)).toEqual([
      ['uid', 'uid', null],
      ['email', 'email', null],
      ['emailVerified', 'emailVerified', null],
      ['displayName', 'displayName', null],
      ['phoneNumber', 'phoneNumber', null],
      ['photoURL', 'photoURL', null],
      ['disabled', 'disabled', null],
      ['providers', 'skip', 'derived'],
      ['creationTime', 'creationTime', null],
      ['lastSignInTime', 'lastSignInTime', null],
      ['lastRefreshTime', 'skip', 'derived'],
      ['tokensValidAfterTime', 'skip', 'derived'],
      ['passwordUpdatedTime', 'skip', 'derived'],
      ['expirationTime', 'skip', 'derived'],
      ['customClaims', 'customClaims', null],
      ['providerData', 'providerData', null],
      ['multiFactor', 'multiFactor', null],
    ])
  })

  it('the { users: [...] } JSON of firebase-tools: takes REST names as aliases and drops password hashes with the reason', () => {
    const { file, columns } = columnsOf(
      JSON.stringify({
        users: [
          {
            localId: 'u1',
            email: 'a@x.test',
            passwordHash: 'aGFzaA==',
            salt: 'c2FsdA==',
            createdAt: '1787544969000',
            lastSignedInAt: '1788166800000',
            providerUserInfo: [],
            customAttributes: '{"role":"admin"}',
            mfaInfo: [],
            photoUrl: 'https://x.test/p.png',
          },
        ],
      }),
      'users.json',
    )

    expect(file.format).toBe('json')
    expect(file.rows).toHaveLength(1)
    expect(summary(columns)).toEqual([
      ['localId', 'uid', null],
      ['email', 'email', null],
      ['passwordHash', 'skip', 'password_hash'],
      ['salt', 'skip', 'password_hash'],
      ['createdAt', 'creationTime', null],
      ['lastSignedInAt', 'lastSignInTime', null],
      ['providerUserInfo', 'providerData', null],
      ['customAttributes', 'customClaims', null],
      ['mfaInfo', 'multiFactor', null],
      ['photoUrl', 'photoURL', null],
    ])
  })

  it('{ users: [...] } is read as an array only when that is the single key; with other keys it is read as an object keyed by UID and reported as the wrong shape', () => {
    expect(() => parseImportFile('{"users":[{"uid":"a"}],"x":1}', 'x.json', { arrayKey: 'users' })).toThrow(
      ImportParseError,
    )
    // Without the option it is the same as the Firestore import.
    expect(() => parseImportFile('{"users":[{"uid":"a"}]}', 'x.json')).toThrow(ImportParseError)
  })

  it('ignores case. With two aliases of the same field, picks only the first column. Unknown columns are not imported, with the reason', () => {
    const { columns } = columnsOf('UID,localId,EMAIL,nickname\na,b,c@x.test,d')

    expect(summary(columns)).toEqual([
      ['UID', 'uid', null],
      ['localId', 'skip', null],
      ['EMAIL', 'email', null],
      ['nickname', 'skip', 'unknown'],
    ])
  })

  it('a basic file (columns are AUTH_BASIC_COLUMNS): the two date columns in the language of the console are not imported from the start. The identifier goes to the identifier field', () => {
    const header = AUTH_BASIC_COLUMNS.join(',')
    const { columns } = columnsOf(`${header}\nu1,a@x.test,false,"[""Email""]","Aug 24, 2026","Aug 31, 2026"`)

    expect(isBasicAuthFile(AUTH_BASIC_COLUMNS)).toBe(true)
    expect(summary(columns)).toEqual([
      ['uid', 'uid', null],
      ['identifier', 'identifier', null],
      ['disabled', 'disabled', null],
      ['providers', 'skip', 'derived'],
      ['creationTime', 'skip', 'console_date'],
      ['lastSignInTime', 'skip', 'console_date'],
    ])
  })

  it('the count and the first value: empty cells are not counted', () => {
    const { columns } = columnsOf('uid,email\nu1,\nu2,b@x.test\nu3,c@x.test')
    const email = columns.find((column) => column.name === 'email')

    expect(email?.count).toBe(2)
    expect(email?.sample).toBe('b@x.test')
  })
})

describe('folding a flattened CSV back', () => {
  const CSV =
    'uid,customClaims,customClaims.role,customClaims.tier,customClaims.flags.beta,providerData,providerData.0.providerId,' +
    'providerData.0.uid,providerData.1.providerId,providerData.1.uid,multiFactor.0.uid,multiFactor.0.factorId,' +
    'multiFactor.0.phoneNumber,providers,providers.0\n' +
    'u1,,admin,2,true,,google.com,12345,github.com,0042,f1,phone,+15005550414,,google.com\n' +
    'u2,,,,,[],,,,,,,,[],'

  it('gathers into one parent that holds the child columns: the table has only the name of the parent', () => {
    const { columns } = columnsOf(CSV)

    expect(columns.map((column) => [column.name, column.parts.length, column.suggested])).toEqual([
      ['uid', 0, 'uid'],
      ['customClaims', 3, 'customClaims'],
      ['providerData', 4, 'providerData'],
      ['multiFactor', 3, 'multiFactor'],
      ['providers', 1, 'skip'],
    ])
  })

  it('claims leaves go through looseCsvValue (2 → number, true → boolean), a map with only numeric keys is an array, and provider leaves stay text (0042)', () => {
    const { file, columns } = columnsOf(CSV)
    const [first, second] = file.rows
    const column = (name: string) => columns.find((item) => item.name === name) as AuthFileColumn

    if (!first || !second) {
      throw new Error('two rows')
    }

    expect(JSON.parse(JSON.stringify(authColumnValue(first, column('customClaims'))))).toEqual({
      role: 'admin',
      tier: 2,
      flags: { beta: true },
    })
    expect(JSON.parse(JSON.stringify(authColumnValue(first, column('providerData'))))).toEqual([
      { providerId: 'google.com', uid: '12345' },
      { providerId: 'github.com', uid: '0042' },
    ])
    expect(JSON.parse(JSON.stringify(authColumnValue(first, column('multiFactor'))))).toEqual([
      { uid: 'f1', factorId: 'phone', phoneNumber: '+15005550414' },
    ])
    // A row that had nothing to flatten has the text of its own cell (`[]`), which the conversion reads as JSON. With
    // no cell at all, there is nothing.
    expect(authColumnValue(second, column('providerData'))).toBe('[]')
    expect(authColumnValue(second, column('customClaims'))).toBeUndefined()
  })

  it('does not fold keys with dots in a JSON file (flattening belongs to CSV)', () => {
    const { columns } = columnsOf('[{"uid":"a","customClaims.role":"x"}]', 'x.json')

    expect(columns.map((column) => [column.name, column.parts.length, column.skipReason])).toEqual([
      ['uid', 0, null],
      ['customClaims.role', 0, 'unknown'],
    ])
  })
})

describe('chooseAuthField: one column per field', () => {
  it('choosing a field that another column holds turns that column into not imported', () => {
    const { columns } = columnsOf('uid,mail,email\na,b@x.test,c@x.test')
    const choices = defaultAuthChoices(columns)

    expect([...choices]).toEqual([
      ['uid', 'uid'],
      ['mail', 'skip'],
      ['email', 'email'],
    ])

    const next = chooseAuthField(choices, 'mail', 'email')

    expect([...next]).toEqual([
      ['uid', 'uid'],
      ['mail', 'email'],
      ['email', 'skip'],
    ])
    // The Map that was passed in is unchanged.
    expect(choices.get('email')).toBe('email')
    // Several columns can be set to not imported.
    expect([...chooseAuthField(next, 'uid', 'skip')]).toEqual([
      ['uid', 'skip'],
      ['mail', 'email'],
      ['email', 'skip'],
    ])
  })
})
