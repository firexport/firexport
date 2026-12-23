/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { flushAsync } from './helpers/firestoreApp'
import { connectedAs, signedInAs, stubImportBackground } from './helpers/importDialog'
import type { Answer, Sent } from './helpers/importDialog'

// **This is a regression test.** The dialog that changes a document ID (firestore/rename/DocRenameDialog.tsx,
// 2026-10-23): the specification of new behavior. It is in the row menu of the document list in Panel view, and a
// connected Google account is required. The item is always there even without a connection; in that case the dialog
// says to connect. The subcollections move along.
//
// What it pins: if the console's account is not connected with the `firestore` scope, 'Change ID' is disabled and a
// line that says to connect appears; its button asks for the consent window with the console's account, and once
// connected 'Change ID' is enabled on the spot (if the account is unknown, or the build has no `identity`, the dialog
// says so). The validation of the new ID. A click reads the document and its subcollections and sends one `commit`
// (right away for that one document; with subdocuments it shows how many there are and sends after 'Move'). On success
// it closes and goes to the new ID. The notice for each stop (missing, already exists, changed, limit, rejected,
// unknown whether it arrived). Without input from the user nothing is sent. No path or ID goes into the events.
//
// What it cannot see: the responses of the real Google, the `isTrusted` of a real user, the closed shadow root (this
// test renders the dialog directly), and the navigation to the new ID (navigate.ts is replaced).

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  showRenamedDocument: vi.fn(async () => {}),
  trusted: { value: true },
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))
vi.mock('../entrypoints/app.content/firestore/rename/navigate', () => ({
  showRenamedDocument: mocks.showRenamedDocument,
}))

const { DocRenameDialog } = await import('../entrypoints/app.content/firestore/rename/DocRenameDialog')
const { getDocRenameDialogState, resetDocRenameDialog, showDocRenameRequest } = await import(
  '../entrypoints/app.content/firestore/rename/dialogStore'
)

const PREFIX = 'projects/demo/databases/(default)'
const ACCOUNT = 'dev@example.com'
const REQUEST = { path: 'users/u1', collectionPath: 'users', documentId: 'u1', databasePrefix: PREFIX }

let root: Root
let container: HTMLDivElement

function grantIdentity(granted = true) {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
    version: '1.4.14',
    permissions: granted ? ['storage', 'identity'] : ['storage'],
  } as any)
}

function signInConsole(email: string) {
  const meta = document.createElement('meta')
  meta.name = 'fbc-profile-acct'
  meta.content = email
  document.head.append(meta)
}

/**
 * The reads of the fake Firestore: document path → `{ fields, updateTime }`. A path that is not there is `NOT_FOUND`.
 */
function firestoreOf(tree: { [path: string]: { fields: object; updateTime: string } }): Answer {
  const nameOf = (path: string) => `${PREFIX}/documents/${path}`

  return (data) => {
    const request = data.request

    if (request.op === 'getDocument') {
      const document = tree[request.path]

      return document === undefined
        ? googleError('NOT_FOUND', 'not found')(data)
        : { data: { account: data.account, result: { name: nameOf(request.path), ...document } } }
    }

    if (request.op === 'listCollectionIds') {
      const depth = request.parent.split('/').length
      const ids = [
        ...new Set(
          Object.keys(tree)
            .filter((path) => path.startsWith(`${request.parent}/`))
            .map((path) => path.split('/')[depth]),
        ),
      ]

      return { data: { account: data.account, result: { collectionIds: ids } } }
    }

    const depth = request.collection.split('/').length
    const documents = Object.keys(tree)
      .filter((path) => path.startsWith(`${request.collection}/`) && path.split('/').length === depth + 1)
      .map((path) => ({ name: nameOf(path), ...tree[path] }))

    return { data: { account: data.account, result: { documents } } }
  }
}

const committed: Answer = () => ({ data: { account: ACCOUNT, result: { writeResults: [{}, {}], commitTime: 't' } } })

