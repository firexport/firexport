/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import type { CachedDocument } from '../entrypoints/app.content/firestore/store'
import { flushAsync } from './helpers/firestoreApp'
import { connectedAs, stubImportBackground } from './helpers/importDialog'
import type { Answer, Sent } from './helpers/importDialog'

// **This is a regression test.** With Basic, the features that use Google access work in one project only (2026-11-18,
// utils/googleProject.ts, ui/ProjectGate.tsx). This is the specification of new behavior. At first only the features
// that use Google OAuth were limited to one project, and the features that borrow the console's data or UI had no
// project limit (since 2026-12-13 they are limited too, see utils/googleProject.ts). A paid plan lifts the limit. The
// active project was set automatically on first use (since 2026-11-20 only after a confirmation, see below) and can be
// changed at any time. Since the third version of the same day only the popup changes it, and the dialogs only show
// that the feature cannot be used because of the limit of one project, and [Activate all projects].
//
// What this pins: when another project is the free project (the active project on the screen), a dialog that writes
// only through Google (represented by changing a document ID) shows, instead of connecting, only the line about the
// limit of one project (which names the ID of the active project, fourth version) and [Activate all projects] (nothing
// about changing it or about the popup), and neither reads nor writes. [Activate all projects] closes the dialog and
// opens the pricing dialog (`from: google_project`). If this project is the active project, there is no line. When the
// free project changes (in the popup), it asks again and can be used right there. The dialogs do not send
// `googleFreeProjectSet`. A dialog that presses the console (document editing) presses the console in a locked project
// even with a connection, and suggests nothing.
//
// **2026-11-20: a confirmation before the automatic activation**, once (a paid plan has no such confirmation). If there
// is no active project yet, then once everything is ready for writing (allowing access comes first), the confirmation
// line ("The free plan can activate only one project." with [Activate this project ({ID})] and [Activate all projects])
// is shown, and nothing is read or written before it is pressed. Pressing sends one `googleFreeProjectClaim` and
// continues right there. It is not sent unless a person did it. Document editing shows the single [Activate this
// project ({ID})] only when there are two or more changes (before that, the console), and pressing it makes it 1 write
// right there. Advanced and the active project have no line.
//
// What cannot be seen here: the real background (the gate on the receiving side, that only the popup changes it, is in
// google.message.test.ts), the closed shadow, and the actual stacking in the top layer.

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  runEditOps: vi.fn(),
  trusted: { value: true },
}))

// happy-dom's click always has `isTrusted: false`, so the test decides whether it is user input (see the header comment
// of ui/userGesture.ts).
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))
vi.mock('../entrypoints/app.content/firestore/rename/navigate', () => ({
  showRenamedDocument: vi.fn(async () => {}),
}))
vi.mock('../entrypoints/app.content/firestore/edit/run', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/edit/run')>()),
  runEditOps: mocks.runEditOps,
}))

const { DocRenameDialog } = await import('../entrypoints/app.content/firestore/rename/DocRenameDialog')
const { closeDocRenameDialog, getDocRenameDialogState, resetDocRenameDialog, showDocRenameRequest } = await import(
  '../entrypoints/app.content/firestore/rename/dialogStore'
)
const { DocEditDialog } = await import('../entrypoints/app.content/firestore/edit/DocEditDialog')
const { resetDocEditDialog, showDocEditRequest } = await import('../entrypoints/app.content/firestore/edit/dialogStore')
const { ProjectUpgradeHost } = await import('../entrypoints/app.content/ui/ProjectGate')

const PREFIX = 'projects/demo/databases/(default)'
const ACCOUNT = 'dev@example.com'
const RENAME = { path: 'users/u1', collectionPath: 'users', documentId: 'u1', databasePrefix: PREFIX }
const DOCUMENT: CachedDocument = {
  fields: { name: { stringValue: 'kim' }, tags: { arrayValue: { values: [{ stringValue: 'a' }] } } },
  createTime: null,
  updateTime: '2026-11-18T00:00:01.000000Z',
}

let root: Root
let container: HTMLDivElement

function grantIdentity() {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
    version: '1.4.18',
    permissions: ['storage', 'identity'],
  } as any)
}

function signInConsole(email: string) {
  const meta = document.createElement('meta')
  meta.name = 'fbc-profile-acct'
  meta.content = email
  document.head.append(meta)
}

