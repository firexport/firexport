/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import type { AuthEditableUser } from '../utils/googleApi'
import { flushAsync } from './helpers/firestoreApp'
import { connectedAs, signedInAs, stubImportBackground } from './helpers/importDialog'
import type { Answer, Sent } from './helpers/importDialog'

// **This is a regression test.** The edit user dialog (auth/editUser/EditUserDialog.tsx, 2026-10-26): a specification
// of new behavior. The dialog that edited only custom claims now edits the whole user. It pins the skeleton of the
// claims dialog from 2026-10-24 to 10-26 (auth/claims/ClaimsDialog.tsx) unchanged (asking to connect, reading from the
// server on opening, reading again before writing, stops) and adds that there are now four sections (sign-in, profile,
// providers, claims).
//
// What it pins: if the console's account is not connected with the `identityToolkit` scope, a row asks to connect it,
// and its button requests that scope for the console's account (once connected, it reads right there). If it is
// connected, it reads once from the server right after opening, fills the fields **with the server's values** and shows
// the email the server gave in the header (there is no current password; the field is for a new one). Saving is one
// `authUserUpdate`, made only when a second read gives the same as on opening, and carries **only the changed fields**
// (when the email changes, the verified state always goes along; it is off by default if the checkbox was not touched).
// On success it closes, shows a notice and presses the console's Refresh. If the user changed in the meantime, it does
// not write (`stale` → read the latest again). On a conflict (another user's email, phone number or provider) it does
// not write and names the field. Deleting the email, linking a provider that is already linked, and problems in the
// claims disable saving. Providers can be unlinked (with undo) and one can be linked. If the claims are not a JSON
// object, only that field cannot be edited. Nothing is sent unless a person made the input, it does not close while
// running, and the events contain no UID, email, password, name, claims or provider.
//
// What it cannot see: real responses from Google, the `isTrusted` of a real person, the closed shadow root (this test
// draws the dialog directly; the host is covered by test/authEditUser.host.test.tsx), whether the console takes the
// Refresh click and loads the list again (measured for the import), and the looks.

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  trusted: { value: true },
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

const { EditUserDialog } = await import('../entrypoints/app.content/auth/editUser/EditUserDialog')
const { closeEditUserDialog, getEditUserDialogState, resetEditUserDialog, showEditUserRequest } = await import(
  '../entrypoints/app.content/auth/editUser/dialogStore'
)

const ACCOUNT = 'dev@example.com'
const PROJECT = 'firexport-test'
const UID = 'fx-seed-u13-claims'
const REQUEST = { projectId: PROJECT, uid: UID, identifier: 'row-label@example.com' }
const SERVER: AuthEditableUser = {
  email: 'u13@fx-seed.invalid',
  emailVerified: true,
  phoneNumber: '+15555550113',
  displayName: 'Ada',
  photoUrl: 'https://fx-seed.invalid/u13.png',
  disabled: false,
  hasPassword: true,
  customAttributes: '{"role":"admin","tier":2}',
  providers: [
    { providerId: 'google.com', rawId: 'g-13', email: 'u13@gmail.invalid' },
    { providerId: 'github.com', rawId: 'h-13' },
  ],
}

let root: Root
let container: HTMLDivElement
let reloads: number

function grantIdentity(granted = true) {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
    version: '1.4.15',
    permissions: granted ? ['storage', 'identity'] : ['storage'],
  } as any)
}

function signInConsole(email: string) {
  const meta = document.createElement('meta')
  meta.name = 'fbc-profile-acct'
  meta.content = email
  document.head.append(meta)
}

const googleError =
  (code: string, detail = ''): Answer =>
  () => ({ error: { name: 'GoogleApiError', message: detail ? `${code}: ${detail}` : code } })

/**
 * That user on the server: the next value of `reads` for each read (the last one repeats). An object is laid over
 * SERVER.
 */
function readsOf(...reads: Array<Partial<AuthEditableUser> | { found: false } | Answer>): Answer {
  let index = 0

  return (data) => {
    const next = reads[Math.min(index, reads.length - 1)] ?? {}

    index += 1

    if (typeof next === 'function') {
      return next(data)
    }

    if ('found' in next) {
      return { data: { account: data.account, result: next } }
    }

    return { data: { account: data.account, result: { found: true, user: { ...SERVER, ...next } } } }
  }
}

const updated: Answer = (data) => ({ data: { account: data.account, result: { updated: true } } })

