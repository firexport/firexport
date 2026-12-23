/** @vitest-environment happy-dom */
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { liveLicense, remainingMs, useLicenseGate } from '../entrypoints/app.content/licenseGate'
import { withDeadline } from '../utils'
import type { GatedLicense } from '../utils'
import {
  captureDownloads,
  flushAsync,
  renderConsolePage,
  renderFirestoreHook,
  setConsoleUrl,
  stubBackground,
} from './helpers/firestoreApp'
import type { StubLicense } from './helpers/firestoreApp'

// This is a regression test. It asserts as the correct behavior that the license held by the console tab follows the
// end of a pass of the 5-pass pack (app.content/licenseGate.ts, 2026-10-07).
//  - At `endsAt` a timer lowers it to Basic (an open tab does not go past the 72 hours).
//  - The moment export is clicked it is checked again synchronously: even if the timer has not run yet (a sleeping
//    tab), that export is Basic.
//  - When the license fields of storage.sync change (a pass was started in the popup), it is read again.
//  - For keys without `endsAt` (lifetime and old keys), nothing changes.

const NOW = Date.UTC(2026, 9, 7, 12, 0, 0)

describe('liveLicense: the verdict at the moment of the click', () => {
  const base = { licenseKey: 'LK', instanceId: 'I1', licenseKeyId: 77 }

  it('is unchanged without endsAt: a key that is not a pass', () => {
    expect(liveLicense(base, Number.MAX_SAFE_INTEGER)).toBe(base)
    expect(liveLicense(null)).toBeNull()
  })

  it('is unchanged before endsAt, and null from that time on', () => {
    const license = { ...base, endsAt: NOW }

    expect(liveLicense(license, NOW - 1)).toBe(license)
    expect(liveLicense(license, NOW)).toBeNull()
  })

  it('counts as ended when endsAt is not a number (a message turns NaN into null)', () => {
    expect(liveLicense({ ...base, endsAt: null as unknown as number }, 0)).toBeNull()
  })

  it('is null once the deadline of the monotonic clock passes, even before the wall clock gets there: turning the clock back does not extend it', () => {
    const license = { ...base, endsAt: NOW, deadline: 1000 }

    expect(liveLicense(license, NOW - 24 * 60 * 60 * 1000, 999)).toBe(license)
    expect(liveLicense(license, NOW - 24 * 60 * 60 * 1000, 1000)).toBeNull()
    // The other way around, even if the monotonic clock has stopped (a sleeping device), it is null once the wall clock
    // has passed.
    expect(liveLicense(license, NOW, 0)).toBeNull()
    expect(remainingMs(license, NOW - 50, 900)).toBe(50)
  })
})

describe('withDeadline: records the end on the monotonic clock at the moment of receipt', () => {
  it('is performance.now() + remainingMs when there is a remainingMs, and unchanged otherwise', () => {
    const plain = { licenseKey: 'LK', instanceId: 'I1', licenseKeyId: 77 }
    const now = performance.now()
    const stamped: GatedLicense | null = withDeadline<GatedLicense>({ ...plain, endsAt: NOW, remainingMs: 5000 })

    expect(withDeadline(plain)).toBe(plain)
    expect(withDeadline(null)).toBeNull()
    expect(stamped?.deadline).toBeGreaterThanOrEqual(now + 5000)
    expect(stamped?.deadline).toBeLessThan(now + 6000)
  })
})

