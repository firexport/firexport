/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { captureDownloads, flushAsync } from './helpers/firestoreApp'
import {
  buttonWithText,
  chooseFile,
  click,
  connectedAs,
  dispatchDrag,
  fakeShadowRootUi,
  pasteText,
  query,
  selectValue,
  stubImportBackground,
} from './helpers/importDialog'
import type { Answer, FakeShadow, Sent } from './helpers/importDialog'
import { setUrl } from './helpers/panelView'

// **This is a regression test.** The Authentication import inside the console
// (entrypoints/app.content/auth/import/AuthImport.tsx, 2026-10-12): a specification of new behavior. The dialog harness
// is that of Firestore (test/helpers/importDialog.tsx).
//
// What it pins (the icon to the right of Export was removed on 2026-10-26; the way in is 'Several at once' of the 'Add
// user' split button, covered by test/authAddUser.button.test.tsx): `ui_view` on every opening (`auth_import`, no
// props), file → column table (suggested fields, reasons for dropping, number of wrong values) → preview of the first
// user (exactly the shape that is sent), sending (exactly the shape of the `authUsersWrite` message; the payload goes
// through `structuredClone`), failures per user and the report, reconnecting (the `identityToolkit` scope; `firebase`
// until 2026-10-26) and continuing after a stop for consent, 'Allow access' for a connection without that scope,
// wording for each 403 reason, and pressing the console's Refresh on closing if anything was written.
// Added on 2026-10-13: if there is even one failure, the end state is not the green 'finished' (all failed: 'nothing
// was imported'; some: 'finished, but N failed').
// Added the same day after four points of feedback (shared sections, so the same path as Firestore; only the
// Authentication side is covered here): pasted text (`{ "users": [ … ] }` too) and a dropped file. The other two
// points, the warning about an account other than the console's and choosing another account after a stop for
// permission, no longer exist: only the console's account writes (2026-10-23), and the tests check that neither is
// offered. There is no preliminary read like Firestore's list read (no new background message was made).
// Added on 2026-10-20 (the same order as Firestore: in a normal state, uploading a file or pasting comes first): the
// order of the sections is data → columns → import, all three steps are visible from the start (before reading, columns
// and import are dimmed), the destination (project and account) is a confirmation list right above the start button,
// and the project ID is not typed again (until then, sending required it). When it is first opened with an account
// connected in the popup with only `firestore`, the account section appears as a card above the data.
//
// What it cannot see: the looks, the top layer, a real closed shadow root, the `isTrusted` of a real person, real
// responses from Google (the text of per-user failures imitates what was measured on the emulator), and whether the
// console accepts a Refresh click with `isTrusted: false`.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
  trusted: { value: true },
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