/** A connected account: the console's account with the `identityToolkit` scope. */
function connected(answers: Record<string, Answer>): Sent[] {
  grantIdentity()
  signInConsole(ACCOUNT)

  return stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['firestore', 'identityToolkit']), ...answers })
}

async function open() {
  act(() => {
    showEditUserRequest(REQUEST)
  })
  await flushAsync()
  await flushAsync()
}

function dialog(): HTMLDialogElement {
  return container.querySelector('dialog.auth-edit-user') as HTMLDialogElement
}

function saveButton(): HTMLButtonElement {
  return dialog().querySelector('.doc-edit-foot .primary') as HTMLButtonElement
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(dialog().querySelectorAll('button')).find((button) => button.textContent?.trim() === text)
}

function textOf(selector: string): string {
  return dialog().querySelector(selector)?.textContent ?? ''
}

/** Finds the field by its label text (`label[for]`). */
function input(label: string): HTMLInputElement {
  const target = Array.from(dialog().querySelectorAll<HTMLLabelElement>('label.doc-edit-label')).find(
    (element) => element.textContent === label,
  )
  const found = target ? dialog().querySelector<HTMLInputElement>(`[id="${target.htmlFor}"]`) : null

  if (!found) {
    throw new Error(`no input ${label}`)
  }

  return found
}

function checkbox(label: string): HTMLInputElement {
  const found = Array.from(dialog().querySelectorAll<HTMLLabelElement>('label.auth-add-user-check')).find(
    (element) => element.textContent?.trim() === label,
  )

  return found?.querySelector('input') as HTMLInputElement
}

function sections(): HTMLElement[] {
  return Array.from(dialog().querySelectorAll<HTMLElement>('.auth-add-user-section'))
}

/** The rows of the providers section: the ones that are linked and the one to link this time. */
function providerRows(): HTMLLIElement[] {
  return Array.from(sections()[2]?.querySelectorAll<HTMLLIElement>('ul.auth-add-user-providers > li') ?? [])
}

/** A top-level row of the claims section: its name and value fields. */
function claimRow(name: string): HTMLLIElement {
  const row = Array.from(sections()[3]?.querySelectorAll<HTMLLIElement>(':scope > ul.doc-edit-rows > li') ?? []).find(
    (candidate) => candidate.querySelector<HTMLInputElement>('.doc-edit-name input')?.value === name,
  )

  if (!row) {
    throw new Error(`no claim ${name}`)
  }

  return row
}

