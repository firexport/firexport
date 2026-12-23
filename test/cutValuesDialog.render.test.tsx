/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import type { CutAnswer, CutPrompt } from '../entrypoints/app.content/firestore/CutValuesDialog'
import { flushAsync } from './helpers/firestoreApp'
import { signedInAs, stubImportBackground } from './helpers/importDialog'
import type { Sent } from './helpers/importDialog'

// **This is a regression test.** The cut values dialog (firestore/CutValuesDialog.tsx, 2026-12-14). It is the
// specification of the new behavior:
//
//   There are cut values and the Google permission is granted ⇒ the dialog says that only the documents with cut values
//   are loaded with that permission. 'Don’t show again' can be chosen.
//   There are cut values and no Google permission ⇒ it says that exporting the originals needs the permission, and that
//   only the documents with cut values are loaded with it.
//
// What is pinned: the title tells the number of cut values, and the text the number of documents to read. With the
// permission, [Export with originals] is enabled and there is no row that asks for access. Without it, that button is
// disabled, and [Allow access and export with originals] requests the consent window for the console's account; once
// granted, it answers with the originals without requiring another click. In both cases there is [Export as is]. 'Don’t
// show again' is carried in the answer (the caller writes it, test/useApp.pipelineRows.test.ts). × and Esc cancel.
// Without user input it does not go for the originals.
//
// What cannot be seen here: Google's real consent window, the `isTrusted` of a real person, the closed shadow and the
// top layer (this test draws the dialog directly), and the looks (SCSS).

const mocks = vi.hoisted(() => ({ trusted: { value: true } }))

vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

const { CutValuesDialog } = await import('../entrypoints/app.content/firestore/CutValuesDialog')

const ACCOUNT = 'dev@example.com'
const INTRO = 'The console’s query editor doesn’t send long values in full.'
const READY_TEXT = `${INTRO} Firexport reads only the 13 documents with cut values, using your Google access, and fills in the originals.`
const PERMISSION_TEXT = `${INTRO} Filling in the originals needs Google access. It is used to read only the 13 documents with cut values.`
const ALLOW = 'Allow access and export with originals'

let root: Root
let container: HTMLDivElement
let answers: CutAnswer[]
let serial = 0

function grantIdentity(granted = true) {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
    version: '2.0.4',
    permissions: granted ? ['storage', 'identity'] : ['storage'],
  } as any)
}

function signInConsole(email: string) {
  const meta = document.createElement('meta')
  meta.name = 'fbc-profile-acct'
  meta.content = email
  document.head.append(meta)
}

function promptOf(over: Partial<Pick<CutPrompt, 'values' | 'documents' | 'access'>> = {}): CutPrompt {
  serial += 1

  return {
    values: 21,
    documents: 13,
    access: 'ready',
    ...over,
    serial,
    answer: (answer) => {
      answers.push(answer)
    },
  }
}

async function show(prompt: CutPrompt | null) {
  await act(async () => {
    root.render(<CutValuesDialog prompt={prompt} />)
  })
  await flushAsync()
}

function dialog(): HTMLDialogElement {
  return container.querySelector('dialog.cut-values') as HTMLDialogElement
}

function text(): string {
  return dialog().querySelector('.cut-values-text')?.textContent ?? ''
}

function hint(): string {
  return dialog().querySelector('.doc-edit-hint')?.textContent ?? ''
}

function primary(): HTMLButtonElement {
  return dialog().querySelector('.doc-edit-foot .primary') as HTMLButtonElement
}

function secondary(): HTMLButtonElement {
  return dialog().querySelector('.doc-edit-foot .secondary') as HTMLButtonElement
}

function checkbox(): HTMLInputElement {
  return dialog().querySelector('input[name="dontShowAgain"]') as HTMLInputElement
}

function buttonWithText(label: string): HTMLButtonElement | undefined {
  return Array.from(dialog().querySelectorAll('button')).find((button) => button.textContent === label)
}

async function click(element: Element | null | undefined) {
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
  // The hook leaves a failure of the consent window in the console log. This keeps it out of the test output.
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.trusted.value = true
  answers = []
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  for (const meta of document.head.querySelectorAll('meta[name="fbc-profile-acct"]')) {
    meta.remove()
  }
  vi.restoreAllMocks()
})