/**
 * The answer of `googleProjectAccess`: it holds the free project and the plan (to change it, the test edits `state` and
 * changes the storage key, which stands in for the popup).
 */
function projectBackground(state: { freeProject: string | null; licensed?: boolean }): Record<string, Answer> {
  const answer = (projectId: string) => ({
    data: {
      access: state.licensed
        ? 'licensed'
        : state.freeProject === null
          ? 'unclaimed'
          : state.freeProject === projectId
            ? 'free'
            : 'locked',
      freeProject: state.freeProject,
    },
  })

  return {
    googleProjectAccess: (data) => answer(data.projectId),
    // Like the receiving side: sets it only when there is none (Advanced sets nothing).
    googleFreeProjectClaim: (data) => {
      if (!state.licensed && state.freeProject === null) {
        state.freeProject = data.projectId
      }

      return answer(data.projectId)
    },
  }
}

function dialog(selector: string): HTMLDialogElement {
  return container.querySelector(selector) as HTMLDialogElement
}

function buttonWithText(scope: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((button) => button.textContent === text)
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

function mount(element: React.ReactNode) {
  act(() => {
    root.render(element)
  })
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'log').mockImplementation(() => {})
  resetDocRenameDialog()
  resetDocEditDialog()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  grantIdentity()
  signInConsole(ACCOUNT)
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
  resetDocEditDialog()
  vi.restoreAllMocks()
  mocks.trackUiView.mockReset()
  mocks.trackConsoleTool.mockReset()
  mocks.runEditOps.mockReset()
  mocks.trusted.value = true
})

/**
 * The active project was changed in the popup: changes the background's answer and the storage key (what the dialog
 * listens to).
 */
async function activateFromPopup(state: { freeProject: string | null }, projectId: string) {
  state.freeProject = projectId
  await act(async () => {
    await fakeBrowser.storage.local.set({ googleFreeProject: projectId })
  })
  await flushAsync()
}

const LIMIT = 'The free plan works only in the active project (other).'
const CLAIM_LIMIT = 'The free plan can activate only one project.'
const ACTIVATE_HERE = 'Activate this project (demo)'