/**
 * The two languages sent with every console event: the tests do not set `<html lang>`, so they are an empty value and
 * English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

const ME = 'me@example.com'
const USERS_URL = 'https://console.firebase.google.com/project/demo/authentication/users'
const CSV =
  '﻿"uid","email","emailVerified","displayName","providers","creationTime","tokensValidAfterTime","customClaims"\n' +
  '"u1","u1@x.test","true","Kim","[""password""]","2026-08-24T04:16:09.000Z","2026-09-29T07:23:40.000Z","{""role"":""admin""}"\n' +
  '"u2","u2@x.test","false","Lee","[]","2026-01-01T00:00:00.000Z","",""'

const U1 = {
  localId: 'u1',
  email: 'u1@x.test',
  emailVerified: true,
  displayName: 'Kim',
  customAttributes: '{"role":"admin"}',
  createdAt: '1787544969000',
}
const U2 = {
  localId: 'u2',
  email: 'u2@x.test',
  emailVerified: false,
  displayName: 'Lee',
  createdAt: '1767225600000',
}

type Host = typeof import('../entrypoints/app.content/import/dialogHost')
type Store = typeof import('../entrypoints/app.content/import/dialogStore')

let shadows: FakeShadow[]
let host: Host
let store: Store

beforeEach(async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'log').mockImplementation(() => {})

  mocks.trusted.value = true
  mocks.createShadowRootUi.mockReset()
  shadows = fakeShadowRootUi(mocks.createShadowRootUi)

  vi.resetModules()
  host = await import('../entrypoints/app.content/import/dialogHost')
  store = await import('../entrypoints/app.content/import/dialogStore')
  host.setImportDialogContext({ isInvalid: false } as any)
  setUrl(USERS_URL)
  // The console is signed in as ME: that is the account used for writing (2026-10-23).
  setConsoleAccount(ME)
})

afterEach(async () => {
  await act(async () => {
    store.dropImportDialog()

    for (const shadow of shadows) {
      shadow.remove()
    }
  })

  document.body.innerHTML = ''
  document.head.innerHTML = ''
})

async function open(projectId = 'demo'): Promise<boolean> {
  let opened = false

  await act(async () => {
    opened = await host.openImportDialog({ kind: 'auth', projectId })
  })

  await flushAsync(3)

  return opened
}

/** The notice after creating both users and closing (2026-10-20). */
const DONE2 = 'Created 2 users.'

/**
 * Everything was written and it closed by itself: the dialog is down, the notice text is left in the store, and the
 * notice with that text is shown (2026-10-20).
 */
function expectClosedWith(text: string) {
  expect(store.getImportDialogState().request).toBeNull()
  expect(query<HTMLDialogElement>('dialog.import-dialog').open).toBe(false)
  expect(store.getImportDialogState().done).toMatchObject({ kind: 'auth', text })
  expect(query('.import-done-toast').classList.contains('open')).toBe(true)
  expect(query('.import-done-toast .label').textContent).toBe(text)
}

/** The start button of the run section, not the connect button of the card above. */
function startButton() {
  return query<HTMLButtonElement>('section[aria-labelledby="import-run"] > .import-actions .primary')
}

/** The meta of the account the console is signed in to (what `readAccountUserId` of firestore/identity.ts reads). */
function setConsoleAccount(email: string) {
  document.head.querySelector('meta[name="fbc-profile-acct"]')?.remove()

  const meta = document.createElement('meta')

  meta.name = 'fbc-profile-acct'
  meta.content = email
  document.head.append(meta)
}

/** The confirmation rows: the text of name and value (2026-10-23). */
function confirmRows(): string[][] {
  return [...document.querySelectorAll('.import-confirm-row')].map((row) => [
    row.querySelector('dt')?.textContent ?? '',
    row.querySelector('dd')?.textContent ?? '',
  ])
}

/** The text of the account card above the data. null when there is none. */
function accountCard(): string | null {
  return document.querySelector('.import-account-gate .import-account-text')?.textContent ?? null
}

function checksOf(sent: Sent[]) {
  return sent.filter((message) => message.type === 'googleCheck').map((message) => message.data)
}

/** The note lines of the run section (`aria-labelledby="import-run"`). */
function runNotes(): string[] {
  return [...document.querySelectorAll('section[aria-labelledby="import-run"] .note')].map(
    (note) => note.textContent ?? '',
  )
}

/** The order of the dialog's sections: the `aria-labelledby` of each. */
function sectionOrder(): (string | null)[] {
  return [...document.querySelectorAll('.import-content > section')].map((section) =>
    section.getAttribute('aria-labelledby'),
  )
}

function writesOf(sent: Sent[]) {
  return sent.filter((message) => message.type === 'authUsersWrite')
}

function connectsOf(sent: Sent[]) {
  return sent.filter((message) => message.type === 'googleConnect').map((message) => message.data)
}

/** The rows of the column table: the file's column, the chosen field, the text of the problem cell. */
function columnRows() {
  return [...document.querySelectorAll('.import-table tbody tr')].map((row) => [
    row.querySelector('th')?.textContent,
    row.querySelector<HTMLSelectElement>('select')?.value,
    row.querySelector('.import-issue')?.textContent,
  ])
}

