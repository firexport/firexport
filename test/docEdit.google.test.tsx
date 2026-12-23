/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import type { CachedDocument } from '../entrypoints/app.content/firestore/store'
import { flushAsync } from './helpers/firestoreApp'
import { connectedAs, signedInAs, stubImportBackground } from './helpers/importDialog'
import type { Answer } from './helpers/importDialog'

// **This is a regression test.** The path that **saves with the Google account** when editing a whole document at once
// (edit/DocEditDialog.tsx + commit.ts, 2026-10-20): the specification of new behavior. There is no control for picking
// how to save: if a Google account is connected it saves with that account, otherwise by console automation.
//
// Whether the connected account differs from the console's account is known before 'Edit' is clicked. With a Google
// account, editing several fields is still 1 write, so it suggests connecting.
//
// What it pins: if the manifest has `identity` and **the account signed in to the console** is connected with the
// `firestore` scope, it sends `firestoreWrite` (one `commit`) with that account, without a control to pick, and does
// not click through the console. If only another account is connected, there is no connection, or the console's account
// is unknown, it clicks through the console as before, without a warning (if the build has no `identity`, the
// background is not even asked). In that case, if two or more things changed, it suggests connecting the console's
// account; the button asks for the consent window with that account, and once connected it switches to one `commit` on
// the spot. It sends nothing when the input is not from the user. If the version changed (`FAILED_PRECONDITION`), the
// stale notice. On a rejection it says nothing was written, and the user can edit and save again as is (there is no
// button that hands over to the console). If consent is needed, reconnect with that account. If it is unknown whether
// the write arrived, only starting over with the latest values. The `method` of the result event.
//
// What it cannot see: the responses of the real Google, the `isTrusted` of a real user, and the closed shadow root
// (this test renders the dialog directly).

const mocks = vi.hoisted(() => ({
  runEditOps: vi.fn(),
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  trusted: { value: true },
}))

vi.mock('../entrypoints/app.content/firestore/edit/run', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/edit/run')>()),
  runEditOps: mocks.runEditOps,
}))
vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

const { DocEditDialog } = await import('../entrypoints/app.content/firestore/edit/DocEditDialog')
const { getDocEditDialogState, resetDocEditDialog, showDocEditRequest } = await import(
  '../entrypoints/app.content/firestore/edit/dialogStore'
)

const PREFIX = 'projects/demo/databases/(default)'
const UPDATE_TIME = '2026-10-20T00:00:01.000000Z'
const ACCOUNT = 'dev@example.com'

const DOCUMENT: CachedDocument = {
  fields: {
    name: { stringValue: 'kim' },
    tags: { arrayValue: { values: [{ stringValue: 'a' }] } },
  },
  createTime: null,
  updateTime: UPDATE_TIME,
}

let root: Root
let container: HTMLDivElement

function grantIdentity(granted = true) {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
    version: '1.4.13',
    permissions: granted ? ['storage', 'identity'] : ['storage'],
  } as any)
}

function signInConsole(email: string) {
  const meta = document.createElement('meta')
  meta.name = 'fbc-profile-acct'
  meta.content = email
  document.head.append(meta)
}

async function open() {
  act(() => {
    showDocEditRequest({
      path: 'users/u1',
      databasePrefix: PREFIX,
      key: `${PREFIX}/documents/users/u1`,
      document: DOCUMENT,
    })
  })
  await flushAsync()
}

function dialog(): HTMLDialogElement {
  return container.querySelector('dialog.doc-edit') as HTMLDialogElement
}

function nameField(): HTMLTextAreaElement {
  return dialog().querySelector('.doc-edit-row textarea') as HTMLTextAreaElement
}

function type(input: HTMLTextAreaElement, text: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
    setter?.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function clickAsync(element: Element | null | undefined) {
  if (!element) {
    throw new Error('no element')
  }

  await act(async () => {
    ;(element as HTMLElement).click()
  })
  await flushAsync()
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(dialog().querySelectorAll('button')).find((button) => button.textContent === text)
}

function saveButton(): HTMLButtonElement | null {
  return dialog().querySelector('.doc-edit-foot .primary')
}

function summary(): string {
  return dialog().querySelector('.doc-edit-summary')?.textContent ?? ''
}

function notice(): string {
  return dialog().querySelector('.doc-edit-stopped')?.textContent ?? ''
}

/** The answer of `googleConnections`: the scopes received per account. A test can change the list partway. */
function connectionsOf(list: Array<[string, string[]]>): Answer {
  return () => ({
    data: { available: true, connections: list.map(([account, scopes]) => ({ account, scopes, expiresAt: 1 })) },
  })
}

const googleError =
  (code: string, detail = ''): Answer =>
  () => ({ error: { name: 'GoogleApiError', message: detail ? `${code}: ${detail}` : code } })

beforeEach(() => {
  mocks.trusted.value = true
  resetDocEditDialog()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root.render(<DocEditDialog />)
  })
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  for (const meta of document.head.querySelectorAll('meta[name="fbc-profile-acct"]')) {
    meta.remove()
  }
  resetDocEditDialog()
  vi.restoreAllMocks()
  mocks.runEditOps.mockReset()
  mocks.trackConsoleTool.mockReset()
})

