/** @vitest-environment happy-dom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { readAuthUserRecord } from '../utils/authUsers'
import { resetCapturedAuthUsers } from '../entrypoints/app.content/auth/capture'
import { failureReasonOf, useAuthUsersPresence } from '../entrypoints/app.content/auth/useApp'
import { AUTH_ADVANCED_COLUMNS, AUTH_BASIC_COLUMNS, authUserEntity } from '../entrypoints/app.content/auth/users'
import {
  authUsersFixtureRecords,
  authUsersFixtureRows,
  captureDownloads,
  flushAsync,
  renderAuthHook,
  renderAuthUsersConsole,
  seedAuthUsers,
  setAuthConsoleUrl,
  stubBackground,
} from './helpers/authApp'
import type { FakeAuthUser, StubLicense, TrackCall } from './helpers/authApp'
import { resetPageTranslation, translatePage } from './helpers/pageTranslation'

// **This is a regression test.** Export of Authentication > Users (2026-09-29): asserts exportAuthUsers, which onExport
// of useAuthUsersApp calls, at the hook level. It is a specification of new behavior, so it pins the "correct
// behavior", not the "current behavior":
//
// - basic is the table the console drew, scraped as is page by page (AUTH_BASIC_COLUMNS). advanced is the records this
//   tab has received (capture.ts) converted by authUserEntity (the CSV has all of AUTH_ADVANCED_COLUMNS). Starting on
//   the second page, it goes to the first page and comes back, ending on the start page; starting on the first page, it
//   goes back after writing the file (`restore: false` + moveBackPages).
// - When a record is missing or disagrees with the screen (is stale): a row with only the values that mean the same in
//   both files, plus an error file on this device. When a record of the start page (first page) is missing, it goes to
//   the next page and back so that the console asks again (refreshStartPage). When all of the first page is missing, it
//   stops without a file.
// - Duplicate UIDs are dropped and counted. If there are fewer than the number in the label, the same warning as in
//   Firestore.
// - Events carry only counts and verdicts: the email, UID, name and phone number of end users are not sent in any
//   branch. Failure reasons are a closed set.
// - Nothing is written to query history or the read meter.
// - Four export settings apply (2026-10-10): flatten, CSV delimiter and JSON format (the key of the map is `uid`) on
//   every plan, and the timestamp format on advanced only. Document path, document times and reference format leave the
//   file unchanged even when turned on.
//
// The table is the fake user table of helpers/authApp.tsx (a reduced version of what was measured). The two cases of
// advanced use the real fixture as is (test/fixtures/auth-users/: 17 rows of the Korean console and the
// `accounts:query` response of that page). Because of the 1 second of waiting for records (RECORD_WAIT_MS) and the 1
// second race when changing pages, exports run on fake timers (MutationObserver stays happy-dom's own, as in
// util.scrapQueryResult.test.ts).
//
// **What this does not prove**: whether the real console queries again on each page, whether that response arrives
// before the table, and whether the table really has this shape. The table and the capture are fake. No tool in this
// repository verifies the behavior in the real console.

const mocks = vi.hoisted(() => ({
  /** If set, called instead of scrapAuthUsersTable. beforeEach clears it for every case. */
  scrapOverride: null as null | (() => never),
}))

// INFO: Mocks the concrete module, not the barrel. The other exports stay real.
vi.mock('../entrypoints/app.content/auth/users', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../entrypoints/app.content/auth/users')>()

  return {
    ...actual,
    scrapAuthUsersTable: () => (mocks.scrapOverride ? mocks.scrapOverride() : actual.scrapAuthUsersTable()),
  }
})

/**
 * The two languages sent with every console event: the tests do not set `<html lang>`, so they are an empty value and
 * English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// The UTF-8 BOM. The quotes are not empty: they hold the character itself, which is invisible in the source. util.ts
// writes the same character as an escape.
const BOM = '﻿'
const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }

/** The project of the synthetic users. The real fixture was captured from FIXTURE_PROJECT. */
const PROJECT = 'fx-auth-demo'
const FIXTURE_PROJECT = 'firexport-test'

/**
 * A label count that crosses the threshold for streaming. Since 2026-11-28 the threshold is not a number of rows but a
 * weight estimated from the rows of the current page (STREAM_SIZE_THRESHOLD in firestore/useApp.tsx): one synthetic
 * user is estimated at a little over 200 characters, so a million users cross it. The earlier 12,000 no longer does.
 */
const HEAVY_TOTAL = 1_000_000

const EN = {
  noData: 'No data to export',
  failed: 'fail to export',
  notReceived:
    "Firexport hasn't received this users list yet. Click the refresh button above the table, then export again.",
  rowWarning: (count: number, expected: number) =>
    `Exported ${count} of ${expected} rows. Some pages may have been skipped — please try exporting again.`,
  pageJumped: (previousEnd: number, start: number) =>
    `Export stopped: the console jumped from row ${previousEnd} to row ${start} while turning pages, so the file would have missing or repeated rows. Please export again.`,
  pageTranslated:
    'Export stopped: your browser is translating this page, so the file would have translated text instead of the original values. Turn off translation (show the original), then export again.',
}

const ERROR_TXT_HEAD =
  'These users were exported with only their UID, disabled flag and the email or phone number shown in the users table, because this tab had not received their current records from the console.' +
  '\n' +
  'Click the refresh button above the users table and export again.' +
  '\n\n'

// Four synthetic users. The identifier cells cover both shapes, email and phone number, and carol has the disabled
// badge.
const ALICE: FakeAuthUser = {
  uid: 'uid-alice',
  identifier: 'alice@example.test',
  providers: ['Email'],
  createdAt: 'Aug 24, 2026',
  lastLogin: 'Aug 31, 2026',
}
const BOB: FakeAuthUser = {
  uid: 'uid-bob',
  identifier: '+15550001111',
  providers: ['Phone'],
  createdAt: 'Aug 24, 2026',
  lastLogin: '',
}
const CAROL: FakeAuthUser = {
  uid: 'uid-carol',
  identifier: 'carol@example.test',
  disabled: true,
  providers: ['Google', 'Github'],
  createdAt: 'Aug 25, 2026',
  lastLogin: 'Aug 26, 2026',
}
const DAVE: FakeAuthUser = {
  uid: 'uid-dave',
  identifier: 'dave@example.test',
  providers: [],
  createdAt: 'Aug 27, 2026',
  lastLogin: 'Aug 28, 2026',
}

/**
 * Records of the synthetic users, in the raw shape the interceptor sends (userInfo of `accounts:query`). Names and
 * times are separate from the text on screen.
 */
const RECORDS: { [uid: string]: { [key: string]: any } } = {
  'uid-alice': {
    localId: 'uid-alice',
    email: 'alice@example.test',
    displayName: 'Alice Kim',
    emailVerified: true,
    disabled: false,
    createdAt: '1787544969000',
    lastLoginAt: '1788166800000',
    validSince: '1790666620',
    providerUserInfo: [{ providerId: 'password', rawId: 'alice@example.test', email: 'alice@example.test' }],
  },
  'uid-bob': {
    localId: 'uid-bob',
    phoneNumber: '+15550001111',
    displayName: 'Bob Lee',
    emailVerified: false,
    disabled: false,
    createdAt: '1787544969000',
    providerUserInfo: [{ providerId: 'phone', rawId: '+15550001111', phoneNumber: '+15550001111' }],
  },
  'uid-carol': {
    localId: 'uid-carol',
    email: 'carol@example.test',
    displayName: 'Carol Park',
    emailVerified: true,
    disabled: true,
    createdAt: '1787631369000',
    lastLoginAt: '1787717769000',
  },
  'uid-dave': {
    localId: 'uid-dave',
    email: 'dave@example.test',
    displayName: 'Dave Choi',
    emailVerified: false,
    disabled: false,
    createdAt: '1787804169000',
  },
}

function recordsOf(...users: FakeAuthUser[]) {
  return users.map((user) => {
    const record = RECORDS[user.uid]

    if (!record) {
      throw new Error(`no record for ${user.uid}`)
    }

    return record
  })
}

