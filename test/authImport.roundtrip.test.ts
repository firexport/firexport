/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { authColumnsOf, defaultAuthChoices } from '../entrypoints/app.content/auth/import/columns'
import { planAuthImport } from '../entrypoints/app.content/auth/import/plan'
import { resetCapturedAuthUsers } from '../entrypoints/app.content/auth/capture'
import { parseImportFile } from '../entrypoints/app.content/import/parse'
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
import type { StubLicense } from './helpers/authApp'

// **This is a regression test.** Round trip: when a file made by our Authentication export (onExport of
// useAuthUsersApp, 2026-09-29) is put into the Authentication import (auth/import/: parse → column recognition → plan,
// 2026-10-12), do **the original user records** come back (the 17 users of a real `accounts:query` response, which
// include the phone provider, google and github, phone second factors, anonymous, claims, and names with commas, quotes
// and emoji)? For each export setting: advanced CSV, JSON array, JSON map, JSON Lines, flattened CSV, unixMillis and
// spreadsheet, and basic CSV.
//
// **What is not carried over is not compared** (see the header comment of convert.ts): passwords, values that Firebase
// decides (`validSince`, `expireTime`, `passwordUpdatedAt`, `lastRefreshAt`), the `password` and `phone` providers (the
// server makes them, or there is no hash), `federatedId` and `phoneNumber` of a provider, and TOTP and email factors.
// basic has only the UID, the identifier (email or phone number) and disabled; its dates are text in the console's
// language.
//
// What this does not prove: whether Identity Toolkit really creates these users in that shape (measured once on the
// emulator), and the error text of prod.

const LICENSE: StubLicense = { licenseKey: 'LK-TEST', instanceId: 'INST-TEST', licenseKeyId: 4242 }
const PROJECT = 'firexport-test'
const DROPPED_PROVIDERS = new Set(['password', 'phone'])

type Raw = { [key: string]: any }

/** The `UserInfo` that one real record should give back from the import: only the fields that are carried over. */
function expectedAdvanced(raw: Raw): Raw {
  const user: Raw = { localId: raw.localId, emailVerified: raw.emailVerified === true, disabled: raw.disabled === true }

  for (const key of ['email', 'displayName', 'photoUrl', 'phoneNumber', 'createdAt', 'lastLoginAt']) {
    if (typeof raw[key] === 'string') {
      user[key] = raw[key]
    }
  }

  if (typeof raw.customAttributes === 'string') {
    user.customAttributes = JSON.stringify(JSON.parse(raw.customAttributes))
  }

  const providers = (raw.providerUserInfo ?? [])
    .filter((provider: Raw) => !DROPPED_PROVIDERS.has(provider.providerId))
    .map((provider: Raw) => {
      const item: Raw = { providerId: provider.providerId, rawId: provider.rawId }

      for (const key of ['email', 'displayName', 'photoUrl']) {
        if (typeof provider[key] === 'string') {
          item[key] = provider[key]
        }
      }

      return item
    })

  if (providers.length > 0) {
    user.providerUserInfo = providers
  }

  const factors = (raw.mfaInfo ?? [])
    .filter((factor: Raw) => typeof factor.phoneInfo === 'string')
    .map((factor: Raw) => ({
      phoneInfo: factor.phoneInfo,
      mfaEnrollmentId: factor.mfaEnrollmentId,
      displayName: factor.displayName,
      enrolledAt: new Date(factor.enrolledAt).toISOString(),
    }))

  if (factors.length > 0) {
    user.mfaInfo = factors
  }

  return user
}

/**
 * What should come back from a basic file: the UID, the identifier cell if it is an email or phone number, and
 * disabled.
 */
function expectedBasic(raw: Raw): Raw {
  const user: Raw = { localId: raw.localId, disabled: raw.disabled === true }

  if (typeof raw.email === 'string') {
    user.email = raw.email
  } else if (typeof raw.phoneNumber === 'string') {
    user.phoneNumber = raw.phoneNumber
  }

  return user
}

/** Runs one onExport to the end on fake timers (the same shape as runExport of authApp.export.test.ts). */
async function runExport(hook: Awaited<ReturnType<typeof renderAuthHook>>, format: 'csv' | 'json') {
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

      for (let step = 0; step < 2_000 && !settled; step += 1) {
        await vi.advanceTimersByTimeAsync(25)
      }

      await running
      await vi.advanceTimersByTimeAsync(100)
    })
  } finally {
    vi.useRealTimers()
  }

  await flushAsync()
}