function typeInto(element: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, text)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function blur(element: HTMLInputElement) {
  act(() => {
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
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
  await flushAsync()
}

function sentOf(sent: Sent[], type: string): any[] {
  return sent.filter((message) => message.type === type).map((message) => message.data)
}

function toolCalls(): any[] {
  return mocks.trackConsoleTool.mock.calls.map(([tool, props]) => ({ tool, ...props }))
}

/** The `request` of the last save request. */
function lastUpdate(sent: Sent[]): any {
  return sentOf(sent, 'authUserUpdate').at(-1)?.request
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.trusted.value = true
  resetEditUserDialog()
  reloads = 0
  document.body.innerHTML = '<user-search-bar><button data-test-id="reload-user-button"></button></user-search-bar>'
  document.querySelector('[data-test-id="reload-user-button"]')?.addEventListener('click', () => {
    reloads += 1
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root.render(<EditUserDialog />)
  })
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  document.body.innerHTML = ''
  for (const meta of document.head.querySelectorAll('meta[name="fbc-profile-acct"]')) {
    meta.remove()
  }
  resetEditUserDialog()
  vi.restoreAllMocks()
  mocks.trackConsoleTool.mockReset()
  mocks.trackUiView.mockReset()
})

describe('asks to connect', () => {
  it('if the console account is not connected, does not read; the connect button requests identityToolkit for that account, and once connected it reads right there', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    let isConnected = false
    const sent = stubImportBackground({
      googleConnections: () => ({
        data: {
          available: true,
          connections: isConnected ? [{ account: ACCOUNT, scopes: ['identityToolkit'], expiresAt: 1 }] : [],
        },
      }),
      googleConnect: () => {
        isConnected = true
        return { data: { account: ACCOUNT, scopes: ['identityToolkit'], expiresAt: 1 } }
      },
      authUserRead: readsOf({}),
    })

    await open()

    expect(mocks.trackUiView).toHaveBeenCalledWith('auth_user_edit')
    expect(textOf('.doc-edit-title')).toBe('Edit user')
    // INFO: 2026-11-06: [Allow access and edit the user] and, to its right, 'Allow with that account' (from the same
    // night, when the account · permission name row was removed).
    expect(textOf('.doc-edit-hint')).toBe(`Allow access and edit the userAllow with ${ACCOUNT}`)
    expect(textOf('.auth-edit-user-who')).toBe(REQUEST.identifier)
    expect(sentOf(sent, 'authUserRead')).toEqual([])
    expect(dialog().querySelector('.doc-edit-fields')).toBeNull()
    // There is nothing to read, so the row that asks to connect appears, not a spinner.
    expect(dialog().querySelector('.doc-edit-loading')).toBeNull()

    await clickAsync(buttonWithText('Allow access and edit the user'))

    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['identityToolkit'], account: ACCOUNT }])
    expect(sentOf(sent, 'authUserRead')).toHaveLength(1)
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()
    expect(sections()).toHaveLength(4)
  })

  it('if that account is signed in but lacks identityToolkit, it is Allow access; if only another account is connected, does not read with it', async () => {
    grantIdentity()
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({ googleConnections: signedInAs(ACCOUNT, ['firestore']) })

    await open()

    expect(buttonWithText('Allow access and edit the user')).toBeDefined()
    expect(sentOf(sent, 'authUserRead')).toEqual([])

    act(() => {
      closeEditUserDialog()
    })
    fakeBrowser.runtime.onMessage.removeAllListeners()

    const other = stubImportBackground({ googleConnections: connectedAs('other@example.com', ['identityToolkit']) })

    await open()

    expect(buttonWithText('Allow access and edit the user')).toBeDefined()
    expect(sentOf(other, 'authUserRead')).toEqual([])
  })

  it('if the console account is not known, says so and has no connect button; does not request a connection unless a person made the input', async () => {
    grantIdentity()
    stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['identityToolkit']) })

    await open()

    expect(textOf('.doc-edit-hint')).toContain('couldn’t tell which account is signed in')
    expect(buttonWithText('Allow access and edit the user')).toBeUndefined()

    act(() => {
      closeEditUserDialog()
    })
    fakeBrowser.runtime.onMessage.removeAllListeners()
    signInConsole(ACCOUNT)

    const sent = stubImportBackground({ googleConnections: signedInAs(ACCOUNT, []) })

    mocks.trusted.value = false
    await open()
    await clickAsync(buttonWithText('Allow access and edit the user'))

    expect(sentOf(sent, 'googleConnect')).toEqual([])
  })
})