describe('useLicenseGate', () => {
  let root: Root
  let latest: { license: GatedLicense | null | undefined } = { license: undefined }

  function Probe({ initial }: { initial: GatedLicense | null }) {
    const [license, setLicense] = useState<GatedLicense | null | undefined>(initial)

    useLicenseGate(license, setLicense)
    latest = { license }

    return null
  }

  beforeEach(() => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.createElement('div'))
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    vi.useRealTimers()
  })

  it('drops to Basic (null) at endsAt', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)

    await act(async () => {
      root.render(<Probe initial={{ licenseKey: 'LK', instanceId: 'I1', licenseKeyId: 77, endsAt: NOW + 60_000 }} />)
    })

    expect(latest.license).not.toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(59_999)
    })
    expect(latest.license).not.toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    expect(latest.license).toBeNull()
  })

  it('sets the timer again and drops at the end even if it wakes early (the wall clock moved back), so it does not stay Advanced forever', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)

    await act(async () => {
      root.render(<Probe initial={{ licenseKey: 'LK', instanceId: 'I1', licenseKeyId: 77, endsAt: NOW + 60_000 }} />)
    })

    // After mounting, the wall clock went back 5 seconds (NTP). The timer wakes after 60 seconds on the monotonic
    // clock, and at that point the wall clock has not reached the end yet.
    vi.setSystemTime(NOW - 5_000)

    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(latest.license).not.toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    expect(latest.license).toBeNull()
  })

  it('drops at the deadline of the monotonic clock even if the wall clock is turned back a day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const license = withDeadline({
      licenseKey: 'LK',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: NOW + 60 * 60_000,
      remainingMs: 60 * 60_000,
    })

    await act(async () => {
      root.render(<Probe initial={license} />)
    })

    vi.setSystemTime(NOW - 24 * 60 * 60_000)

    await act(async () => {
      vi.advanceTimersByTime(60 * 60_000)
    })

    expect(latest.license).toBeNull()
  })

  it('drops right away when endsAt has already passed', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)

    await act(async () => {
      root.render(<Probe initial={{ licenseKey: 'LK', instanceId: 'I1', licenseKeyId: 77, endsAt: NOW - 1 }} />)
    })

    expect(latest.license).toBeNull()
  })

  it('a key without endsAt stays as is no matter how much time passes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const license = { licenseKey: 'LK', instanceId: 'I1', licenseKeyId: 77 }

    await act(async () => {
      root.render(<Probe initial={license} />)
    })
    await act(async () => {
      vi.advanceTimersByTime(365 * 24 * 60 * 60 * 1000)
    })

    expect(latest.license).toBe(license)
  })

  it('asks the background again when the license fields of storage.sync change, and does not listen to the ledger or local', async () => {
    const asked: string[] = []
    const next = { licenseKey: 'PASS', instanceId: 'I2', licenseKeyId: 77, endsAt: Date.now() + 60_000 }

    fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      asked.push(message?.type)
      sendResponse({ data: message?.type === 'getLicense' ? next : null })
      return true
    })

    await act(async () => {
      root.render(<Probe initial={null} />)
    })

    await act(async () => {
      await fakeBrowser.storage.sync.set({ passLedger: [] })
      await fakeBrowser.storage.local.set({ licenseKey: 'not here' })
    })
    await flushAsync()
    expect(asked).toEqual([])

    await act(async () => {
      await fakeBrowser.storage.sync.set({ licenseKey: 'PASS', instanceId: 'I2', passStartedAt: 'x' })
    })
    await flushAsync()

    expect(asked).toEqual(['getLicense'])
    expect(latest.license).toEqual(next)
  })
})

describe('Firestore export: checks again at the moment of the click', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('an export after the pass has ended is a basic file with the basic plan, without waiting for the timer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)

    const license = {
      licenseKey: 'PASS',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: NOW + 60 * 60 * 1000,
    } as StubLicense
    const trackCalls = stubBackground({ license })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: [['u1', '"dom"']], totalLabel: '1 - 1 / 1' })
    const downloads = captureDownloads()
    vi.stubGlobal('alert', vi.fn())

    const hook = await renderFirestoreHook()

    expect(hook.current().license).toEqual(license)

    // It ended while the tab was asleep: setTimeout has not run yet (only Date is moved).
    vi.setSystemTime(NOW + 2 * 60 * 60 * 1000)

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()

    expect(downloads.at(0)?.filename).toMatch(/^firexport_\d+\.csv$/)
    expect(trackCalls.find((c) => c.event === 'export')?.props).toMatchObject({
      plan: 'basic',
      licensed: false,
      license_id: null,
    })
    expect(hook.current().license).toBeNull()

    await hook.unmount()
    vi.unstubAllGlobals()
  })

  it('the export is basic once the real end has passed, even if the device clock is turned back a day after mounting (the deadline of the monotonic clock)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(NOW)

    // The background sends the time left from the "now" of its verdict (remainingMs), and the receiving side records it
    // as the end on the monotonic clock (utils/index.ts).
    const license = {
      licenseKey: 'PASS',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: NOW + 60 * 60 * 1000,
      remainingMs: 60 * 60 * 1000,
    } as StubLicense
    const trackCalls = stubBackground({ license })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: [['u1', '"dom"']], totalLabel: '1 - 1 / 1' })
    const downloads = captureDownloads()
    vi.stubGlobal('alert', vi.fn())

    const hook = await renderFirestoreHook()

    vi.setSystemTime(NOW - 24 * 60 * 60 * 1000)
    // Two hours have really passed, but the wall clock points to a day earlier.
    vi.advanceTimersByTime(2 * 60 * 60 * 1000)

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()

    expect(downloads.at(0)?.filename).toMatch(/^firexport_\d+\.csv$/)
    expect(trackCalls.find((c) => c.event === 'export')?.props).toMatchObject({
      plan: 'basic',
      licensed: false,
      license_id: null,
    })

    await hook.unmount()
    vi.unstubAllGlobals()
  })

  it('before it ends, it is still advanced', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)

    const license = {
      licenseKey: 'PASS',
      instanceId: 'I1',
      licenseKeyId: 77,
      endsAt: NOW + 60 * 60 * 1000,
    } as StubLicense
    const trackCalls = stubBackground({ license })
    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    renderConsolePage({ headers: ['Document ID', 'name'], rows: [['u1', '"dom"']], totalLabel: '1 - 1 / 1' })
    const downloads = captureDownloads()
    vi.stubGlobal('alert', vi.fn())

    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()

    expect(downloads.at(0)?.filename).toMatch(/^firexport_\d+\.csv$/)
    expect(trackCalls.find((c) => c.event === 'export')?.props).toMatchObject({
      plan: 'advanced',
      licensed: true,
      license_id: 77,
    })

    await hook.unmount()
    vi.unstubAllGlobals()
  })
})