const OK: Answer = () => ({ data: { account: ME, result: {} } })

/** Up to opening it and choosing a file. */
async function ready(answers: Record<string, Answer>, csv = CSV) {
  const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']), ...answers })

  await open()
  await chooseFile('firexport_1.csv', csv)

  return sent
}

/** The console's action row: counts presses of the Refresh button made on closing. */
function consoleReloadClicks(): () => number {
  const bar = document.createElement('user-search-bar')
  const reload = document.createElement('button')
  let clicks = 0

  reload.setAttribute('data-test-id', 'reload-user-button')
  reload.addEventListener('click', () => {
    clicks += 1
  })
  bar.append(reload)
  document.body.prepend(bar)

  return () => clicks
}

describe('Authentication import dialog', () => {
  it('one ui_view per opening: auth_import, no props. Shows the title and the frozen project', async () => {
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })

    await open()

    expect(query('.import-title').textContent).toBe('Import users into Authentication')
    // The data comes first (2026-10-20). The destination and account are confirmation rows of the run section without
    // anything to choose (2026-10-23), and they are visible before reading too.
    expect(sectionOrder()).toEqual(['import-file', 'import-columns-pending', 'import-run-pending'])
    expect(confirmRows()).toEqual([
      ['Destination', 'demo'],
      ['Google account', ME],
    ])
    expect(document.querySelector('.import-account select')).toBeNull()
    expect(checksOf(sent)).toEqual([{ account: ME, scopes: ['identityToolkit'] }])
    expect(accountCard()).toBeNull()
    expect(
      sent
        .filter((message) => message.type === 'track' && message.data?.event === 'ui_view')
        .map((message) => message.data.props),
    ).toEqual([{ ui: 'auth_import', ...LANG }])
  })

  it('if it is not available in this build, says only that and has no sections', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit'], false) })
    await open()

    expect(query('.import-unavailable').textContent).toBe('Import isn’t available in this build.')
    expect(document.querySelector('input[type="file"]')).toBeNull()
  })

  it('file → column table (suggested fields, reasons for dropping) → the preview of the first user is exactly the shape that is sent. The password notice is always there', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()
    await chooseFile('firexport_1.csv', CSV)

    expect(query('.import-file-summary').textContent).toContain('CSV · 2 users · 8 columns')
    expect(columnRows()).toEqual([
      ['uid', 'uid', ''],
      ['email', 'email', ''],
      ['emailVerified', 'emailVerified', ''],
      ['displayName', 'displayName', ''],
      ['providers', 'skip', 'Set by Firebase'],
      ['creationTime', 'creationTime', ''],
      ['tokensValidAfterTime', 'skip', 'Set by Firebase'],
      ['customClaims', 'customClaims', ''],
    ])
    expect(query('.import-preview .import-subtitle').textContent).toBe('User from row 1, as it will be sent')
    expect(JSON.parse(query('.import-json').textContent ?? '')).toEqual(U1)
    expect(document.body.textContent).toContain('Passwords aren’t imported.')
    // Without a user who has a phone number, that notice is not there.
    expect(document.body.textContent).not.toContain('A number another user in this project')
    expect(startButton().textContent).toBe('Import 2 users')
  })

  // regression (measured 2026-10-13): prod does not block a phone number that is already in the project; one more
  // account with the same number is created. It cannot be blocked, so the dialog says so.
  it('if a user has a phone number, says that numbers already in use are not blocked (counts only users to be sent)', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()
    await chooseFile('x.csv', 'uid,phoneNumber\nu1,+15550001111\nu2,+15550002222\nu3,+15550002222')

    expect(document.body.textContent).toContain(
      '2 users have a phone number. A number another user in this project already has isn’t blocked',
    )
  })

  it('the plan follows when a field is changed: the number of wrong values and the rows that will not be sent', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()
    await chooseFile('x.csv', 'uid,email,name\nu1,bad,Kim\nu2,b@x.test,Lee')

    expect(columnRows()[1]).toEqual(['email', 'email', '1 value isn’t valid'])
    expect(query('.import-problems li').textContent).toBe('Row 1 (u1): email isn’t valid')
    expect(startButton().textContent).toBe('Import 1 user')

    const name = document.querySelectorAll<HTMLSelectElement>('.import-table tbody select')[2]

    if (!name) {
      throw new Error('no select for name')
    }

    // Choosing a field held by another column turns that column into not imported.
    await selectValue(name, 'email')

    expect(columnRows().map((row) => row[1])).toEqual(['uid', 'skip', 'email'])
    expect(columnRows()[2]?.[2]).toBe('2 values aren’t valid')
    expect(startButton().textContent).toBe('Import 0 users')
  })

  it('asks to choose a UID column when there is none', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()
    await chooseFile('x.csv', 'id,email\nu1,a@x.test')

    expect(query('.error-row').textContent).toBe('Choose the column that holds the user UID.')
    expect(startButton().textContent).toBe('Import 0 users')
  })

  it('can be sent right after reading (the project ID is not typed again): one authUsersWrite with the account and project at the moment of the click, and the payload can be structured-cloned', async () => {
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']), authUsersWrite: OK })
    await open()
    await chooseFile('x.csv', CSV)

    // The field for typing it again was removed on 2026-10-20, by design. What remains is the confirmation row right
    // above the start button.
    expect(document.querySelector('#import-confirm')).toBeNull()
    expect(query('section[aria-labelledby="import-run"] .import-confirm')).toBeTruthy()
    expect(confirmRows()[0]).toEqual(['Destination', 'demo'])
    expect(document.body.textContent).toContain(
      'Only new users are created. If a UID already exists, that user is skipped and listed as failed.',
    )
    expect(startButton().disabled).toBe(false)

    await click(startButton())

    const writes = writesOf(sent)

    expect(writes).toHaveLength(1)
    expect(writes[0]?.data).toEqual({
      account: ME,
      target: { projectId: 'demo' },
      request: { op: 'batchCreate', users: [U1, U2] },
    })
    // INFO: The real `runtime.sendMessage` is a structured clone. fake-browser does not clone, so it is checked
    // directly here.
    expect(() => structuredClone(writes[0]?.data)).not.toThrow()
    // 2026-10-20: when everything is written without failures, the dialog closes and a notice appears on top of the
    // console.
    expectClosedWith(DONE2)
  })

  it('closes by itself when everything is written and presses Refresh in the console once; does not press it when closed with nothing written', async () => {
    const clicks = consoleReloadClicks()

    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']), authUsersWrite: OK })
    await open()
    await click(query('.import-close'))

    expect(clicks()).toBe(0)

    await open()
    await chooseFile('x.csv', CSV)
    await click(startButton())

    // Close is not pressed: everything was written, so the dialog closed (2026-10-20) and pressed Refresh then.
    expectClosedWith(DONE2)
    expect(clicks()).toBe(1)
  })

  it('shows failures per user with row, UID and reason, and writes the kind and the text from Google into the report', async () => {
    const downloads = captureDownloads()

    await ready({
      authUsersWrite: () => ({
        data: {
          account: ME,
          result: { error: [{ index: 1, message: 'localId belongs to an existing account - can not overwrite.' }] },
        },
      }),
    })
    await click(startButton())

    expect(query('.import-progress-text').textContent).toContain('1 written')
    expect(query('.import-progress-text').textContent).toContain('1 failed')
    expect(query('.import-problems .import-subtitle').textContent).toBe('1 user failed')
    expect(query('.import-problems li').textContent).toBe('Row 2 (u2): a user with this UID already exists')
    // With failures it is not the green 'finished' (the shared RunSection; found in the Firestore dialog when measured
    // on 2026-10-13).
    expect(query('.import-status').textContent).toBe('Import finished, but 1 failed.')
    expect(query('.import-status').className).toBe('import-status partial')

    await click(buttonWithText('Download report (CSV)'))

    expect(downloads).toHaveLength(1)
    expect(await downloads[0]?.blob.text()).toBe(
      '﻿"row","uid","result","code","field","message"\n' +
        '"2","u2","failed","uid_exists","","localId belongs to an existing account - can not overwrite."\n',
    )
  })

  it('not green when all fail: says that nothing was imported, and closing does not press Refresh in the console', async () => {
    const clicks = consoleReloadClicks()

    await ready({
      authUsersWrite: () => ({
        data: {
          account: ME,
          result: {
            error: [
              { index: 0, message: 'localId belongs to an existing account - can not overwrite.' },
              { index: 1, message: 'localId belongs to an existing account - can not overwrite.' },
            ],
          },
        },
      }),
    })
    await click(startButton())

    expect(query('.import-progress-text').textContent).toContain('0 written')
    expect(query('.import-status').textContent).toBe('Nothing was imported — 2 failed.')
    expect(query('.import-status').className).toBe('import-status failed')
    expect(document.body.textContent).not.toContain('The users list reloads when you close this window.')

    await click(query('.import-close'))

    expect(clicks()).toBe(0)
  })

  it('stops when consent is needed, and shows reconnect (the identityToolkit scope, that account) and continue', async () => {
    let calls = 0
    const sent = await ready({
      googleConnect: () => ({ data: { account: ME, scopes: ['identityToolkit'], expiresAt: 2 } }),
      authUsersWrite: () => {
        calls += 1

        return calls === 1 ? { error: { name: 'GoogleApiError', message: 'google_api_consent_required' } } : OK({})
      },
    })

    await click(startButton())

    expect(query('.import-status').textContent).toBe('Import paused. 2 users were not created.')
    expect(query('.error-row').textContent).toContain('You need to allow access.')

    mocks.trusted.value = false
    await click(buttonWithText('Allow access'))
    expect(connectsOf(sent)).toEqual([])

    mocks.trusted.value = true
    await click(buttonWithText('Allow access'))
    expect(connectsOf(sent)).toEqual([{ scopes: ['identityToolkit'], account: ME }])

    await click(buttonWithText('Resume (2 left)'))

    expect(writesOf(sent)).toHaveLength(2)
    expect(writesOf(sent)[1]?.data.request.users).toEqual([U1, U2])
    expectClosedWith(DONE2)
  })

  it.each([
    ['ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'This account doesn’t have the Authentication permission.', true],
    [
      'SERVICE_DISABLED',
      'Google says the Identity Toolkit API is turned off for the project this request was billed to.',
      false,
    ],
    ['USER_PROJECT_DENIED', 'serviceusage.services.use', false],
    ['IAM_PERMISSION_DENIED', 'This account can’t create users in this project.', false],
  ])('403 %s: wording for each reason', async (reason, text, canReconnect) => {
    await ready({
      authUsersWrite: () => ({ error: { name: 'GoogleApiError', message: `PERMISSION_DENIED: ${reason}: denied` } }),
    })
    await click(startButton())

    expect(query('.import-section .error-row').textContent).toContain(text)
    expect([...document.querySelectorAll('button')].some((button) => button.textContent === 'Allow access')).toBe(
      canReconnect,
    )
  })

  it('if signed in without the identityToolkit scope (an account that only granted Firestore), a card above the data right after opening; Allow access requests the identityToolkit scope for the console account', async () => {
    let scopes = ['firestore']
    const sent = stubImportBackground({
      googleConnections: () => ({
        data: { available: true, connections: [{ account: ME, scopes, expiresAt: 1, signedIn: true }] },
      }),
      googleConnect: () => {
        scopes = ['firestore', 'identityToolkit']
        return { data: { account: ME, scopes, expiresAt: 2 } }
      },
    })
    await open()

    // This dialog must have a Google account, so the card appears before a file is chosen (2026-10-23).
    expect(sectionOrder()).toEqual(['import-account', 'import-file', 'import-columns-pending', 'import-run-pending'])
    // INFO: Night of 2026-11-06: the card has no text, only [Allow access and import] and, to its right, 'Allow with
    // that account'.
    expect(accountCard()).toBeNull()
    expect(query('.import-account-gate .import-actions').textContent).toBe(`Allow access and importAllow with ${ME}`)

    await chooseFile('x.csv', CSV)

    expect([...document.querySelectorAll('.import-step')].map((step) => step.textContent)).toEqual(['1', '2', '3'])
    expect(startButton().disabled).toBe(true)
    expect(runNotes()).toContain('Allow access above first.')

    mocks.trusted.value = false
    await click(buttonWithText('Allow access and import'))
    expect(connectsOf(sent)).toEqual([])

    mocks.trusted.value = true
    await click(buttonWithText('Allow access and import'))
    await flushAsync(3)

    expect(connectsOf(sent)).toEqual([{ scopes: ['identityToolkit'], account: ME }])
    expect(checksOf(sent)).toEqual([{ account: ME, scopes: ['identityToolkit'] }])
    expect(accountCard()).toBeNull()
    expect(startButton().disabled).toBe(false)
    expect(sectionOrder()).toEqual(['import-file', 'import-columns', 'import-run'])
  })

  it('without a connection, a card right after opening; it connects the console account', async () => {
    const sent = stubImportBackground({ googleConnections: () => ({ data: { available: true, connections: [] } }) })
    await open()

    expect(accountCard()).toBeNull()
    expect(query('.import-account-gate .note').textContent).toBe(`Allow with ${ME}`)

    await click(buttonWithText('Allow access and import'))

    expect(connectsOf(sent)).toEqual([{ scopes: ['identityToolkit'], account: ME }])
  })

  it('if there is a connection but no token can be obtained silently, a card to reconnect right after opening', async () => {
    const sent = stubImportBackground({
      googleConnections: connectedAs(ME, ['identityToolkit']),
      googleCheck: () => ({ error: { name: 'GoogleApiError', message: 'google_api_consent_required' } }),
    })
    await open()

    expect(checksOf(sent)).toEqual([{ account: ME, scopes: ['identityToolkit'] }])
    expect(accountCard()).toBeNull()
    expect(buttonWithText('Allow access and import', query('.import-account-gate'))).toBeTruthy()
  })

  it('reads { users: [...] } JSON (firebase-tools) too: drops the password hash columns and says so', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()
    await chooseFile(
      'users.json',
      JSON.stringify({ users: [{ localId: 'a', email: 'a@x.test', passwordHash: 'aA==', salt: 'cw==' }] }),
    )

    expect(query('.import-file-summary').textContent).toContain('JSON array · 1 user · 4 columns')
    expect(columnRows().slice(2)).toEqual([
      ['passwordHash', 'skip', 'Password hashes aren’t imported'],
      ['salt', 'skip', 'Password hashes aren’t imported'],
    ])
    expect(document.body.textContent).toContain('This file has password hashes. They aren’t imported.')
  })

  it('JSON without users or of the wrong shape gets wording about users', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()
    await chooseFile('x.json', '[]')

    expect(query('.error-row').textContent).toBe('This file has no users.')

    await chooseFile('x.json', '{"users":[],"x":1}')

    expect(query('.error-row').textContent).toBe(
      'Expected a list of users, an object of users keyed by UID, or an object with a users list.',
    )
  })
})

