import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import type { InstallRecord } from '../entrypoints/background/identity'
import {
  buildWelcomeUrl,
  decideOnboarding,
  openWelcomePage,
  readInstallType,
  WELCOME_PAGE_URL,
} from '../entrypoints/background/onboarding'
import { buildUninstallUrl } from '../entrypoints/background/uninstall'

// This is a regression test. It asserts the welcome tab opened right after an install (2026-09-22) as the correct
// behavior: the URL parameters are a contract with the landing site's `/welcome/` page (the parameters of the uninstall
// page plus `ct` and `arm`), and the decision goes in the order admin > console_open > tour with no control group
// (2026-09-23: the 50:50 holdout by last digit of 1.4.7 was removed). The three values of `onboarding` are an analytics
// contract carried by `installed`. When technical data is declined in Firefox, neither the install ID nor `ct` is
// included (D-7).

const PROD_BASE = 'https://firexport.dev/welcome/'

const TOUR_ID = '00000000-0000-4000-8000-0000000000a0'

const INSTALL: InstallRecord = {
  id: TOUR_ID,
  origin: 'install',
  installedAt: '2026-09-22T06:14:07.000Z',
  cohortWeek: '2026-W39',
  firstVersion: '1.4.7',
  createdAt: 1,
  lastEmail: 'someone@example.com',
  reportedOrders: [],
}

const LEGACY: InstallRecord = { ...INSTALL, origin: 'legacy', installedAt: null, cohortWeek: null }

const META = { version: '1.4.7', browser: 'chrome' }

function paramsOf(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams)
}

describe('decideOnboarding', () => {
  it('is admin when installType is admin, whatever the console tabs', () => {
    expect(decideOnboarding({ consoleTabs: 3, installType: 'admin' })).toBe('admin')
    expect(decideOnboarding({ consoleTabs: 0, installType: 'admin' })).toBe('admin')
    expect(decideOnboarding({ consoleTabs: null, installType: 'admin' })).toBe('admin')
  })

  it('is console_open with at least one console tab', () => {
    expect(decideOnboarding({ consoleTabs: 1, installType: 'normal' })).toBe('console_open')
    expect(decideOnboarding({ consoleTabs: 2, installType: 'normal' })).toBe('console_open')
  })

  it('is tour when there are 0 console tabs or they could not be counted (null): there is no control group', () => {
    expect(decideOnboarding({ consoleTabs: 0, installType: 'normal' })).toBe('tour')
    expect(decideOnboarding({ consoleTabs: null, installType: 'normal' })).toBe('tour')
  })

  it.each(['normal', 'development', 'sideload', 'other', null])('installType %s is not admin', (installType) => {
    expect(decideOnboarding({ consoleTabs: 0, installType })).toBe('tour')
  })
})

describe('buildWelcomeUrl', () => {
  it('install record: adds ct and arm=tour to the parameters of the uninstall page', () => {
    const url = buildWelcomeUrl(PROD_BASE, INSTALL, META, 2)

    expect(url.startsWith(PROD_BASE)).toBe(true)
    expect(paramsOf(url)).toEqual({
      id: TOUR_ID,
      origin: 'install',
      installed_at: '2026-09-22T06:14:07.000Z',
      cohort: '2026-W39',
      v: '1.4.7',
      browser: 'chrome',
      ct: '2',
      arm: 'tour',
    })
  })

  it('includes 0 console tabs too: it means "there were none", which differs from not counted', () => {
    expect(paramsOf(buildWelcomeUrl(PROD_BASE, INSTALL, META, 0))).toMatchObject({ ct: '0', arm: 'tour' })
  })

  it('has no ct when they could not be counted (null)', () => {
    const params = paramsOf(buildWelcomeUrl(PROD_BASE, INSTALL, META, null))

    expect(params).not.toHaveProperty('ct')
    expect(params.arm).toBe('tour')
  })

  it('legacy record: the install time and cohort are left out', () => {
    expect(paramsOf(buildWelcomeUrl(PROD_BASE, LEGACY, META, 0))).toEqual({
      id: TOUR_ID,
      origin: 'legacy',
      v: '1.4.7',
      browser: 'chrome',
      ct: '0',
      arm: 'tour',
    })
  })

  it('without a record (technical data declined), includes only the version, browser and arm', () => {
    expect(paramsOf(buildWelcomeUrl(PROD_BASE, null, { version: '1.4.7', browser: 'firefox' }, null))).toEqual({
      v: '1.4.7',
      browser: 'firefox',
      arm: 'tour',
    })
  })

  it.each([
    ['install', INSTALL],
    ['legacy', LEGACY],
    ['none', null],
  ])(
    '%s: everything except ct and arm is identical to the uninstall page URL (same contract, same code)',
    (_, record) => {
      const { ct: _ct, arm: _arm, ...shared } = paramsOf(buildWelcomeUrl(PROD_BASE, record, META, 1))

      expect(shared).toEqual(paramsOf(buildUninstallUrl(PROD_BASE, record, META)))
    },
  )

  it('the browser UI language (lang) goes in the same place as for the uninstall page: the welcome tab has the same language as the name seen in the store (2026-09-27)', () => {
    const params = paramsOf(buildWelcomeUrl(PROD_BASE, INSTALL, { ...META, lang: 'ja' }, 2))

    expect(params).toMatchObject({ lang: 'ja', ct: '2', arm: 'tour' })
    expect(paramsOf(buildWelcomeUrl(PROD_BASE, INSTALL, { ...META, lang: '' }, 2))).not.toHaveProperty('lang')
  })

  it('includes neither the account email nor the token: this ends up in the address bar, the browsing history and the hosting logs', () => {
    const url = buildWelcomeUrl(PROD_BASE, INSTALL, META, 2)

    expect(url).not.toContain('example.com')
    expect(url).not.toContain('token')
  })
})