const googleError =
  (code: string, detail = ''): Answer =>
  () => ({ error: { name: 'GoogleApiError', message: detail ? `${code}: ${detail}` : code } })

const ONE = { 'users/u1': { fields: { name: { stringValue: 'kim' } }, updateTime: 'v1' } }

async function open() {
  act(() => {
    showDocRenameRequest(REQUEST)
  })
  await flushAsync()
}

function dialog(): HTMLDialogElement {
  return container.querySelector('dialog.doc-rename') as HTMLDialogElement
}

function input(): HTMLInputElement {
  return dialog().querySelector('.doc-rename-field input') as HTMLInputElement
}

function changeButton(): HTMLButtonElement {
  return dialog().querySelector('.doc-edit-foot .primary') as HTMLButtonElement
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(dialog().querySelectorAll('button')).find((button) => button.textContent === text)
}

function hint(): string {
  return dialog().querySelector('.doc-edit-hint')?.textContent ?? ''
}

function notice(): string {
  return dialog().querySelector('.doc-edit-stopped')?.textContent ?? ''
}

function type(text: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input(), text)
    input().dispatchEvent(new Event('input', { bubbles: true }))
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

function sentOf(sent: Sent[], type: string): any[] {
  return sent.filter((message) => message.type === type).map((message) => message.data)
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  // The dialog writes rejections and network errors to the console log; keep them out of the test output.
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.trusted.value = true
  resetDocRenameDialog()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root.render(<DocRenameDialog />)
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
  resetDocRenameDialog()
  vi.restoreAllMocks()
  mocks.trackConsoleTool.mockReset()
  mocks.trackUiView.mockReset()
  mocks.showRenamedDocument.mockClear()
})

describe('asks to connect', () => {
  it('disables Change ID when the console account is not connected; the connect button asks for the consent window with that account, and once connected Change ID is enabled on the spot', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    let connected = false
    const sent = stubImportBackground({
      googleConnections: () => ({
        data: {
          available: true,
          connections: connected ? [{ account: ACCOUNT, scopes: ['firestore'], expiresAt: 1 }] : [],
        },
      }),
      googleConnect: () => {
        connected = true
        return { data: { account: ACCOUNT, scopes: ['firestore'], expiresAt: 1 } }
      },
    })

    await open()

    expect(mocks.trackUiView).toHaveBeenCalledWith('panel_doc_rename')
    // The 'Document' label before the path (2026-11-02, the same as the 'Collection' line in the quick query form).
    expect(dialog().querySelector('.doc-edit-path .doc-edit-label')?.textContent).toBe('Document')
    expect(dialog().querySelector('.doc-edit-path code')?.textContent).toBe('/users/u1')
    expect(input().value).toBe('u1')
    // INFO: 2026-11-06: [Allow access and change the document ID] with 'Allow with' that account to its right (the
    // account and permission name line was removed that night; it is this button also when not signed in, since one
    // window asks for both the sign-in and that permission).
    expect(hint()).toBe(`Allow access and change the document IDAllow with ${ACCOUNT}`)
    type('u2')
    expect(changeButton().disabled).toBe(true)

    await clickAsync(buttonWithText('Allow access and change the document ID'))

    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['firestore'], account: ACCOUNT }])
    expect(changeButton().disabled).toBe(false)
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()
    // The body is only the path and the new ID field: no description, creation time or account line (since 2026-11-02).
    expect(dialog().querySelectorAll('.doc-edit-body .doc-edit-lead, .doc-edit-body > .doc-edit-note')).toHaveLength(0)
  })

  it('allows access when that account is signed in without the scope, and signs in when the connection is not signed in (permission only)', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: signedInAs(ACCOUNT, []) })

    await open()

    expect(buttonWithText('Allow access and change the document ID')).toBeDefined()
    expect(changeButton().disabled).toBe(true)
  })

  it('a permission-only connection (not signed in) without that scope also gets [Allow access], with no sign-in button (since the evening of 2026-11-06; the window asks for the sign-in too)', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['identityToolkit']) })

    await open()

    expect(buttonWithText('Allow access and change the document ID')).toBeDefined()
    expect(buttonWithText('Sign in')).toBeUndefined()

    await clickAsync(buttonWithText('Allow access and change the document ID'))
    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['firestore'], account: ACCOUNT }])
  })

  it('does not write with another account when only that one is connected', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: connectedAs('other@example.com', ['firestore']) })

    await open()

    expect(hint()).toContain(ACCOUNT)
    expect(buttonWithText('Allow access and change the document ID')).toBeDefined()
    expect(changeButton().disabled).toBe(true)
  })

  it('says so when the console account is unknown, with no connect button', async () => {
    grantIdentity()
    stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })

    await open()

    expect(hint()).toContain('couldn’t tell which account is signed in')
    expect(buttonWithText('Allow access and change the document ID')).toBeUndefined()
    expect(changeButton().disabled).toBe(true)
  })

  it('says it cannot write, without asking the background, when the build has no identity', async () => {
    grantIdentity(false)
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })

    await open()

    expect(hint()).toContain('isn’t available in this build')
    expect(sentOf(sent, 'googleConnections')).toEqual([])
    expect(changeButton().disabled).toBe(true)
  })
})