/** Text of the synthetic users that must not go into events: email, phone number, UID, display name. */
const SYNTHETIC_SECRETS = [
  ...[ALICE, BOB, CAROL, DAVE].flatMap((user) => [user.uid, user.identifier]),
  ...Object.values(RECORDS).flatMap((record) => [record.displayName as string]),
]

/**
 * All text of the users in the real fixture that must not go into events (UID, email, name, phone number, photo URL,
 * provider rawId, second factor phone number).
 */
function fixtureSecrets(): string[] {
  const secrets: string[] = []

  for (const raw of authUsersFixtureRecords()) {
    for (const key of ['localId', 'email', 'displayName', 'phoneNumber', 'photoUrl']) {
      if (typeof raw[key] === 'string') {
        secrets.push(raw[key])
      }
    }

    for (const provider of raw.providerUserInfo ?? []) {
      for (const key of ['rawId', 'email', 'phoneNumber']) {
        if (typeof provider[key] === 'string') {
          secrets.push(provider[key])
        }
      }
    }

    for (const factor of raw.mfaInfo ?? []) {
      if (typeof factor.phoneInfo === 'string') {
        secrets.push(factor.phoneInfo)
      }
    }
  }

  // INFO: The domain fragment too, so that sending a cut-off email (`@fx-seed.invalid`) is caught as well.
  return [...secrets, 'fx-seed']
}

function expectNoEndUserData(trackCalls: TrackCall[], secrets: string[]) {
  const sent = JSON.stringify(trackCalls)

  for (const secret of secrets) {
    expect(sent.includes(secret), secret).toBe(false)
  }
}

// happy-dom (20.x) does not implement window.alert, so it is planted with stubGlobal and restored in afterEach.
function spyAlert() {
  const spy = vi.fn()
  vi.stubGlobal('alert', spy)
  return spy
}

/**
 * What this screen always sends in an export event. What differs by result (success, count_*, …) is added by each case.
 */
function baseProps({ plan, format = 'csv' }: { plan: 'basic' | 'advanced'; format?: 'csv' | 'json' }) {
  return {
    plan,
    screen: 'auth_users',
    format,
    licensed: plan === 'advanced',
    license_id: plan === 'advanced' ? LICENSE.licenseKeyId : null,
    isTrial: false,
    ...LANG,
    stream: false,
    // INFO: Since 2026-10-10 this screen follows the export settings too: without saved settings, the defaults of the
    // format (comma, array) are sent as the **applied values** (the same rule as Firestore). The timestamp format is
    // for advanced only, and the reference format does not exist on this screen, so it is always null.
    csv_flatten: false,
    json_layout: format === 'json' ? 'array' : null,
    csv_delimiter: format === 'csv' ? 'comma' : null,
    document_path: false,
    document_times: false,
    timestamp_format: plan === 'advanced' ? 'iso' : null,
    reference_format: null,
    json_types: false,
    duration: expect.any(Number),
  }
}

/** The keys of the Firestore path that this screen **never** sends. They must not be there even as 0 or a default. */
const ABSENT_KEYS = [
  'query',
  'scopeType',
  'scopeName',
  'count_partial',
  'count_absentField',
  'advanced_diff_cells',
  'advanced_diff_rows',
  'advanced_diff_columns',
  'advanced_diff_kinds',
  'integrity_row',
  'integrity_document',
  'integrity_samples',
  'integrity_causes',
]

function expectNoKeys(props: { [key: string]: unknown } | undefined, keys: string[]) {
  for (const key of keys) {
    expect(Object.hasOwn(props ?? {}, key), key).toBe(false)
  }
}

function onlyTrack(trackCalls: TrackCall[]) {
  const exports = trackCalls.filter((call) => call.event === 'export')

  expect(exports).toHaveLength(1)

  const [call] = exports

  if (!call) {
    throw new Error('no export event')
  }

  return call
}

async function textOf(blob: Blob): Promise<string> {
  return await blob.text()
}

/**
 * Splits RFC 4180 CSV into lines and cells (commas and line breaks inside quotes, `""`). Used to count that every line
 * has all the columns.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]

    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (char === '"') {
        quoted = false
      } else {
        cell += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += char
    }
  }

  row.push(cell)
  rows.push(row)

  return rows
}

/**
 * Runs one onExport to the end on fake timers. The mount (license requests) is assumed to have finished on real timers
 * already. `during` is called once **right after** calling onExport (when it has returned from the first await; onPage
 * of the first page may already have been called). At the end it goes back to real timers and flushes the track
 * messages.
 */
async function runExport(
  hook: Awaited<ReturnType<typeof renderAuthHook>>,
  format: 'csv' | 'json',
  during?: () => void | Promise<void>,
) {
  vi.useFakeTimers()

  try {
    await act(async () => {
      let settled = false
      const running = hook
        .current()
        .onExport({ format })
        .finally(() => {
          settled = true
        })

      await during?.()

      for (let step = 0; step < 2_000 && !settled; step += 1) {
        await vi.advanceTimersByTimeAsync(25)
      }

      await running
      // INFO: Even if a track that is not awaited uses a timer, flush it before going back to real timers.
      await vi.advanceTimersByTimeAsync(100)
    })
  } finally {
    vi.useRealTimers()
  }

  await flushAsync()
}

/** stub → URL → mount the hook. The test sets up the table and the capture before calling this. */
async function mount({ license = null, project = PROJECT }: { license?: StubLicense | null; project?: string } = {}) {
  const trackCalls = stubBackground({ license })
  setAuthConsoleUrl({ project })
  const downloads = captureDownloads()
  const alerts = spyAlert()
  const hook = await renderAuthHook()

  return { trackCalls, downloads, alerts, hook }
}

function downloadAt(downloads: Array<{ filename: string; blob: Blob }>, index: number) {
  const download = downloads.at(index)

  if (!download) {
    throw new Error(`no download at ${index}`)
  }

  return download
}

