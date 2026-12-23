import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import {
  buildFeedbackCommit,
  buildFeedbackFields,
  FEEDBACK_COLLECTION,
} from '../entrypoints/background/api/feedback.api'
import { INSTALL_KEY } from '../entrypoints/background/identity'
import type { InstallRecord } from '../entrypoints/background/identity'
import { feedbackHandler, parseFeedback } from '../entrypoints/background/message/feedback.message'
import { FEEDBACK_DRAFT_KEY } from '../utils/feedback'

// This is a regression test. It asserts the shape in which one piece of feedback (2026-10-06) goes out to Firestore as
// the correct behavior: the field names and codes are a contract with `firestore.rules` (`isFeedback`) in the landing
// site's repository (the rules themselves were tested there with the emulator), the install UUID is only attached with
// Firefox's technical data consent, and the draft is only deleted after the feedback was saved.

const INSTALL: InstallRecord = {
  id: '00000000-0000-4000-8000-0000000000a0',
  origin: 'install',
  installedAt: '2026-09-19T12:39:23.000Z',
  cohortWeek: '2026-W38',
  firstVersion: '1.4.6.2',
  createdAt: 1,
  lastEmail: 'console-account@example.com',
  reportedOrders: [],
}

const COMMIT_URL = 'https://firestore.googleapis.com/v1/projects/firexport---prod/databases/(default)/documents:commit'

type FetchCall = { url: string; init: RequestInit }

function stubFetch(status = 200): FetchCall[] {
  const calls: FetchCall[] = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: any, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return new Response('{}', { status })
    }),
  )

  return calls
}

function sentFields(call: FetchCall | undefined): Record<string, { stringValue: string }> {
  return JSON.parse(String(call?.init.body)).writes[0].update.fields
}

beforeEach(async () => {
  vi.stubEnv('BROWSER', 'firefox')
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9' } as any)
  await fakeBrowser.storage.local.set({ [INSTALL_KEY]: INSTALL })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('buildFeedbackFields', () => {
  const context = { installId: INSTALL.id, version: '1.4.10', browser: 'chrome', lang: 'zh-TW' }

  it('only the fields the rules accept: source is extension_popup and the text is trimmed', () => {
    expect(
      buildFeedbackFields({ kind: 'bug', message: '  Export hangs \n', email: ' me@example.com ' }, context),
    ).toEqual({
      message: { stringValue: 'Export hangs' },
      kind: { stringValue: 'bug' },
      email: { stringValue: 'me@example.com' },
      source: { stringValue: 'extension_popup' },
      install_id: { stringValue: INSTALL.id },
      version: { stringValue: '1.4.10' },
      browser: { stringValue: 'chrome' },
      lang: { stringValue: 'zh-TW' },
    })
  })

  it('leaves out an unpicked topic, an empty email and a missing install ID instead of sending empty strings', () => {
    expect(
      Object.keys(buildFeedbackFields({ kind: null, message: 'hi', email: '   ' }, { ...context, installId: null })),
    ).toEqual(['message', 'source', 'version', 'browser', 'lang'])
  })
})

describe('buildFeedbackCommit', () => {
  it('only creates the document: fails if it exists, and the submission time is the server time', () => {
    const commit = buildFeedbackCommit('feedback', 'abc', { message: { stringValue: 'hi' } })

    expect(commit).toEqual({
      writes: [
        {
          update: {
            name: 'projects/firexport---prod/databases/(default)/documents/feedback/abc',
            fields: { message: { stringValue: 'hi' } },
          },
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: 'submitted_at', setToServerValue: 'REQUEST_TIME' }],
        },
      ],
    })
  })

  it('dev builds write to feedback_dev, so as not to mix with real feedback', () => {
    // In vitest import.meta.env.DEV is true.
    expect(FEEDBACK_COLLECTION).toBe('feedback_dev')
  })
})

