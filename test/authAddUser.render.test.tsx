/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { flushAsync } from './helpers/firestoreApp'
import { connectedAs, stubImportBackground } from './helpers/importDialog'
import type { Answer, Sent } from './helpers/importDialog'

// **This is a regression test.** The advanced add user dialog (auth/addUser/AddUserDialog.tsx, 2026-10-26): a
// specification of new behavior. It fills in fields that the console's 'Add user' does not take, through the Google
// account connection. The way in is 'Advanced' of the 'Add user' split button.
//
// What it pins: if the console's account is not connected with the `identityToolkit` scope, a row asks to connect it
// and creating is disabled (that button requests the scope for the console's account). If it is connected, filling in
// the fields and clicking 'Add user' once sends one `authUserCreate` (an empty UID gets 28 generated characters, the
// password goes separately as `password`), and on success it closes, shows a notice and presses the console's Refresh.
// The messages for a conflicting field, a rejection by Google, a failed request and not knowing whether it arrived; an
// edit clears the stop; only a field that has lost focus shows its problem; creating is disabled while there is a
// problem; the password field is masked and the eye button shows it; nothing is sent unless a person made the input; it
// does not close while sending; the events contain no values.
//
// What it cannot see: real responses from Google, the `isTrusted` of a real person, the closed shadow root (this test
// draws the dialog directly), and whether the console takes the Refresh click and shows the new user in the table
// (measured for the import).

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

const { AddUserDialog } = await import('../entrypoints/app.content/auth/addUser/AddUserDialog')
const { closeAddUserDialog, getAddUserDialogState, resetAddUserDialog, showAddUserRequest } = await import(
  '../entrypoints/app.content/auth/addUser/dialogStore'
)
const { setConsoleAddUser } = await import('../entrypoints/app.content/auth/addUser/consoleButton')

const ACCOUNT = 'dev@example.com'
const PROJECT = 'firexport-test'
const PASSWORD = 'Probe-pass-1234'

let root: Root
let container: HTMLDivElement
let reloads: number

function grantIdentity() {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
    version: '1.4.15',
    permissions: ['storage', 'identity'],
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

const created: Answer = (data) => ({ data: { account: data.account, result: { created: true } } })

/** A connected account: the console's account with the `identityToolkit` scope. */
function connected(answers: Record<string, Answer>): Sent[] {
  grantIdentity()
  signInConsole(ACCOUNT)

  return stubImportBackground({ googleConnections: connectedAs(ACCOUNT, ['identityToolkit']), ...answers })
}

async function open() {
  act(() => {
    showAddUserRequest({ projectId: PROJECT })
  })
  await flushAsync()
  await flushAsync()
}

function dialog(): HTMLDialogElement {
  return container.querySelector('dialog.auth-add-user') as HTMLDialogElement
}

function createButton(): HTMLButtonElement {
  return dialog().querySelector('.doc-edit-foot .primary') as HTMLButtonElement
}

/** Finds the field by its label text (`label[for]`). */
function field(label: string): HTMLInputElement {
  const element = Array.from(dialog().querySelectorAll('label.doc-edit-label')).find(
    (candidate) => candidate.textContent === label,
  ) as HTMLLabelElement | undefined
  const input = element ? (document.getElementById(element.htmlFor) as HTMLInputElement | null) : null

  if (!input) {
    throw new Error(`no field ${label}`)
  }

  return input
}

function checkbox(label: string): HTMLInputElement {
  const element = Array.from(dialog().querySelectorAll('label.auth-add-user-check')).find(
    (candidate) => candidate.textContent === label,
  )
  const input = element?.querySelector('input')

  if (!input) {
    throw new Error(`no checkbox ${label}`)
  }

  return input
}

function typeInto(input: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function blur(input: HTMLInputElement) {
  act(() => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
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

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(dialog().querySelectorAll('button')).find((button) => button.textContent?.trim() === text)
}

function textOf(selector: string): string {
  return dialog().querySelector(selector)?.textContent ?? ''
}

function sentOf(sent: Sent[], type: string): any[] {
  return sent.filter((message) => message.type === type).map((message) => message.data)
}

function toolCalls(): any[] {
  return mocks.trackConsoleTool.mock.calls.map(([tool, props]) => ({ tool, ...props }))
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.trusted.value = true
  resetAddUserDialog()
  reloads = 0
  document.body.innerHTML = '<user-search-bar><button data-test-id="reload-user-button"></button></user-search-bar>'
  document.querySelector('[data-test-id="reload-user-button"]')?.addEventListener('click', () => {
    reloads += 1
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root.render(<AddUserDialog />)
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
  resetAddUserDialog()
  setConsoleAddUser({ label: null, disabled: false })
  vi.restoreAllMocks()
  mocks.trackConsoleTool.mockReset()
  mocks.trackUiView.mockReset()
})

describe('asks to connect', () => {
  it('if the console account is not connected, creating is disabled and the connect button requests identityToolkit for that account', async () => {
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
    })

    await open()

    expect(mocks.trackUiView).toHaveBeenCalledWith('auth_add_user')
    // INFO: 2026-11-06: [Allow access and add the user] and, to its right, 'Allow with that account' (from the same
    // night, when the account · permission name row was removed).
    expect(textOf('.doc-edit-hint')).toBe(`Allow access and add the userAllow with ${ACCOUNT}`)
    expect(createButton().disabled).toBe(true)

    await clickAsync(buttonWithText('Allow access and add the user'))
    await flushAsync()

    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['identityToolkit'], account: ACCOUNT }])
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()
    expect(createButton().disabled).toBe(false)
    expect(sentOf(sent, 'authUserCreate')).toEqual([])
  })
})

