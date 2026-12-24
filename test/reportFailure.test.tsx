/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { flushAsync } from './helpers/firestoreApp'

// The link to the bug form after an unexpected failure (reportFailure.tsx). It opens a public issue, so what it can
// carry is pinned here: the screen, the action, a reason with no data in it, the version, the browser and the language.

const mocks = vi.hoisted(() => ({ createShadowRootUi: vi.fn() }))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({ createShadowRootUi: mocks.createShadowRootUi }))

const { NEWS_TOAST_HOST_NAME, setNewsToastContext } = await import('../entrypoints/app.content/newsToast')
const { REPORT_TOAST_MS, alertFailure, publicReason } = await import('../entrypoints/app.content/reportFailure')

function named(name: string, message: string): Error {
  const error = new Error(message)

  error.name = name

  return error
}

describe('the reason that goes into the public form', () => {
  it.each([
    [new Error('no next button'), 'Error: no next button'],
    [new Error('timeout'), 'Error: timeout'],
    [new Error('timeout while moving to the next page'), 'Error: timeout while moving to the next page'],
    ['unreadable_capture', 'unreadable_capture'],
  ])('%s → %s', (reason, expected) => {
    expect(publicReason(reason)).toBe(expected)
  })

  it.each([
    [new SyntaxError('Unexpected token \'a\', "alice@example.com" is not valid JSON'), 'SyntaxError'],
    [new Error('unknown valueObj: {"stringValue":"secret"}'), 'Error'],
    [new Error('no document at users/alice'), 'Error'],
    [new Error('no user alice@example.com'), 'Error'],
    [named('users/alice', 'no table'), 'unknown'],
    ['projects/my-project/databases', 'unknown'],
    [{ message: 'no table' }, 'unknown'],
    [undefined, 'unknown'],
  ])('data in it is left out: %s → %s', (reason, expected) => {
    expect(publicReason(reason)).toBe(expected)
  })
})

describe('the alert and the toast', () => {
  const alertMock = vi.fn()

  beforeEach(() => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('alert', alertMock)
    vi.stubEnv('BROWSER', 'chrome')
    fakeBrowser.runtime.getManifest = () => ({ manifest_version: 3, name: 'Firexport', version: '2.1.1' }) as any
    HTMLElement.prototype.showPopover ??= () => {}
    HTMLElement.prototype.hidePopover ??= () => {}

    mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: any) => {
      const shadowHost = document.createElement(options.name)
      const ui: any = {
        shadowHost,
        mounted: undefined,
        mount() {
          document.body.append(shadowHost)
          ui.mounted = options.onMount(shadowHost)
        },
        remove() {
          options.onRemove(ui.mounted)
          shadowHost.remove()
        },
      }

      return ui
    })
    setNewsToastContext({ isInvalid: false } as any)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    alertMock.mockReset()
    mocks.createShadowRootUi.mockReset()
    document.body.replaceChildren()
  })

  async function fail(reason: unknown) {
    await act(async () => {
      alertFailure('fail to export', 'Firestore, query builder', 'Export', reason)
    })
    await flushAsync()
  }

  it('alerts as before, then links to the bug form in a new tab, and goes away', async () => {
    vi.useFakeTimers()
    await act(async () => {
      alertFailure('fail to export', 'Firestore, query builder', 'Export', new Error('no next button'))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(alertMock).toHaveBeenCalledExactlyOnceWith('fail to export')

    const link = document.querySelector<HTMLAnchorElement>(`${NEWS_TOAST_HOST_NAME} a`)
    const url = new URL(String(link?.href))

    expect(link?.target).toBe('_blank')
    expect(link?.textContent).toBe('Report a bug')
    expect(document.querySelector(`${NEWS_TOAST_HOST_NAME} .news-text`)?.textContent).toBe('fail to export')
    expect(url.origin + url.pathname).toBe('https://github.com/firexport/firexport/issues/new')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      template: 'bug_report.yml',
      what: 'Export failed (Error: no next button).\n\n',
      screen: 'Firestore, query builder',
      version: '2.1.1',
      browser: expect.stringMatching(/English$/),
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_TOAST_MS)
    })

    expect(document.querySelector(NEWS_TOAST_HOST_NAME)).toBeNull()
  })

  it('still alerts when the toast cannot be shown', async () => {
    setNewsToastContext({ isInvalid: true } as any)
    await fail(new Error('timeout'))

    expect(alertMock).toHaveBeenCalledOnce()
    expect(document.querySelector(NEWS_TOAST_HOST_NAME)).toBeNull()
  })

  it('still alerts when the extension was reloaded and the manifest cannot be read', async () => {
    fakeBrowser.runtime.getManifest = () => {
      throw new Error('Extension context invalidated.')
    }
    await fail(new Error('timeout'))

    expect(alertMock).toHaveBeenCalledOnce()
  })
})

it('every screen a failure names is an option of the bug form, word for word', () => {
  const type = readFileSync(resolve(__dirname, '../utils/github.ts'), 'utf8').split('export type BugScreen =')[1] ?? ''
  const screens = [...(type.split('\n\n')[0] ?? '').matchAll(/'([^']+)'/g)].map((match) => String(match[1]))
  const form = readFileSync(resolve(__dirname, '../.github/ISSUE_TEMPLATE/bug_report.yml'), 'utf8')

  expect(screens.length).toBeGreaterThan(5)

  for (const screen of screens) {
    expect(form).toContain(`        - ${screen}\n`)
  }
})
