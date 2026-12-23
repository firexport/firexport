import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// This is a regression test. It asserts, as the correct behavior, when `purchased` is sent on a license activation and
// what it looks like: only on the first activation of the key (activation_usage 1), only once per order_id in the same
// install, time is when the key was created, $insert_id is purchased-<order_id>, and neither the license key nor the
// buyer's email is included. And analytics does not block the activation.
//
// Only fetch is stubbed: LS /activate, Mixpanel /import and /engage, ipify. identity, queue and track are real. There
// is module state (the record cache, the queue chain), so every case uses vi.resetModules() + a dynamic import.
// purchased goes out after the activation response without being awaited, so /import is checked with vi.waitFor.

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const INSERT_ID_PATTERN = /^[A-Za-z0-9-]{1,36}$/

const META = {
  store_id: 137212,
  order_id: 4242,
  order_item_id: 1,
  product_id: 434351,
  product_name: '1 Month License',
  variant_id: 668070,
  variant_name: 'Default',
  customer_id: 9,
  customer_name: 'Probe Buyer',
  customer_email: 'buyer@example.com',
}

// LS gives created_at with six digits of microseconds. The order time is long before the activation (now).
const LICENSE_KEY = {
  id: 1,
  status: 'active',
  key: 'LK-SECRET-VALUE',
  activation_limit: 1,
  activation_usage: 1,
  created_at: '2026-09-01T12:00:00.000000Z',
  expires_at: null,
}

type Overrides = { meta?: Partial<typeof META> | null; license_key?: Partial<typeof LICENSE_KEY> | null }

function activateBody({ meta = {}, license_key = {} }: Overrides = {}) {
  return {
    activated: true,
    error: null,
    license_key: license_key === null ? undefined : { ...LICENSE_KEY, ...license_key },
    instance: { id: 'INST-1', name: 'probe', created_at: '2026-09-13T00:00:00.000000Z' },
    meta: meta === null ? undefined : { ...META, ...meta },
  }
}

type FetchCall = { url: string; body: any }

function stubFetch(activation: unknown = activateBody()): FetchCall[] {
  const calls: FetchCall[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init?: RequestInit) => {
      const text = String(url)
      let body: any = null

      try {
        body = init?.body ? JSON.parse(String(init.body)) : null
      } catch {
        body = String(init?.body)
      }

      calls.push({ url: text, body })

      if (text.includes('lemonsqueezy.com/v1/licenses/activate')) {
        return new Response(JSON.stringify(activation), { status: 200 })
      }

      if (text.includes('ipify')) {
        return new Response(JSON.stringify({ ip: '1.2.3.4' }), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    }),
  )

  return calls
}

function importedEvents(calls: FetchCall[]): any[] {
  return calls.filter((call) => call.url.includes('api.mixpanel.com/import')).flatMap((call) => call.body)
}

async function activate() {
  vi.resetModules()
  const { licenseHandler } = await import('../entrypoints/background/message/license.message')
  const handler = licenseHandler.activateLicenseKey

  if (!handler) {
    throw new Error('no activateLicenseKey handler')
  }

  return handler({ licenseKey: LICENSE_KEY.key }, {} as any)
}

/** For asserting that nothing goes out: gives the queueing time to finish. */
function settle() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 30)
  })
}

async function storedRecord(): Promise<any> {
  const { install } = await fakeBrowser.storage.local.get('install')
  return install
}