describe('a dialog that writes only through Google: changing a document ID', () => {
  async function openRename() {
    mount(
      <ProjectUpgradeHost close={closeDocRenameDialog}>
        <DocRenameDialog />
      </ProjectUpgradeHost>,
    )
    act(() => {
      showDocRenameRequest(RENAME)
    })
    await flushAsync()

    return dialog('dialog.doc-rename')
  }

  function changeButton(): HTMLButtonElement {
    return dialog('dialog.doc-rename').querySelector('.doc-edit-foot .primary') as HTMLButtonElement
  }

  it('when another project is the active project, shows only the line about the limit of one project, naming the active project, and [Activate all projects] instead of connecting: the ID change is off, and nothing is read or written', async () => {
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground({ freeProject: 'other' }),
    })

    const modal = await openRename()
    const gate = modal.querySelector('.project-gate') as HTMLElement

    expect(sentOf(sent, 'googleProjectAccess')).toEqual([{ projectId: 'demo' }])
    expect(gate.querySelector('p')?.textContent).toBe(LIMIT)
    expect([...gate.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Activate all projects'])
    // It says which project is active (fourth version), but not how to change it (the popup) (third version, by
    // design).
    expect(modal.textContent?.toLowerCase()).not.toContain('popup')
    expect(buttonWithText(modal, 'Allow access and change the document ID')).toBeUndefined()
    expect(changeButton().disabled).toBe(true)

    await clickAsync(changeButton())

    expect(sentOf(sent, 'firestoreRead')).toEqual([])
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(sentOf(sent, 'googleFreeProjectSet')).toEqual([])
  })

  it('[Activate all projects] closes the dialog and opens the pricing dialog (from: google_project)', async () => {
    stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground({ freeProject: 'other' }),
    })

    const modal = await openRename()

    await clickAsync(buttonWithText(modal, 'Activate all projects'))

    expect(getDocRenameDialogState().request).toBeNull()
    expect(container.querySelector('.overlay')?.classList.contains('active')).toBe(true)
    expect(mocks.trackUiView).toHaveBeenCalledWith('pricing_modal', { from: 'google_project' })
  })

  it('when this project is the active project, it works as usual without a line: the same with Advanced (it does not ask even without an active project)', async () => {
    for (const background of [
      { freeProject: 'demo' },
      { freeProject: null, licensed: true },
      { freeProject: 'other', licensed: true },
    ]) {
      act(() => {
        root.unmount()
      })
      root = createRoot(container)
      resetDocRenameDialog()
      fakeBrowser.runtime.onMessage.removeAllListeners()
      stubImportBackground({
        googleConnections: connectedAs(ACCOUNT, ['firestore']),
        ...projectBackground(background),
      })

      const modal = await openRename()

      expect(modal.querySelector('.project-gate')).toBeNull()
      expect(modal.textContent).not.toContain(LIMIT)
      expect(modal.querySelector('.doc-edit-hint')).toBeNull()
    }
  })

  it('in a locked project, shows the line about the limit of one project instead of Allow access even without a connection: allowing would not make it usable', async () => {
    stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, []),
      ...projectBackground({ freeProject: 'other' }),
    })

    const modal = await openRename()

    expect(modal.querySelector('.project-gate p')?.textContent).toBe(LIMIT)
    expect(modal.textContent).not.toContain('Allow with')
  })

  it('when the active project changes (in the popup), asks again and the line goes away right there', async () => {
    const state = { freeProject: 'other' as string | null }
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground(state),
    })

    const modal = await openRename()

    expect(modal.querySelector('.project-gate')).not.toBeNull()

    await activateFromPopup(state, 'demo')

    expect(sentOf(sent, 'googleProjectAccess')).toHaveLength(2)
    expect(modal.querySelector('.project-gate')).toBeNull()
  })

  it('without an active project yet, shows the confirmation line: the limit of one project with [Activate this project (demo)] and [Activate all projects], and neither reads nor writes before it is pressed (2026-11-20)', async () => {
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground({ freeProject: null }),
    })

    const modal = await openRename()
    const gate = modal.querySelector('.project-gate') as HTMLElement

    expect(gate.querySelector('p')?.textContent).toBe(CLAIM_LIMIT)
    expect([...gate.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
      ACTIVATE_HERE,
      'Activate all projects',
    ])
    expect(buttonWithText(modal, 'Allow access and change the document ID')).toBeUndefined()
    expect(changeButton().disabled).toBe(true)

    await clickAsync(changeButton())

    expect(sentOf(sent, 'firestoreRead')).toEqual([])
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(sentOf(sent, 'googleFreeProjectClaim')).toEqual([])
    expect(sentOf(sent, 'googleFreeProjectSet')).toEqual([])
  })

  it('[Activate this project (demo)] sends one googleFreeProjectClaim and the line goes away right there: it does not wait for the storage', async () => {
    const state = { freeProject: null as string | null }
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground(state),
    })

    const modal = await openRename()

    await clickAsync(buttonWithText(modal, ACTIVATE_HERE))

    expect(sentOf(sent, 'googleFreeProjectClaim')).toEqual([{ projectId: 'demo' }])
    expect(sentOf(sent, 'googleFreeProjectSet')).toEqual([])
    expect(state.freeProject).toBe('demo')
    expect(modal.querySelector('.project-gate')).toBeNull()
    expect(modal.querySelector('.doc-edit-hint')).toBeNull()
  })

  it('does not activate unless a person did it (a click from a page script)', async () => {
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground({ freeProject: null }),
    })

    const modal = await openRename()

    mocks.trusted.value = false
    await clickAsync(buttonWithText(modal, ACTIVATE_HERE))

    expect(sentOf(sent, 'googleFreeProjectClaim')).toEqual([])
    expect(modal.querySelector('.project-gate p')?.textContent).toBe(CLAIM_LIMIT)
  })

  it('without the permission, allowing access comes first even when there is no active project: the confirmation line comes after it', async () => {
    stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, []),
      ...projectBackground({ freeProject: null }),
    })

    const modal = await openRename()

    expect(modal.querySelector('.project-gate')).toBeNull()
    expect(buttonWithText(modal, ACTIVATE_HERE)).toBeUndefined()
    expect(modal.textContent).toContain(`Allow with ${ACCOUNT}`)
  })

  it('when activating fails, keeps the button and shows an error line', async () => {
    stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground({ freeProject: null }),
      googleFreeProjectClaim: () => ({ error: { name: 'Error', message: 'boom' } }),
    })

    const modal = await openRename()

    await clickAsync(buttonWithText(modal, ACTIVATE_HERE))

    expect(modal.querySelector('.project-gate .doc-edit-hint-error')?.textContent).toBe('Couldn’t activate. Try again.')
    expect(buttonWithText(modal, ACTIVATE_HERE)?.disabled).toBe(false)
  })

  it('does not block when there is no answer: the receiving side blocks', async () => {
    stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore']) })

    const modal = await openRename()

    expect(modal.querySelector('.project-gate')).toBeNull()
    expect(modal.querySelector('.doc-edit-hint')).toBeNull()
  })
})