describe('WELCOME_PAGE_URL', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('dev builds point at the local landing site, not the production one: 3001 is the landing dev server', () => {
    // In vitest import.meta.env.DEV is true.
    expect(WELCOME_PAGE_URL).toBe('http://localhost:3001/welcome/')
  })

  it('prod builds use firexport.dev/welcome/', async () => {
    vi.stubEnv('DEV', false)
    vi.resetModules()

    const prod = await import('../entrypoints/background/onboarding')

    expect(prod.WELCOME_PAGE_URL).toBe(PROD_BASE)
  })
})

describe('readInstallType', () => {
  it('returns the installType of management.getSelf', async () => {
    vi.spyOn(fakeBrowser.management, 'getSelf').mockResolvedValue({ installType: 'admin' } as any)

    await expect(readInstallType()).resolves.toBe('admin')
  })

  it('is null when getSelf throws', async () => {
    vi.spyOn(fakeBrowser.management, 'getSelf').mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(readInstallType()).resolves.toBeNull()
  })

  it('is null without an installType', async () => {
    vi.spyOn(fakeBrowser.management, 'getSelf').mockResolvedValue({} as any)

    await expect(readInstallType()).resolves.toBeNull()
  })

  it('is null when management itself is missing', async () => {
    const management = fakeBrowser.management
    vi.spyOn(console, 'log').mockImplementation(() => {})
    ;(fakeBrowser as any).management = undefined

    try {
      await expect(readInstallType()).resolves.toBeNull()
    } finally {
      ;(fakeBrowser as any).management = management
    }
  })
})

describe('openWelcomePage', () => {
  beforeEach(() => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
    // vitest does not have WXT's BROWSER global (same as mixpanel.api.test.ts).
    vi.stubEnv('BROWSER', 'firefox')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('opens the welcome page of this install in a new tab', async () => {
    const create = vi.spyOn(fakeBrowser.tabs, 'create')

    await openWelcomePage(INSTALL, 0)

    expect(create).toHaveBeenCalledTimes(1)
    const [{ url }] = create.mock.calls[0] as unknown as [{ url: string }]
    expect(url.startsWith(WELCOME_PAGE_URL)).toBe(true)
    expect(paramsOf(url)).toEqual({
      id: TOUR_ID,
      origin: 'install',
      installed_at: '2026-09-22T06:14:07.000Z',
      cohort: '2026-W39',
      v: '9.9.9',
      browser: 'firefox',
      ct: '0',
      arm: 'tour',
    })
  })

  it('when technical data is declined in Firefox, opens it with neither the install ID nor ct (D-7)', async () => {
    vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(false as any)
    const create = vi.spyOn(fakeBrowser.tabs, 'create')

    await openWelcomePage(INSTALL, 2)

    const [{ url }] = create.mock.calls[0] as unknown as [{ url: string }]
    expect(paramsOf(url)).toEqual({ v: '9.9.9', browser: 'firefox', arm: 'tour' })
  })

  it('lets a tabs.create error through: isolating it is up to the caller (index.ts)', async () => {
    vi.spyOn(fakeBrowser.tabs, 'create').mockRejectedValue(new Error('boom'))

    await expect(openWelcomePage(INSTALL, 0)).rejects.toThrow('boom')
  })
})