describe('with the permission: says that only the cut ones are read with the Google permission', () => {
  beforeEach(() => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: signedInAs(ACCOUNT, ['firestore']) })
  })

  it('the title tells the number of cut values and the text the number of documents to read, with the originals button enabled and no row asking for access', async () => {
    await show(promptOf())

    expect(dialog().open).toBe(true)
    expect(dialog().querySelector('.doc-edit-title')?.textContent).toBe('21 cut values')
    expect(text()).toBe(READY_TEXT)
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()
    expect(primary().textContent).toBe('Export with originals')
    expect(primary().disabled).toBe(false)
    expect(secondary().textContent).toBe('Export as is')
    expect(checkbox().checked).toBe(false)
    expect(checkbox().closest('label')?.textContent).toBe('Don’t show again')
    // It shows who opened it, because this dialog talks about a Google permission.
    expect(dialog().querySelector('.doc-edit-brand')).not.toBeNull()
    expect(answers).toEqual([])
  })

  it('the text for one: 1 value, 1 document', async () => {
    await show(promptOf({ values: 1, documents: 1 }))

    expect(dialog().querySelector('.doc-edit-title')?.textContent).toBe('1 cut value')
    expect(text()).toContain('reads only the 1 document with cut values')
  })

  it('[Export with originals] answers with the originals, and carries "Don’t show again" when it is checked', async () => {
    await show(promptOf())
    await click(primary())

    expect(answers).toEqual([{ choice: 'originals', remember: false }])

    await show(promptOf())
    await click(checkbox())
    expect(checkbox().checked).toBe(true)
    await click(primary())

    expect(answers[1]).toEqual({ choice: 'originals', remember: true })
  })

  it('[Export as is] answers as is, and carries "Don’t show again" when it is checked', async () => {
    await show(promptOf())
    await click(secondary())

    expect(answers).toEqual([{ choice: 'as_is', remember: false }])

    await show(promptOf())
    await click(checkbox())
    await click(secondary())

    expect(answers[1]).toEqual({ choice: 'as_is', remember: true })
  })

  it('× and Esc cancel, without carrying a checked "Don’t show again"', async () => {
    await show(promptOf())
    await click(checkbox())
    await click(dialog().querySelector('.doc-edit-close'))

    expect(answers).toEqual([{ choice: 'cancel', remember: false }])

    await show(promptOf())
    await act(async () => {
      dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })

    expect(answers[1]).toEqual({ choice: 'cancel', remember: false })
  })

  it('does not go for the originals without user input, because reads are billed', async () => {
    mocks.trusted.value = false
    await show(promptOf())
    await click(primary())

    expect(answers).toEqual([])
    expect(dialog().open).toBe(true)
  })

  it('closes when the answer is taken and the prompt removed, and the next dialog starts anew with the checkbox off', async () => {
    await show(promptOf())
    await click(checkbox())
    await show(null)

    expect(dialog().open).toBe(false)
    expect(dialog().querySelector('.doc-edit-shell')).toBeNull()
    // Closing it ourselves is not canceling.
    expect(answers).toEqual([])

    await show(promptOf())

    expect(dialog().open).toBe(true)
    expect(checkbox().checked).toBe(false)
  })
})

describe('without the permission: says that it is needed and that only the cut ones are read with it', () => {
  it('the originals button is disabled, the button that asks for access requests the consent window for the console account, and once granted it answers with the originals', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    let connected = false
    const sent = stubImportBackground({
      googleConnections: () => ({
        data: {
          available: true,
          connections: connected ? [{ account: ACCOUNT, scopes: ['firestore'], expiresAt: 1, signedIn: true }] : [],
        },
      }),
      googleConnect: () => {
        connected = true
        return { data: { account: ACCOUNT, scopes: ['firestore'], expiresAt: 1 } }
      },
    })

    await show(promptOf({ access: 'permission' }))

    expect(text()).toBe(PERMISSION_TEXT)
    expect(hint()).toBe(`${ALLOW}Allow with ${ACCOUNT}`)
    expect(primary().disabled).toBe(true)
    // Exporting as is is possible without the permission too.
    expect(secondary().disabled).toBe(false)

    await click(checkbox())
    await click(buttonWithText(ALLOW))

    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['firestore'], account: ACCOUNT }])
    expect(answers).toEqual([{ choice: 'originals', remember: true }])
  })

  it('gives no answer and stays in place when the consent window is closed, and tells the reason', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: () => ({ data: { available: true, connections: [] } }),
      googleConnect: () => ({ error: { name: 'GoogleApiError', message: 'CONSENT_CANCELLED' } }),
    })

    await show(promptOf({ access: 'permission' }))
    await click(buttonWithText(ALLOW))

    expect(answers).toEqual([])
    expect(dialog().open).toBe(true)
    expect(primary().disabled).toBe(true)
    expect(dialog().querySelector('.doc-edit-hint-error')?.textContent).not.toBe('')
    expect(buttonWithText(ALLOW)).toBeDefined()

    await click(secondary())
    expect(answers).toEqual([{ choice: 'as_is', remember: false }])
  })

  it('does not request the consent window without user input', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({ googleConnections: () => ({ data: { available: true, connections: [] } }) })

    mocks.trusted.value = false
    await show(promptOf({ access: 'permission' }))
    await click(buttonWithText(ALLOW))

    expect(sentOf(sent, 'googleConnect')).toEqual([])
    expect(answers).toEqual([])
  })

  it('shows the same row when that account has no Firestore permission', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: signedInAs(ACCOUNT, ['identityToolkit']) })

    await show(promptOf({ access: 'permission' }))

    expect(text()).toBe(PERMISSION_TEXT)
    expect(buttonWithText(ALLOW)).toBeDefined()
    expect(primary().disabled).toBe(true)
  })

  it('follows the list when the caller said the permission is there but the list this dialog read does not have it (disconnected in the meantime)', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    stubImportBackground({ googleConnections: () => ({ data: { available: true, connections: [] } }) })

    await show(promptOf({ access: 'ready' }))

    expect(text()).toBe(PERMISSION_TEXT)
    expect(primary().disabled).toBe(true)
  })

  it('draws with the decision of the caller for the moment the list is being read, so the text does not jump', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    let release: (value: unknown) => void = () => {}
    stubImportBackground({
      googleConnections: () =>
        new Promise((resolve) => {
          release = resolve
        }),
    })

    await show(promptOf({ access: 'ready' }))

    expect(text()).toBe(READY_TEXT)
    expect(primary().disabled).toBe(false)
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()

    await act(async () => {
      release({ data: { available: true, connections: [{ account: ACCOUNT, scopes: ['firestore'], expiresAt: 1 }] } })
    })
    await flushAsync()

    expect(text()).toBe(READY_TEXT)
    expect(primary().disabled).toBe(false)
  })
})