describe('saving with the Google account', () => {
  it('with a connection, sends one commit with that account without a control to pick, and does not click through the console', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreWrite: () => ({ data: { account: ACCOUNT, result: { writeResults: [{}], commitTime: 't' } } }),
    })

    await open()

    // There is no line that explains which path is used (2026-11-02); '1 write' in the footer and the commit sent say
    // it.
    expect(dialog().querySelector('.doc-edit-lead')).toBeNull()
    expect(dialog().querySelector('.doc-edit-path .doc-edit-label')?.textContent).toBe('Document')
    expect(dialog().querySelector('select.import-select, input[type="radio"]')).toBeNull()
    expect(dialog().querySelector('.doc-edit-warning')).toBeNull()

    type(nameField(), 'lee')
    expect(summary()).toBe('1 change · 1 write')

    await clickAsync(saveButton())

    expect(sent.find((message) => message.type === 'firestoreWrite')?.data).toEqual({
      account: ACCOUNT,
      target: { projectId: 'demo', databaseId: '(default)' },
      request: {
        op: 'commit',
        writes: [
          {
            update: { name: `${PREFIX}/documents/users/u1`, fields: { name: { stringValue: 'lee' } } },
            updateMask: { fieldPaths: ['name'] },
            currentDocument: { updateTime: UPDATE_TIME },
          },
        ],
      },
    })
    expect(mocks.runEditOps).not.toHaveBeenCalled()
    expect(getDocEditDialogState().request).toBeNull()
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('doc_edit', {
      screen: 'firestore_panel',
      method: 'google',
      outcome: 'saved',
      count_writes: 1,
      count_done: 1,
      count_fields: 1,
      duration: expect.any(Number),
    })
    expect(JSON.stringify(mocks.trackConsoleTool.mock.calls)).not.toMatch(/users|lee|example/)
  })

  it('says it is one write even with several changes, and does not suggest connecting', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })

    await open()
    type(nameField(), 'lee')
    type(dialog().querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')

    expect(summary()).toBe('2 changes · 1 write')
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()
  })

  it('sends nothing when the input is not from the user', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })

    await open()
    type(nameField(), 'lee')
    mocks.trusted.value = false
    await clickAsync(saveButton())

    expect(sent.map((message) => message.type)).not.toContain('firestoreWrite')
    expect(mocks.runEditOps).not.toHaveBeenCalled()
    expect(getDocEditDialogState().request).not.toBeNull()
  })

  it('shows the stale notice when the document changed in the meantime (FAILED_PRECONDITION), with only starting over and no continuing', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreWrite: googleError('FAILED_PRECONDITION', 'the stored version does not match the required base version'),
    })

    await open()
    type(nameField(), 'lee')
    await clickAsync(saveButton())

    expect(notice()).toContain('This document changed while you were editing it. Nothing was saved.')
    expect(buttonWithText('Start over with the latest values')).toBeDefined()
    expect(saveButton()).toBeNull()
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_edit',
      expect.objectContaining({ method: 'google', outcome: 'stale', count_done: 0 }),
    )
  })

  it('on a rejection says nothing was written, and the user can edit and save again as is, with no button that hands over to the console', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    let attempts = 0
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreWrite: () => {
        attempts += 1
        return attempts === 1
          ? { error: { name: 'GoogleApiError', message: 'PERMISSION_DENIED: Missing or insufficient permissions.' } }
          : { data: { account: ACCOUNT, result: { writeResults: [{}] } } }
      },
    })

    await open()
    type(nameField(), 'lee')
    await clickAsync(saveButton())

    expect(notice()).toContain('This Google account can’t write to this document. Nothing was saved.')
    expect(notice()).toContain('PERMISSION_DENIED: Missing or insufficient permissions.')
    expect(dialog().querySelectorAll('.doc-edit-stopped button')).toHaveLength(0)
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_edit',
      expect.objectContaining({ method: 'google', outcome: 'failed', failure_reason: 'PERMISSION_DENIED' }),
    )
    expect(nameField().closest('fieldset')?.disabled).toBe(false)

    await clickAsync(saveButton())

    expect(sent.filter((message) => message.type === 'firestoreWrite')).toHaveLength(2)
    expect(mocks.runEditOps).not.toHaveBeenCalled()
    expect(getDocEditDialogState().request).toBeNull()
  })

  it('reconnects with that account when consent is needed again', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreWrite: googleError('google_api_consent_required'),
      googleConnect: () => ({ data: { account: ACCOUNT, scopes: ['firestore'], expiresAt: 2 } }),
    })

    await open()
    type(nameField(), 'lee')
    await clickAsync(saveButton())

    expect(notice()).toContain('You need to allow access. Nothing was saved.')

    // INFO: the button that was 'Reconnect' until 2026-11-06 is now 'Allow access'.
    await clickAsync(buttonWithText('Allow access'))

    expect(sent.find((message) => message.type === 'googleConnect')?.data).toEqual({
      scopes: ['firestore'],
      account: ACCOUNT,
    })
  })

  it('when it is unknown whether the write reached Google (a network error), locks the fields and leaves only starting over with the latest values', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreWrite: googleError('NETWORK_ERROR'),
    })

    await open()
    type(nameField(), 'lee')
    await clickAsync(saveButton())

    expect(notice()).toContain("Firexport couldn't tell whether the save reached Google.")
    expect(buttonWithText('Save through the console instead')).toBeUndefined()
    expect(buttonWithText('Start over with the latest values')).toBeDefined()
    expect(saveButton()).toBeNull()
    expect(nameField().closest('fieldset')?.disabled).toBe(true)
  })
})

