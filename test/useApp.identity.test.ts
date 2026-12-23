/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import {
  captureDownloads,
  flushAsync,
  renderConsolePage,
  renderFirestoreHook,
  setConsoleUrl,
} from './helpers/firestoreApp'

// This is a regression test. Asserts the flow of the account email at export time as the "correct behavior" at the hook
// level: when there is an account meta, accountEmail of the track message carries that email as is.
// Since 2026-09-12 this value is a property, not the identity (distinct_id is the installation UUID of the background).
// The field was also renamed from userId to accountEmail, because its meaning changed.
//
// Until 2026-08-31 this suite asserted the exact opposite: a hash (`ga_<hex>`) was sent, and "the original email is
// nowhere in the message". Going back to plain text was a deliberate decision, so the assertion was reversed too.
// The first case below is therefore no longer a protection but **a statement of what is disclosed**: it pins in code
// the fact that the original email crosses the message boundary and goes all the way to Mixpanel.
//
// Instead of stubBackground, this adds its own listener that records whole raw messages, because the question to ask of
// the raw message is not only about the accountEmail field but "what does the message carry".

const EMAIL = 'test@example.com'

function stubBackgroundRaw() {
  const messages: any[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    messages.push(message)
    // Answers both license requests with null, which makes it the basic plan. track is also answered with a success
    // envelope.
    sendResponse({ data: null })
    return true
  })

  return messages
}

function setAccountMeta(content: string) {
  const meta = document.createElement('meta')
  meta.setAttribute('name', 'fbc-profile-acct')
  meta.setAttribute('content', content)
  document.head.append(meta)
}

async function runExport() {
  setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
  renderConsolePage({
    headers: ['Document ID', 'name'],
    rows: [['u1', '"kim"']],
    totalLabel: '1 - 1 / 1',
  })

  captureDownloads()
  vi.stubGlobal('alert', vi.fn())

  const hook = await renderFirestoreHook()

  await act(async () => {
    await hook.current().onExport({ format: 'csv' })
  })
  await flushAsync()
  await hook.unmount()
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('the account email of useFirestoreApp', () => {
  it('sends the email of the account meta in plain text as accountEmail of the track message', async () => {
    setAccountMeta(` ${EMAIL.toUpperCase()} `)

    const messages = stubBackgroundRaw()
    await runExport()

    const trackMessages = messages.filter((message) => message?.type === 'track')
    expect(trackMessages).toHaveLength(1)
    // Normalization goes no further than trim + toLowerCase.
    expect(trackMessages[0].data.accountEmail).toBe(EMAIL)

    // It is not hashed, so the original crosses the message boundary. This is a record of what is disclosed, not a
    // protection.
    expect(JSON.stringify(messages)).toContain(EMAIL)
  })

  it('accountEmail is null without an account meta, and the background sends with the installation UUID anyway', async () => {
    const messages = stubBackgroundRaw()
    await runExport()

    const trackMessages = messages.filter((message) => message?.type === 'track')
    expect(trackMessages).toHaveLength(1)
    expect(trackMessages[0].data.accountEmail).toBeNull()
  })

  it('the export event (success: false) carries accountEmail even when the scrape fails, so a failure can be traced to that account too', async () => {
    setAccountMeta(EMAIL)

    const messages = stubBackgroundRaw()

    setConsoleUrl({ query: 'q1', scopeType: 'collection', scopeName: 'users' })
    // The console DOM is not rendered: checkMovableTo('prev') does not find the button and throws.
    captureDownloads()
    vi.stubGlobal('alert', vi.fn())
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    const hook = await renderFirestoreHook()

    await act(async () => {
      await hook.current().onExport({ format: 'csv' })
    })
    await flushAsync()
    await hook.unmount()

    const trackMessages = messages.filter((message) => message?.type === 'track')
    expect(trackMessages).toHaveLength(1)
    expect(trackMessages[0].data.event).toBe('export')
    expect(trackMessages[0].data.props).toMatchObject({ success: false, failure_reason: 'Error: no prev button' })
    expect(trackMessages[0].data.accountEmail).toBe(EMAIL)
    expect(log).toHaveBeenCalled()
  })
})