describe('reads from the server on opening', () => {
  it('reads once with that account, project and UID, fills the four sections with the server values, and shows the user label and the email given by the server in the header', async () => {
    const sent = connected({ authUserRead: readsOf({}) })

    await open()

    expect(sentOf(sent, 'authUserRead')).toEqual([
      { account: ACCOUNT, target: { projectId: PROJECT }, request: { localId: UID } },
    ])
    expect(textOf('.doc-edit-path .doc-edit-label')).toBe('User')
    expect(textOf('.auth-edit-user-who')).toBe(SERVER.email)
    expect(textOf('.doc-edit-path code')).toBe(UID)
    // The fields come right below the user: there are no description or account rows (2026-11-03).
    expect(dialog().querySelector('.doc-edit-path')?.nextElementSibling?.matches('.doc-edit-fields')).toBe(true)
    expect(sections().map((section) => section.querySelector('h3')?.textContent)).toEqual([
      'Sign-in',
      'Profile',
      'Linked sign-in providers',
      'Custom claims',
    ])
    expect(input('Email').value).toBe(SERVER.email)
    expect(input('New password').value).toBe('')
    expect(input('New password').type).toBe('password')
    expect(input('New password').placeholder).toBe('Leave empty to keep the current one')
    expect(input('New password').autocomplete).toBe('new-password')
    expect(input('Phone number').value).toBe(SERVER.phoneNumber)
    expect(input('Display name').value).toBe('Ada')
    expect(input('Photo URL').value).toBe(SERVER.photoUrl)
    expect(checkbox('Email is verified').checked).toBe(true)
    expect(checkbox('Disable this account').checked).toBe(false)
    expect(providerRows().map((row) => row.textContent)).toEqual(['google.comg-13u13@gmail.invalid', 'github.comh-13'])
    expect(claimRow('tier').querySelector<HTMLSelectElement>('.doc-edit-type select')?.value).toBe('number')
    expect(textOf('.doc-edit-summary')).toBe('No changes yet')
    expect(saveButton().disabled).toBe(true)
    expect(toolCalls()).toEqual([
      expect.objectContaining({
        tool: 'auth_edit_user',
        stage: 'read',
        outcome: 'loaded',
        count_claims: 2,
        claims_object: true,
        count_providers: 2,
        screen: 'auth_users',
        method: 'google',
      }),
    ])
  })

  it('for a user without an email the verified checkbox is off and it says there is no password; without claims it says so, and without providers there is only the link button', async () => {
    connected({
      authUserRead: readsOf({
        email: undefined,
        emailVerified: false,
        hasPassword: false,
        providers: [],
        customAttributes: undefined,
      }),
    })

    await open()

    expect(input('Email').value).toBe('')
    expect(checkbox('Email is verified').disabled).toBe(true)
    expect(input('New password').placeholder).toBe('Leave empty to keep no password')
    expect(textOf('.doc-edit-fields')).toContain('This user has no password.')
    expect(providerRows()).toHaveLength(0)
    expect(sections()[2]?.querySelector('.doc-edit-note')).toBeNull()
    expect(sections()[2]?.querySelector('button')?.textContent?.trim()).toBe('Link a provider')
    expect(textOf('.doc-edit-fields')).toContain('This user has no custom claims.')
  })

  it('even if the server values break our rules (a name with spaces, a gs photo), nothing has changed right after opening and other fields can be saved', async () => {
    const sent = connected({
      authUserRead: readsOf({ displayName: 'Bob ', photoUrl: 'gs://bucket/a.png' }),
      authUserUpdate: updated,
    })

    await open()

    expect(textOf('.doc-edit-summary')).toBe('No changes yet')
    expect(saveButton().disabled).toBe(true)

    await clickAsync(checkbox('Disable this account'))
    await clickAsync(saveButton())

    expect(lastUpdate(sent)).toEqual({ localId: UID, disabled: true })
  })

  // 2026-11-17: shows a loading indicator so that the height of the content does not become 0 while the dialog is up
  // and reading from Google.
  it('a spinner takes the place of the fields while reading, and turns into the fields once read', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const read = readsOf({})
    connected({
      authUserRead: async (data) => {
        await gate
        return read(data)
      },
    })

    await open()

    expect(dialog().querySelector('.doc-edit-loading')).not.toBeNull()
    expect(dialog().querySelector('.doc-edit-fields')).toBeNull()
    expect(textOf('.doc-edit-summary')).toBe('Reading this user…')

    release()
    await flushAsync()

    expect(dialog().querySelector('.doc-edit-loading')).toBeNull()
    expect(sections()).toHaveLength(4)
  })

  it('if that UID does not exist, says so and has no fields', async () => {
    connected({ authUserRead: readsOf({ found: false }) })

    await open()

    expect(dialog().querySelector('.doc-edit-loading')).toBeNull()
    expect(textOf('.doc-edit-stopped')).toContain('no longer exists in this project')
    expect(dialog().querySelector('.doc-edit-fields')).toBeNull()
    expect(saveButton()).toBeNull()
    expect(toolCalls()[0]).toMatchObject({ stage: 'read', outcome: 'missing' })
  })

  it('if reading is blocked by consent, shows reconnect and read again; read again only reads when a person made the input', async () => {
    const sent = connected({
      authUserRead: readsOf(googleError('google_api_consent_required'), {}),
      googleConnect: () => ({ data: { account: ACCOUNT, scopes: ['identityToolkit'], expiresAt: 1 } }),
    })

    await open()

    expect(textOf('.doc-edit-stopped')).toContain('You need to allow access.')
    expect(toolCalls()[0]).toMatchObject({ outcome: 'failed', failure_reason: 'google_api_consent_required' })

    await clickAsync(buttonWithText('Allow access'))
    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['identityToolkit'], account: ACCOUNT }])

    mocks.trusted.value = false
    await clickAsync(buttonWithText('Read again'))
    expect(sentOf(sent, 'authUserRead')).toHaveLength(1)

    mocks.trusted.value = true
    await clickAsync(buttonWithText('Read again'))
    expect(sentOf(sent, 'authUserRead')).toHaveLength(2)
    expect(sections()).toHaveLength(4)
  })
})