describe('the new ID', () => {
  it('is only disabled when it equals the current one, and states the reason when it breaks a rule', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })

    await open()

    expect(changeButton().disabled).toBe(true)
    expect(dialog().querySelector('.doc-edit-problem')).toBeNull()

    type('a/b')
    expect(dialog().querySelector('.doc-edit-problem')?.textContent).toBe('A document ID can’t contain /')
    expect(input().classList.contains('invalid')).toBe(true)
    expect(changeButton().disabled).toBe(true)

    type('')
    expect(dialog().querySelector('.doc-edit-problem')?.textContent).toBe('Enter a document ID')

    type('__id__')
    expect(dialog().querySelector('.doc-edit-problem')?.textContent).toBe('IDs that start and end with __ are reserved')

    type('u2')
    expect(dialog().querySelector('.doc-edit-problem')).toBeNull()
    expect(changeButton().disabled).toBe(false)
  })
})

describe('changes the ID', () => {
  it('without subcollections reads, sends one commit right away, closes and goes to the new ID', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreRead: firestoreOf(ONE),
      firestoreWrite: committed,
    })

    await open()
    type('u2')
    await clickAsync(changeButton())

    const target = { projectId: 'demo', databaseId: '(default)' }

    expect(sentOf(sent, 'firestoreRead')).toEqual([
      { account: ACCOUNT, target, request: { op: 'getDocument', path: 'users/u1' } },
      { account: ACCOUNT, target, request: { op: 'listCollectionIds', parent: 'users/u1', pageSize: 300 } },
    ])
    expect(sentOf(sent, 'firestoreWrite')).toEqual([
      {
        account: ACCOUNT,
        target,
        request: {
          op: 'commit',
          writes: [
            {
              update: { name: `${PREFIX}/documents/users/u2`, fields: { name: { stringValue: 'kim' } } },
              currentDocument: { exists: false },
            },
            { delete: `${PREFIX}/documents/users/u1`, currentDocument: { updateTime: 'v1' } },
          ],
        },
      },
    ])
    expect(getDocRenameDialogState().request).toBeNull()
    expect(mocks.showRenamedDocument).toHaveBeenCalledWith(REQUEST, 'u2')
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('doc_rename', {
      screen: 'firestore_panel',
      method: 'google',
      outcome: 'renamed',
      count_documents: 1,
      count_collections: 0,
      count_reads: 2,
      count_writes: 2,
      duration: expect.any(Number),
    })
    expect(JSON.stringify(mocks.trackConsoleTool.mock.calls)).not.toMatch(/users|u1|u2|kim|example/)
  })

  it('with subdocuments shows how many it moves and writes only after Move is clicked, and Back writes nothing', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreRead: firestoreOf({
        ...ONE,
        'users/u1/orders/o1': { fields: { n: { integerValue: '1' } }, updateTime: 'v2' },
        'users/u1/orders/o2': { fields: {}, updateTime: 'v3' },
        'users/u1/orders/o1/lines/l1': { fields: {}, updateTime: 'v4' },
      }),
      firestoreWrite: committed,
    })

    await open()
    type('u2')
    await clickAsync(changeButton())

    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(dialog().querySelector('.doc-rename-summary')?.textContent).toContain(
      'This moves 4 documents: this one and everything in its 2 subcollections.',
    )
    expect(dialog().querySelector('.doc-rename-summary')?.textContent).toContain('8 writes')
    expect(input().disabled).toBe(true)

    await clickAsync(buttonWithText('Back'))

    expect(dialog().querySelector('.doc-rename-summary')).toBeNull()
    expect(input().disabled).toBe(false)
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])

    await clickAsync(changeButton())
    await clickAsync(buttonWithText('Move'))

    const writes = sentOf(sent, 'firestoreWrite')[0]?.request.writes

    expect(writes).toHaveLength(8)
    expect(writes.slice(0, 4).map((write: any) => write.update.name)).toEqual([
      `${PREFIX}/documents/users/u2`,
      `${PREFIX}/documents/users/u2/orders/o1`,
      `${PREFIX}/documents/users/u2/orders/o2`,
      `${PREFIX}/documents/users/u2/orders/o1/lines/l1`,
    ])
    expect(writes.slice(4).map((write: any) => [write.delete, write.currentDocument.updateTime])).toEqual([
      [`${PREFIX}/documents/users/u1`, 'v1'],
      [`${PREFIX}/documents/users/u1/orders/o1`, 'v2'],
      [`${PREFIX}/documents/users/u1/orders/o2`, 'v3'],
      [`${PREFIX}/documents/users/u1/orders/o1/lines/l1`, 'v4'],
    ])
    expect(getDocRenameDialogState().request).toBeNull()
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'doc_rename',
      expect.objectContaining({ outcome: 'renamed', count_documents: 4, count_collections: 2, count_writes: 8 }),
    )
  })

  it('starts with Enter too', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreRead: firestoreOf(ONE),
      firestoreWrite: committed,
    })

    await open()
    type('u2')
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushAsync()

    expect(sentOf(sent, 'firestoreWrite')).toHaveLength(1)
  })

  it('neither reads nor writes when the input is not from the user', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreRead: firestoreOf(ONE),
      firestoreWrite: committed,
    })

    await open()
    type('u2')
    mocks.trusted.value = false
    await clickAsync(changeButton())

    expect(sentOf(sent, 'firestoreRead')).toEqual([])
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(getDocRenameDialogState().request).not.toBeNull()
  })
})

