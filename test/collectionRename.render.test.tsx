/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { GoogleApiError } from '../utils/googleApi'
import { FAKE_PREFIX, createFakeFirestore } from './helpers/fakeFirestoreTree'
import type { FakeTree } from './helpers/fakeFirestoreTree'
import { flushAsync } from './helpers/firestoreApp'
import { connectedAs, stubImportBackground } from './helpers/importDialog'
import type { Answer, Sent } from './helpers/importDialog'

// **This is a regression test.** The dialog that changes a collection ID (firestore/rename/CollectionRenameDialog.tsx;
// the shell is DocRenameDialog.tsx, 2026-11-09): the specification of new behavior. A large collection that exceeds the
// limit is moved in batches.
//
// The fake Firestore has state (helpers/fakeFirestoreTree.ts): `commit` checks the preconditions and changes the table.
// So the table shows whether a batched move really moved everything, and whether what is left after a stop is still at
// the old place.
//
// What it pins: if the collection at the new ID has documents, it stops before writing and offers 'Merge' (merging
// moves without that check). With one document it moves right away; with several it shows how many there are and sends
// one commit after 'Move'. Above 250 it takes one more click on 'Move in batches', then moves everything in several
// commits and goes to the new ID. 'Stop' stops after the current commit and says how many were moved, and 'Continue
// moving' moves the rest. A rejection partway works the same (at no time is a document in both places or gone). If a
// commit is rejected because a document changed after it was read, it reads again and retries. An empty collection.
// Without input from the user nothing is sent. No path or ID goes into the events.
//
// What it cannot see: the responses and timing of the real Google, the `isTrusted` of a real user, the closed shadow
// root, the navigation to the new ID (navigate.ts is replaced), and the `beforeunload` prompt.

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  showRenamedCollection: vi.fn(async () => 'list' as const),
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
  showRenamedCollection: mocks.showRenamedCollection,
  showRenamedDocument: mocks.showRenamedDocument,
}))

const { DocRenameDialog } = await import('../entrypoints/app.content/firestore/rename/DocRenameDialog')
const { getDocRenameDialogState, resetDocRenameDialog, showDocRenameRequest } = await import(
  '../entrypoints/app.content/firestore/rename/dialogStore'
)

const ACCOUNT = 'dev@example.com'
const TARGET = { projectId: 'demo', databaseId: '(default)' }
const REQUEST = { kind: 'collection' as const, path: 'users', collectionId: 'users', databasePrefix: FAKE_PREFIX }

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

const doc = (updateTime: string) => ({ fields: { v: { stringValue: updateTime } }, updateTime })

function treeOf(count: number, prefix = 'users'): FakeTree {
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`${prefix}/u${String(i).padStart(3, '0')}`, doc(`t${i}`)]),
  )
}

/** A thrown GoogleApiError → the error answer of the background. */
function errorAnswer(e: unknown) {
  return e instanceof GoogleApiError
    ? { error: { name: 'GoogleApiError', message: `${e.code}: ${e.detail}` } }
    : { error: { name: 'Error', message: String(e) } }
}

/**
 * Turns the fake Firestore into the background's `firestoreRead` and `firestoreWrite`. If `beforeCommit` throws, that
 * commit is rejected (the table stays as it is).
 */
function backgroundOf(
  firestore: ReturnType<typeof createFakeFirestore>,
  beforeCommit: (index: number) => unknown = () => undefined,
): { [type: string]: Answer } {
  let commits = 0

  return {
    googleConnections: connectedAs(ACCOUNT, ['firestore']),
    firestoreRead: async (data) => {
      try {
        return { data: { account: data.account, result: await firestore.read(data.request) } }
      } catch (e) {
        return errorAnswer(e)
      }
    },
    firestoreWrite: async (data) => {
      try {
        await beforeCommit(commits++)
        firestore.commit(data.request.writes)
        return { data: { account: data.account, result: { writeResults: [], commitTime: 't' } } }
      } catch (e) {
        return errorAnswer(e)
      }
    },
  }
}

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

function primary(): HTMLButtonElement {
  return dialog().querySelector('.doc-edit-foot .primary') as HTMLButtonElement
}