describe('saving', () => {
  it('enabled by a change; a click reads again, writes only the changed fields in one request, closes, shows a notice and presses Refresh in the console', async () => {
    const sent = connected({ authUserRead: readsOf({}), authUserUpdate: updated })

    await open()
    typeInto(input('Display name'), ' Bea ')
    typeInto(input('Phone number'), '+1 (555) 555-0199')
    typeInto(claimRow('tier').querySelector('.doc-edit-value input') as HTMLInputElement, '3')

    expect(textOf('.doc-edit-summary')).toBe('Changed')
    expect(saveButton().disabled).toBe(false)

    await clickAsync(saveButton())

    expect(sentOf(sent, 'authUserRead')).toHaveLength(2)
    expect(sentOf(sent, 'authUserUpdate')).toEqual([
      {
        account: ACCOUNT,
        target: { projectId: PROJECT },
        request: {
          localId: UID,
          phoneNumber: '+15555550199',
          displayName: 'Bea',
          customAttributes: '{"role":"admin","tier":3}',
        },
      },
    ])
    expect(getEditUserDialogState().request).toBeNull()
    expect(getEditUserDialogState().done?.text).toBe(`Saved ${SERVER.email}.`)
    expect(container.querySelector('.import-done-toast')?.textContent).toContain(`Saved ${SERVER.email}.`)
    expect(reloads).toBe(1)
    expect(toolCalls().at(-1)).toMatchObject({
      tool: 'auth_edit_user',
      stage: 'write',
      outcome: 'saved',
      changed_phone: true,
      changed_profile: true,
      changed_claims: true,
      changed_email: false,
      changed_password: false,
      count_claims: 2,
    })
  })

  it('an emptied display name, photo or phone number is deleted (null)', async () => {
    const sent = connected({ authUserRead: readsOf({}), authUserUpdate: updated })

    await open()
    typeInto(input('Display name'), '')
    typeInto(input('Photo URL'), ' ')
    typeInto(input('Phone number'), '')
    await clickAsync(saveButton())

    expect(lastUpdate(sent)).toEqual({ localId: UID, phoneNumber: null, displayName: null, photoUrl: null })
  })

  it('changing the email turns the verified checkbox off (if not touched) and says so; saving sends the email and the verified state together', async () => {
    const sent = connected({ authUserRead: readsOf({}), authUserUpdate: updated })

    await open()
    typeInto(input('Email'), 'new@fx-seed.invalid')

    expect(checkbox('Email is verified').checked).toBe(false)
    expect(textOf('.doc-edit-fields')).toContain('saved as unverified')
    expect(textOf('.auth-edit-user-session')).toContain('signs this user out within the hour')

    // Changing it back restores the server's checkbox.
    typeInto(input('Email'), SERVER.email as string)
    expect(checkbox('Email is verified').checked).toBe(true)
    expect(saveButton().disabled).toBe(true)

    typeInto(input('Email'), 'new@fx-seed.invalid')
    await clickAsync(saveButton())

    expect(lastUpdate(sent)).toEqual({ localId: UID, email: 'new@fx-seed.invalid', emailVerified: false })
    // The notice names the new email (2026-10-26, observed in the real console: it named the old one).
    expect(getEditUserDialogState().done?.text).toBe('Saved new@fx-seed.invalid.')
  })

  it('if the user turned on the verified checkbox directly, it stays on when the email changes', async () => {
    const sent = connected({ authUserRead: readsOf({ emailVerified: false }), authUserUpdate: updated })

    await open()
    await clickAsync(checkbox('Email is verified'))
    typeInto(input('Email'), 'new@fx-seed.invalid')

    expect(checkbox('Email is verified').checked).toBe(true)

    await clickAsync(saveButton())

    expect(lastUpdate(sent)).toEqual({ localId: UID, email: 'new@fx-seed.invalid', emailVerified: true })
  })

  it('sends a newly typed password (the show button reveals the text); disabling the account shows the notice about sessions too; the event only has whether they changed', async () => {
    const sent = connected({ authUserRead: readsOf({}), authUserUpdate: updated })

    await open()
    typeInto(input('New password'), 'hunter2-new-secret')
    await clickAsync(dialog().querySelector('button[aria-label="Show password"]'))

    expect(input('New password').type).toBe('text')

    await clickAsync(checkbox('Disable this account'))

    expect(textOf('.auth-edit-user-session')).toContain('signs this user out within the hour')

    await clickAsync(saveButton())

    expect(lastUpdate(sent)).toEqual({ localId: UID, password: 'hunter2-new-secret', disabled: true })
    expect(toolCalls().at(-1)).toMatchObject({ changed_password: true, changed_disabled: true })
    expect(JSON.stringify(mocks.trackConsoleTool.mock.calls)).not.toContain('hunter2')
  })

  it('unlinking a provider marks its row as removed and can be undone; saving unlinks in the order of the server', async () => {
    const sent = connected({ authUserRead: readsOf({}), authUserUpdate: updated })

    await open()
    await clickAsync(dialog().querySelector('button[aria-label="Unlink github.com"]'))
    await clickAsync(dialog().querySelector('button[aria-label="Unlink google.com"]'))

    expect(providerRows().map((row) => row.classList.contains('is-deleted'))).toEqual([true, true])

    await clickAsync(dialog().querySelector('button[aria-label="Keep github.com linked"]'))
    expect(providerRows()[1]?.classList.contains('is-deleted')).toBe(false)

    await clickAsync(saveButton())

    expect(lastUpdate(sent)).toEqual({ localId: UID, unlinkProviders: ['google.com'] })
    expect(toolCalls().at(-1)).toMatchObject({ count_unlinked: 1, linked_provider: false })
  })

  it('one provider can be linked: one that is already linked is a problem, and after adding one, it says one at a time instead of the add button', async () => {
    const sent = connected({ authUserRead: readsOf({}), authUserUpdate: updated })

    await open()
    await clickAsync(buttonWithText('Link a provider'))

    expect(buttonWithText('Link a provider')).toBeUndefined()
    expect(textOf('.doc-edit-fields')).toContain('save this one first')

    const draft = providerRows()[2] as HTMLLIElement
    const [providerId, rawId] = Array.from(draft.querySelectorAll<HTMLInputElement>('input'))

    typeInto(providerId as HTMLInputElement, 'github.com')
    typeInto(rawId as HTMLInputElement, 'h-99')

    expect(draft.querySelector('.doc-edit-problem')?.textContent).toBe(
      'This provider is already linked — unlink it and save first',
    )
    expect(saveButton().disabled).toBe(true)

    typeInto(providerId as HTMLInputElement, 'apple.com')
    await clickAsync(saveButton())

    expect(lastUpdate(sent)).toEqual({ localId: UID, linkProvider: { providerId: 'apple.com', rawId: 'h-99' } })
  })

  it('if the claims are not a JSON object, only that field cannot be edited and its text is shown; the other fields can be edited', async () => {
    const sent = connected({ authUserRead: readsOf({ customAttributes: '[1,2]' }), authUserUpdate: updated })

    await open()

    expect(textOf('.doc-edit-fields')).toContain('aren’t a JSON object')
    expect(textOf('.auth-edit-user-raw')).toBe('[1,2]')
    expect(buttonWithText('Add claim')).toBeUndefined()

    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(lastUpdate(sent)).toEqual({ localId: UID, displayName: 'Bea' })
  })

  it('if another user has the new email, writes nothing and says so; the fields stay open and an edit clears it', async () => {
    connected({
      authUserRead: readsOf({}),
      authUserUpdate: (data) => ({ data: { account: data.account, result: { updated: false, conflict: 'email' } } }),
    })

    await open()
    typeInto(input('Email'), 'taken@fx-seed.invalid')
    await clickAsync(saveButton())

    expect(textOf('.doc-edit-stopped')).toBe('Another user already has this email. Nothing was saved.')
    expect(getEditUserDialogState().request).not.toBeNull()
    expect(toolCalls().at(-1)).toMatchObject({ stage: 'write', outcome: 'exists', conflict: 'email' })
    expect(reloads).toBe(0)

    typeInto(input('Email'), 'free@fx-seed.invalid')
    expect(dialog().querySelector('.doc-edit-stopped')).toBeNull()
  })

  it('does not write if the user changed in the meantime; reading the latest again refills with those values', async () => {
    const sent = connected({
      authUserRead: readsOf({}, { displayName: 'Changed elsewhere' }, { displayName: 'Changed elsewhere' }),
      authUserUpdate: updated,
    })

    await open()
    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(sentOf(sent, 'authUserUpdate')).toEqual([])
    expect(textOf('.doc-edit-stopped')).toContain('changed after you opened this')
    expect(saveButton().disabled).toBe(true)
    expect(toolCalls().at(-1)).toMatchObject({ stage: 'write', outcome: 'stale' })

    await clickAsync(buttonWithText('Read the latest values'))

    expect(input('Display name').value).toBe('Changed elsewhere')
    expect(dialog().querySelector('.doc-edit-stopped')).toBeNull()
  })

  it('claims that come back different only in whitespace or escapes have not changed', async () => {
    const sent = connected({
      authUserRead: readsOf({}, { customAttributes: '{ "role": "\\u0061dmin", "tier": 2 }' }),
      authUserUpdate: updated,
    })

    await open()
    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(sentOf(sent, 'authUserUpdate')).toHaveLength(1)
  })

  it('if the read before saving finds the user deleted, or the write is USER_NOT_FOUND, the user does not exist', async () => {
    const sent = connected({ authUserRead: readsOf({}, { found: false }), authUserUpdate: updated })

    await open()
    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(sentOf(sent, 'authUserUpdate')).toEqual([])
    expect(textOf('.doc-edit-stopped')).toContain('no longer exists')
    expect(toolCalls().at(-1)).toMatchObject({ stage: 'write', outcome: 'missing' })

    act(() => {
      closeEditUserDialog()
    })
    fakeBrowser.runtime.onMessage.removeAllListeners()
    connected({ authUserRead: readsOf({}), authUserUpdate: googleError('INVALID_ARGUMENT', 'USER_NOT_FOUND') })

    await open()
    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(textOf('.doc-edit-stopped')).toContain('no longer exists')
  })

  it('a permission denial shows the reason with the code and text, and the fields stay open; an edit clears the notice', async () => {
    connected({
      authUserRead: readsOf({}),
      authUserUpdate: googleError('PERMISSION_DENIED', 'IAM_PERMISSION_DENIED: Permission denied'),
    })

    await open()
    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(textOf('.doc-edit-stopped')).toContain('can’t change users in this project')
    expect(textOf('.doc-edit-failure-code')).toBe('PERMISSION_DENIED: IAM_PERMISSION_DENIED: Permission denied')
    expect(saveButton().disabled).toBe(false)
    expect(toolCalls().at(-1)).toMatchObject({ stage: 'write', outcome: 'failed', failure_reason: 'PERMISSION_DENIED' })

    typeInto(input('Display name'), 'Bee')
    expect(dialog().querySelector('.doc-edit-stopped')).toBeNull()
  })

  it('if it is not known whether the write arrived, locks the fields, presses Refresh in the console and leaves only Close', async () => {
    connected({ authUserRead: readsOf({}), authUserUpdate: googleError('NETWORK_ERROR') })

    await open()
    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(textOf('.doc-edit-stopped')).toContain('couldn’t tell whether the save reached Google')
    expect(saveButton()).toBeNull()
    expect(buttonWithText('Close')).toBeDefined()
    expect(reloads).toBe(1)
    expect(toolCalls().at(-1)).toMatchObject({
      stage: 'write',
      outcome: 'unconfirmed',
      failure_reason: 'NETWORK_ERROR',
    })
  })

  it('if the read before the write stops because of the network, nothing was written: it is "could not check", not "unknown"', async () => {
    const sent = connected({ authUserRead: readsOf({}, googleError('NETWORK_ERROR')), authUserUpdate: updated })

    await open()
    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(sentOf(sent, 'authUserUpdate')).toEqual([])
    expect(textOf('.doc-edit-stopped')).toContain('couldn’t check this user before saving')
    expect(saveButton()).not.toBeNull()
  })

  it('neither reads again nor writes unless a person made the input', async () => {
    const sent = connected({ authUserRead: readsOf({}), authUserUpdate: updated })

    await open()
    typeInto(input('Display name'), 'Bea')
    mocks.trusted.value = false
    await clickAsync(saveButton())

    expect(sentOf(sent, 'authUserRead')).toHaveLength(1)
    expect(sentOf(sent, 'authUserUpdate')).toEqual([])
    expect(getEditUserDialogState().request).not.toBeNull()
  })

  it('does not close while writing', async () => {
    let finish: (value: unknown) => void = () => {}
    connected({
      authUserRead: readsOf({}),
      authUserUpdate: (data) =>
        new Promise((resolve) => {
          finish = () => resolve({ data: { account: data.account, result: { updated: true } } })
        }),
    })

    await open()
    typeInto(input('Display name'), 'Bea')
    await clickAsync(saveButton())

    expect(getEditUserDialogState().isRunning).toBe(true)
    expect((dialog().querySelector('.doc-edit-close') as HTMLButtonElement).disabled).toBe(true)
    expect(closeEditUserDialog()).toBe(false)
    expect(textOf('.doc-edit-summary')).toBe('Saving…')

    await act(async () => {
      finish(null)
    })
    await flushAsync()

    expect(getEditUserDialogState().request).toBeNull()
  })
})