beforeEach(() => {
  document.body.innerHTML = ''
  resetCapturedAuthUsers()
  mocks.scrapOverride = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('basic: scrapes the table drawn by the console page by page', () => {
  // The basic file of the same three users. The cells are the console's text as is and have nothing to do with the
  // records.
  const BASIC_CSV =
    `${BOM}"uid","identifier","disabled","providers","creationTime","lastSignInTime"\n` +
    '"uid-alice","alice@example.test","false","[""Email""]","Aug 24, 2026","Aug 31, 2026"\n' +
    '"uid-bob","+15550001111","false","[""Phone""]","Aug 24, 2026",""\n' +
    '"uid-carol","carol@example.test","true","[""Google"",""Github""]","Aug 25, 2026","Aug 26, 2026"'

  const BASIC_ROWS = [
    {
      uid: 'uid-alice',
      identifier: 'alice@example.test',
      disabled: false,
      providers: ['Email'],
      creationTime: 'Aug 24, 2026',
      lastSignInTime: 'Aug 31, 2026',
    },
    {
      uid: 'uid-bob',
      identifier: '+15550001111',
      disabled: false,
      providers: ['Phone'],
      creationTime: 'Aug 24, 2026',
      lastSignInTime: '',
    },
    {
      uid: 'uid-carol',
      identifier: 'carol@example.test',
      disabled: true,
      providers: ['Google', 'Github'],
      creationTime: 'Aug 25, 2026',
      lastSignInTime: 'Aug 26, 2026',
    },
  ]

  it('CSV: starting on the second page, goes to the first page and comes back, ending on the start page. Both pages are in one file and the event has only counts and verdicts', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    const table = renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]], startPage: 1 })

    await runExport(hook, 'csv')

    expect(table.clicks).toEqual(['prev', 'next'])
    expect(table.pageIndex()).toBe(1)

    const [download] = downloads
    expect(downloads).toHaveLength(1)
    expect(download?.filename).toMatch(/^firexport_\d+\.csv$/)
    expect(await textOf(downloadAt(downloads, 0).blob)).toBe(BASIC_CSV)
    expect(alerts).not.toHaveBeenCalled()

    // basic also counts whether there are records (is this tab receiving the console's responses): none has been
    // received, so all three are noCache.
    const call = onlyTrack(trackCalls)
    expect(call.props).toEqual({
      ...baseProps({ plan: 'basic' }),
      success: true,
      count_table: 3,
      count_expected: 3,
      count_missing: 0,
      count_cache: 0,
      count_noCache: 3,
      count_duplicate: 0,
      integrity: 'cache_miss',
    })
    expectNoKeys(call.props, ABSENT_KEYS)
    expect(call.accountEmail).toBeNull()
    expectNoEndUserData(trackCalls, SYNTHETIC_SECRETS)
  })

  it('JSON: starting on the first page, goes back to it after writing the file. The basic file is the text of the console even when there are records', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    seedAuthUsers(PROJECT, recordsOf(ALICE, BOB, CAROL))
    const table = renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })

    await runExport(hook, 'json')

    expect(table.clicks).toEqual(['next', 'prev'])
    expect(table.pageIndex()).toBe(0)

    expect(downloads).toHaveLength(1)
    expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.json$/)

    const rows = JSON.parse(await textOf(downloadAt(downloads, 0).blob))
    expect(rows).toEqual(BASIC_ROWS)
    // The column order is part of the contract too (UID comes first).
    for (const row of rows) {
      expect(Object.keys(row)).toEqual(AUTH_BASIC_COLUMNS)
    }
    expect(alerts).not.toHaveBeenCalled()

    expect(onlyTrack(trackCalls).props).toEqual({
      ...baseProps({ plan: 'basic', format: 'json' }),
      success: true,
      count_table: 3,
      count_expected: 3,
      count_missing: 0,
      count_cache: 3,
      count_noCache: 0,
      count_duplicate: 0,
      integrity: 'ok',
    })
  })

  it('without a paginator, scrapes that one page (does not change pages)', async () => {
    const { trackCalls, downloads, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE, BOB]], paginator: false })

    await runExport(hook, 'json')

    expect(JSON.parse(await textOf(downloadAt(downloads, 0).blob))).toEqual(BASIC_ROWS.slice(0, 2))

    // There is no label, so the count cannot be checked.
    expect(onlyTrack(trackCalls).props).toMatchObject({
      success: true,
      count_table: 2,
      count_expected: null,
      count_missing: 0,
    })
  })

  it('writes nothing to storage, such as the read meter', async () => {
    const { hook, downloads } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(1)

    const local = await fakeBrowser.storage.local.get(null)
    expect(local).toEqual({})
  })
})

// 2026-10-07: the 5-pass pack. If a pass ends while the tab is open, exports after that are basic (licenseGate.ts
// checks again at the moment of the click).
describe('5-pass pack: a pass that ended in an open tab', () => {
  it('an export after it ended is a basic file on the basic plan (even with records)', async () => {
    const now = Date.now()
    const { trackCalls, downloads, hook } = await mount({
      license: { ...LICENSE, endsAt: now + 10 * 60_000 } as StubLicense,
    })
    seedAuthUsers(PROJECT, recordsOf(ALICE, BOB, CAROL))
    renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })

    vi.setSystemTime(now + 20 * 60_000)
    await runExport(hook, 'json')

    expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.json$/)
    expect(onlyTrack(trackCalls).props).toMatchObject({ plan: 'basic', licensed: false, license_id: null })
  })

  it('before it ends, it is still advanced', async () => {
    const now = Date.now()
    const { trackCalls, downloads, hook } = await mount({
      license: { ...LICENSE, endsAt: now + 24 * 60 * 60_000 } as StubLicense,
    })
    seedAuthUsers(PROJECT, recordsOf(ALICE, BOB, CAROL))
    renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })

    await runExport(hook, 'json')

    expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.json$/)
    expect(onlyTrack(trackCalls).props).toMatchObject({ plan: 'advanced', licensed: true, license_id: 4242 })
  })
})

describe('advanced: turns the received records into rows (real fixture)', () => {
  /**
   * Splits the 17 rows of the real second page into two pages of 9 + 8. The text of the rows is the real one,
   * unchanged.
   */
  function renderFixtureConsole() {
    const rows = authUsersFixtureRows()

    expect(rows).toHaveLength(17)

    return renderAuthUsersConsole({ pages: [rows.slice(0, 9), rows.slice(9)] })
  }

  /**
   * The records run through authUserEntity, in the order of the table (the real one: the same order as the response).
   */
  function expectedEntities() {
    return authUsersFixtureRecords().map((raw) => {
      const record = readAuthUserRecord(raw)

      if (!record) {
        throw new Error(`fixture record not readable: ${raw.localId}`)
      }

      return authUserEntity(record)
    })
  }

  it('CSV: the header is AUTH_ADVANCED_COLUMNS and every line has all the columns. Does not ask again when all records of the start page are there', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ license: LICENSE, project: FIXTURE_PROJECT })
    seedAuthUsers(FIXTURE_PROJECT, authUsersFixtureRecords())
    const table = renderFixtureConsole()

    await runExport(hook, 'csv')

    // refreshStartPage did not run: there is only the walk (next) and the way back (prev).
    expect(table.clicks).toEqual(['next', 'prev'])
    expect(table.pageIndex()).toBe(0)

    expect(downloads).toHaveLength(1)
    expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.csv$/)

    const text = await textOf(downloadAt(downloads, 0).blob)
    expect(text.startsWith(BOM)).toBe(true)

    const [header, ...lines] = parseCsv(text.slice(BOM.length))
    expect(header).toEqual(AUTH_ADVANCED_COLUMNS)
    expect(lines).toHaveLength(17)
    for (const line of lines) {
      expect(line).toHaveLength(AUTH_ADVANCED_COLUMNS.length)
    }
    expect(lines.map((line) => line[0])).toEqual(authUsersFixtureRecords().map((raw) => raw.localId))

    const column = (name: string) => AUTH_ADVANCED_COLUMNS.indexOf(name)
    const lineOf = (uid: string) => lines.find((line) => line[0] === uid) ?? []

    // The values are the original values of the record, not the console's text (ISO times, provider IDs, claims read as
    // an object).
    expect(lineOf('fx-seed-p49')[column('creationTime')]).toBe('2026-08-24T04:16:09.000Z')
    expect(lineOf('fx-seed-p49')[column('tokensValidAfterTime')]).toBe('2026-09-29T07:23:40.000Z')
    expect(lineOf('fx-seed-u13-claims')[column('customClaims')]).toBe('{"role":"admin","tier":2}')
    expect(lineOf('fx-seed-u06-multi')[column('providers')]).toBe('["google.com","github.com"]')
    expect(lineOf('fx-seed-u03-disabled')[column('disabled')]).toBe('true')
    // A field that is not in the record is an empty cell (the column is still there).
    expect(lineOf('fx-seed-u15-anonymous')[column('email')]).toBe('')
    expect(lineOf('fx-seed-u01-verified')[column('multiFactor')]).toBe('')

    expect(alerts).not.toHaveBeenCalled()

    const call = onlyTrack(trackCalls)
    expect(call.props).toEqual({
      ...baseProps({ plan: 'advanced' }),
      success: true,
      count_table: 17,
      count_expected: 17,
      count_missing: 0,
      count_cache: 17,
      count_noCache: 0,
      count_duplicate: 0,
      integrity: 'ok',
    })
    expectNoKeys(call.props, ABSENT_KEYS)
    expectNoEndUserData(trackCalls, fixtureSecrets())
  })

  it('JSON: the rows are the values of authUserEntity as is (a missing field has no key)', async () => {
    const { trackCalls, downloads, hook } = await mount({ license: LICENSE, project: FIXTURE_PROJECT })
    seedAuthUsers(FIXTURE_PROJECT, authUsersFixtureRecords())
    renderFixtureConsole()

    await runExport(hook, 'json')

    expect(downloads).toHaveLength(1)
    expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.json$/)

    const rows = JSON.parse(await textOf(downloadAt(downloads, 0).blob))
    expect(rows).toEqual(expectedEntities())

    const rowOf = (uid: string) => rows.find((row: { uid: string }) => row.uid === uid)

    expect(rowOf('fx-seed-u04-phone-only')).toMatchObject({ phoneNumber: '+15005550401', providers: ['phone'] })
    expect(rowOf('fx-seed-u13-claims').customClaims).toEqual({ role: 'admin', tier: 2 })
    expect(rowOf('fx-seed-u14-mfa').multiFactor).toEqual([
      expect.objectContaining({ uid: 'fx-seed-u14-factor', factorId: 'phone', phoneNumber: '+15005550414' }),
    ])
    expect(Object.hasOwn(rowOf('fx-seed-u15-anonymous'), 'email')).toBe(false)

    expect(onlyTrack(trackCalls).props).toMatchObject({ success: true, count_table: 17, integrity: 'ok' })
    expectNoEndUserData(trackCalls, fixtureSecrets())
  })
})

