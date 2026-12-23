/** @vitest-environment happy-dom */
import { join } from 'node:path'
import { compile } from 'sass-embedded'
import { describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  DEFAULT_DISPLAY_OPTIONS,
  DISPLAY_OPTIONS_KEY,
  POPUP_THEMES,
  applyPopupTheme,
  followPopupTheme,
  readDisplayOptions,
  toDisplayOptions,
  watchDisplayOptions,
  writeDisplayOptions,
} from '../utils/displayOptions'

// The contract of the two display settings (2026-11-20: the popup theme and hiding the logo in the console,
// utils/displayOptions.ts). The key name, field names and theme values are a contract once shipped.

async function flush() {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

describe('storage contract', () => {
  it('the key is displayOptions, the theme values are device, light and dark, and the default is device with the logo shown', () => {
    expect(DISPLAY_OPTIONS_KEY).toBe('displayOptions')
    expect(POPUP_THEMES).toEqual(['device', 'light', 'dark'])
    expect(DEFAULT_DISPLAY_OPTIONS).toEqual({ popupTheme: 'device', hideLogo: false })
  })

  it('reads unknown values as the default: a hideLogo that is not a boolean is not read as hidden', () => {
    expect(toDisplayOptions(undefined)).toEqual(DEFAULT_DISPLAY_OPTIONS)
    expect(toDisplayOptions([])).toEqual(DEFAULT_DISPLAY_OPTIONS)
    expect(toDisplayOptions({ popupTheme: 'sepia', hideLogo: 'true' })).toEqual(DEFAULT_DISPLAY_OPTIONS)
    expect(toDisplayOptions({ popupTheme: 'dark', hideLogo: true })).toEqual({ popupTheme: 'dark', hideLogo: true })
  })

  it('is the default when missing or when the read fails', async () => {
    await expect(readDisplayOptions()).resolves.toEqual(DEFAULT_DISPLAY_OPTIONS)

    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(fakeBrowser.storage.local, 'get').mockRejectedValueOnce(new Error('gone'))

    await expect(readDisplayOptions()).resolves.toEqual(DEFAULT_DISPLAY_OPTIONS)
  })

  it('keeps fields unknown to this build when writing, and throws on failure', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { later: 'x', popupTheme: 'light' } })

    await writeDisplayOptions({ popupTheme: 'dark', hideLogo: true })

    await expect(fakeBrowser.storage.local.get('displayOptions')).resolves.toEqual({
      displayOptions: { later: 'x', popupTheme: 'dark', hideLogo: true },
    })

    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    await expect(writeDisplayOptions(DEFAULT_DISPLAY_OPTIONS)).rejects.toThrow('quota')
  })

  it('listens only to that key of storage.local', async () => {
    const heard: unknown[] = []
    const stop = watchDisplayOptions((options) => heard.push(options))

    await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: true } })
    await fakeBrowser.storage.sync.set({ displayOptions: { hideLogo: true } })
    await fakeBrowser.storage.local.set({ displayOptions: { hideLogo: true } })

    expect(heard).toEqual([{ popupTheme: 'device', hideLogo: true }])

    stop()
    await fakeBrowser.storage.local.set({ displayOptions: { popupTheme: 'dark' } })

    expect(heard).toHaveLength(1)
  })
})

describe('popup theme: <html data-theme>', () => {
  it('light and dark set the attribute, and the device setting removes it', () => {
    const root = document.createElement('html')

    applyPopupTheme(root, 'dark')
    expect(root.getAttribute('data-theme')).toBe('dark')

    applyPopupTheme(root, 'light')
    expect(root.getAttribute('data-theme')).toBe('light')

    applyPopupTheme(root, 'device')
    expect(root.hasAttribute('data-theme')).toBe(false)
  })

  it('applies the stored theme before resolving, then follows what is saved later (Save in the popup → the same popup and an open read meter page)', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { popupTheme: 'dark' } })
    const root = document.createElement('html')

    await followPopupTheme(root)

    expect(root.getAttribute('data-theme')).toBe('dark')

    await fakeBrowser.storage.local.set({ displayOptions: { popupTheme: 'device', hideLogo: true } })
    await flush()

    expect(root.hasAttribute('data-theme')).toBe(false)

    await fakeBrowser.storage.local.set({ displayOptions: { popupTheme: 'light' } })
    await flush()

    expect(root.getAttribute('data-theme')).toBe('light')
  })

  it('has no attribute when nothing is stored (as before: follows the device)', async () => {
    const root = document.createElement('html')

    await followPopupTheme(root)

    expect(root.hasAttribute('data-theme')).toBe(false)
  })

  it('the popup sheet picks the dark tokens by that attribute: when the OS is dark and the attribute is not light, and when the attribute is dark, with the console preview the same', () => {
    const css = compile(join(process.cwd(), 'entrypoints', 'popup', 'style.scss')).css
    const darkBg = /--fx-bg:\s*#121212/

    const forced = css.match(/:root\[data-theme=["']?dark["']?\]\s*\{([^}]*)\}/)
    const media = css.match(
      /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme=["']?light["']?\]\)\s*\{([^}]*)\}/,
    )

    expect(forced?.[1]).toMatch(darkBg)
    expect(media?.[1]).toMatch(darkBg)
    // The light tokens at the top are still `:root`.
    expect(css).toMatch(/:root\s*\{[^}]*--fx-bg:\s*#fafafa/)
    expect(css).toMatch(/:root\[data-theme=["']?dark["']?\] \.cm\s*\{[^}]*--cm-raised:\s*#2b2b2b/)
    expect(css).toMatch(/:root:not\(\[data-theme=["']?light["']?\]\) \.cm\s*\{[^}]*--cm-raised:\s*#2b2b2b/)
    // No bare dark block without the attribute (the earlier shape) is left. If one were, OS dark would win even when
    // light is chosen.
    expect(css).not.toMatch(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{/)
  })

  it('native controls of the read meter page follow the chosen scheme too', () => {
    const css = compile(join(process.cwd(), 'entrypoints', 'meter', 'style.scss')).css

    expect(css).toMatch(/:root\[data-theme=["']?light["']?\]\s*\{\s*color-scheme:\s*light;?\s*\}/)
    expect(css).toMatch(/:root\[data-theme=["']?dark["']?\]\s*\{\s*color-scheme:\s*dark;?\s*\}/)
  })
})