describe('Authentication import dialog: changes of 2026-10-13', () => {
  it('reads a pasted { users: [...] } too; the summary says pasted text', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()
    await pasteText(JSON.stringify({ users: [{ localId: 'a', email: 'a@x.test' }] }))

    expect(query('.import-file-name').textContent).toBe('Pasted text')
    expect(query('.import-file-summary').textContent).toBe('Pasted textJSON array · 1 user · 2 columns')
  })

  it('reads a file dropped on the drop area too (only one dropped by a person)', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()

    mocks.trusted.value = false
    await dispatchDrag(query('.import-drop'), 'drop', [new File([CSV], 'users.csv')])
    expect(document.querySelector('.import-file-name')).toBeNull()

    mocks.trusted.value = true
    await dispatchDrag(query('.import-drop'), 'drop', [new File([CSV], 'users.csv')])
    expect(query('.import-file-name').textContent).toBe('users.csv')
  })

  it('does not use a connection of an account other than the console account: a card to connect the console account, with no warning and nothing to choose (2026-10-23)', async () => {
    setConsoleAccount('boss@example.com')
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['identityToolkit']) })
    await open()

    expect(checksOf(sent)).toEqual([])
    expect(accountCard()).toBeNull()
    expect(query('.import-account-gate .note').textContent).toBe('Allow with boss@example.com')
    expect(document.querySelector('.import-warning')).toBeNull()
    expect(document.querySelector('.import-account select')).toBeNull()

    await click(buttonWithText('Allow access and import'))

    expect(connectsOf(sent)).toEqual([{ scopes: ['identityToolkit'], account: 'boss@example.com' }])
  })

  it('after a stop on 403, gives only the reason: there is no way to choose another account (only the console account is used)', async () => {
    await ready({
      authUsersWrite: () => ({
        error: { name: 'GoogleApiError', message: 'PERMISSION_DENIED: IAM_PERMISSION_DENIED: denied' },
      }),
    })
    await click(startButton())

    expect(query('.import-section .error-row').textContent).toContain(
      'This account can’t create users in this project.',
    )
    expect(document.querySelector('.import-account select')).toBeNull()
    expect([...document.querySelectorAll('button')].some((button) => button.textContent?.includes('another'))).toBe(
      false,
    )
  })
})