describe('advanced: rows with a missing or stale record', () => {
  it('a missing record keeps only the values that mean the same in both files ({uid, email|phoneNumber, disabled}), and its UID goes into the error file', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ license: LICENSE })
    // The records of bob (phone number) and dave (email) are missing. The start page is the second page, so
    // refreshStartPage has nothing to do.
    seedAuthUsers(PROJECT, recordsOf(ALICE, CAROL))
    const table = renderAuthUsersConsole({
      pages: [
        [ALICE, BOB],
        [CAROL, DAVE],
      ],
      startPage: 1,
    })

    await runExport(hook, 'json')

    expect(table.clicks).toEqual(['prev', 'next'])
    expect(downloads).toHaveLength(2)

    const [file, errorTxt] = [downloadAt(downloads, 0), downloadAt(downloads, 1)]
    expect(file.filename).toMatch(/^firexport_\d+\.json$/)

    const rows = JSON.parse(await textOf(file.blob))
    expect(rows.map((row: { uid: string }) => row.uid)).toEqual(['uid-alice', 'uid-bob', 'uid-carol', 'uid-dave'])
    expect(rows[1]).toEqual({ uid: 'uid-bob', phoneNumber: '+15550001111', disabled: false })
    expect(rows[3]).toEqual({ uid: 'uid-dave', email: 'dave@example.test', disabled: false })
    // Rows that have a record hold the advanced values.
    expect(rows[0]).toMatchObject({ uid: 'uid-alice', displayName: 'Alice Kim', providers: ['password'] })

    expect(errorTxt.filename).toMatch(/^firexport_error_\d+\.txt$/)
    expect(await textOf(errorTxt.blob)).toBe(`${ERROR_TXT_HEAD}uid-bob\nuid-dave`)
    expect(alerts).not.toHaveBeenCalled()

    expect(onlyTrack(trackCalls).props).toEqual({
      ...baseProps({ plan: 'advanced', format: 'json' }),
      success: true,
      count_table: 4,
      count_expected: 4,
      count_missing: 0,
      count_cache: 2,
      count_noCache: 2,
      count_duplicate: 0,
      integrity: 'cache_miss',
    })
    expectNoEndUserData(trackCalls, SYNTHETIC_SECRETS)
  })

  it('a record that disagrees with the screen (disabled or not) is stale and treated as missing', async () => {
    const { trackCalls, downloads, hook } = await mount({ license: LICENSE })
    // The record of alice says disabled, but the table has no badge: the case where the console only redrew the row and
    // did not query again.
    seedAuthUsers(PROJECT, [{ ...RECORDS['uid-alice'], disabled: true }, ...recordsOf(BOB, CAROL)])
    renderAuthUsersConsole({ pages: [[CAROL], [ALICE, BOB]], startPage: 1 })

    await runExport(hook, 'json')

    expect(downloads).toHaveLength(2)

    const rows = JSON.parse(await textOf(downloadAt(downloads, 0).blob))
    expect(rows[1]).toEqual({ uid: 'uid-alice', email: 'alice@example.test', disabled: false })
    expect(await textOf(downloadAt(downloads, 1).blob)).toBe(`${ERROR_TXT_HEAD}uid-alice`)

    // It does hold them (count_cache); it just could not use them.
    expect(onlyTrack(trackCalls).props).toMatchObject({ count_cache: 3, count_noCache: 1, integrity: 'cache_miss' })
  })

  it('if no record of the first page is there, stops without a file and says to refresh (no_capture)', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ license: LICENSE })
    seedAuthUsers(PROJECT, recordsOf(CAROL))
    const table = renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })

    await runExport(hook, 'csv')

    // It made the console ask again for the start page (next, prev), but the console gave no records. It is a failure,
    // so there is no going back.
    expect(table.clicks).toEqual(['next', 'prev'])
    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledTimes(1)
    expect(alerts).toHaveBeenCalledWith(EN.notReceived)

    const call = onlyTrack(trackCalls)
    expect(call.props).toEqual({
      ...baseProps({ plan: 'advanced' }),
      success: false,
      failure_reason: 'no_capture',
    })
    expectNoKeys(call.props, ABSENT_KEYS)
    expectNoEndUserData(trackCalls, SYNTHETIC_SECRETS)
  })

  it('starting on the first page without records, goes to the next page and back so that the console asks again (refreshStartPage)', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ license: LICENSE })
    const pages = [
      [ALICE, BOB],
      [CAROL, DAVE],
    ]
    const shown: number[] = []
    // The console queries a page again each time the page changes (also on the way back), so that response is fed in
    // right after the table changes.
    const table = renderAuthUsersConsole({
      pages,
      onPageShown: (pageIndex) => {
        shown.push(pageIndex)
        seedAuthUsers(PROJECT, recordsOf(...(pages[pageIndex] ?? [])))
      },
    })

    await runExport(hook, 'json')

    // refreshStartPage (next, prev) → the walk (next) → the way back after the file (prev).
    expect(table.clicks).toEqual(['next', 'prev', 'next', 'prev'])
    expect(shown).toEqual([1, 0, 1, 0])
    expect(table.pageIndex()).toBe(0)

    expect(downloads).toHaveLength(1)
    const rows = JSON.parse(await textOf(downloadAt(downloads, 0).blob))
    expect(rows).toEqual(
      recordsOf(ALICE, BOB, CAROL, DAVE).map((raw) => {
        const record = readAuthUserRecord(raw)
        return record ? authUserEntity(record) : null
      }),
    )
    expect(alerts).not.toHaveBeenCalled()
    expect(onlyTrack(trackCalls).props).toMatchObject({
      success: true,
      count_table: 4,
      count_cache: 4,
      count_noCache: 0,
      integrity: 'ok',
    })
  })
})

// This is a regression test (2026-10-22). The walk is the same streamQueryResult as in the query builder, so it gets
// the same check. Before the fix, this table gave a file with only alice and carol, and rowWarning(2, 4) was shown.
describe('stops when a page is skipped', () => {
  it('if the console moves two pages on one click, reports the place without a file, as page_jumped', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    seedAuthUsers(PROJECT, recordsOf(ALICE, BOB, CAROL, DAVE))
    renderAuthUsersConsole({ pages: [[ALICE], [BOB], [CAROL], [DAVE]], pagesPerMove: 2 })

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledTimes(1)
    expect(alerts).toHaveBeenCalledWith(EN.pageJumped(1, 3))

    const call = onlyTrack(trackCalls)
    expect(call.props).toEqual({ ...baseProps({ plan: 'basic' }), success: false, failure_reason: 'page_jumped' })
    expectNoEndUserData(trackCalls, SYNTHETIC_SECRETS)
  })
})

