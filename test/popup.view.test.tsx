/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

// This is a regression test. The only event the popup sends is **the one `ui_view` (`popup`) when it opens**, and it
// must be sent **only once** (2026-09-17, docs/analytics.md).
//
// Being sent once is the point. `main.tsx` sends it at the top level of the module rather than in an effect because of
// StrictMode: it runs effects twice in dev, so moving this into a component would double the events. That mistake is
// visible only in Mixpanel, not on the screen.
//
// Clicks inside the popup are not counted. Whether the popup sent the user to the console is told by the `page_view`
// that follows.

type Track = { event: string; props: Record<string, any> }

let tracks: Track[]

/**
 * `main.tsx` does not hand out the React root it creates, so the test cannot unmount it. If remaining async work ends
 * **after** the file's teardown, a `console.log` in it hits the closed rpc and dies
 * (`EnvironmentTeardownError: Closing rpc while "onUserConsoleLog" was pending`). So after the import this runs a few
 * rounds to finish that work inside the test, and swallows the logs too.
 */
async function settle(rounds = 3) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
  }
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  vi.spyOn(console, 'log').mockImplementation(() => {})

  tracks = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    if (message?.type === 'track') {
      tracks.push(message.data)
    }

    sendResponse({ data: null })
    return true
  })

  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('popup: ui_view', () => {
  it('sends one popup when it opens, and only once under StrictMode too', async () => {
    await import('../entrypoints/popup/main')

    // It is sent at the top level of the module, so it is already in the queue before React draws.
    expect(tracks).toHaveLength(1)
    expect(tracks[0]?.event).toBe('ui_view')
    expect(tracks[0]?.props).toEqual({ ui: 'popup' })

    await settle()

    // StrictMode running effects twice does not add to it.
    expect(tracks.filter((t) => t.event === 'ui_view')).toHaveLength(1)
  })

  it('clears the static fallback of index.html and mounts', async () => {
    const root = document.getElementById('root')

    if (!root) {
      throw new Error('no #root')
    }

    // A fallback of the same shape as the one index.html contains. If it is not cleared, the fallback and the app are
    // shown on top of each other.
    root.innerHTML = '<div class="popup" data-fallback="1"></div>'

    await import('../entrypoints/popup/main')
    await settle()

    expect(root.querySelector('[data-fallback]')).toBeNull()
  })
})