/** Exports the real fixture with the export settings and turns that file into the plan of the import. */
async function roundTrip({
  plan: exportPlan,
  format,
  options = {},
}: {
  plan: 'basic' | 'advanced'
  format: 'csv' | 'json'
  options?: { [key: string]: unknown }
}) {
  await fakeBrowser.storage.local.set({ exportOptions: options })
  stubBackground({ license: exportPlan === 'advanced' ? LICENSE : null })
  setAuthConsoleUrl({ project: PROJECT })
  const downloads = captureDownloads()
  vi.stubGlobal('alert', vi.fn())
  const hook = await renderAuthHook()

  seedAuthUsers(PROJECT, authUsersFixtureRecords())

  const rows = authUsersFixtureRows()
  renderAuthUsersConsole({ pages: [rows.slice(0, 9), rows.slice(9)] })

  await runExport(hook, format)
  await hook.unmount()

  const download = downloads[0]

  if (!download) {
    throw new Error('no export file')
  }

  expect(download.filename).toMatch(/^firexport_\d+\./)

  const file = parseImportFile(await download.blob.text(), download.filename, { arrayKey: 'users' })
  const columns = authColumnsOf(file)
  const plan = planAuthImport(file, columns, defaultAuthChoices(columns))

  return { file, columns, plan, filename: download.filename }
}

beforeEach(() => {
  document.body.innerHTML = ''
  resetCapturedAuthUsers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('round trip: our Authentication export → the plan of the import → the original records', () => {
  /** Name, export format, export settings, the format the import read. */
  const CASES: Array<[string, 'csv' | 'json', { [key: string]: unknown }, string]> = [
    ['advanced CSV (default)', 'csv', {}, 'csv'],
    ['advanced JSON array', 'json', { jsonLayout: 'array' }, 'json'],
    ['advanced JSON map (keyed by UID)', 'json', { jsonLayout: 'map' }, 'json-map'],
    ['advanced JSON Lines', 'json', { jsonLayout: 'lines' }, 'jsonl'],
    ['advanced flattened CSV (semicolon)', 'csv', { flattenCsv: true, csvDelimiter: 'semicolon' }, 'csv'],
    ['advanced JSON — unixMillis', 'json', { timestampFormat: 'unixMillis' }, 'json'],
    ['advanced CSV — spreadsheet (time zone of this browser)', 'csv', { timestampFormat: 'spreadsheet' }, 'csv'],
    ['advanced flattened CSV — unixMillis', 'csv', { flattenCsv: true, timestampFormat: 'unixMillis' }, 'csv'],
  ]

  it.each(CASES)('%s', async (_label, format, options, parsedFormat) => {
    const { file, plan } = await roundTrip({ plan: 'advanced', format, options })
    const records = authUsersFixtureRecords()

    expect(file.format).toBe(parsedFormat)
    expect(plan.problems).toEqual([])
    expect(plan.users.map((user) => user.row)).toEqual(records.map((_, index) => index + 1))
    expect(plan.users.map((user) => user.user)).toEqual(records.map(expectedAdvanced))
    // The payload to send can be structured-cloned (the real `runtime.sendMessage` is a structured clone; fake-browser
    // is not).
    expect(() => structuredClone(plan.users.map((user) => user.user))).not.toThrow()
    // One anonymous user, and for spreadsheet the time zone notice.
    expect(plan.notices.anonymous).toBe(1)
    expect(plan.notices.localTime > 0).toBe(options.timestampFormat === 'spreadsheet')
  })

  it('reads the claims, providers and second factors of a flattened CSV as folded fields', async () => {
    const { columns } = await roundTrip({ plan: 'advanced', format: 'csv', options: { flattenCsv: true } })

    expect(
      columns
        .filter((column) => column.parts.length > 0)
        .map((column) => [column.name, column.suggested])
        .sort(),
    ).toEqual([
      ['customClaims', 'customClaims'],
      ['multiFactor', 'multiFactor'],
      ['providerData', 'providerData'],
      ['providers', 'skip'],
    ])
  })

  it('basic CSV: only the UID, identifier and disabled come back; console dates and provider names are not imported', async () => {
    const { columns, plan } = await roundTrip({ plan: 'basic', format: 'csv' })

    expect(columns.map((column) => [column.name, column.suggested, column.skipReason])).toEqual([
      ['uid', 'uid', null],
      ['identifier', 'identifier', null],
      ['disabled', 'disabled', null],
      ['providers', 'skip', 'derived'],
      ['creationTime', 'skip', 'console_date'],
      ['lastSignInTime', 'skip', 'console_date'],
    ])
    expect(plan.problems).toEqual([])
    expect(plan.users.map((user) => user.user)).toEqual(authUsersFixtureRecords().map(expectedBasic))
  })
})