// This is a regression test (2026-11-02). This is the shape in which the export of this screen died with
// `Error: no prev button`: before the fix, everything below was `alert.failed` with that reason. In a translated table
// the dates and provider names are translated (measured), so fixing only the paginator would put that text into the
// file.
describe('does not export a translated screen', () => {
  afterEach(() => {
    resetPageTranslation()
  })

  it.each([
    { language: 'vi', engine: 'google' },
    { language: 'vi', engine: 'attributes-only' },
    { language: 'ru', engine: 'google' },
  ] as const)(
    'basic: says to turn translation off, without a file, as page_translated ($language, $engine)',
    async (translation) => {
      const { trackCalls, downloads, alerts, hook } = await mount()
      renderAuthUsersConsole({ pages: [[ALICE], [BOB]] })
      translatePage(translation)

      await runExport(hook, 'csv')

      expect(downloads).toHaveLength(0)
      expect(alerts).toHaveBeenCalledTimes(1)
      expect(alerts).toHaveBeenCalledWith(EN.pageTranslated)

      // INFO: `console_lang` is the `<html lang>` as changed by the translator: the clue that ties this failure to
      // translation.
      const call = onlyTrack(trackCalls)
      expect(call.props).toEqual({
        ...baseProps({ plan: 'basic' }),
        console_lang: translation.language,
        success: false,
        failure_reason: 'page_translated',
      })
      expectNoEndUserData(trackCalls, SYNTHETIC_SECRETS)
    },
  )

  it('advanced: stops with the same thing, without asking again for the start page (refreshStartPage)', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ license: LICENSE })
    const shown: string[] = []
    renderAuthUsersConsole({
      pages: [[ALICE], [BOB]],
      onPageShown: (_, direction) => {
        shown.push(direction)
      },
    })
    translatePage()

    await runExport(hook, 'json')

    expect(shown).toEqual([])
    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledWith(EN.pageTranslated)
    expect(onlyTrack(trackCalls).props).toEqual({
      ...baseProps({ plan: 'advanced', format: 'json' }),
      console_lang: 'vi',
      success: false,
      failure_reason: 'page_translated',
    })
  })

  it('does not open the save dialog even for a weight that would be streamed: it does not stop after having the user choose a file', async () => {
    const picker = vi.fn()
    vi.stubGlobal('showSaveFilePicker', picker)

    const { trackCalls, alerts, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE, BOB]], total: HEAVY_TOTAL })
    translatePage()

    await runExport(hook, 'json')

    expect(picker).not.toHaveBeenCalled()
    expect(alerts).toHaveBeenCalledWith(EN.pageTranslated)
    expect(onlyTrack(trackCalls).props).toMatchObject({
      stream: false,
      success: false,
      failure_reason: 'page_translated',
    })
  })

  it('does not scrape even when there is only a table without a paginator', async () => {
    const { trackCalls, downloads, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE]], paginator: false })
    document.documentElement.classList.add('translated-ltr')

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(onlyTrack(trackCalls).props).toMatchObject({ success: false, failure_reason: 'page_translated' })
  })

  it('buttons gone because the console changed are not a translation: it stays loud as a general failure', async () => {
    const { trackCalls, alerts, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE], [BOB]] })
    document.querySelector('mat-paginator button[aria-label="Previous page"]')?.remove()

    await runExport(hook, 'csv')

    expect(alerts).toHaveBeenCalledWith(EN.failed)
    expect(onlyTrack(trackCalls).props).toMatchObject({ success: false, failure_reason: 'Error: no prev button' })
  })
})

describe('duplicate UIDs and the row count check', () => {
  it('drops a UID already written on an earlier page (count_duplicate) and warns when there are fewer than the number in the label', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    seedAuthUsers(PROJECT, recordsOf(ALICE, BOB, CAROL))
    // Someone signed up during the run and pushed bob to the second page: the label says 4 users, but only three are
    // distinct.
    renderAuthUsersConsole({
      pages: [
        [ALICE, BOB],
        [BOB, CAROL],
      ],
    })

    await runExport(hook, 'json')

    const rows = JSON.parse(await textOf(downloadAt(downloads, 0).blob))
    expect(rows.map((row: { uid: string }) => row.uid)).toEqual(['uid-alice', 'uid-bob', 'uid-carol'])

    expect(alerts).toHaveBeenCalledTimes(1)
    expect(alerts).toHaveBeenCalledWith(EN.rowWarning(3, 4))

    expect(onlyTrack(trackCalls).props).toEqual({
      ...baseProps({ plan: 'basic', format: 'json' }),
      success: true,
      count_table: 3,
      count_expected: 4,
      count_missing: 1,
      count_cache: 3,
      count_noCache: 0,
      count_duplicate: 1,
      integrity: 'rows_missing',
    })
  })
})

describe('failed, canceled, left: events and alerts', () => {
  it('sends only the name to the event even if the message of an exception thrown while scraping quotes an email (SyntaxError)', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ project: FIXTURE_PROJECT })
    renderAuthUsersConsole({ pages: [authUsersFixtureRows().slice(0, 3)] })
    // JSON.parse quotes its input, and the input on this screen can be an end user's email.
    mocks.scrapOverride = () => {
      throw new SyntaxError('Unexpected token \'p\', "p49@fx-seed.invalid" is not valid JSON')
    }
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledWith(EN.failed)

    const call = onlyTrack(trackCalls)
    expect(call.props).toEqual({
      ...baseProps({ plan: 'basic' }),
      success: false,
      failure_reason: 'SyntaxError',
    })
    expectNoEndUserData(trackCalls, fixtureSecrets())
  })

  it('sends our fixed wording as is when the URL has no project', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE]] })
    const happyDOM = (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM
    happyDOM.setURL('https://console.firebase.google.com/u/0/authentication/users')
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledWith(EN.failed)
    expect(onlyTrack(trackCalls).props).toEqual({
      ...baseProps({ plan: 'basic' }),
      success: false,
      failure_reason: 'Error: no project in the console URL',
    })
  })

  it('stops without an alert when the user goes to another screen during the run (the path changes) (page_left)', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    renderAuthUsersConsole({
      pages: [[ALICE, BOB], [CAROL]],
      onPageShown: () => {
        setAuthConsoleUrl({ project: PROJECT, path: 'authentication/providers' })
      },
    })

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()
    expect(onlyTrack(trackCalls).props).toEqual({
      ...baseProps({ plan: 'basic' }),
      success: false,
      failure_reason: 'page_left',
    })
    expectNoEndUserData(trackCalls, SYNTHETIC_SECRETS)
  })

  // When the user leaves for another screen, the console changes the URL and removes the whole <user-table>. The walk
  // calls the scrape before onPage, so in the first version the scrape threw 'no users table' first and alert('fail to
  // export') was shown instead of page_left (caught by this test, 2026-09-29). Now it is checked before the scrape, and
  // wherever it was thrown, it is page_left if the screen was left.
  it('is page_left without an alert even when the user table disappears because the user went to another screen during the run', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    renderAuthUsersConsole({
      pages: [[ALICE, BOB], [CAROL]],
      onPageShown: () => {
        setAuthConsoleUrl({ project: PROJECT, path: 'authentication/providers' })
        document.querySelector('user-table')?.remove()
      },
    })

    await runExport(hook, 'json')

    expect(downloads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()
    expect(onlyTrack(trackCalls).props).toMatchObject({ success: false, failure_reason: 'page_left' })
  })

  it('canceling gives canceled without an alert, and there is no file', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ license: LICENSE })
    seedAuthUsers(PROJECT, recordsOf(ALICE, BOB, CAROL))
    renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })

    await runExport(hook, 'csv', () => {
      hook.current().cancel()
    })

    expect(downloads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()

    const call = onlyTrack(trackCalls)
    expect(call.props).toEqual({
      ...baseProps({ plan: 'advanced' }),
      success: false,
      failure_reason: 'canceled',
    })
    expectNoKeys(call.props, ABSENT_KEYS)
    expectNoEndUserData(trackCalls, SYNTHETIC_SECRETS)
    expect(hook.current().isExporting).toBe(false)
    expect(hook.current().progress).toBeNull()
  })

  it('stops the running export when the screen is taken down (unmounted)', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    const table = renderAuthUsersConsole({ pages: [[ALICE], [BOB], [CAROL]] })

    await runExport(hook, 'csv', async () => {
      await hook.unmount()
    })

    expect(downloads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()
    expect(onlyTrack(trackCalls).props).toMatchObject({ success: false, failure_reason: 'canceled' })
    // It did not go to the last page.
    expect(table.pageIndex()).toBeLessThan(2)
  })

  it('a second onExport does nothing while an export is running', async () => {
    const { trackCalls, downloads, hook } = await mount()
    const table = renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })
    let second: Promise<void> | null = null

    await runExport(hook, 'csv', () => {
      second = hook.current().onExport({ format: 'json' })
    })
    await second

    expect(downloads).toHaveLength(1)
    expect(downloadAt(downloads, 0).filename).toMatch(/\.csv$/)
    expect(table.clicks).toEqual(['next', 'prev'])
    expect(onlyTrack(trackCalls).props).toMatchObject({ success: true, format: 'csv' })
  })
})