describe('the path that clicks through the console', () => {
  it('clicks through the console without a warning when only an account other than the console account is connected', async () => {
    grantIdentity()
    signInConsole('owner@example.com')
    const sent = stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })
    mocks.runEditOps.mockResolvedValue({ outcome: 'saved', done: 1 })

    await open()

    expect(dialog().querySelector('.doc-edit-warning')).toBeNull()

    type(nameField(), 'lee')
    expect(summary()).toBe('1 change · 1 write')
    await clickAsync(saveButton())

    expect(mocks.runEditOps).toHaveBeenCalled()
    expect(sent.map((message) => message.type)).not.toContain('firestoreWrite')
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('doc_edit', expect.objectContaining({ method: 'console' }))
  })

  it('with several writes suggests connecting the console account, and once connected switches to one commit on the spot', async () => {
    grantIdentity()
    signInConsole('owner@example.com')
    const list: Array<[string, string[]]> = [[ACCOUNT, ['firestore']]]
    const sent = stubImportBackground({
      googleConnections: (data) => connectionsOf(list)(data),
      googleConnect: () => {
        list.push(['owner@example.com', ['firestore']])
        return { data: { account: 'owner@example.com', scopes: ['firestore'], expiresAt: 2 } }
      },
      firestoreWrite: () => ({ data: { account: 'owner@example.com', result: { writeResults: [{}] } } }),
    })

    await open()
    type(nameField(), 'lee')

    // With just one the number of writes is the same, so it does not suggest connecting.
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()

    type(dialog().querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')

    expect(summary()).toBe('2 changes · 2 separate writes')
    // INFO: 2026-11-06: the sentence with the reason was removed. Since that night it is [Allow access and save in 1
    // write] with 'Allow with' that account to its right (also when not signed in: one window asks for both the sign-in
    // and the Firestore permission).
    expect(dialog().querySelector('.doc-edit-hint')?.textContent).toBe(
      'Allow access and save in 1 writeAllow with owner@example.com',
    )

    mocks.trusted.value = false
    await clickAsync(buttonWithText('Allow access and save in 1 write'))
    expect(sent.map((message) => message.type)).not.toContain('googleConnect')

    mocks.trusted.value = true
    await clickAsync(buttonWithText('Allow access and save in 1 write'))

    expect(sent.find((message) => message.type === 'googleConnect')?.data).toEqual({
      scopes: ['firestore'],
      account: 'owner@example.com',
    })
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()
    expect(summary()).toBe('2 changes · 1 write')

    await clickAsync(saveButton())

    expect(sent.find((message) => message.type === 'firestoreWrite')?.data).toMatchObject({
      account: 'owner@example.com',
      request: { op: 'commit' },
    })
    expect(mocks.runEditOps).not.toHaveBeenCalled()
  })

  it('the suggested button allows access when the console account is signed in without the scope, and signs in when it is not signed in', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: signedInAs(ACCOUNT, ['identityToolkit']) })
    mocks.runEditOps.mockResolvedValue({ outcome: 'saved', done: 2 })

    await open()
    type(nameField(), 'lee')
    type(dialog().querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')

    expect(buttonWithText('Allow access and save in 1 write')).toBeDefined()

    await clickAsync(saveButton())

    expect(mocks.runEditOps).toHaveBeenCalled()
  })

  it('clicks through the console and suggests nothing when the console account is unknown, even with a connection', async () => {
    grantIdentity()
    stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })
    mocks.runEditOps.mockResolvedValue({ outcome: 'saved', done: 2 })

    await open()
    type(nameField(), 'lee')
    type(dialog().querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')

    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()

    await clickAsync(saveButton())

    expect(mocks.runEditOps).toHaveBeenCalled()
  })

  it('neither asks the background nor suggests connecting when this build has no identity', async () => {
    grantIdentity(false)
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })
    mocks.runEditOps.mockResolvedValue({ outcome: 'saved', done: 2 })

    await open()
    type(nameField(), 'lee')
    type(dialog().querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')

    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()

    await clickAsync(saveButton())

    expect(sent).toEqual([])
    expect(mocks.runEditOps).toHaveBeenCalled()
  })
})