function secondary(): HTMLButtonElement {
  return dialog().querySelector('.doc-edit-foot .secondary') as HTMLButtonElement
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(dialog().querySelectorAll('button')).find((button) => button.textContent === text)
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

/** Lets work with many reads and writes back and forth, such as a batched move, run to the end. */
async function settle(rounds = 30) {
  for (let i = 0; i < rounds; i += 1) {
    await flushAsync()
  }
}

function sentOf(sent: Sent[], type: string): any[] {
  return sent.filter((message) => message.type === type).map((message) => message.data)
}

function pathsUnder(firestore: ReturnType<typeof createFakeFirestore>, collection: string): string[] {
  return Object.keys(firestore.tree).filter((path) => path.startsWith(`${collection}/`))
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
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
  mocks.showRenamedCollection.mockClear()
})

describe('the dialog', () => {
  it('opens with the title, path and current ID of the collection and sends ui_view; without a connection Change ID is disabled and it asks to allow access', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: () => ({ data: { available: true, connections: [] } }) })

    await open()

    expect(dialog().querySelector('.doc-edit-title')?.textContent).toBe('Change collection ID')
    expect(dialog().querySelector('.doc-edit-path')?.textContent).toBe('Collection/users')
    expect(input().value).toBe('users')
    expect(mocks.trackUiView).toHaveBeenCalledWith('panel_collection_rename')
    expect(dialog().querySelector('.doc-edit-hint')?.textContent).toContain('Allow access and change the collection ID')
    type('people')
    expect(primary().disabled).toBe(true)
  })

  it('states the rules for the new ID in terms of a collection', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })

    await open()

    expect(primary().disabled).toBe(true)
    type('a/b')
    expect(dialog().querySelector('.doc-edit-problem')?.textContent).toBe('A collection ID can’t contain /')
    type('')
    expect(dialog().querySelector('.doc-edit-problem')?.textContent).toBe('Enter a collection ID')
    type('people')
    expect(dialog().querySelector('.doc-edit-problem')).toBeNull()
    expect(primary().disabled).toBe(false)
  })
})

describe('moves in one commit', () => {
  it('with one document, checks that the collection at the new ID is empty, reads, moves in one commit, closes and goes to the new ID', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore({ 'users/u1': doc('v1'), 'users_archive/a': doc('v9') })
    const sent = stubImportBackground(backgroundOf(firestore))

    await open()
    type('people')
    await clickAsync(primary())

    expect(sentOf(sent, 'firestoreRead').map((data) => data.request)).toEqual([
      { op: 'listDocuments', collection: 'people', pageSize: 1, showMissing: true },
      { op: 'listDocuments', collection: 'users', pageSize: 251, showMissing: true },
      { op: 'listCollectionIds', parent: 'users/u1', pageSize: 300 },
    ])
    expect(sentOf(sent, 'firestoreWrite')).toEqual([
      {
        account: ACCOUNT,
        target: TARGET,
        request: {
          op: 'commit',
          writes: [
            {
              update: { name: `${FAKE_PREFIX}/documents/people/u1`, fields: { v: { stringValue: 'v1' } } },
              currentDocument: { exists: false },
            },
            { delete: `${FAKE_PREFIX}/documents/users/u1`, currentDocument: { updateTime: 'v1' } },
          ],
        },
      },
    ])
    expect(Object.keys(firestore.tree).sort()).toEqual(['people/u1', 'users_archive/a'])
    expect(getDocRenameDialogState().request).toBeNull()
    expect(mocks.showRenamedCollection).toHaveBeenCalledWith(REQUEST, 'people')
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith('collection_rename', {
      screen: 'firestore_panel',
      method: 'google',
      outcome: 'renamed',
      merge: false,
      mode: 'atomic',
      count_documents: 1,
      count_collections: 0,
      count_reads: 3,
      count_writes: 2,
      duration: expect.any(Number),
    })
    expect(JSON.stringify(mocks.trackConsoleTool.mock.calls)).not.toMatch(/users|people|u1|example/)
  })

  it('with several, shows how many it moves and writes only after Move is clicked, subcollections included', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore({
      'users/u1': doc('v1'),
      'users/u2': doc('v2'),
      'users/u1/orders/o1': doc('v3'),
    })
    const sent = stubImportBackground(backgroundOf(firestore))

    await open()
    type('people')
    await clickAsync(primary())

    expect(dialog().querySelector('.doc-rename-summary')?.textContent).toContain(
      'This moves 3 documents, including those in 1 subcollection.',
    )
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(input().disabled).toBe(true)

    await clickAsync(buttonWithText('Move'))

    expect(sentOf(sent, 'firestoreWrite')).toHaveLength(1)
    expect(Object.keys(firestore.tree).sort()).toEqual(['people/u1', 'people/u1/orders/o1', 'people/u2'])
    expect(mocks.showRenamedCollection).toHaveBeenCalledWith(REQUEST, 'people')
  })

  it('says so and writes nothing when the collection has no documents', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore({ 'other/a': doc('v1') })
    const sent = stubImportBackground(backgroundOf(firestore))

    await open()
    type('people')
    await clickAsync(primary())

    expect(notice()).toBe('This collection has no documents. Nothing was changed.')
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
  })
})

