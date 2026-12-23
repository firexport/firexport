// Pins the seed harness's emulator mode (`--emulator`, 2026-10-03) and the byte bodies fixed on the same day. **These
// are regression tests, not characterization tests**: the assertions here say "it must be this way", not "this is how
// it happens to be now".
//
// They protect three things.
//   1. Emulator mode sends **nothing** to a real Google host. For a host that is not in the table, it stops before
//      sending.
//   2. The ports in the address table match `emulators` in firebase.json. If only one side changes, the seed reaches
//      nothing.
//   3. A byte body (Storage's `pixel.png`) goes out as bytes. Before, it was uploaded as the text
//      `{"type":"Buffer","data":[…]}`.
//
// No network is used; everything runs on a fake fetch.

import { readFileSync } from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { EMULATOR_HOSTS, EMULATOR_UI, SeedError, api, emulatorUrl } from '../scripts/seed-http.mjs'
import { SERVICES, runsOnEmulator, serviceByName } from '../scripts/seed-registry.mjs'
import { multipartUpload, storage } from '../scripts/seed-storage.mjs'

const PROJECT = 'demo-unit-test'
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }

function fakeFetch(respond: (url: string, method: string) => unknown = () => ({})) {
  const calls: Call[] = []
  const fetchMock = vi.fn(
    async (input: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown }) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ url, method, headers: init?.headers ?? {}, body: init?.body })
      return new Response(JSON.stringify(respond(url, method)), { status: 200 })
    },
  )
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

const ctxOf = (emulator: boolean) => ({ projectId: PROJECT, token: 'unit-test-token', log: () => {}, emulator })

/** Takes a service from the registry. Throws if it is missing, because this repository's lint forbids `!`. */
function svc(name: string) {
  const found = serviceByName(name)
  if (!found) throw new Error(`the registry has no service named ${name}`)
  return found
}

const startsWithPng = (bytes: unknown) => bytes instanceof Uint8Array && PNG_SIGNATURE.every((b, i) => bytes[i] === b)

/**
 * Splits a multipart body into the metadata JSON and the body bytes. The boundary is read from the Content-Type header.
 */