describe('license bootstrap: the button works as basic even if it fails', () => {
  it('if reading the license fails, license is null (basic) and the export runs', async () => {
    const trackCalls = stubBackground({ licenseError: 'boom' })
    setAuthConsoleUrl({ project: PROJECT })
    const downloads = captureDownloads()
    spyAlert()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const hook = await renderAuthHook()

    expect(hook.current().license).toBeNull()

    renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })
    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(1)
    expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.csv$/)
    expect(onlyTrack(trackCalls).props).toMatchObject({
      plan: 'basic',
      licensed: false,
      license_id: null,
      success: true,
    })
  })

  it('if only the validation fails, keeps using the license read first', async () => {
    fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      if (message?.type === 'getLicense') {
        sendResponse({ data: LICENSE })
      } else if (message?.type === 'getValidatedLicense') {
        sendResponse({ error: 'validation failed' })
      } else {
        sendResponse({ data: null })
      }
      return true
    })
    setAuthConsoleUrl({ project: PROJECT })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const hook = await renderAuthHook()

    expect(hook.current().license).toEqual(LICENSE)
    await hook.unmount()
  })

  it('onExport does nothing while the license is not known yet (undefined)', async () => {
    const trackCalls = stubBackground({ neverResolveLicense: true })
    setAuthConsoleUrl({ project: PROJECT })
    const downloads = captureDownloads()
    const hook = await renderAuthHook()
    const table = renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })

    expect(hook.current().license).toBeUndefined()

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(table.clicks).toEqual([])
    expect(trackCalls).toHaveLength(0)
  })
})

describe('failureReasonOf: a closed set', () => {
  const named = (name: string, message: string) => {
    const error = new Error(message)
    error.name = name
    return error
  }

  it.each([
    // Our own fixed wording is sent with its message, in the same shape as on the Firestore path.
    [new Error('timeout while moving to the next page'), 'Error: timeout while moving to the next page'],
    [new Error('timeout while moving to the previous page'), 'Error: timeout while moving to the previous page'],
    [new Error('no prev button'), 'Error: no prev button'],
    [new Error('no next button'), 'Error: no next button'],
    [new Error('no navigation button'), 'Error: no navigation button'],
    [new Error('no tbody'), 'Error: no tbody'],
    [new Error('no users table'), 'Error: no users table'],
    [new Error('no project in the console URL'), 'Error: no project in the console URL'],
    // It has to match in full: with any text before or after, only the name.
    [new Error('no users table: alice@example.test'), 'Error'],
    [new Error('timeout while moving to the next page '), 'Error'],
    // For anything else, only the name.
    [new TypeError("Cannot read properties of undefined (reading 'alice@example.test')"), 'TypeError'],
    [new SyntaxError('Unexpected token \'a\', "alice@example.test" is not valid JSON'), 'SyntaxError'],
    // 'Error' if the name is not shaped like a word.
    [named('alice@example.test', 'boom'), 'Error'],
    [named('', 'no tbody'), 'Error: no tbody'],
    [named('A'.repeat(41), 'boom'), 'Error'],
    [named('DOMException2', 'boom'), 'Error'],
  ])('%s → %s', (error, reason) => {
    expect(failureReasonOf(error)).toBe(reason)
  })

  it.each([['alice@example.test'], [{ message: 'no tbody' }], [null], [undefined], [42]])(
    'a value that is not an Error (%s) is unknown',
    (value) => {
      expect(failureReasonOf(value)).toBe('unknown')
    },
  )
})

describe('useAuthUsersPresence: reads the table again every 500ms', () => {
  it('unknown without a table, rows when there are rows, empty when tbody is empty, and follows redraws', async () => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()

    let presence: string | null = null

    function Probe() {
      presence = useAuthUsersPresence()
      return null
    }

    const root = createRoot(document.createElement('div'))

    await act(async () => {
      root.render(createElement(Probe))
    })

    expect(presence).toBe('unknown')

    renderAuthUsersConsole({ pages: [[ALICE]] })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499)
    })
    expect(presence).toBe('unknown')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(presence).toBe('rows')

    renderAuthUsersConsole({ pages: [[]], paginator: false })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(presence).toBe('empty')

    await act(async () => {
      root.unmount()
    })
  })
})

describe('edges: the limit on the way back, advanced with a single page, a stuck paginator, streaming', () => {
  /** n users, one per page (the identifier is shaped like an email). */
  function onePerPage(count: number): FakeAuthUser[][] {
    return Array.from({ length: count }, (_, i) => [
      { uid: `uid-p${i}`, identifier: `p${i}@example.test`, createdAt: 'Aug 24, 2026', lastLogin: '' },
    ])
  }

  it('starting on the first page and going past 20 pages, does not go back and stays on the last page (the file is still written)', async () => {
    const { downloads, alerts, hook } = await mount()
    const table = renderAuthUsersConsole({ pages: onePerPage(22) })

    await runExport(hook, 'json')

    expect(downloads).toHaveLength(1)
    expect(JSON.parse(await textOf(downloadAt(downloads, 0).blob))).toHaveLength(22)
    expect(alerts).not.toHaveBeenCalled()
    // 21 times forward, no way back.
    expect(table.clicks).toEqual(Array.from({ length: 21 }, () => 'next'))
    expect(table.pageIndex()).toBe(21)
  })

  it('up to 20 pages, goes back to the start page after writing the file', async () => {
    const { downloads, hook } = await mount()
    const table = renderAuthUsersConsole({ pages: onePerPage(21) })

    await runExport(hook, 'json')

    expect(downloads).toHaveLength(1)
    expect(table.clicks.filter((click) => click === 'next')).toHaveLength(20)
    expect(table.clicks.filter((click) => click === 'prev')).toHaveLength(20)
    expect(table.pageIndex()).toBe(0)
  })

  it('advanced: with a single page and no record received there is nowhere to ask again, so it says to press Refresh, without a file', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ license: LICENSE })
    const table = renderAuthUsersConsole({ pages: [[ALICE, BOB]] })

    await runExport(hook, 'csv')

    expect(table.clicks).toEqual([])
    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledWith(EN.notReceived)

    const call = onlyTrack(trackCalls)
    expect(call.props).toEqual({ ...baseProps({ plan: 'advanced' }), success: false, failure_reason: 'no_capture' })
    expectNoEndUserData(trackCalls, SYNTHETIC_SECRETS)
  })

  it('when the paginator is stuck (pressing Next does not change the table), fails after the grace period, and the failure reason is our own fixed wording', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE], [BOB]] })

    // Replaces the Next button with a clone that has no listeners: pressing it does nothing (there is no aria-disabled,
    // so it claims that it can move).
    const next = document.querySelector('button[aria-label="Next page"]') as HTMLButtonElement
    next.replaceWith(next.cloneNode(true))

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledWith(EN.failed)

    const call = onlyTrack(trackCalls)
    expect(call.props).toEqual({
      ...baseProps({ plan: 'basic' }),
      success: false,
      failure_reason: 'Error: timeout while moving to the next page',
    })
  })

  it('streams through the save dialog when the estimated weight crosses the threshold; warns when fewer were scraped than the label says', async () => {
    const chunks: string[] = []
    const picker = vi.fn(async () => ({
      createWritable: async () => ({
        write: async (chunk: string) => {
          chunks.push(chunk)
        },
        close: async () => {},
        abort: async () => {},
      }),
    }))
    vi.stubGlobal('showSaveFilePicker', picker)

    const { trackCalls, downloads, alerts, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE, BOB]], total: HEAVY_TOTAL })

    await runExport(hook, 'json')

    expect(picker).toHaveBeenCalledTimes(1)
    // A streamed file is not downloaded through a[download].
    expect(downloads).toHaveLength(0)
    expect(JSON.parse(chunks.join('')).map((row: { uid: string }) => row.uid)).toEqual(['uid-alice', 'uid-bob'])
    expect(alerts).toHaveBeenCalledWith(EN.rowWarning(2, HEAVY_TOTAL).replace('1000000', '1,000,000'))

    const call = onlyTrack(trackCalls)
    expect(call.props).toMatchObject({
      ...baseProps({ plan: 'basic', format: 'json' }),
      stream: true,
      success: true,
      count_table: 2,
      count_expected: HEAVY_TOTAL,
      count_missing: HEAVY_TOTAL - 2,
      integrity: 'rows_missing',
    })
  })
})

