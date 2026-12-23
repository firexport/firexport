import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { RELOAD_DELAY_MS, checkForUpdate, updateHandler } from '../entrypoints/background/message/update.message'

// **This is a regression test** for `checkForUpdate` (background/message/update.message.ts, 2026-11-19), sent by the
// version in the header of the toolbar popup. If the store has a new version, it answers and reloads the extension
// `RELOAD_DELAY_MS` later. If there is none or the check was blocked, nothing is reloaded.
//
// There is no real store: `runtime.requestUpdateCheck` and `runtime.reload` are replaced with stubs. **That on
// `update_available` the new version is already downloaded and `reload()` installs it cannot be seen here** (that
// behavior was read from the Chromium source).

type Runtime = { requestUpdateCheck: unknown; reload: unknown }

function stubRuntime(result: unknown) {
  const runtime = fakeBrowser.runtime as unknown as Runtime
  const requestUpdateCheck = vi.fn(async () => result)
  const reload = vi.fn()

  runtime.requestUpdateCheck = requestUpdateCheck
  runtime.reload = reload

  return { requestUpdateCheck, reload }
}

const check = () => checkForUpdate()

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('checkForUpdate', () => {
  it('is in the background message table as checkForUpdate', () => {
    expect(updateHandler.checkForUpdate).toBe(checkForUpdate)
  })

  it('when there is a new version, answers with it and reloads the extension after answering', async () => {
    const { requestUpdateCheck, reload } = stubRuntime({ status: 'update_available', version: '1.4.19' })

    await expect(check()).resolves.toEqual({ status: 'update_available', version: '1.4.19' })
    expect(requestUpdateCheck).toHaveBeenCalledTimes(1)
    // Reloading before the answer reaches the popup would close it before it can show that it is updating.
    expect(reload).not.toHaveBeenCalled()

    vi.advanceTimersByTime(RELOAD_DELAY_MS - 1)
    expect(reload).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it.each(['no_update', 'throttled'])('on %s, only answers and does not reload', async (status) => {
    const { reload } = stubRuntime({ status })

    await expect(check()).resolves.toEqual({ status, version: null })

    vi.runAllTimers()
    expect(reload).not.toHaveBeenCalled()
  })

  it('throws on an unknown answer: the popup shows a failure, and nothing is reloaded', async () => {
    const { reload } = stubRuntime({ status: 'something_else' })

    await expect(check()).rejects.toThrow('unknown update check status: something_else')

    vi.runAllTimers()
    expect(reload).not.toHaveBeenCalled()
  })

  it('lets an error from the browser through', async () => {
    const runtime = fakeBrowser.runtime as unknown as Runtime
    const reload = vi.fn()

    runtime.requestUpdateCheck = vi.fn(async () => {
      throw new Error('boom')
    })
    runtime.reload = reload

    await expect(check()).rejects.toThrow('boom')

    vi.runAllTimers()
    expect(reload).not.toHaveBeenCalled()
  })
})