beforeEach(() => {
  vi.stubEnv('WXT_MIXPANEL_PROJECT_TOKEN', 'TEST-TOKEN')
  vi.spyOn(fakeBrowser.runtime, 'getPlatformInfo').mockResolvedValue({ os: 'mac' } as any)
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('activateLicenseKey → purchased', () => {
  it('on the first activation (usage 1), saves the key, returns the response and then sends purchased', async () => {
    const calls = stubFetch()

    await expect(activate()).resolves.toEqual({
      licenseKey: LICENSE_KEY.key,
      instanceId: 'INST-1',
      licenseKeyId: LICENSE_KEY.id,
    })
    await expect(fakeBrowser.storage.sync.get(['licenseKey', 'instanceId'])).resolves.toEqual({
      licenseKey: LICENSE_KEY.key,
      instanceId: 'INST-1',
    })

    await vi.waitFor(() => expect(importedEvents(calls)).toHaveLength(1))

    const [purchased] = importedEvents(calls)
    expect(purchased.event).toBe('purchased')
    expect(purchased.properties).toMatchObject({
      order_id: 4242,
      variant_id: 668070,
      variant_name: 'Default',
      product_name: '1 Month License',
      tier: 'month',
      gross_usd: 1,
      fee_usd: 0.55,
      net_usd: 0.45,
      pricing_version: 'v1',
      activation_limit: 1,
      activation_usage: 1,
      install_origin: 'legacy',
    })
    // The identity is the install: the extension that activates is that install, so attribution is 100%.
    expect(purchased.properties.distinct_id).toMatch(UUID_V4_PATTERN)
    expect(purchased.properties.install_id).toBe(purchased.properties.distinct_id)
    await expect(storedRecord()).resolves.toMatchObject({
      id: purchased.properties.distinct_id,
      reportedOrders: [4242],
    })
  })

  it('time is when the key was created (the order time), not the activation time', async () => {
    const calls = stubFetch()
    const before = Date.now()

    await activate()
    await vi.waitFor(() => expect(importedEvents(calls)).toHaveLength(1))

    const [purchased] = importedEvents(calls)
    expect(purchased.properties.time).toBe(Date.parse(LICENSE_KEY.created_at))
    expect(purchased.properties.time).toBeLessThan(before - 24 * 60 * 60 * 1000)
  })

  it('$insert_id is purchased-<order_id>: at most 36 characters, only alphanumerics and hyphens', async () => {
    const calls = stubFetch()

    await activate()
    await vi.waitFor(() => expect(importedEvents(calls)).toHaveLength(1))

    const [purchased] = importedEvents(calls)
    expect(purchased.properties.$insert_id).toBe('purchased-4242')
    expect(purchased.properties.$insert_id).toMatch(INSERT_ID_PATTERN)
  })

  it('neither the license key nor the name and email of the buyer are included anywhere', async () => {
    const calls = stubFetch()

    await activate()
    await vi.waitFor(() => expect(importedEvents(calls)).toHaveLength(1))

    const mixpanelBodies = calls
      .filter((call) => call.url.includes('api.mixpanel.com'))
      .map((call) => JSON.stringify(call.body))
    expect(mixpanelBodies.length).toBeGreaterThan(0)

    for (const body of mixpanelBodies) {
      expect(body).not.toContain(LICENSE_KEY.key)
      expect(body).not.toContain(META.customer_email)
      expect(body).not.toContain(META.customer_name)
      expect(body).not.toContain('customer_')
    }
  })

  it('is not sent on usage 2 (a second device), and the activation still works', async () => {
    const calls = stubFetch(activateBody({ license_key: { activation_usage: 2, activation_limit: 3 } }))

    await expect(activate()).resolves.toEqual({
      licenseKey: LICENSE_KEY.key,
      instanceId: 'INST-1',
      licenseKeyId: LICENSE_KEY.id,
    })
    await settle()

    expect(importedEvents(calls)).toHaveLength(0)
  })

  it('is not sent a second time when the same order_id is activated again (after a deactivate)', async () => {
    const calls = stubFetch()

    await activate()
    await vi.waitFor(() => expect(importedEvents(calls)).toHaveLength(1))

    // The same module instance is reused. The record is in storage, so the result would be the same with a new
    // instance.
    const { licenseHandler } = await import('../entrypoints/background/message/license.message')
    await licenseHandler.activateLicenseKey?.({ licenseKey: LICENSE_KEY.key }, {} as any)
    await settle()

    expect(importedEvents(calls)).toHaveLength(1)
  })

  it('is not sent without an order_id: purchased-undefined is never created', async () => {
    const calls = stubFetch(activateBody({ meta: { order_id: undefined } }))

    await expect(activate()).resolves.toMatchObject({ instanceId: 'INST-1' })
    await settle()

    expect(importedEvents(calls)).toHaveLength(0)
  })

  it('the activation works without meta or license_key in the response, only the event is missing', async () => {
    const calls = stubFetch(activateBody({ meta: null, license_key: null }))

    await expect(activate()).resolves.toMatchObject({ instanceId: 'INST-1' })
    await settle()

    expect(importedEvents(calls)).toHaveLength(0)
  })

  it('sends an unknown variant with tier unknown and list price 0 and calls console.log, and the activation succeeds', async () => {
    const calls = stubFetch(activateBody({ meta: { variant_id: 999999 } }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(activate()).resolves.toMatchObject({ instanceId: 'INST-1' })
    await vi.waitFor(() => expect(importedEvents(calls)).toHaveLength(1))

    const [purchased] = importedEvents(calls)
    expect(purchased.properties).toMatchObject({ tier: 'unknown', gross_usd: 0, fee_usd: 0.5, net_usd: 0 })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('unknown variant 999999'))
  })

  it('Lifetime is lifetime / 19.9 / 1.5 / 18.4', async () => {
    const calls = stubFetch(activateBody({ meta: { variant_id: 621271, product_name: 'Lifetime License' } }))

    await activate()
    await vi.waitFor(() => expect(importedEvents(calls)).toHaveLength(1))

    expect(importedEvents(calls)[0].properties).toMatchObject({
      tier: 'lifetime',
      gross_usd: 19.9,
      fee_usd: 1.5,
      net_usd: 18.4,
    })
  })

  it('the activation succeeds even if queueing fails: analytics does not block it', async () => {
    const calls = stubFetch()
    // The record cannot be read → reportPurchase throws → the handler swallows it with a log.
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValue(new Error('storage down'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(activate()).resolves.toEqual({
      licenseKey: LICENSE_KEY.key,
      instanceId: 'INST-1',
      licenseKeyId: LICENSE_KEY.id,
    })
    await expect(fakeBrowser.storage.sync.get('licenseKey')).resolves.toEqual({ licenseKey: LICENSE_KEY.key })
    await vi.waitFor(() => expect(log).toHaveBeenCalled())

    expect(importedEvents(calls)).toHaveLength(0)
  })

  it('nothing goes out and no record is created when technical data is denied in Firefox (D-7)', async () => {
    const calls = stubFetch()
    vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(false as any)

    await expect(activate()).resolves.toMatchObject({ instanceId: 'INST-1' })
    await settle()

    expect(importedEvents(calls)).toHaveLength(0)
    await expect(storedRecord()).resolves.toBeUndefined()
  })
})
