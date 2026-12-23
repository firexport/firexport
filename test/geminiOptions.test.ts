import { describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  DEFAULT_GEMINI_OPTIONS,
  GEMINI_AUTO_SEND_ASKED_KEY,
  GEMINI_OPTIONS_KEY,
  markGeminiAutoSendAsked,
  readGeminiAutoSendAsked,
  readGeminiOptions,
  toGeminiOptions,
  writeGeminiOptions,
} from '../utils/geminiOptions'

// The contract of the Gemini settings (2026-12-11: whether 'Ask Gemini' in the quick query form also presses send,
// utils/geminiOptions.ts). The key name and field names are a contract from the moment they ship. The group and Save in
// the popup are in test/popup.render.test.tsx, and what the form reads is in test/quickQuery.render.test.tsx.

describe('storage contract', () => {
  it('the key is geminiOptions and sending automatically is off by default', () => {
    expect(GEMINI_OPTIONS_KEY).toBe('geminiOptions')
    expect(DEFAULT_GEMINI_OPTIONS).toEqual({ autoSend: false })
  })

  it('reads an unknown value as the default, and does not send unless it is the boolean true', () => {
    expect(toGeminiOptions(undefined)).toEqual(DEFAULT_GEMINI_OPTIONS)
    expect(toGeminiOptions([])).toEqual(DEFAULT_GEMINI_OPTIONS)
    expect(toGeminiOptions({ autoSend: 'true' })).toEqual(DEFAULT_GEMINI_OPTIONS)
    expect(toGeminiOptions({ autoSend: true })).toEqual({ autoSend: true })
  })

  it('a failed read gives the default and a failed write throws', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await fakeBrowser.storage.local.set({ [GEMINI_OPTIONS_KEY]: { autoSend: true } })
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('gone'))

    await expect(readGeminiOptions()).resolves.toEqual(DEFAULT_GEMINI_OPTIONS)
    await expect(readGeminiOptions()).resolves.toEqual({ autoSend: true })

    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    await expect(writeGeminiOptions({ autoSend: false })).rejects.toThrow('quota')
    await expect(readGeminiOptions()).resolves.toEqual({ autoSend: true })
  })
})

describe('whether it asked to turn on automatic sending, which is not a setting', () => {
  it('the only key is geminiAutoSendAsked: false before asking, true once marked', async () => {
    expect(GEMINI_AUTO_SEND_ASKED_KEY).toBe('geminiAutoSendAsked')
    await expect(readGeminiAutoSendAsked()).resolves.toBe(false)

    await markGeminiAutoSendAsked()

    await expect(readGeminiAutoSendAsked()).resolves.toBe(true)
    expect(await fakeBrowser.storage.local.get(null)).toEqual({ [GEMINI_AUTO_SEND_ASKED_KEY]: true })
  })

  it('counts as asked when it cannot be read (does not ask), and swallows a failure to mark it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('gone'))

    await expect(readGeminiAutoSendAsked()).resolves.toBe(true)

    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    await expect(markGeminiAutoSendAsked()).resolves.toBeUndefined()
    await expect(readGeminiAutoSendAsked()).resolves.toBe(false)
  })
})
