// Gemini settings (2026-12-11: choosing whether send is pressed automatically too). 'Ask Gemini' in the quick query
// form (app.content/firestore/quickQuery/consoleGemini.ts) opens the console's Gemini panel and types the question in,
// and the user presses send. With `autoSend` on, it presses send too. It is off by default (the user sees what is being
// sent before sending it).
//
// It lives in this device's `storage.local`, like the display settings (utils/displayOptions.ts). The place to change
// it is the `Gemini` group in the settings view of the toolbar popup (popup/SettingsView.tsx), and it is stored only
// when Save is pressed. The quick query form reads it every time it asks. The form can also turn it on once: at the
// first question with automatic sending off, it asks 'Send questions automatically?' (since 2026-12-11, because the
// setting is easy to miss), and 'Yes' turns it on. Whether it asked is stored separately (`GEMINI_AUTO_SEND_ASKED_KEY`,
// not a setting).
//
// **The key name (`geminiOptions`) and the field name (`autoSend`) are a contract from the moment they ship**: changing
// them silently returns the setting of those who turned it on to the default. A failed read or an unknown value means
// the default, and a failed write throws (for the same reason as in displayOptions.ts). **It is not in the cloud
// backup** and exists only on this device (`CLOUD_BACKUP_SETTINGS_KEYS` in utils/cloudBackup.ts and the privacy text on
// the landing site would have to change together; it can be added if wanted).
//
// **When a free user changes the active project, it returns to the default (off)** (2026-12-15,
// background/google/projectSwitch.ts). The mark that it asked stays.

export const GEMINI_OPTIONS_KEY = 'geminiOptions'

export type GeminiOptions = {
  autoSend: boolean
}

export const DEFAULT_GEMINI_OPTIONS: GeminiOptions = {
  autoSend: false,
}

export function toGeminiOptions(stored: unknown): GeminiOptions {
  const record = isRecord(stored) ? stored : {}

  return {
    autoSend: record.autoSend === true,
  }
}

export function isSameGeminiOptions(a: GeminiOptions, b: GeminiOptions): boolean {
  return a.autoSend === b.autoSend
}

export async function readGeminiOptions(): Promise<GeminiOptions> {
  try {
    const stored = await browser.storage.local.get(GEMINI_OPTIONS_KEY)

    return toGeminiOptions(stored?.[GEMINI_OPTIONS_KEY])
  } catch (e) {
    console.log(e)
    return DEFAULT_GEMINI_OPTIONS
  }
}

/**
 * Saves. **Throws on failure.** If the stored value has fields this build does not know, they are kept, so that Save in
 * an older build does not delete fields added by a newer build (same as writeDisplayOptions).
 */
export async function writeGeminiOptions(options: GeminiOptions): Promise<void> {
  const stored = (await browser.storage.local.get(GEMINI_OPTIONS_KEY))?.[GEMINI_OPTIONS_KEY]
  const unknown = isRecord(stored) ? stored : {}

  await browser.storage.local.set({ [GEMINI_OPTIONS_KEY]: { ...unknown, ...toGeminiOptions(options) } })
}

/**
 * The quick query form asked whether to turn on automatic sending and the user answered ('Yes' or 'No'), so it does not
 * ask again. It is not a setting, so it is not in the popup, and neither resetting the settings nor changing the active
 * project deletes it. **The key name is a contract**: changing it asks those who already answered again.
 */
export const GEMINI_AUTO_SEND_ASKED_KEY = 'geminiAutoSendAsked'

/**
 * Whether it asked. If this cannot be read, it counts as asked: a storage that cannot be read cannot keep the answer
 * either, so not asking is better than asking again on every question.
 */
export async function readGeminiAutoSendAsked(): Promise<boolean> {
  try {
    const stored = await browser.storage.local.get(GEMINI_AUTO_SEND_ASKED_KEY)

    return stored?.[GEMINI_AUTO_SEND_ASKED_KEY] === true
  } catch (e) {
    console.log(e)
    return true
  }
}

/** Marks that it asked. A failure is swallowed: it only means asking again next time. */
export async function markGeminiAutoSendAsked(): Promise<void> {
  try {
    await browser.storage.local.set({ [GEMINI_AUTO_SEND_ASKED_KEY]: true })
  } catch (e) {
    console.log(e)
  }
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