describe('creates', () => {
  it('one authUserCreate with the filled-in fields: generates an empty UID, and on success closes, shows a notice and presses Refresh', async () => {
    const sent = connected({ authUserCreate: created })

    await open()
    typeInto(field('Email'), ' ada@example.com ')
    typeInto(field('Password'), PASSWORD)
    typeInto(field('Phone number'), '+1 555-555-0100')
    typeInto(field('Display name'), 'Ada')
    await clickAsync(checkbox('Email is verified'))
    await clickAsync(buttonWithText('Add claim'))
    typeInto(dialog().querySelector('.doc-edit-name input') as HTMLInputElement, 'role')
    typeInto(dialog().querySelector('.doc-edit-value input') as HTMLInputElement, 'admin')

    expect(createButton().disabled).toBe(false)
    await clickAsync(createButton())

    const [message] = sentOf(sent, 'authUserCreate')

    expect(sentOf(sent, 'authUserCreate')).toHaveLength(1)
    expect(message.account).toBe(ACCOUNT)
    expect(message.target).toEqual({ projectId: PROJECT })
    expect(message.request.user.localId).toMatch(/^[A-Za-z0-9]{28}$/)
    expect(message.request).toEqual({
      user: {
        localId: message.request.user.localId,
        email: 'ada@example.com',
        emailVerified: true,
        displayName: 'Ada',
        phoneNumber: '+15555550100',
        customAttributes: '{"role":"admin"}',
      },
      password: PASSWORD,
    })
    expect(getAddUserDialogState().request).toBeNull()
    expect(getAddUserDialogState().done?.text).toBe('Added ada@example.com.')
    expect(reloads).toBe(1)
    expect(container.querySelector('.import-done-toast.open')?.textContent).toContain('Added ada@example.com.')

    const [event] = toolCalls()

    expect(event).toMatchObject({
      tool: 'auth_add_user',
      screen: 'auth_users',
      method: 'google',
      stage: 'create',
      outcome: 'created',
      with_uid: false,
      with_email: true,
      with_password: true,
      email_verified: true,
      with_phone: true,
      with_profile: true,
      disabled: false,
      count_claims: 1,
      count_providers: 0,
    })
    expect(JSON.stringify(toolCalls())).not.toMatch(/ada|Probe|5555|admin|role/)
  })

  it('uses a typed UID as is; without an email or phone number the notice names the UID', async () => {
    const sent = connected({ authUserCreate: created })

    await open()
    typeInto(field('UID'), 'typed-uid-1')
    await clickAsync(createButton())

    expect(sentOf(sent, 'authUserCreate')[0].request).toEqual({ user: { localId: 'typed-uid-1' } })
    expect(getAddUserDialogState().done?.text).toBe('Added typed-uid-1.')
  })

  it('says it will be an anonymous user when there is no email, phone number or provider, but does not block', async () => {
    connected({ authUserCreate: created })

    await open()

    expect(textOf('.auth-add-user-anonymous')).toContain('created as anonymous')
    expect(createButton().disabled).toBe(false)

    typeInto(field('Email'), 'a@example.com')
    expect(dialog().querySelector('.auth-add-user-anonymous')).toBeNull()
  })

  it('linking a provider puts that row into the request', async () => {
    const sent = connected({ authUserCreate: created })

    await open()
    await clickAsync(buttonWithText('Link a provider'))

    const row = dialog().querySelector('.auth-add-user-providers li') as HTMLElement

    typeInto(row.querySelector('.auth-add-user-provider-id input') as HTMLInputElement, 'google.com')
    typeInto(row.querySelector('.auth-add-user-raw-id input') as HTMLInputElement, '1234567890')
    await clickAsync(createButton())

    expect(sentOf(sent, 'authUserCreate')[0].request.user.providerUserInfo).toEqual([
      { providerId: 'google.com', rawId: '1234567890' },
    ])
  })

  it('sends nothing unless a person made the input', async () => {
    const sent = connected({ authUserCreate: created })

    await open()
    mocks.trusted.value = false
    await clickAsync(createButton())

    expect(sentOf(sent, 'authUserCreate')).toEqual([])
    expect(getAddUserDialogState().request).not.toBeNull()
  })

  it('while sending, does not close and the buttons are disabled', async () => {
    let answer!: (value: unknown) => void
    connected({
      authUserCreate: () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    })

    await open()
    await clickAsync(createButton())

    expect(textOf('.doc-edit-foot .primary')).toBe('Creating…')
    expect(closeAddUserDialog()).toBe(false)
    expect((dialog().querySelector('.doc-edit-close') as HTMLButtonElement).disabled).toBe(true)

    await act(async () => {
      answer({ data: { account: ACCOUNT, result: { created: true } } })
    })
    await flushAsync()

    expect(getAddUserDialogState().request).toBeNull()
  })
})