describe('a dialog that presses the console: document editing', () => {
  async function openEdit() {
    mount(<DocEditDialog />)
    act(() => {
      showDocEditRequest({
        path: 'users/u1',
        databasePrefix: PREFIX,
        key: `${PREFIX}/documents/users/u1`,
        document: DOCUMENT,
      })
    })
    await flushAsync()

    return dialog('dialog.doc-edit')
  }

  function type(input: HTMLTextAreaElement, text: string) {
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
      setter?.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('in a locked project, presses the console even with a connection and suggests nothing', async () => {
    mocks.runEditOps.mockResolvedValue({ outcome: 'saved', done: 2 })
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground({ freeProject: 'other' }),
    })

    const modal = await openEdit()

    type(modal.querySelector('.doc-edit-row textarea') as HTMLTextAreaElement, 'lee')
    type(modal.querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')

    expect(modal.querySelector('.doc-edit-summary')?.textContent).toBe('2 changes · 2 separate writes')
    expect(modal.querySelector('.project-gate')).toBeNull()
    expect(modal.querySelector('.doc-edit-hint')).toBeNull()
    expect(modal.textContent).not.toContain(LIMIT)

    await clickAsync(modal.querySelector('.doc-edit-foot .primary'))

    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(mocks.runEditOps).toHaveBeenCalledTimes(1)
  })

  it('without an active project yet, shows the single [Activate this project (demo)] only with two or more changes: before that it is the console and there is no line (2026-11-20)', async () => {
    mocks.runEditOps.mockResolvedValue({ outcome: 'saved', done: 1 })
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground({ freeProject: null }),
    })

    const modal = await openEdit()

    type(modal.querySelector('.doc-edit-row textarea') as HTMLTextAreaElement, 'lee')

    expect(modal.querySelector('.doc-edit-summary')?.textContent).toBe('1 change · 1 write')
    expect(modal.querySelector('.project-gate')).toBeNull()

    type(modal.querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')

    const gate = modal.querySelector('.project-gate') as HTMLElement

    expect(modal.querySelector('.doc-edit-summary')?.textContent).toBe('2 changes · 2 separate writes')
    expect(gate.querySelector('p')?.textContent).toBe(CLAIM_LIMIT)
    // The pricing dialog opens only after this dialog closes, which would lose the edits, so that button is not here.
    expect([...gate.querySelectorAll('button')].map((button) => button.textContent)).toEqual([ACTIVATE_HERE])
    expect(modal.textContent).not.toContain('Allow with')
    expect(sentOf(sent, 'googleFreeProjectClaim')).toEqual([])
  })

  it('pressing [Activate this project (demo)] in document editing makes it 1 write right there', async () => {
    const state = { freeProject: null as string | null }
    const sent = stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground(state),
    })

    const modal = await openEdit()

    type(modal.querySelector('.doc-edit-row textarea') as HTMLTextAreaElement, 'lee')
    type(modal.querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')
    await clickAsync(buttonWithText(modal, ACTIVATE_HERE))

    expect(sentOf(sent, 'googleFreeProjectClaim')).toEqual([{ projectId: 'demo' }])
    expect(modal.querySelector('.doc-edit-summary')?.textContent).toBe('2 changes · 1 write')
    expect(modal.querySelector('.project-gate')).toBeNull()
  })

  it('activating this project in the popup makes it 1 write right there', async () => {
    const state = { freeProject: 'other' as string | null }
    stubImportBackground({
      googleConnections: connectedAs(ACCOUNT, ['firestore']),
      ...projectBackground(state),
    })

    const modal = await openEdit()

    type(modal.querySelector('.doc-edit-row textarea') as HTMLTextAreaElement, 'lee')
    type(modal.querySelector('.doc-edit-children textarea') as HTMLTextAreaElement, 'b')
    await activateFromPopup(state, 'demo')

    expect(modal.querySelector('.doc-edit-summary')?.textContent).toBe('2 changes · 1 write')
  })
})
