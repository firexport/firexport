import { describe, expect, it } from 'vitest'

import { authColumnsOf, chooseAuthField, defaultAuthChoices } from '../entrypoints/app.content/auth/import/columns'
import type { AuthColumnChoice } from '../entrypoints/app.content/auth/import/columns'
import { planAuthImport } from '../entrypoints/app.content/auth/import/plan'
import { jsonMapText } from '../entrypoints/app.content/firestore/util'
import { parseImportFile } from '../entrypoints/app.content/import/parse'

// **This is a regression test.** The plan of the Authentication import (entrypoints/app.content/auth/import/plan.ts,
// 2026-10-12): a specification of new behavior. What it pins: row numbers and reasons (a closed set, with field, column
// and UID), **duplicates within the file** (UID, lowercase email, phone number, (provider, rawId): the later row is not
// sent. A duplicate within one request blocks the whole request with a 400, measured on the emulator), not reading
// columns set to not imported, the counts of the notices, and the case without a UID column.

function planOf(
  text: string,
  name = 'x.csv',
  change?: (choices: Map<string, AuthColumnChoice>) => Map<string, AuthColumnChoice>,
) {
  const file = parseImportFile(text, name, { arrayKey: 'users' })
  const columns = authColumnsOf(file)
  const defaults = defaultAuthChoices(columns)

  return planAuthImport(file, columns, change ? change(defaults) : defaults)
}