describe('saving is disabled while there is a problem', () => {
  it('deleting an existing email: shows the reason after the field loses focus', async () => {
    connected({ authUserRead: readsOf({}) })

    await open()
    typeInto(input('Email'), '')

    expect(saveButton().disabled).toBe(true)
    expect(textOf('.doc-edit-summary')).toBe('Fix the highlighted fields first')
    expect(sections()[0]?.querySelector('.doc-edit-problem')).toBeNull()

    blur(input('Email'))

    expect(sections()[0]?.querySelector('.doc-edit-problem')?.textContent).toBe(
      'An email can be changed here, not removed',
    )
    expect(input('Email').getAttribute('aria-invalid')).toBe('true')
  })

  it('a short password, a password without an email, phone number, photo', async () => {
    connected({ authUserRead: readsOf({ email: undefined, emailVerified: false }) })

    await open()
    typeInto(input('New password'), 'secret22')
    blur(input('New password'))

    expect(textOf('.doc-edit-problem')).toBe('A password needs an email')

    typeInto(input('Email'), 'u13@fx-seed.invalid')
    typeInto(input('New password'), '12345')
    expect(textOf('.doc-edit-problem')).toBe('Use at least 6 characters')

    typeInto(input('New password'), '')
    typeInto(input('Phone number'), '555')
    blur(input('Phone number'))
    expect(textOf('.doc-edit-problem')).toContain('country code')
    expect(saveButton().disabled).toBe(true)
  })

  it('a reserved name at the top level of the claims, and more than 1000 bytes', async () => {
    connected({ authUserRead: readsOf({}) })

    await open()
    await clickAsync(buttonWithText('Add claim'))

    const added = sections()[3]?.querySelectorAll<HTMLLIElement>(':scope > ul.doc-edit-rows > li')[2] as HTMLLIElement

    typeInto(added.querySelector('.doc-edit-name input') as HTMLInputElement, 'sub')

    expect(added.querySelector('.doc-edit-problem')?.textContent).toBe(
      'Firebase reserves this name for its own token fields',
    )
    expect(saveButton().disabled).toBe(true)

    typeInto(added.querySelector('.doc-edit-name input') as HTMLInputElement, 'beta')
    expect(saveButton().disabled).toBe(false)

    typeInto(claimRow('role').querySelector('.doc-edit-value input') as HTMLInputElement, 'x'.repeat(981))

    expect(sections()[3]?.querySelector(':scope > .doc-edit-problem')?.textContent).toMatch(
      /^Custom claims can be at most 1,000 bytes\. These are 1,0\d\d bytes\.$/,
    )
    expect(saveButton().disabled).toBe(true)
  })
})

describe('events', () => {
  it('sends no UID, email, phone number, name, password, claim names or values, or providers', async () => {
    connected({ authUserRead: readsOf({}), authUserUpdate: updated })

    await open()
    typeInto(input('Email'), 'secret-new@fx-seed.invalid')
    typeInto(input('New password'), 'hunter2-new-secret')
    typeInto(input('Display name'), 'Secret Name')
    typeInto(claimRow('tier').querySelector('.doc-edit-value input') as HTMLInputElement, '3')
    await clickAsync(dialog().querySelector('button[aria-label="Unlink google.com"]'))
    await clickAsync(saveButton())

    const sentEvents = JSON.stringify([mocks.trackConsoleTool.mock.calls, mocks.trackUiView.mock.calls])

    expect(toolCalls().at(-1)).toMatchObject({ outcome: 'saved' })
    expect(sentEvents).not.toMatch(
      /fx-seed|u13|example\.com|invalid|hunter2|Secret|Ada|role|admin|tier|google\.com|g-13/,
    )
  })
})