describe('why it stopped', () => {
  async function renameWith(answers: Record<string, Answer>) {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreRead: firestoreOf(ONE),
      ...answers,
    })

    await open()
    type('u2')
    await clickAsync(changeButton())

    return sent
  }

  it('says so when a document already exists at the new ID (ALREADY_EXISTS), and editing the ID clears the notice', async () => {
    await renameWith({ firestoreWrite: googleError('ALREADY_EXISTS', 'Document already exists') })

    expect(notice()).toBe('A document already exists at the new ID (or under it). Nothing was changed.')
    expect(getDocRenameDialogState().request).not.toBeNull()
    expect(mocks.showRenamedDocument).not.toHaveBeenCalled()
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'doc_rename',
      expect.objectContaining({ outcome: 'exists' }),
    )

    type('u3')
    expect(dialog().querySelector('.doc-edit-stopped')).toBeNull()
    expect(changeButton().disabled).toBe(false)
  })

  it('shows the stale notice when the document changed after it was read (FAILED_PRECONDITION), and the button can be clicked again as is', async () => {
    await renameWith({ firestoreWrite: googleError('FAILED_PRECONDITION', 'the stored version does not match') })

    expect(notice()).toContain('changed after Firexport read them')
    expect(changeButton().disabled).toBe(false)
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith('doc_rename', expect.objectContaining({ outcome: 'stale' }))
  })

  it('writes nothing and shows the missing notice when the document does not exist', async () => {
    const sent = await renameWith({ firestoreRead: firestoreOf({}) })

    expect(notice()).toContain('This document doesn’t exist')
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith('doc_rename', {
      screen: 'firestore_panel',
      method: 'google',
      outcome: 'missing',
      count_reads: 1,
      duration: expect.any(Number),
    })
  })

  it('writes nothing and shows the code and the text when reading is rejected (PERMISSION_DENIED)', async () => {
    const sent = await renameWith({
      firestoreRead: googleError('PERMISSION_DENIED', 'Missing or insufficient permissions.'),
    })

    expect(notice()).toContain('This Google account can’t move this document. Nothing was changed.')
    expect(notice()).toContain('PERMISSION_DENIED: Missing or insufficient permissions.')
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'doc_rename',
      expect.objectContaining({ outcome: 'failed', stage: 'scan', failure_reason: 'PERMISSION_DENIED' }),
    )
  })

  it('says it could not read when the network drops while reading, since nothing was written', async () => {
    await renameWith({ firestoreRead: googleError('NETWORK_ERROR', 'Failed to fetch') })

    expect(notice()).toContain('couldn’t read this document and its subcollections')
    expect(changeButton().disabled).toBe(false)
  })

  it('reconnects with that account when consent is needed again', async () => {
    const sent = await renameWith({
      firestoreWrite: googleError('google_api_consent_required', 'no token'),
      googleConnect: () => ({ data: { account: ACCOUNT, scopes: ['firestore'], expiresAt: 1 } }),
    })

    expect(notice()).toContain('You need to allow access. Nothing was changed.')

    await clickAsync(buttonWithText('Allow access'))

    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['firestore'], account: ACCOUNT }])
  })

  it('does not offer another click when it is unknown whether the write arrived, only Close', async () => {
    await renameWith({ firestoreWrite: googleError('NETWORK_ERROR', 'Failed to fetch') })

    expect(notice()).toContain('couldn’t tell whether the change reached Google')
    expect(input().disabled).toBe(true)
    expect(dialog().querySelector('.doc-edit-foot .primary')).toBeNull()
    expect(buttonWithText('Close')).toBeDefined()
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'doc_rename',
      expect.objectContaining({ outcome: 'unconfirmed', stage: 'commit', failure_reason: 'NETWORK_ERROR' }),
    )
  })

  it('writes nothing when the documents to move exceed the limit', async () => {
    const tree: { [path: string]: { fields: object; updateTime: string } } = { ...ONE }

    for (let i = 0; i < 251; i += 1) {
      tree[`users/u1/many/d${i}`] = { fields: {}, updateTime: `v${i}` }
    }

    const sent = await renameWith({ firestoreRead: firestoreOf(tree) })

    expect(notice()).toContain('More than 250 documents would move')
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
  })
})

describe('while reading and writing', () => {
  it('does not close', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    let release: () => void = () => {}
    stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      firestoreRead: (data) =>
        new Promise((resolve) => {
          release = () => resolve(firestoreOf(ONE)(data))
        }),
      firestoreWrite: committed,
    })

    await open()
    type('u2')
    await clickAsync(changeButton())

    expect(getDocRenameDialogState().isRunning).toBe(true)
    expect(dialog().querySelector('.doc-edit-summary')?.textContent).toContain('Reading this document')
    expect((dialog().querySelector('.doc-edit-close') as HTMLButtonElement).disabled).toBe(true)

    await clickAsync(buttonWithText('Cancel'))
    expect(getDocRenameDialogState().request).not.toBeNull()

    await act(async () => {
      release()
    })
    await flushAsync()
  })
})