describe('when the collection at the new ID has documents', () => {
  it('stops before writing and offers Merge; merging moves without that check and does not overwrite a document with the same ID', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore({ 'users/u1': doc('v1'), 'people/p1': doc('v2') })
    const sent = stubImportBackground(backgroundOf(firestore))

    await open()
    type('people')
    await clickAsync(primary())

    expect(notice()).toContain('The collection at the new ID already has documents. Nothing was changed.')
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(sentOf(sent, 'firestoreRead')).toHaveLength(1)
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'collection_rename',
      expect.objectContaining({ outcome: 'exists', merge: false, count_reads: 1 }),
    )

    await clickAsync(buttonWithText('Merge'))

    expect(sentOf(sent, 'firestoreRead').filter((data) => data.request.collection === 'people')).toHaveLength(1)
    expect(Object.keys(firestore.tree).sort()).toEqual(['people/p1', 'people/u1'])
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'collection_rename',
      expect.objectContaining({ outcome: 'renamed', merge: true }),
    )
  })

  it('changes nothing and does not offer Merge again when a merge meets a document with the same ID', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore({ 'users/u1': doc('v1'), 'users/u2': doc('v2'), 'people/u1': doc('v3') })
    stubImportBackground(backgroundOf(firestore))

    await open()
    type('people')
    await clickAsync(primary())
    await clickAsync(buttonWithText('Merge'))
    await clickAsync(buttonWithText('Move'))

    expect(notice()).toBe('The collection at the new ID already has documents. Nothing was changed.')
    expect(buttonWithText('Merge')).toBeUndefined()
    expect(Object.keys(firestore.tree).sort()).toEqual(['people/u1', 'users/u1', 'users/u2'])
    expect(firestore.tree['people/u1']?.updateTime).toBe('v3')
  })
})