describe('parseFeedback', () => {
  it('throws when the message is empty or only whitespace', () => {
    expect(() => parseFeedback({ message: '' })).toThrow('invalid feedback message')
    expect(() => parseFeedback({ message: ' \n ' })).toThrow('invalid feedback message')
    expect(() => parseFeedback(null)).toThrow('invalid feedback message')
  })

  it('throws above the limit (5,000 characters), in the same unit as the rules (UTF-16)', () => {
    expect(parseFeedback({ message: 'a'.repeat(5000) }).message).toHaveLength(5000)
    expect(() => parseFeedback({ message: 'a'.repeat(5001) })).toThrow('invalid feedback message')
  })

  it('the email has to be empty or have the shape the rules expect', () => {
    expect(parseFeedback({ message: 'hi', email: '' }).email).toBe('')
    expect(parseFeedback({ message: 'hi', email: 'a@b' }).email).toBe('a@b')
    expect(() => parseFeedback({ message: 'hi', email: 'not an email' })).toThrow('invalid feedback email')
  })

  it('the topic is one of four codes or missing', () => {
    expect(parseFeedback({ message: 'hi', kind: 'idea' }).kind).toBe('idea')
    expect(parseFeedback({ message: 'hi' }).kind).toBeNull()
    expect(() => parseFeedback({ message: 'hi', kind: 'praise' })).toThrow('invalid feedback kind')
  })

  it('does not put user text into the thrown message', () => {
    expect(() => parseFeedback({ message: 'hi', email: 'secret stuff' })).toThrow(/^invalid feedback email$/)
  })
})

describe('submitFeedback', () => {
  it('creates one document in Firestore and deletes the draft; the version, browser, popup language and install UUID are attached', async () => {
    const calls = stubFetch()
    await fakeBrowser.storage.local.set({
      [FEEDBACK_DRAFT_KEY]: { kind: 'bug', message: 'Export hangs', email: '' },
    })

    await expect(
      feedbackHandler.submitFeedback?.({ kind: 'bug', message: 'Export hangs', email: '', lang: 'ko' }, {}),
    ).resolves.toEqual({ sent: true })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(COMMIT_URL)
    expect(calls[0]?.init.method).toBe('POST')
    // A fetch from an extension without host permission follows CORS. The header Firestore allows is content-type
    // (preflight, 2026-10-06).
    expect(calls[0]?.init.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(sentFields(calls[0])).toEqual({
      message: { stringValue: 'Export hangs' },
      kind: { stringValue: 'bug' },
      source: { stringValue: 'extension_popup' },
      install_id: { stringValue: INSTALL.id },
      version: { stringValue: '9.9.9' },
      browser: { stringValue: 'firefox' },
      lang: { stringValue: 'ko' },
    })
    expect(await fakeBrowser.storage.local.get(FEEDBACK_DRAFT_KEY)).toEqual({})
  })

  it('does not include the account email, even when the install record has it', async () => {
    const calls = stubFetch()

    await feedbackHandler.submitFeedback?.({ message: 'hi', lang: 'en' }, {})

    expect(String(calls[0]?.init.body)).not.toContain('console-account@example.com')
  })

  it('does not include the install UUID when technical data is declined in Firefox (D-7)', async () => {
    vi.spyOn(fakeBrowser.permissions, 'contains').mockResolvedValue(false as any)
    const calls = stubFetch()

    await feedbackHandler.submitFeedback?.({ message: 'hi', lang: 'en' }, {})

    expect(sentFields(calls[0])).not.toHaveProperty('install_id')
    expect(sentFields(calls[0])).toMatchObject({ message: { stringValue: 'hi' }, version: { stringValue: '9.9.9' } })
  })

  it('records an unknown language as English', async () => {
    const calls = stubFetch()

    await feedbackHandler.submitFeedback?.({ message: 'hi', lang: 'ko_KR!' }, {})

    expect(sentFields(calls[0]).lang).toEqual({ stringValue: 'en' })
  })

  it('throws and keeps the draft when Firestore does not accept it', async () => {
    stubFetch(403)
    const draft = { kind: null, message: 'hi', email: '' }
    await fakeBrowser.storage.local.set({ [FEEDBACK_DRAFT_KEY]: draft })

    await expect(feedbackHandler.submitFeedback?.({ message: 'hi', lang: 'en' }, {})).rejects.toThrow(
      'feedback not saved: 403',
    )
    expect(await fakeBrowser.storage.local.get(FEEDBACK_DRAFT_KEY)).toEqual({ [FEEDBACK_DRAFT_KEY]: draft })
  })

  it('does not go to the network when the shape is wrong', async () => {
    const calls = stubFetch()

    await expect(feedbackHandler.submitFeedback?.({ message: ' ', lang: 'en' }, {})).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })
})