function splitMultipart(call: Call) {
  const boundary = /boundary=(.+)$/.exec(call.headers['Content-Type'] ?? '')?.[1]
  if (!boundary || !(call.body instanceof Uint8Array)) throw new Error('not multipart')
  const raw = Buffer.from(call.body)
  const metaStart = raw.indexOf('\r\n\r\n') + 4
  const second = raw.indexOf(`\r\n--${boundary}\r\n`)
  const mediaStart = raw.indexOf('\r\n\r\n', second + 2) + 4
  const mediaEnd = raw.lastIndexOf(`\r\n--${boundary}--`)
  return {
    meta: JSON.parse(raw.subarray(metaStart, second).toString('utf8')),
    media: new Uint8Array(raw.subarray(mediaStart, mediaEnd)),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('byte bodies (fixed 2026-10-03)', () => {
  it('api sends bytes as they are, strings as they are, and everything else as JSON', async () => {
    const { calls } = fakeFetch()
    const bytes = new Uint8Array(PNG_SIGNATURE)
    await api(ctxOf(false), 'https://storage.googleapis.com/a', { method: 'POST', body: bytes })
    await api(ctxOf(false), 'https://storage.googleapis.com/b', { method: 'POST', body: Buffer.from(bytes) })
    await api(ctxOf(false), 'https://storage.googleapis.com/c', { method: 'POST', body: 'a,b\n1,2\n' })
    await api(ctxOf(false), 'https://storage.googleapis.com/d', { method: 'POST', body: { metadata: { k: 'v' } } })

    const [asBytes, asBuffer, asText, asObject] = calls.map((c) => c.body)
    expect(asBytes).toBe(bytes)
    expect(startsWithPng(asBuffer)).toBe(true)
    expect(asText).toBe('a,b\n1,2\n')
    expect(asObject).toBe('{"metadata":{"k":"v"}}')
  })

  it('pixel.png is uploaded as PNG bytes on the real GCS path too', async () => {
    const { calls } = fakeFetch((url) =>
      url.includes('/storage/v1/b?project=') ? { items: [{ name: `${PROJECT}.firebasestorage.app` }] } : {},
    )
    const { items } = storage.plan({ projectId: PROJECT })
    await storage.apply(ctxOf(false), items)

    const pixel = calls.find((c) => c.url.includes('uploadType=media') && c.url.includes('pixel.png'))
    expect(pixel?.headers['Content-Type']).toBe('image/png')
    expect(startsWithPng(pixel?.body)).toBe(true)
    // The real GCS side takes the same path as before 2026-10-03: a media upload, then a PATCH if there is metadata.
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1)
  })
})

describe('emulator mode', () => {
  it('the ports in the address table match emulators in firebase.json', () => {
    const { emulators } = JSON.parse(readFileSync(new URL('../firebase.json', import.meta.url), 'utf8'))
    const portOf = (origin = '') => Number(new URL(origin).port)

    expect(portOf(EMULATOR_HOSTS['firestore.googleapis.com']?.origin)).toBe(emulators.firestore.port)
    expect(portOf(EMULATOR_HOSTS['identitytoolkit.googleapis.com']?.origin)).toBe(emulators.auth.port)
    expect(portOf(EMULATOR_HOSTS['storage.googleapis.com']?.origin)).toBe(emulators.storage.port)
    expect(portOf(EMULATOR_UI)).toBe(emulators.ui.port)
  })

  it('carries over the path and query character by character', () => {
    expect(emulatorUrl('https://firestore.googleapis.com/v1/projects/p/databases/(default)/documents:commit')).toBe(
      'http://127.0.0.1:8080/v1/projects/p/databases/(default)/documents:commit',
    )
    expect(emulatorUrl('https://identitytoolkit.googleapis.com/v1/projects/p/accounts:batchCreate')).toBe(
      'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/p/accounts:batchCreate',
    )
    expect(emulatorUrl('https://storage.googleapis.com/storage/v1/b/p.appspot.com/o/fx-seed%2Fa%20b.txt?x=1')).toBe(
      'http://127.0.0.1:9199/storage/v1/b/p.appspot.com/o/fx-seed%2Fa%20b.txt?x=1',
    )
  })

  it('sends nothing to a host that is not in the table and stops with NOT_PROVISIONED', async () => {
    const { fetchMock } = fakeFetch()
    const call = api(ctxOf(true), 'https://firebasedataconnect.googleapis.com/v1/projects/p/locations/-/services')

    await expect(call).rejects.toBeInstanceOf(SeedError)
    await expect(call).rejects.toMatchObject({ code: 'NOT_PROVISIONED' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('api changes the address only with ctx.emulator', async () => {
    const { calls } = fakeFetch()
    await api(ctxOf(true), 'https://firestore.googleapis.com/v1/x')
    await api(ctxOf(false), 'https://firestore.googleapis.com/v1/x')

    expect(calls.map((c) => c.url)).toEqual(['http://127.0.0.1:8080/v1/x', 'https://firestore.googleapis.com/v1/x'])
  })

  it('services that run on the emulator leave out Data Connect (no host) and indexes (no API)', () => {
    expect(SERVICES.filter(runsOnEmulator).map((s) => s.name)).toEqual([
      'firestore',
      'auth',
      'storage',
      'firestore-bulk',
    ])
    expect(runsOnEmulator(svc('dataconnect'))).toBe(false)
    expect(runsOnEmulator(svc('firestore-indexes'))).toBe(false)
  })

  it('Storage does not ask for buckets and sends contentType, metadata and bytes in one multipart request', async () => {
    const { calls } = fakeFetch()
    const { items } = storage.plan({ projectId: PROJECT })
    const { created } = await storage.apply(ctxOf(true), items)

    expect(created).toBe(items.length)
    // The emulator has no bucket list API (404). We do not ask.
    expect(calls.filter((c) => c.url.includes('/storage/v1/b?'))).toEqual([])
    // A metadata PATCH (v1) gives a 501 on the emulator. We do not send it.
    expect(calls.filter((c) => c.method !== 'POST')).toEqual([])
    expect(calls).toHaveLength(items.length)
    for (const c of calls) {
      expect(c.url).toBe(`http://127.0.0.1:9199/upload/storage/v1/b/${PROJECT}.appspot.com/o?uploadType=multipart`)
    }

    const byName = new Map(calls.map((c) => splitMultipart(c)).map((p) => [p.meta.name, p]))
    expect([...byName.keys()].sort()).toEqual(items.map((i) => i.id).sort())

    const pixel = byName.get('fx-seed/root/pixel.png')
    expect(pixel?.meta.contentType).toBe('image/png')
    expect(startsWithPng(pixel?.media)).toBe(true)

    const json = byName.get('fx-seed/root/data.json')
    expect(json?.meta.contentType).toBe('application/json')

    const withMeta = byName.get('fx-seed/root/with-metadata.txt')
    expect(withMeta?.meta.metadata).toEqual({ seededBy: 'firexport', note: 'a comma in the value, and "quotes"' })
    expect(Buffer.from(withMeta?.media ?? []).toString('utf8')).toBe('This file has custom metadata.')
  })

  it('multipart metadata is the name and contentType, with custom metadata only when there is some', () => {
    const req = multipartUpload({ id: 'fx-seed/x.txt', contentType: 'text/plain' }, 'x')
    const { meta, media } = splitMultipart({ url: '', method: req.method, headers: req.headers, body: req.body })

    expect(meta).toEqual({ name: 'fx-seed/x.txt', contentType: 'text/plain' })
    expect(Buffer.from(media).toString('utf8')).toBe('x')
  })
})
