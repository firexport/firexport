import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import type { InstallRecord } from '../entrypoints/background/identity'
import { buildUninstallUrl, registerUninstallUrl, UNINSTALL_PAGE_URL } from '../entrypoints/background/uninstall'

// This is a regression test. It asserts the uninstall page URL (2026-09-21) as the correct behavior: the parameter
// names are a contract with the landing site (`pages/uninstalled`), the Mixpanel token is not included, and when
// technical data is declined in Firefox only the version and browser are included, without the install ID (D-7).

const BASE = 'https://firexport.dev/uninstalled/'

const INSTALL: InstallRecord = {
  id: '00000000-0000-4000-8000-0000000000a0',
  origin: 'install',
  installedAt: '2026-09-19T12:39:23.000Z',
  cohortWeek: '2026-W38',
  firstVersion: '1.4.6.2',
  createdAt: 1,
  lastEmail: 'someone@example.com',
  reportedOrders: [],
}

const LEGACY: InstallRecord = { ...INSTALL, origin: 'legacy', installedAt: null, cohortWeek: null }

function paramsOf(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams)
}

describe('buildUninstallUrl', () => {
  it('install record: includes the install ID, origin, install time, cohort, version and browser', () => {
    const url = buildUninstallUrl(BASE, INSTALL, { version: '1.4.7', browser: 'chrome' })

    expect(url.startsWith(BASE)).toBe(true)
    expect(paramsOf(url)).toEqual({
      id: INSTALL.id,
      origin: 'install',
      installed_at: '2026-09-19T12:39:23.000Z',
      cohort: '2026-W38',
      v: '1.4.7',
      browser: 'chrome',
    })
  })

  it('legacy record: there is no install time or cohort, so those two are left out', () => {
    const url = buildUninstallUrl(BASE, LEGACY, { version: '1.4.7', browser: 'chrome' })

    expect(paramsOf(url)).toEqual({ id: INSTALL.id, origin: 'legacy', v: '1.4.7', browser: 'chrome' })
  })

  it('without a record (technical data declined), includes only the version and browser: with no install ID, the landing site sends no event', () => {
    const url = buildUninstallUrl(BASE, null, { version: '1.4.7', browser: 'firefox' })

    expect(paramsOf(url)).toEqual({ v: '1.4.7', browser: 'firefox' })
  })

  it('includes the browser UI language as lang: like the version and browser, it goes even when technical data is declined (2026-09-27)', () => {
    expect(
      paramsOf(buildUninstallUrl(BASE, INSTALL, { version: '1.4.7', browser: 'chrome', lang: 'pt-BR' })),
    ).toMatchObject({
      lang: 'pt-BR',
    })
    expect(paramsOf(buildUninstallUrl(BASE, null, { version: '1.4.7', browser: 'firefox', lang: 'ko' }))).toEqual({
      v: '1.4.7',
      browser: 'firefox',
      lang: 'ko',
    })
  })

  it('does not include lang when the browser UI language could not be read (empty string)', () => {
    expect(paramsOf(buildUninstallUrl(BASE, null, { version: '1.4.7', browser: 'firefox', lang: '' }))).toEqual({
      v: '1.4.7',
      browser: 'firefox',
    })
  })

  it('includes neither the account email nor the token: this ends up in the address bar, the browsing history and the hosting logs', () => {
    const url = buildUninstallUrl(BASE, INSTALL, { version: '1.4.7', browser: 'chrome' })

    expect(url).not.toContain('example.com')
    expect(url).not.toContain('token')
  })

  it('stays within the limit of Chrome (1023 characters)', () => {
    const url = buildUninstallUrl(BASE, INSTALL, { version: '1.4.7', browser: 'chrome' })

    expect(url.length).toBeLessThan(1023)
  })
})

describe('registerUninstallUrl', () => {
  beforeEach(() => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
  })

  it('registers the uninstall page URL of this install with the browser', async () => {
    const setUninstallURL = vi.spyOn(fakeBrowser.runtime, 'setUninstallURL').mockResolvedValue()

    await registerUninstallUrl(INSTALL)

    expect(setUninstallURL).toHaveBeenCalledTimes(1)
    const [url] = setUninstallURL.mock.calls[0] as unknown as [string]
    expect(url.startsWith(UNINSTALL_PAGE_URL)).toBe(true)
    expect(paramsOf(url)).toMatchObject({ id: INSTALL.id, origin: 'install', v: '9.9.9' })
  })

  it('when technical data is declined in Firefox, registers without the install ID (D-7)', async () => {
    vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(false as any)
    const setUninstallURL = vi.spyOn(fakeBrowser.runtime, 'setUninstallURL').mockResolvedValue()

    await registerUninstallUrl(INSTALL)

    const [url] = setUninstallURL.mock.calls[0] as unknown as [string]
    expect(paramsOf(url)).not.toHaveProperty('id')
    expect(paramsOf(url)).toMatchObject({ v: '9.9.9' })
  })

  it('dev builds point at the local landing site, not the production one', () => {
    // In vitest import.meta.env.DEV is true.
    expect(UNINSTALL_PAGE_URL).toBe('http://localhost:3001/uninstalled/')
  })
})
