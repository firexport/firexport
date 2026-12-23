/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GoogleApiError } from '../utils/googleApi'
import { flushAsync } from './helpers/firestoreApp'

// The sign-in row (the allow row of 2026-11-04, app.content/ui/CloudSaveLine.tsx; a single button since 2026-11-06).
// The same row appears in the quick query box, the panel card and the export settings dialog. It appears when this
// tab's console account is not signed in, and sends `cloudBackupAllow` (a window) only on a click by the user. Closing
// the window is silent; other failures get one line.

const mocks = vi.hoisted(() => ({
  trusted: { value: true },
  request: vi.fn(),
}))

vi.mock('../entrypoints/app.content/ui/userGesture', () => ({ isUserGesture: () => mocks.trusted.value }))
vi.mock('../utils/cloudBackup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/cloudBackup')>()),
  requestCloudBackup: mocks.request,
}))

const { CloudSaveLine } = await import('../entrypoints/app.content/ui/CloudSaveLine')
const { setCloudSaveConsent } = await import('../entrypoints/app.content/cloudSaveConsent')

const ACCOUNT = 'a@example.com'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  mocks.trusted.value = true
  mocks.request.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setCloudSaveConsent({ account: null, needed: false })
})

async function render() {
  await act(async () => {
    root.render(<CloudSaveLine from="quick_queries" />)
  })
}

function button(): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>('.cloud-save-line .allow')

  if (!found) {
    throw new Error('no allow button')
  }

  return found
}

describe('sign-in row', () => {
  it('appears only when not signed in, with a single button: no feature name and no "Don\'t save" (since 2026-11-06)', async () => {
    await render()
    expect(container.querySelector('.cloud-save-line')).toBeNull()

    await act(async () => setCloudSaveConsent({ account: ACCOUNT, needed: true }))
    expect(button().textContent).toBe('Sign in and remember settings')
    expect(container.querySelector('.cloud-save-line')?.textContent).toBe('Sign in and remember settings')
    expect(container.querySelectorAll('.cloud-save-line button')).toHaveLength(1)

    await act(async () => setCloudSaveConsent({ account: ACCOUNT, needed: false }))
    expect(container.querySelector('.cloud-save-line')).toBeNull()
  })

  it('sends nothing unless it is a click by the user', async () => {
    setCloudSaveConsent({ account: ACCOUNT, needed: true })
    await render()
    mocks.trusted.value = false

    await act(async () => button().click())

    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('a click sends cloudBackupAllow with that account, and the row goes away once it is turned on', async () => {
    mocks.request.mockImplementation(async (type: string) =>
      type === 'cloudBackupAllow' ? { enabled: true } : { recorded: false, pull: null, signInNeeded: false },
    )
    setCloudSaveConsent({ account: ACCOUNT, needed: true })
    await render()

    await act(async () => button().click())
    await act(async () => flushAsync())

    expect(mocks.request).toHaveBeenCalledWith('cloudBackupAllow', { account: ACCOUNT, from: 'quick_queries' })
    expect(container.querySelector('.cloud-save-line')).toBeNull()
  })

  it('stays as is without a message when the window is closed, and shows one line for other failures', async () => {
    setCloudSaveConsent({ account: ACCOUNT, needed: true })
    await render()

    mocks.request.mockRejectedValueOnce(new GoogleApiError('google_api_consent_cancelled'))
    await act(async () => button().click())
    await act(async () => flushAsync())
    expect(container.querySelector('.cloud-save-line .failed')).toBeNull()
    expect(button().disabled).toBe(false)

    mocks.request.mockRejectedValueOnce(new GoogleApiError('google_api_unreachable'))
    await act(async () => button().click())
    await act(async () => flushAsync())
    expect(container.querySelector('.cloud-save-line .failed')?.textContent).toBe('Couldn’t sign in. Try again.')
  })
})