describe('moves in batches', () => {
  it('above 250 it takes one more click on Move in batches, then moves everything in several commits and goes to the new ID', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore({ ...treeOf(300), 'users/u001/sub/s1': doc('s') })
    const sent = stubImportBackground(backgroundOf(firestore))

    await open()
    type('people')
    await clickAsync(primary())
    await settle()

    expect(dialog().querySelector('.doc-rename-summary')?.textContent).toBe(
      'There are more than 250 documents, so they move in batches. If it stops partway, some documents stay under the old ID.',
    )
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])

    await clickAsync(buttonWithText('Move in batches'))
    await settle()

    const commits = sentOf(sent, 'firestoreWrite')

    expect(commits).toHaveLength(2)
    expect(commits[0].request.writes).toHaveLength(500)
    expect(pathsUnder(firestore, 'users')).toEqual([])
    expect(pathsUnder(firestore, 'people')).toHaveLength(301)
    expect(firestore.tree['people/u001/sub/s1']?.fields).toEqual({ v: { stringValue: 's' } })
    expect(getDocRenameDialogState().request).toBeNull()
    expect(mocks.showRenamedCollection).toHaveBeenCalledWith(REQUEST, 'people')
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith('collection_rename', {
      screen: 'firestore_panel',
      method: 'google',
      outcome: 'renamed',
      merge: false,
      mode: 'batched',
      resumed: false,
      count_documents: 301,
      count_reads: expect.any(Number),
      count_writes: 602,
      count_commits: 2,
      duration: expect.any(Number),
    })
  })

  it('Stop stops after the current commit and says how many were moved; the rest stay at the old place, and Continue moving moves them', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore(treeOf(300))
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const sent = stubImportBackground(backgroundOf(firestore, (index) => (index === 0 ? gate : undefined)))

    await open()
    type('people')
    await clickAsync(primary())
    await settle()
    await clickAsync(buttonWithText('Move in batches'))
    await settle()

    expect(buttonWithText('Stop')?.disabled).toBe(false)
    expect(secondary().textContent).toBe('Stop')

    await clickAsync(buttonWithText('Stop'))
    expect(buttonWithText('Stopping…')?.disabled).toBe(true)

    release()
    await settle()

    expect(notice()).toBe('Stopped after moving 250 documents.')
    expect(pathsUnder(firestore, 'people')).toHaveLength(250)
    expect(pathsUnder(firestore, 'users')).toHaveLength(50)
    expect(sentOf(sent, 'firestoreWrite')).toHaveLength(1)
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'collection_rename',
      expect.objectContaining({ outcome: 'stopped', mode: 'batched', count_documents: 250, count_commits: 1 }),
    )

    await clickAsync(buttonWithText('Continue moving'))
    await settle()

    expect(pathsUnder(firestore, 'users')).toEqual([])
    expect(pathsUnder(firestore, 'people')).toHaveLength(300)
    expect(mocks.showRenamedCollection).toHaveBeenCalledWith(REQUEST, 'people')
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'collection_rename',
      expect.objectContaining({ outcome: 'renamed', resumed: true, count_documents: 300, count_commits: 2 }),
    )
  })

  it('on a rejection partway, says how many were moved so far and why, and Continue moving moves the rest', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore(treeOf(300))
    let refuse = true
    stubImportBackground(
      backgroundOf(firestore, (index) => {
        if (index === 1 && refuse) {
          refuse = false
          throw new GoogleApiError('PERMISSION_DENIED', 'Missing or insufficient permissions.')
        }
      }),
    )

    await open()
    type('people')
    await clickAsync(primary())
    await settle()
    await clickAsync(buttonWithText('Move in batches'))
    await settle()

    expect(notice()).toContain('Stopped after moving 250 documents.')
    expect(notice()).toContain('This Google account can’t move this collection.')
    expect(notice()).toContain('PERMISSION_DENIED')
    expect(pathsUnder(firestore, 'people')).toHaveLength(250)
    expect(pathsUnder(firestore, 'users')).toHaveLength(50)
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'collection_rename',
      expect.objectContaining({ outcome: 'failed', stage: 'commit', failure_reason: 'PERMISSION_DENIED' }),
    )

    await clickAsync(buttonWithText('Continue moving'))
    await settle()

    expect(pathsUnder(firestore, 'users')).toEqual([])
    expect(pathsUnder(firestore, 'people')).toHaveLength(300)
  })

  it('reads again and retries when rejected because a document changed after it was read', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore(treeOf(260))
    stubImportBackground(
      backgroundOf(firestore, (index) => {
        if (index === 0) {
          // Meanwhile someone edited the first document.
          firestore.tree['users/u000'] = doc('changed')
        }
      }),
    )

    await open()
    type('people')
    await clickAsync(primary())
    await settle()
    await clickAsync(buttonWithText('Move in batches'))
    await settle()

    expect(pathsUnder(firestore, 'users')).toEqual([])
    expect(firestore.tree['people/u000']?.fields).toEqual({ v: { stringValue: 'changed' } })
    expect(mocks.showRenamedCollection).toHaveBeenCalledWith(REQUEST, 'people')
  })

  it('does not close while moving', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore(treeOf(260))
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    stubImportBackground(backgroundOf(firestore, (index) => (index === 0 ? gate : undefined)))

    await open()
    type('people')
    await clickAsync(primary())
    await settle()
    await clickAsync(buttonWithText('Move in batches'))
    await settle()

    expect((dialog().querySelector('.doc-edit-close') as HTMLButtonElement).disabled).toBe(true)
    expect(getDocRenameDialogState().isRunning).toBe(true)

    release()
    await settle()
  })
})

describe('when the input is not from the user', () => {
  it('reads and writes nothing', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const firestore = createFakeFirestore(treeOf(3))
    const sent = stubImportBackground(backgroundOf(firestore))

    await open()
    type('people')
    mocks.trusted.value = false
    await clickAsync(primary())

    expect(sentOf(sent, 'firestoreRead')).toEqual([])
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
  })
})