describe('field problems', () => {
  it('only a field that has lost focus shows its problem, and creating is disabled while there is one', async () => {
    connected({ authUserCreate: created })

    await open()
    typeInto(field('Email'), 'not-an-email')

    expect(dialog().querySelector('.doc-edit-problem')).toBeNull()
    expect(createButton().disabled).toBe(true)
    expect(textOf('.doc-edit-summary')).toBe('Fix the highlighted fields first')

    blur(field('Email'))

    expect(textOf('.doc-edit-problem')).toBe('Enter an email such as name@example.com')
    expect(field('Email').classList.contains('invalid')).toBe(true)

    typeInto(field('Email'), 'a@example.com')
    expect(createButton().disabled).toBe(false)
  })

  it('password without an email; the email verified checkbox can be turned on only with an email', async () => {
    connected({ authUserCreate: created })

    await open()
    expect(checkbox('Email is verified').disabled).toBe(true)

    typeInto(field('Password'), PASSWORD)
    blur(field('Password'))

    expect(textOf('.doc-edit-problem')).toBe('A password needs an email')
    expect(createButton().disabled).toBe(true)
  })

  it('if the console disabled Add user (Email/Password sign-in is off), setting a password says that it cannot be used to sign in yet, but does not block', async () => {
    connected({ authUserCreate: created })

    await open()
    typeInto(field('Email'), 'a@example.com')
    typeInto(field('Password'), PASSWORD)
    expect(dialog().querySelector('.auth-add-user-provider-off')).toBeNull()

    act(() => {
      setConsoleAddUser({ label: '사용자 추가', disabled: true })
    })

    expect(textOf('.auth-add-user-provider-off')).toContain('Email/Password sign-in is off in this project')
    expect(createButton().disabled).toBe(false)

    typeInto(field('Password'), '')
    expect(dialog().querySelector('.auth-add-user-provider-off')).toBeNull()
  })

  it('the password field is masked and the eye button shows it', async () => {
    connected({ authUserCreate: created })

    await open()
    expect(field('Password').type).toBe('password')
    expect(field('Password').autocomplete).toBe('new-password')

    await clickAsync(dialog().querySelector('button[aria-label="Show password"]'))

    expect(field('Password').type).toBe('text')
    expect(dialog().querySelector('button[aria-label="Hide password"]')?.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('stops', () => {
  it('on a conflicting field, names that field and stays open; an edit clears it', async () => {
    const sent = connected({
      authUserCreate: (data) => ({ data: { account: data.account, result: { created: false, conflict: 'phone' } } }),
    })

    await open()
    typeInto(field('Phone number'), '+15555550100')
    await clickAsync(createButton())

    expect(textOf('.doc-edit-stopped')).toBe('Another user already has this phone number. Nothing was created.')
    expect(getAddUserDialogState().request).not.toBeNull()
    expect(reloads).toBe(0)
    expect(toolCalls()[0]).toMatchObject({ outcome: 'exists', conflict: 'phone' })

    typeInto(field('Phone number'), '+15555550101')
    expect(dialog().querySelector('.doc-edit-stopped')).toBeNull()
    expect(sentOf(sent, 'authUserCreate')).toHaveLength(1)
  })

  it('shows the text of a rejection by Google, in plain words for the common ones', async () => {
    connected({
      authUserCreate: (data) => ({
        data: {
          account: data.account,
          result: { created: false, rejected: 'raw id exists in other account in database' },
        },
      }),
    })

    await open()
    await clickAsync(createButton())

    expect(textOf('.doc-edit-stopped')).toContain(
      'Another user is already linked to this provider account. Nothing was created.',
    )
    expect(textOf('.doc-edit-stopped code')).toBe('raw id exists in other account in database')
    expect(toolCalls()[0]).toMatchObject({ outcome: 'rejected', rejected_kind: 'provider' })
  })

  it('says so when there is no permission and stays open; only the code goes into the event', async () => {
    connected({
      authUserCreate: googleError('PERMISSION_DENIED', 'IAM_PERMISSION_DENIED: caller lacks firebaseauth.users.create'),
    })

    await open()
    await clickAsync(createButton())

    expect(textOf('.doc-edit-stopped')).toContain('This Google account can’t create users in this project.')
    expect(toolCalls()[0]).toMatchObject({ outcome: 'failed', failure_reason: 'PERMISSION_DENIED' })
    expect(JSON.stringify(toolCalls())).not.toContain('firebaseauth')
  })

  it('when consent is needed again, the reconnect button requests it for that account', async () => {
    const sent = connected({ authUserCreate: googleError('google_api_consent_required') })

    await open()
    await clickAsync(createButton())

    expect(textOf('.doc-edit-stopped')).toContain('You need to allow access. Nothing was created.')

    await clickAsync(buttonWithText('Allow access'))

    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['identityToolkit'], account: ACCOUNT }])
  })

  it('when it is not known whether it arrived, locks the fields and presses Refresh; it cannot be clicked again', async () => {
    connected({ authUserCreate: googleError('NETWORK_ERROR') })

    await open()
    await clickAsync(createButton())

    expect(textOf('.doc-edit-stopped')).toContain('couldn’t tell whether the user was created')
    expect(reloads).toBe(1)
    expect(dialog().querySelector('.doc-edit-foot .primary')).toBeNull()
    expect((dialog().querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    expect(toolCalls()[0]).toMatchObject({ outcome: 'unconfirmed', failure_reason: 'NETWORK_ERROR' })
  })
})