describe('caught in code review (2026-09-29)', () => {
  it('advanced CSV: the header is still AUTH_ADVANCED_COLUMNS when the first row is a reduced one', async () => {
    const { downloads, hook } = await mount({ license: LICENSE })
    // Only BOB (phone number) has no record: the first row is a reduced one. ALICE has a record, so not all of the
    // first page is missing.
    seedAuthUsers(PROJECT, recordsOf(ALICE))
    renderAuthUsersConsole({ pages: [[BOB, ALICE]] })

    await runExport(hook, 'csv')

    const rows = parseCsv((await textOf(downloadAt(downloads, 0).blob)).replace(BOM, ''))
    expect(rows[0]).toEqual([...AUTH_ADVANCED_COLUMNS])
    expect(rows.slice(1).every((row) => row.length === AUTH_ADVANCED_COLUMNS.length)).toBe(true)
    // A reduced row fills in only uid, phoneNumber and disabled.
    const bob = rows[1] ?? []
    expect(bob[AUTH_ADVANCED_COLUMNS.indexOf('uid')]).toBe('uid-bob')
    expect(bob[AUTH_ADVANCED_COLUMNS.indexOf('phoneNumber')]).toBe('+15550001111')
    expect(bob[AUTH_ADVANCED_COLUMNS.indexOf('providers')]).toBe('')
    // BOB is recorded in the error file.
    expect(downloads).toHaveLength(2)
    expect(await textOf(downloadAt(downloads, 1).blob)).toContain('uid-bob')
  })

  it('if the user table disappears while the path stays the same (the console changed the table), it is a failure, not a silent page_left', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    renderAuthUsersConsole({
      pages: [[ALICE], [BOB]],
      onPageShown: () => {
        document.querySelector('user-table')?.remove()
      },
    })

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(alerts).toHaveBeenCalledWith(EN.failed)
    expect(onlyTrack(trackCalls).props).toMatchObject({ success: false, failure_reason: 'Error: no users table' })
  })
})

describe('caught in code review: the list changes, the run is canceled or the user leaves during the run (2026-09-29)', () => {
  it('if a user on an earlier page is deleted during the run and one is skipped (the label at the end is one less too), compares with the label at the start and warns', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    // At the start there are four (ALICE, BOB | CAROL, DAVE). If BOB is deleted after the first page is scraped, the
    // server pulls CAROL up to the first page and the second page has only DAVE, so CAROL is skipped. The label at the
    // end says three.
    renderAuthUsersConsole({
      pages: [[ALICE, BOB], [DAVE]],
      total: 4,
      onPageShown: () => {
        const label = document.querySelector('.mat-mdc-paginator-range-label')

        if (label) {
          label.textContent = ' 3 – 3 of 3 '
        }
      },
    })

    await runExport(hook, 'json')

    expect(downloads).toHaveLength(1)
    expect(alerts).toHaveBeenCalledWith(EN.rowWarning(3, 4))
    expect(onlyTrack(trackCalls).props).toMatchObject({
      success: true,
      count_table: 3,
      count_expected: 4,
      count_missing: 1,
      integrity: 'rows_missing',
    })
  })

  it('advanced: canceling while waiting for records on the first page is a cancel, not "the list was not received"', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount({ license: LICENSE })
    renderAuthUsersConsole({ pages: [[ALICE, BOB]] })

    await runExport(hook, 'csv', () => {
      hook.current().cancel()
    })

    expect(downloads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()
    expect(onlyTrack(trackCalls).props).toMatchObject({ success: false, failure_reason: 'canceled' })
  })

  it('if the user leaves for another screen and the gate stops it while taking the screen down (abort), it is page_left, not a cancel', async () => {
    const { trackCalls, downloads, alerts, hook } = await mount()
    renderAuthUsersConsole({
      pages: [[ALICE], [BOB], [CAROL]],
      onPageShown: (pageIndex) => {
        if (pageIndex === 1) {
          // Leaves: the URL changes, and the gate takes the screen down and stops the running export (the hook's
          // cleanup calls abort).
          setAuthConsoleUrl({ project: PROJECT, path: 'authentication/providers' })
          hook.current().cancel()
        }
      },
    })

    await runExport(hook, 'csv')

    expect(downloads).toHaveLength(0)
    expect(alerts).not.toHaveBeenCalled()
    expect(onlyTrack(trackCalls).props).toMatchObject({ success: false, failure_reason: 'page_left' })
  })
})

