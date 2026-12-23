import { act } from 'react'
import { vi } from 'vitest'

// Gives the scroll box of the settings screen (the dialog in the console, the toolbar popup) a layout: happy-dom does
// no layout, so every position is 0. The sync between the shortcuts and the scroll (`useSettingsSections` in
// entrypoints/app.content/ui/ValueFormatSettings.tsx) works from those positions, so the test sets them.

/**
 * The box is `clientHeight` tall starting at `top` on the screen, and its content is `scrollHeight` tall. The top edge
 * of a group (`.settings-section[data-section]`) is its position in the content (`offsets`) minus the current
 * `scrollTop`, so it moves along with the scroll, as in a browser. The top padding of the box is 0 (there is no
 * stylesheet).
 */
export function fakeSettingsLayout(
  body: HTMLElement,
  offsets: Record<string, number>,
  { top = 100, clientHeight = 400, scrollHeight = 1000 } = {},
) {
  Object.defineProperty(body, 'clientHeight', { configurable: true, value: clientHeight })
  Object.defineProperty(body, 'scrollHeight', { configurable: true, value: scrollHeight })
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({ top } as DOMRect)

  for (const [name, offset] of Object.entries(offsets)) {
    const section = body.querySelector<HTMLElement>(`.settings-section[data-section="${name}"]`)

    if (!section) {
      throw new Error(`no settings section ${name}`)
    }

    vi.spyOn(section, 'getBoundingClientRect').mockImplementation(
      () => ({ top: top + offset - body.scrollTop }) as DOMRect,
    )
  }
}

/** Scrolls the box to that position: changes `scrollTop` and fires `scroll`, as a browser does. */
export function scrollSettingsBody(body: HTMLElement, scrollTop: number) {
  act(() => {
    body.scrollTop = scrollTop
    body.dispatchEvent(new Event('scroll'))
  })
}

/** The scroll has stopped: the browser's `scrollend`. */
export function endSettingsScroll(body: HTMLElement) {
  act(() => {
    body.dispatchEvent(new Event('scrollend'))
  })
}