describe('Authentication import: active project confirmation (2026-11-20)', () => {
  // Asks once for confirmation before a project is activated automatically. On basic, with no active project yet, the
  // account card is the confirmation row (the `import` shape of ui/ProjectGate.tsx). Before it is clicked the import
  // cannot start, and when [Activate this project (demo)] sends one `googleFreeProjectClaim`, the card goes away right
  // there.
  function claimBackground(state: { freeProject: string | null }): Record<string, Answer> {
    const access = (projectId: string) => ({
      data: {
        access: state.freeProject === null ? 'unclaimed' : state.freeProject === projectId ? 'free' : 'locked',
        freeProject: state.freeProject,
      },
    })

    return {
      googleProjectAccess: (data) => access(data.projectId),
      googleFreeProjectClaim: (data) => {
        state.freeProject ??= data.projectId

        return access(data.projectId)
      },
    }
  }

  it('without an active project the card is the confirmation row and start is disabled; a click sets it and the card goes away right there', async () => {
    const state = { freeProject: null as string | null }
    const sent = await ready(claimBackground(state))

    expect(accountCard()).toBe('The free plan can activate only one project.')
    expect([...document.querySelectorAll('.import-account-gate button')].map((button) => button.textContent)).toEqual([
      'Activate this project (demo)',
      'Activate all projects',
    ])
    expect(startButton().disabled).toBe(true)

    await click(buttonWithText('Activate this project (demo)'))

    expect(sent.filter((message) => message.type === 'googleFreeProjectClaim').map((message) => message.data)).toEqual([
      { projectId: 'demo' },
    ])
    expect(state.freeProject).toBe('demo')
    expect(accountCard()).toBeNull()
    expect(startButton().disabled).toBe(false)
    expect(writesOf(sent)).toEqual([])
  })
})