describe('follows four export settings (2026-10-10)', () => {
  async function storeOptions(options: { [key: string]: unknown }) {
    await fakeBrowser.storage.local.set({ exportOptions: options })
  }

  /**
   * The three that this screen does not follow: the file and the event must stay the same even when they are turned on.
   */
  const IGNORED = { documentPath: true, documentTimes: true, referenceFormat: 'path' }

  it('basic CSV: semicolon delimiter and flatten (the provider list → providers.0, providers.1). Ignores the path and times settings', async () => {
    await storeOptions({ ...IGNORED, csvDelimiter: 'semicolon', flattenCsv: true, timestampFormat: 'unixMillis' })
    const { trackCalls, downloads, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE, BOB], [CAROL]] })

    await runExport(hook, 'csv')

    expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.csv$/)
    expect(await textOf(downloadAt(downloads, 0).blob)).toBe(
      `${BOM}"uid";"identifier";"disabled";"providers.0";"providers.1";"creationTime";"lastSignInTime"\n` +
        '"uid-alice";"alice@example.test";"false";"Email";"";"Aug 24, 2026";"Aug 31, 2026"\n' +
        '"uid-bob";"+15550001111";"false";"Phone";"";"Aug 24, 2026";""\n' +
        '"uid-carol";"carol@example.test";"true";"Google";"Github";"Aug 25, 2026";"Aug 26, 2026"',
    )

    // Dates in basic are the console's text: the timestamp format is not applied, and it is null in the event too.
    expect(onlyTrack(trackCalls).props).toEqual({
      ...baseProps({ plan: 'basic' }),
      csv_flatten: true,
      csv_delimiter: 'semicolon',
      success: true,
      count_table: 3,
      count_expected: 3,
      count_missing: 0,
      count_cache: 0,
      count_noCache: 3,
      count_duplicate: 0,
      integrity: 'cache_miss',
    })
  })

  it('JSON map: the UID is the key and the value is the element of the array file as is', async () => {
    await storeOptions({ jsonLayout: 'map', flattenCsv: true })
    const { trackCalls, downloads, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE, BOB]] })

    await runExport(hook, 'json')

    expect(downloadAt(downloads, 0).filename).toMatch(/^firexport_\d+\.json$/)

    const text = await textOf(downloadAt(downloads, 0).blob)
    const map = JSON.parse(text)

    expect(Object.keys(map)).toEqual(['uid-alice', 'uid-bob'])
    expect(map['uid-alice']).toEqual({
      uid: 'uid-alice',
      identifier: 'alice@example.test',
      disabled: false,
      providers: ['Email'],
      creationTime: 'Aug 24, 2026',
      lastSignInTime: 'Aug 31, 2026',
    })
    // Flatten turned on means nothing for JSON, so it is false in the event too.
    expect(onlyTrack(trackCalls).props).toMatchObject({ csv_flatten: false, json_layout: 'map', csv_delimiter: null })
  })

  it('JSON Lines and YAML: the extension and the shape are those of the format', async () => {
    await storeOptions({ jsonLayout: 'lines' })
    const lines = await mount()
    renderAuthUsersConsole({ pages: [[ALICE, BOB]] })

    await runExport(lines.hook, 'json')

    expect(downloadAt(lines.downloads, 0).filename).toMatch(/^firexport_\d+\.jsonl$/)
    const jsonl = await textOf(downloadAt(lines.downloads, 0).blob)
    expect(jsonl.endsWith('\n')).toBe(true)
    expect(
      jsonl
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line).uid),
    ).toEqual(['uid-alice', 'uid-bob'])
    expect(onlyTrack(lines.trackCalls).props).toMatchObject({ json_layout: 'lines' })

    await lines.hook.unmount()
    await storeOptions({ jsonLayout: 'yaml' })
    const yaml = await mount()
    renderAuthUsersConsole({ pages: [[ALICE]] })

    await runExport(yaml.hook, 'json')

    expect(downloadAt(yaml.downloads, 0).filename).toMatch(/^firexport_\d+\.yaml$/)
    expect(await textOf(downloadAt(yaml.downloads, 0).blob)).toBe(
      '- uid: uid-alice\n' +
        '  identifier: "alice@example.test"\n' +
        '  disabled: false\n' +
        '  providers:\n' +
        '    - Email\n' +
        '  creationTime: "Aug 24, 2026"\n' +
        '  lastSignInTime: "Aug 31, 2026"\n',
    )
  })

  it('advanced: the timestamp format is applied to the six times and to the enrollment time of second factors (unixMillis is the epoch milliseconds of the record as is)', async () => {
    await storeOptions({ ...IGNORED, timestampFormat: 'unixMillis' })
    const { trackCalls, downloads, hook } = await mount({ license: LICENSE, project: FIXTURE_PROJECT })
    seedAuthUsers(FIXTURE_PROJECT, authUsersFixtureRecords())
    renderAuthUsersConsole({ pages: [authUsersFixtureRows().slice(0, 9), authUsersFixtureRows().slice(9)] })

    await runExport(hook, 'json')

    const rows = JSON.parse(await textOf(downloadAt(downloads, 0).blob))
    const rowOf = (uid: string) => rows.find((row: { uid: string }) => row.uid === uid)

    expect(rowOf('fx-seed-u14-mfa')).toMatchObject({
      creationTime: 1787544969000,
      lastSignInTime: 1788166800000,
      tokensValidAfterTime: 1790666620000,
      multiFactor: [expect.objectContaining({ uid: 'fx-seed-u14-factor', enrollmentTime: 1787544969000 })],
    })
    // A time that came as RFC 3339 (the expiration of an anonymous user) follows the same rule.
    expect(rowOf('fx-seed-u15-anonymous').expirationTime).toBe(Date.parse('2026-10-29T07:23:40.089Z'))
    // This screen has no path and times columns: they do not appear even when turned on.
    for (const row of rows) {
      expect(Object.hasOwn(row, 'Document Path')).toBe(false)
      expect(Object.hasOwn(row, 'Create Time')).toBe(false)
    }

    expect(onlyTrack(trackCalls).props).toEqual({
      ...baseProps({ plan: 'advanced', format: 'json' }),
      timestamp_format: 'unixMillis',
      success: true,
      count_table: 17,
      count_expected: 17,
      count_missing: 0,
      count_cache: 17,
      count_noCache: 0,
      count_duplicate: 0,
      integrity: 'ok',
    })
    expectNoEndUserData(trackCalls, fixtureSecrets())
  })

  it('advanced CSV: the spreadsheet format (in the time zone of this browser) and flattened claims columns (customClaims.role, customClaims.tier)', async () => {
    await storeOptions({ timestampFormat: 'spreadsheet', flattenCsv: true })
    const { downloads, hook } = await mount({ license: LICENSE, project: FIXTURE_PROJECT })
    seedAuthUsers(FIXTURE_PROJECT, authUsersFixtureRecords())
    renderAuthUsersConsole({ pages: [authUsersFixtureRows().slice(0, 9), authUsersFixtureRows().slice(9)] })

    await runExport(hook, 'csv')

    const [header = [], ...lines] = parseCsv((await textOf(downloadAt(downloads, 0).blob)).slice(BOM.length))
    const column = (name: string) => header.indexOf(name)
    const lineOf = (uid: string) => lines.find((line) => line[0] === uid) ?? []

    expect(header).toContain('customClaims.role')
    expect(header).toContain('customClaims.tier')
    // If the flattened field's own cell is empty in every row, that column is left out (csv.ts), so the empty
    // `customClaims` column of users without claims does not tag along.
    expect(header).not.toContain('customClaims')
    expect(lineOf('fx-seed-u13-claims')[column('customClaims.role')]).toBe('admin')
    expect(lineOf('fx-seed-u13-claims')[column('customClaims.tier')]).toBe('2')

    const local = new Date(1787544969000)
    const pad = (value: number) => String(value).padStart(2, '0')
    const expected =
      `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())} ` +
      `${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`

    expect(lineOf('fx-seed-p49')[column('creationTime')]).toBe(expected)
    for (const line of lines) {
      expect(line).toHaveLength(header.length)
    }
  })

  it('a reduced row of advanced (no record) has no times, so the format has nothing to apply to', async () => {
    await storeOptions({ timestampFormat: 'unixMillis' })
    const { downloads, hook } = await mount({ license: LICENSE })
    seedAuthUsers(PROJECT, recordsOf(ALICE))
    renderAuthUsersConsole({ pages: [[ALICE, BOB]] })

    await runExport(hook, 'json')

    const rows = JSON.parse(await textOf(downloadAt(downloads, 0).blob))

    expect(rows[0].creationTime).toBe(1787544969000)
    expect(rows[1]).toEqual({ uid: 'uid-bob', phoneNumber: '+15550001111', disabled: false })
  })

  it('streaming: the save dialog opens with the name, MIME type and extension of the chosen format, and the file has that shape too (JSON Lines)', async () => {
    const chunks: string[] = []
    const picker = vi.fn(async (_options: unknown) => ({
      createWritable: async () => ({
        write: async (chunk: string) => {
          chunks.push(chunk)
        },
        close: async () => {},
        abort: async () => {},
      }),
    }))
    vi.stubGlobal('showSaveFilePicker', picker)
    await storeOptions({ jsonLayout: 'lines' })

    const { downloads, hook } = await mount()
    renderAuthUsersConsole({ pages: [[ALICE, BOB]], total: HEAVY_TOTAL })

    await runExport(hook, 'json')

    expect(downloads).toHaveLength(0)
    expect(picker).toHaveBeenCalledWith(
      expect.objectContaining({
        suggestedName: expect.stringMatching(/^firexport_\d+\.jsonl$/),
        types: [{ description: 'JSON Lines', accept: { 'application/jsonl': ['.jsonl'] } }],
      }),
    )
    expect(
      chunks
        .join('')
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line).uid),
    ).toEqual(['uid-alice', 'uid-bob'])
  })

  it('the values of the user details card (authUserEntity) stay ISO whatever the export settings: only the export goes through the format', () => {
    const record = readAuthUserRecord(authUsersFixtureRecords().find((raw) => raw.localId === 'fx-seed-u14-mfa'))

    if (!record) {
      throw new Error('fixture record not readable')
    }

    expect(authUserEntity(record)).toMatchObject({ creationTime: '2026-08-24T04:16:09.000Z' })
  })
})
