// Two display settings (2026-11-20): hiding the Firexport logo, and the popup theme (light or dark), which follows the
// device or is chosen by hand.
// They live in this device's `storage.local`, like the export settings (utils/exportOptions.ts). The only place to
// change them is the `Display` group in the settings view of the toolbar popup (popup/SettingsView.tsx), and they are
// stored only when Save is pressed.
//
// - `popupTheme`: the colors of the toolbar popup and of the read meter page (which shares the popup's stylesheet and
//   tokens, see meter/main.tsx). `'device'` (as before: follows the scheme of the browser or OS), `'light'` or
//   `'dark'`. Firexport's UI inside the console does not follow it. That UI gets the console's theme through host CSS
//   variables.
// - `hideLogo`: does not draw the logo (the image) that Firexport draws inside the console, nor the name next to it
//   (`Firexport`) (app.content/ui/FirexportLogo.tsx). The logo in the header of the popup and of the meter page also
//   stays, because those are Firexport's own screens.
//
// **The key name (`displayOptions`), the two field names and the values of `popupTheme` (`'device'`, `'light'`,
// `'dark'`) are a contract from the moment they ship.** Changing them silently returns the settings of everyone who
// chose something to the defaults. A failed read or an unknown value means the default (the screen as it was before),
// and a failed write throws (for the same reason as in exportOptions.ts).
//
// This is one of the settings keys of the cloud backup (`CLOUD_BACKUP_SETTINGS_KEYS` in utils/cloudBackup.ts), and it
// returns to the defaults when a free user changes the active project (background/google/projectSwitch.ts: "settings"
// there means all the settings keys of that backup).

export const DISPLAY_OPTIONS_KEY = 'displayOptions'

export type PopupTheme = 'device' | 'light' | 'dark'

/** The order of the dropdown. The first is the default. */
export const POPUP_THEMES: PopupTheme[] = ['device', 'light', 'dark']

export type DisplayOptions = {
  popupTheme: PopupTheme
  hideLogo: boolean
}

export const DEFAULT_DISPLAY_OPTIONS: DisplayOptions = {
  popupTheme: 'device',
  hideLogo: false,
}

/** A known theme as is, otherwise `'device'`. The stored value and the dropdown's value are read by the same rule. */
export function toPopupTheme(value: unknown): PopupTheme {
  return POPUP_THEMES.find((theme) => theme === value) ?? 'device'
}

export function toDisplayOptions(stored: unknown): DisplayOptions {
  const record = isRecord(stored) ? stored : {}

  return {
    popupTheme: toPopupTheme(record.popupTheme),
    hideLogo: record.hideLogo === true,
  }
}

export function isSameDisplayOptions(a: DisplayOptions, b: DisplayOptions): boolean {
  return a.popupTheme === b.popupTheme && a.hideLogo === b.hideLogo
}

export async function readDisplayOptions(): Promise<DisplayOptions> {
  try {
    const stored = await browser.storage.local.get(DISPLAY_OPTIONS_KEY)

    return toDisplayOptions(stored?.[DISPLAY_OPTIONS_KEY])
  } catch (e) {
    console.log(e)
    return DEFAULT_DISPLAY_OPTIONS
  }
}

/**
 * Saves. **Throws on failure.** If the stored value has fields this build does not know, they are kept, so that after
 * the cloud backup restores a newer build's fields into an older build, Save in the older build does not delete them
 * (same as writeExportOptions).
 */
export async function writeDisplayOptions(options: DisplayOptions): Promise<void> {
  const stored = (await browser.storage.local.get(DISPLAY_OPTIONS_KEY))?.[DISPLAY_OPTIONS_KEY]
  const unknown = isRecord(stored) ? stored : {}

  await browser.storage.local.set({ [DISPLAY_OPTIONS_KEY]: { ...unknown, ...toDisplayOptions(options) } })
}

/**
 * Listens for what another screen saved (saved in the popup → open console tabs and the meter page). Does nothing where
 * `storage.onChanged` does not exist (such as the onboarding demo, removed on 2026-11-23).
 */
export function watchDisplayOptions(listener: (options: DisplayOptions) => void): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handle = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = areaName === 'local' ? changes[DISPLAY_OPTIONS_KEY] : undefined

    if (change !== undefined) {
      listener(toDisplayOptions(change.newValue))
    }
  }

  onChanged.addListener(handle)

  return () => {
    onChanged.removeListener(handle)
  }
}

/**
 * Applies the theme to the `<html>` of an extension page (popup, meter) as `data-theme="light"|"dark"`, and removes the
 * attribute when following the device. popup/style.scss picks the colors by that attribute (without it,
 * `prefers-color-scheme` as before).
 */
export function applyPopupTheme(root: HTMLElement, theme: PopupTheme): void {
  if (theme === 'device') {
    root.removeAttribute('data-theme')
  } else {
    root.setAttribute('data-theme', theme)
  }
}

/**
 * Applies the stored theme and follows changes to it (Save in the popup → that same popup and any open meter page).
 * Resolves after applying it, so the caller (`main.tsx`) waits and then renders. Does not throw.
 */
export async function followPopupTheme(root: HTMLElement): Promise<void> {
  let isChanged = false

  watchDisplayOptions((options) => {
    isChanged = true
    applyPopupTheme(root, options.popupTheme)
  })

  const options = await readDisplayOptions()

  // INFO: If it changed while reading, that value is the newer one.
  if (!isChanged) {
    applyPopupTheme(root, options.popupTheme)
  }
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