describe('planAuthImport', () => {
  it('one user per row, with the row number and UID', () => {
    const plan = planOf('uid,email,disabled\nu1,a@x.test,false\nu2,b@x.test,true')

    expect(plan.users).toEqual([
      { row: 1, uid: 'u1', user: { localId: 'u1', email: 'a@x.test', disabled: false } },
      { row: 2, uid: 'u2', user: { localId: 'u2', email: 'b@x.test', disabled: true } },
    ])
    expect(plan.problems).toEqual([])
    expect(plan.skippedRows).toBe(0)
    expect(plan.missingUid).toBe(false)
  })

  it('a wrong value keeps its row from being sent and gives the reason with field, column and UID; one row can have several reasons', () => {
    const plan = planOf('localId,mail,phone\nu1,bad,+1 555\n,c@x.test,', 'x.csv', (choices) =>
      chooseAuthField(chooseAuthField(choices, 'mail', 'email'), 'phone', 'phoneNumber'),
    )

    expect(plan.users).toEqual([])
    expect(plan.problems).toEqual([
      { row: 1, uid: 'u1', code: 'value_invalid', field: 'email', column: 'mail' },
      { row: 1, uid: 'u1', code: 'value_invalid', field: 'phoneNumber', column: 'phone' },
      { row: 2, uid: null, code: 'uid_missing', field: 'uid', column: null },
    ])
    expect(plan.skippedRows).toBe(2)
  })

  it('a reserved claim carries its name', () => {
    const plan = planOf('[{"uid":"u1","customClaims":{"sub":"x"}}]', 'x.json')

    expect(plan.problems).toEqual([
      { row: 1, uid: 'u1', code: 'claims_reserved', field: 'customClaims', column: 'customClaims', claim: 'sub' },
    ])
  })

  it('duplicates within the file: a UID, an email that differs only in case, a phone number or the same (provider, rawId) keeps the later row from being sent', () => {
    const plan = planOf(
      JSON.stringify([
        {
          uid: 'u1',
          email: 'A@x.test',
          phoneNumber: '+15550001111',
          providerData: [{ providerId: 'google.com', uid: 'g1' }],
        },
        { uid: 'u1', email: 'z@x.test' },
        { uid: 'u2', email: 'a@X.test' },
        { uid: 'u3', phoneNumber: '+15550001111' },
        { uid: 'u4', providerData: [{ providerId: 'google.com', uid: 'g1' }] },
        // The same rawId does not collide if the provider is different.
        { uid: 'u5', providerData: [{ providerId: 'github.com', uid: 'g1' }] },
      ]),
      'x.json',
    )

    expect(plan.users.map((user) => user.uid)).toEqual(['u1', 'u5'])
    expect(plan.problems).toEqual([
      { row: 2, uid: 'u1', code: 'duplicate_uid', field: null, column: null },
      { row: 3, uid: 'u2', code: 'duplicate_email', field: null, column: null },
      { row: 4, uid: 'u3', code: 'duplicate_phone', field: null, column: null },
      { row: 5, uid: 'u4', code: 'duplicate_provider', field: null, column: null },
    ])
    expect(plan.skippedRows).toBe(4)
  })

  it('a JSON map (the map of our export, keyed by UID) keeps the order of the file: UIDs that look like integers do not move to the front, and the earlier row stays', () => {
    // Review (2026-10-12): `Object.entries` moved '10' and '9' to the front, so row numbers did not match the file, and
    // 'b', the first row of the file, was left out as 'same email as an earlier row'.
    const plan = planOf(
      jsonMapText([{ uid: 'b', email: 'dup@x.test' }, { uid: '10' }, { uid: '9', email: 'dup@x.test' }], 'uid'),
      'x.json',
    )

    expect(plan.users.map((user) => [user.row, user.uid])).toEqual([
      [1, 'b'],
      [2, '10'],
    ])
    expect(plan.problems).toEqual([{ row: 3, uid: '9', code: 'duplicate_email', field: null, column: null }])
  })

  it('a row that is not sent does not claim the slot for duplicates: a later row with the same UID as an earlier wrong row is sent', () => {
    const plan = planOf('uid,email\nu1,bad\nu1,ok@x.test')

    expect(plan.users.map((user) => [user.row, user.uid])).toEqual([[2, 'u1']])
    expect(plan.problems.map((problem) => problem.code)).toEqual(['value_invalid'])
  })

  it('does not read a column set to not imported: its wrong values are not reasons', () => {
    const plan = planOf('uid,email\nu1,bad', 'x.csv', (choices) => chooseAuthField(choices, 'email', 'skip'))

    expect(plan.users).toEqual([{ row: 1, uid: 'u1', user: { localId: 'u1' } }])
    expect(plan.notices.anonymous).toBe(1)
  })

  it('without a UID column every row is uid_missing and missingUid is set (there is no way to take a CSV without a header)', () => {
    const plan = planOf('u1,a@x.test\nu2,b@x.test')

    expect(plan.missingUid).toBe(true)
    expect(plan.users).toEqual([])
    expect(plan.problems.map((problem) => problem.code)).toEqual(['uid_missing'])
  })

  it('the notice counts include only users to be sent: dropped factors, anonymous, time zone, phone number', () => {
    const plan = planOf(
      JSON.stringify([
        { uid: 'a', creationTime: '2026-08-24 13:16:09', multiFactor: [{ factorId: 'totp' }] },
        { uid: 'b', email: 'b@x.test' },
        { uid: 'a', creationTime: '2026-08-24 13:16:09' },
        { uid: 'c', phoneNumber: '+15550001111' },
        // The same number within the file: it is not sent, so it is not counted.
        { uid: 'd', phoneNumber: '+15550001111' },
      ]),
      'x.json',
    )

    expect(plan.users.map((user) => user.uid)).toEqual(['a', 'b', 'c'])
    expect(plan.notices).toEqual({ droppedFactors: 1, anonymous: 1, localTime: 1, phone: 1 })
  })

  it('a basic file: sends only the UID, the identifier (email or phone number) and disabled. Does not send console dates or provider names', () => {
    const plan = planOf(
      '﻿"uid","identifier","disabled","providers","creationTime","lastSignInTime"\n' +
        '"uid-alice","alice@example.test","false","[""Email""]","Aug 24, 2026","Aug 31, 2026"\n' +
        '"uid-bob","+15550001111","false","[""Phone""]","Aug 24, 2026",""\n' +
        '"uid-anon","(익명)","true","[]","Aug 25, 2026",""',
    )

    expect(plan.users.map((user) => user.user)).toEqual([
      { localId: 'uid-alice', email: 'alice@example.test', disabled: false },
      { localId: 'uid-bob', phoneNumber: '+15550001111', disabled: false },
      { localId: 'uid-anon', disabled: true },
    ])
    expect(plan.notices.anonymous).toBe(1)
    expect(plan.notices.phone).toBe(1)
  })
})
