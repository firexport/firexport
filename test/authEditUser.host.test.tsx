/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeShadowRootUi } from './helpers/importDialog'

// **This is a regression test.** The host of the edit user dialog (auth/editUser/dialogHost.tsx, 2026-10-26; from
// 2026-10-24 to 10-26 it belonged to the claims dialog): a specification of new behavior. This dialog changes a user of
// the project with the user's IAM permissions (the `identitytoolkit` scope) and takes a new password, so the host is a
// **closed shadow root**, a single one at the end of `<body>` (the same rule as the change document ID and history
// dialogs). Without a context or with an invalid one it does not open, and it does not open again while open. When the
// extension is updated (the context is invalidated), it takes down the host and the dialog.
//
// What it cannot see: a real closed shadow root (WXT's `createShadowRootUi` is fake; only the options it receives are
// checked), and the top layer.

const mocks = vi.hoisted(() => ({ createShadowRootUi: vi.fn() }))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

const { AUTH_EDIT_USER_HOST_NAME, openEditUserDialog, setEditUserContext } = await import(
  '../entrypoints/app.content/auth/editUser/dialogHost'
)
const { closeEditUserDialog, getEditUserDialogState, resetEditUserDialog } = await import(
  '../entrypoints/app.content/auth/editUser/dialogStore'
)

const REQUEST = { projectId: 'firexport-test', uid: 'u1', identifier: 'a@example.com' }

beforeEach(() => {
  vi.useFakeTimers()
  resetEditUserDialog()
})

afterEach(() => {
  vi.useRealTimers()
  resetEditUserDialog()
  document.body.innerHTML = ''
  mocks.createShadowRootUi.mockReset()
})

describe('openEditUserDialog', () => {
  it('creates one closed shadow host at the end of <body> and shows the request; opening again still leaves one host', async () => {
    const shadows = fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    const ctx = { isInvalid: false } as any

    setEditUserContext(ctx)

    expect(await openEditUserDialog(REQUEST)).toBe(true)
    expect(shadows).toHaveLength(1)
    expect(shadows[0]?.options).toMatchObject({
      name: AUTH_EDIT_USER_HOST_NAME,
      mode: 'closed',
      anchor: 'body',
      append: 'last',
    })
    expect(document.body.lastElementChild?.tagName.toLowerCase()).toBe('firexport-auth-edit-user')
    expect(getEditUserDialogState().request).toEqual(REQUEST)

    // Does not open again while open.
    expect(await openEditUserDialog({ ...REQUEST, uid: 'u2' })).toBe(false)
    expect(getEditUserDialogState().request).toEqual(REQUEST)

    closeEditUserDialog()
    expect(await openEditUserDialog({ ...REQUEST, uid: 'u2' })).toBe(true)
    expect(shadows).toHaveLength(1)

    // Once closed, the watching loop stops by itself at the next tick (module state: the next test starts a new loop).
    closeEditUserDialog()
    vi.advanceTimersByTime(500)
  })

  it('does not open with an invalid context, and takes down the host and the dialog if it becomes invalid after opening', async () => {
    const shadows = fakeShadowRootUi(mocks.createShadowRootUi, { callOnMount: false })
    const ctx = { isInvalid: true } as any

    setEditUserContext(ctx)
    expect(await openEditUserDialog(REQUEST)).toBe(false)
    expect(shadows).toHaveLength(0)

    ctx.isInvalid = false
    expect(await openEditUserDialog(REQUEST)).toBe(true)

    ctx.isInvalid = true
    vi.advanceTimersByTime(500)

    expect(getEditUserDialogState().request).toBeNull()
    expect(shadows[0]?.remove).toHaveBeenCalled()
  })
})
