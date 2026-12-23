/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { flushAsync } from './helpers/firestoreApp'
import {
  buttonWithText,
  chooseFile,
  click,
  connectedAs,
  dispatchDrag,
  fakeShadowRootUi,
  pasteText,
  pressKey,
  query,
  selectValue,
  stubImportBackground,
  typeInto,
} from './helpers/importDialog'
import type { FakeShadow, Sent } from './helpers/importDialog'

// **This is a regression test.** The Firestore import dialog inside the console (entrypoints/app.content/import/ +
// firestore/import/, 2026-10-12), as the specification of new behavior. The eight scenarios of the first attempt, the
// old extension page, were moved to a dialog harness: a build that cannot use it has no sections; it reads a file,
// suggests types and does not import Document ID; it sends only after the start button is pressed, with the exact shape
// of the message sent (until 2026-10-20 **the project ID was typed again** first); the failure of each write and the
// report; stopping because consent is needed, then reconnecting and resuming; the number of values that do not fit
// after a type is changed; a file that could not be read; an account that could not be read. The assertions that typed
// the three destination fields were removed: the project and the database are now frozen at the values from the moment
// the icon was pressed and are only shown, and the collection path is filled in with the path of that panel and can be
// edited.
//
// What this pins anew: the dialog host is one **closed** shadow at the end of `<body>`; one `ui_view`
// (`firestore_import`, no props) per opening; neither a file nor a start is accepted **when it does not come from a
// person** (`isUserGesture` is false); while writing it does not close (Esc, the close button) and asks when the user
// tries to leave the tab; the payload can go through `structuredClone` (the real `sendMessage` is a structured clone,
// so a leftover `JSON.rawJSON` would be a DataCloneError only in the real browser); for an account without the scope,
// "Allow access" asks for the `firestore` scope with that account; when the host is removed, the dialog goes away.
// Added by the review (the same day): a file is accepted only by choosing it, and drag and drop on the dialog is off
// (while `drop` is dispatched the page can read the file; brought back on 2026-10-13 by design, see below); the
// collection path of the panel is used exactly, including leading and trailing spaces; the double press on start
// happens within one act, while the button is still attached. Added by measuring (2026-10-13): if anything failed, the
// final state is not the green "finished" (all failed: "Nothing was imported"; some failed: "Import finished, but N
// failed"), and the closing note says to reload the page instead of "you will see it when you open it again".
//
// Added by four pieces of feedback (2026-10-13): pasted text is read with "Read" (the format comes from the content,
// and the summary says "Pasted text"); the collection is chosen (the open collection, including the ancestors of a deep
// path; the top-level collections, with one `listCollectionIds` by the chosen account, 300 at a time up to 1,000; "New
// collection…", which gives a path field); a file dropped on the drop area is read (only one dropped by a person;
// outside the area dropping is still off); a warning for an account that differs from the console's or that cannot read
// this project; after a stop the account section opens and "Resume" uses the newly chosen account.
//
// Added on 2026-10-20: the order of the sections is data → fields → destination (collection, project, database,
// account; no number) → import. The account section is above the data only while there has never been a usable account.
// Once there is one, it moves down into the destination section and does not come back up. "Connect another account" is
// shown only when another account is needed.
//
// Changed on 2026-10-23: choosing the collection, the list of top-level collections (`listCollectionIds`), the
// collapsed destination section, choosing the account, "Connect another account" and the warning about an account that
// differs from the console's were removed. The destination and the account are only shown as confirmation lines in the
// run section, and the only account that writes is **the one signed in to the console** (meta). If only another account
// is connected, it is not used for writing. On opening, it checks whether that account gets a token silently
// (`googleCheck`), and if not, a card (reconnect) appears above the data section. Connecting is not mandatory: without
// it, the console's "Add document" is pressed instead (`runConsoleImport`, itself covered by
// test/import.console.test.ts). With more than 100 documents, replacing, merging, or a value the console cannot enter,
// the run section shows the reason and a connect button.
//
// What cannot be seen here: the appearance (happy-dom does not compute styles), the top layer, the really closed
// shadow, the `isTrusted` of a real person, the responses of the real Google, whether the browser follows
// `dropEffect: 'none'` and does not fire `drop` on the dialog, and whether the page sees a real drop or paste. Only the
// real console proves those.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
  trusted: { value: true },
  consoleRun: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

// The run that presses the console's "Add document" is a fake. Only what is passed and where is checked (the pressing
// is in test/import.console.test.ts).
vi.mock('../entrypoints/app.content/firestore/import/consoleRun', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/import/consoleRun')>()),
  runConsoleImport: mocks.consoleRun,
}))

/**
 * The two languages carried by every console event (app.content/i18n.ts). The test does not set `<html lang>`, so they
 * are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

const ME = 'me@example.com'
const OTHER = 'other@example.com'
const DESTINATION = { projectId: 'demo', databaseId: '(default)', collectionPath: 'users' }
const CSV =
  '\ufeff"Document ID","name","age","joined"\n' +
  '"u1","Kim","30","2026-08-24T04:16:09Z"\n' +
  '"u2","Lee","41","2026-01-01T00:00:00Z"'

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
  mocks.consoleRun.mockReset()
  mocks.consoleRun.mockImplementation(async (writes: unknown[]) => ({
    state: 'done',
    written: writes.length,
    failures: [],
    remaining: [],
    error: null,
  }))
  shadows = fakeShadowRootUi(mocks.createShadowRootUi)
  // The console is signed in as ME, and that is the account that writes (2026-10-23). Tests that look at other cases
  // change the meta.
  setConsoleAccount(ME)

  // INFO: The dialog's host and store are module state, so every test gets fresh modules.
  vi.resetModules()
  host = await import('../entrypoints/app.content/import/dialogHost')
  store = await import('../entrypoints/app.content/import/dialogStore')
  host.setImportDialogContext({ isInvalid: false } as any)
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

async function open(destination = DESTINATION): Promise<boolean> {
  let opened = false

  await act(async () => {
    opened = await host.openImportDialog({ kind: 'firestore', destination })
  })

  await flushAsync(3)

  return opened
}

function dialog(): HTMLDialogElement {
  return query<HTMLDialogElement>('dialog.import-dialog')
}

/** The rows of the field table: the name and the chosen type. */
function fieldRows() {
  return [...document.querySelectorAll('.import-table tbody tr')].map((row) => [
    row.querySelector('th')?.textContent,
    row.querySelector<HTMLSelectElement>('select')?.value,
  ])
}

/**
 * The start button of the run section, not the connect button in the reason it is blocked (inside `.import-blocked`).
 */
function startButton() {
  return query<HTMLButtonElement>('section[aria-labelledby="import-run"] > .import-actions .primary')
}

/** The note lines of the run section (`aria-labelledby="import-run"`). */
function runNotes(): string[] {
  return [...document.querySelectorAll('section[aria-labelledby="import-run"] .note')].map(
    (note) => note.textContent ?? '',
  )
}

function writesOf(sent: { type: string; data?: any }[]) {
  return sent.filter((message) => message.type === 'firestoreWrite')
}

function readsOf(sent: Sent[]) {
  return sent.filter((message) => message.type === 'firestoreRead')
}

function checksOf(sent: Sent[]) {
  return sent.filter((message) => message.type === 'googleCheck').map((message) => message.data)
}

function connectsOf(sent: Sent[]) {
  return sent.filter((message) => message.type === 'googleConnect').map((message) => message.data)
}

/**
 * The confirmation lines: the text of the name and the value (2026-10-23, `ConfirmList` in import/AccountNotice.tsx).
 */
function confirmRows(): string[][] {
  return [...document.querySelectorAll('.import-confirm-row')].map((row) => [
    row.querySelector('dt')?.textContent ?? '',
    row.querySelector('dd')?.textContent ?? '',
  ])
}

/** The texts of why the run section is blocked (`blocked`). */
function blockedNotes(): string[] {
  return [...document.querySelectorAll('.import-blocked .note')].map((note) => note.textContent ?? '')
}

/** The text of the account card above the data. null when there is none. */
function accountCard(): string | null {
  return document.querySelector('.import-account-gate .import-account-text')?.textContent ?? null
}

/** A CSV of `rows` documents (written with new IDs, not with IDs that already exist). */
function csvOf(rows: number): string {
  return ['name', ...Array.from({ length: rows }, (_, index) => `n${index}`)].join('\n')
}

const CHECK_FAILED = { error: { name: 'GoogleApiError', message: 'google_api_consent_required: interaction_required' } }

/**
 * The order of the dialog's sections: the `aria-labelledby` of each (import-account, import-file, import-fields,
 * import-target, import-run).
 */
function sectionOrder(): (string | null)[] {
  return [...document.querySelectorAll('.import-content > section')].map((section) =>
    section.getAttribute('aria-labelledby'),
  )
}

/** The numbers in the section headers. */
function stepNumbers(): string[] {
  return [...document.querySelectorAll('.import-step')].map((step) => step.textContent ?? '')
}

/**
 * Everything was written and it closed by itself: the dialog is down, the notice text is left in the store, and the
 * notice with that text is shown (2026-10-20).
 */
function expectClosedWith(text: string) {
  expect(store.getImportDialogState().request).toBeNull()
  expect(dialog().open).toBe(false)
  expect(store.getImportDialogState().done).toMatchObject({ kind: 'firestore', text })
  expect(query('.import-done-toast').classList.contains('open')).toBe(true)
  expect(query('.import-done-toast .label').textContent).toBe(text)
}

/** The texts of the buttons in the dialog. */
function buttonTexts(root: ParentNode = document): string[] {
  return [...root.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? '')
}

/** The meta of the account the console is signed in to (what `readAccountUserId` of firestore/identity.ts reads). */
function setConsoleAccount(email: string) {
  document.head.querySelector('meta[name="fbc-profile-acct"]')?.remove()

  const meta = document.createElement('meta')

  meta.name = 'fbc-profile-acct'
  meta.content = email
  document.head.append(meta)
}

const DENIED = { error: { name: 'GoogleApiError', message: 'PERMISSION_DENIED: Missing or insufficient permissions.' } }

function viewsOf(sent: { type: string; data?: any }[]) {
  return sent
    .filter((message) => message.type === 'track' && message.data?.event === 'ui_view')
    .map((message) => message.data.props)
}

/** The notification after two documents were written and the dialog closed (2026-10-20). */
const DONE2 = 'Imported 2 documents. Reload the page if they don’t show up in the console.'

const OK_WRITE = () => ({ data: { account: ME, result: { writeResults: [{}, {}], status: [{}, {}] } } })

describe('Firestore import dialog: the scenarios of the old page', () => {
  it('all sections are there even when this build cannot use a Google account: it goes through the console\'s "Add document" (2026-10-23)', async () => {
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['firestore'], false) })
    await open()

    expect(document.querySelector('.import-unavailable')).toBeNull()
    expect(document.querySelector('input[type="file"]')).not.toBeNull()
    expect(checksOf(sent)).toEqual([])

    await chooseFile('x.csv', CSV)

    expect(confirmRows()[1]).toEqual(['Google account', ME])
    expect(startButton().disabled).toBe(false)
  })

  it('shows the destination and the account as confirmation lines, with nothing to choose: on opening it checks the console account in advance and reads no list. After reading a file it suggests types and uses Document ID as the ID', async () => {
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    expect(query('.import-title').textContent).toBe('Import into Firestore')
    // Even before reading (inside the dimmed run section), it shows what is written, where and as whom (2026-10-23).
    expect(confirmRows()).toEqual([
      ['Destination', 'demo › (default) › users'],
      ['Google account', ME],
    ])
    // There is no field to edit: no collection choice, no path field, no account choice.
    expect(document.querySelector('#import-collection-choice')).toBeNull()
    expect(document.querySelector('#import-collection')).toBeNull()
    expect(document.querySelector('.import-account select')).toBeNull()
    // On opening, it asks whether the console account gets a token silently. It does not read the list of top-level
    // collections (a billed read).
    expect(checksOf(sent)).toEqual([{ account: ME, scopes: ['firestore'] }])
    expect(readsOf(sent)).toEqual([])
    expect(accountCard()).toBeNull()

    await chooseFile('firexport_1.csv', CSV)

    expect(query('.import-file-summary').textContent).toContain('CSV · 2 documents · 4 fields')
    expect(query<HTMLSelectElement>('#import-id-source').value).toBe('column:Document ID')
    expect(fieldRows()).toEqual([
      ['Document ID', 'skip'],
      ['name', 'string'],
      ['age', 'integer'],
      ['joined', 'timestamp'],
    ])
    expect(query('.import-table tbody tr .import-issue').textContent).toBe('Used as document ID')
    expect(query('.import-preview .import-subtitle').textContent).toBe('Document from row 1')
    expect([...document.querySelectorAll('.import-preview dt')].map((dt) => dt.textContent)).toEqual([
      'Document ID',
      'name',
      'age',
      'joined',
    ])
  })

  it('can send right after reading (the project ID is not typed again): one batchWrite with the account and the destination from the moment of the press, and the payload can be structured-cloned', async () => {
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']), firestoreWrite: OK_WRITE })
    await open()
    await chooseFile('x.csv', CSV)

    // The field for typing it again was removed on 2026-10-20, by design. What remains is the confirmation lines right
    // above the start button (what, where and as whom).
    expect(document.querySelector('#import-confirm')).toBeNull()
    expect(query('section[aria-labelledby="import-run"] .import-confirm')).toBeTruthy()
    expect(confirmRows()).toEqual([
      ['Destination', 'demo › (default) › users'],
      ['Google account', ME],
    ])
    expect(startButton().textContent).toBe('Import 2 documents')
    expect(startButton().disabled).toBe(false)

    await click(startButton())

    const writes = writesOf(sent)

    expect(writes).toHaveLength(1)
    expect(writes[0]?.data).toEqual({
      account: ME,
      target: { projectId: 'demo', databaseId: '(default)' },
      request: {
        op: 'batchWrite',
        writes: [
          {
            update: {
              name: 'projects/demo/databases/(default)/documents/users/u1',
              fields: {
                name: { stringValue: 'Kim' },
                age: { integerValue: '30' },
                joined: { timestampValue: '2026-08-24T04:16:09Z' },
              },
            },
            currentDocument: { exists: false },
          },
          {
            update: {
              name: 'projects/demo/databases/(default)/documents/users/u2',
              fields: {
                name: { stringValue: 'Lee' },
                age: { integerValue: '41' },
                joined: { timestampValue: '2026-01-01T00:00:00Z' },
              },
            },
            currentDocument: { exists: false },
          },
        ],
      },
    })
    // INFO: The real `runtime.sendMessage` is a structured clone. fake-browser does not clone, so it is checked
    // directly here.
    expect(() => structuredClone(writes[0]?.data)).not.toThrow()
    expect(mocks.consoleRun).not.toHaveBeenCalled()
    // 2026-10-20: when everything is written without a failure, the dialog closes and a notification appears over the
    // console. It tells the user to reload (measured 2026-10-13: a new collection was missing from the root list even
    // after closing the dialog, so "you will see it when you open it again" is not true).
    expectClosedWith(DONE2)

    // Opening it again removes the notification.
    await open()
    expect(query('.import-done-toast').classList.contains('open')).toBe(false)
  })

  it('shows the failure of each write as row, ID and reason', async () => {
    stubImportBackground({
      googleConnections: connectedAs(ME, ['firestore']),
      firestoreWrite: () => ({
        data: { account: ME, result: { status: [{}, { code: 6, message: 'Document already exists: projects/…' }] } },
      }),
    })
    await open()
    await chooseFile('x.csv', CSV)
    await click(startButton())

    expect(query('.import-progress-text').textContent).toContain('1 written')
    expect(query('.import-progress-text').textContent).toContain('1 failed')
    expect(query('.import-problems li').textContent).toBe('Row 2 (u2): a document with this ID already exists')
    expect(buttonWithText('Download report (CSV)')).toBeTruthy()
    // Found by measuring on 2026-10-13: with failures, the final state is not the green "Import finished." If only some
    // failed, it is "Import finished, but N failed", without a color.
    expect(query('.import-status').textContent).toBe('Import finished, but 1 failed.')
    expect(query('.import-status').className).toBe('import-status partial')
    // With failures the dialog does not close (2026-10-20), because the list of failures and the report are here. There
    // is no notification either.
    expect(dialog().open).toBe(true)
    expect(store.getImportDialogState().done).toBeNull()
    // Something was written, so the note about reloading is shown.
    expect(runNotes()).toContain(
      'If the new documents or a new collection don’t show up in the console, reload the page.',
    )
    // INFO: After sending, the sections above are locked, so that the screen and the plan that was sent cannot differ.
    expect(query<HTMLSelectElement>('#import-id-source').disabled).toBe(true)
    expect(query<HTMLButtonElement>('.import-source-switch button').disabled).toBe(true)
  })

  // Measured 2026-10-13: the same file was sent again with create only, and with `0 written · 3 failed` the status line
  // was still the green "Import finished."
  it('is not green when everything failed: it says that nothing was imported, and there is no note about reloading', async () => {
    stubImportBackground({
      googleConnections: connectedAs(ME, ['firestore']),
      firestoreWrite: () => ({
        data: {
          account: ME,
          result: {
            status: [
              { code: 6, message: 'Document already exists: projects/…/u1' },
              { code: 6, message: 'Document already exists: projects/…/u2' },
            ],
          },
        },
      }),
    })
    await open()
    await chooseFile('x.csv', CSV)
    await click(startButton())

    expect(query('.import-progress-text').textContent).toContain('0 written')
    expect(query('.import-progress-text').textContent).toContain('2 failed')
    expect(query('.import-status').textContent).toBe('Nothing was imported — 2 failed.')
    expect(query('.import-status').className).toBe('import-status failed')
    expect(query('.import-status').classList.contains('done')).toBe(false)
    expect(runNotes().some((note) => note.includes('reload the page'))).toBe(false)
  })

  it('stops when consent is needed and shows reconnect and resume: resume sends the remaining writes, reconnect asks for the firestore scope with that account', async () => {
    let calls = 0
    const sent = stubImportBackground({
      googleConnections: connectedAs(ME, ['firestore']),
      googleConnect: () => ({ data: { account: ME, scopes: ['firestore'], expiresAt: 2 } }),
      firestoreWrite: () => {
        calls += 1

        return calls === 1
          ? { error: { name: 'GoogleApiError', message: 'google_api_consent_required' } }
          : { data: { account: ME, result: { status: [{}, {}] } } }
      },
    })
    await open()
    await chooseFile('x.csv', CSV)
    await click(startButton())

    expect(query('.import-status').textContent).toBe('Import paused. 2 documents were not written.')
    expect(query('.error-row').textContent).toContain('You need to allow access.')

    await click(buttonWithText('Allow access'))

    expect(sent.filter((message) => message.type === 'googleConnect').map((message) => message.data)).toEqual([
      { scopes: ['firestore'], account: ME },
    ])

    await click(buttonWithText('Resume (2 left)'))

    expect(writesOf(sent)).toHaveLength(2)
    expect(writesOf(sent)[1]?.data.account).toBe(ME)
    // Resuming wrote everything. There is no failure, so it closes.
    expectClosedWith(DONE2)
  })

  it('when changing a type leaves values that do not fit, shows how many and the rows that will not be sent', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()
    await chooseFile('x.csv', CSV)

    const ageType = document.querySelectorAll<HTMLSelectElement>('.import-table tbody select')[2]

    if (!ageType) {
      throw new Error('no type select for age')
    }

    await selectValue(ageType, 'boolean')

    expect(document.querySelectorAll('.import-table tbody tr')[2]?.querySelector('.bad')?.textContent).toBe(
      '2 values don’t fit this type',
    )
    expect(query('.import-problems .import-subtitle').textContent).toBe('2 rows won’t be imported')
    expect(query('.import-problems li').textContent).toBe('Row 1 (u1): age isn’t a valid Boolean')
    expect(startButton().textContent).toBe('Import 0 documents')
  })

  it('says why a file could not be read', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()
    await chooseFile('x.json', '[{"a":1}')

    expect(query('.error-row').textContent).toBe('This isn’t valid JSON.')
    expect(document.querySelector('.import-table')).toBeNull()
  })

  it('does not say that the build is unusable when the list of connections cannot be read: it does not block and goes through the console', async () => {
    stubImportBackground({ googleConnections: () => ({ error: { name: 'Error', message: 'boom' } }) })
    await open()
    await chooseFile('x.csv', CSV)

    expect(document.querySelector('.import-unavailable')).toBeNull()
    expect(accountCard()).toBeNull()
    expect(confirmRows()[1]).toEqual(['Google account', ME])
    expect(startButton().disabled).toBe(false)
  })
})

describe('Firestore import dialog: inside the console', () => {
  it('the host is one closed shadow at the end of <body>: opening again does not create a new one', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    expect(mocks.createShadowRootUi.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        name: 'firexport-import-dialog',
        mode: 'closed',
        position: 'inline',
        anchor: 'body',
        append: 'last',
      }),
    )
    expect(document.body.lastElementChild?.localName).toBe('firexport-import-dialog')
    expect(dialog().open).toBe(true)

    await click(query('.import-close'))
    expect(dialog().open).toBe(false)

    expect(await open()).toBe(true)
    expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
  })

  // regression (2026-10-13, a bug found in use): canceling the file picker makes the file input fire `cancel` (it
  // bubbles), and the dialog's `onCancel` took it for its own close request and closed the dialog too. The dialog
  // accepts only the cancel of the `<dialog>` itself (Esc and so on).
  it('canceling the file picker (the cancel of the file input) leaves the dialog open: the cancel of the dialog itself closes it', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    const cancel = new Event('cancel', { bubbles: true, cancelable: true })

    await act(async () => {
      query<HTMLInputElement>('input[type="file"]').dispatchEvent(cancel)
    })

    expect(dialog().open).toBe(true)
    expect(cancel.defaultPrevented).toBe(false)

    await act(async () => {
      dialog().dispatchEvent(new Event('cancel', { cancelable: true }))
    })

    expect(dialog().open).toBe(false)
  })

  it('one ui_view per opening: firestore_import, no props', async () => {
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    expect(viewsOf(sent)).toEqual([{ ui: 'firestore_import', ...LANG }])

    await pressKey(dialog(), 'Escape')
    await open()

    expect(viewsOf(sent)).toEqual([
      { ui: 'firestore_import', ...LANG },
      { ui: 'firestore_import', ...LANG },
    ])
  })

  it('one at a time: while open, it accepts no other request', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    expect(await open({ ...DESTINATION, collectionPath: 'other' })).toBe(false)
    expect(confirmRows()[0]).toEqual(['Destination', 'demo › (default) › users'])
  })

  it('does not open when the context is invalidated', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    host.setImportDialogContext({ isInvalid: true } as any)

    expect(await open()).toBe(false)
    expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
  })

  it("uses the collection path of the panel exactly, including leading and trailing spaces: `' users'` is a different collection from `users`", async () => {
    // Review (2026-10-12): even an untouched field was trimmed when writing, so the write went to the neighboring
    // collection `users` (readHeaderLabel in firestore/panelDoc.ts: leading and trailing spaces of an ID).
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']), firestoreWrite: OK_WRITE })
    await open({ ...DESTINATION, collectionPath: ' users' })
    await chooseFile('x.csv', CSV)

    expect(query('.import-confirm .import-path').textContent).toBe('demo › (default) ›  users')

    await click(startButton())

    expect(writesOf(sent)[0]?.data.request.writes.map((write: any) => write.update.name)).toEqual([
      'projects/demo/databases/(default)/documents/ users/u1',
      'projects/demo/databases/(default)/documents/ users/u2',
    ])
  })

  it('accepts neither a file nor a start unless a person did it (isUserGesture)', async () => {
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']), firestoreWrite: OK_WRITE })
    await open()

    mocks.trusted.value = false
    await chooseFile('x.csv', CSV)

    expect(document.querySelector('.import-table')).toBeNull()

    mocks.trusted.value = true
    await chooseFile('x.csv', CSV)

    mocks.trusted.value = false
    await click(startButton())

    expect(writesOf(sent)).toHaveLength(0)

    mocks.trusted.value = true
    await click(startButton())

    expect(writesOf(sent)).toHaveLength(1)
  })

  it('does not close while writing: Esc is blocked, the close button is off, and leaving the tab asks first. Pressing start twice counts once', async () => {
    let finish: (value: unknown) => void = () => {}
    const sent = stubImportBackground({
      googleConnections: connectedAs(ME, ['firestore']),
      firestoreWrite: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    })
    await open()
    await chooseFile('x.csv', CSV)

    const start = startButton()

    // The two presses happen **within one act**. If React renders again after the first one, the start button goes away
    // (it becomes the stop button), the second press goes to a detached node, and the test passes even without the
    // reentry guard (`isSendingRef` in RunSection). It checks that the button is still attached before the second
    // press.
    await act(async () => {
      start.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      expect(start.isConnected).toBe(true)
      start.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flushAsync(2)

    expect(writesOf(sent)).toHaveLength(1)
    expect(store.getImportDialogState().isRunning).toBe(true)
    expect(query<HTMLButtonElement>('.import-close').disabled).toBe(true)
    expect(query('.import-close').title).toBe('Stop the import before closing.')
    expect(await pressKey(dialog(), 'Escape')).toBe(true)
    expect(dialog().open).toBe(true)
    expect(store.closeImportDialog()).toBe(false)

    const leave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leave)
    expect(leave.defaultPrevented).toBe(true)

    await act(async () => {
      finish(OK_WRITE())
    })
    await flushAsync(3)

    // Everything is written: the "sending" state goes off and the dialog closes by itself (2026-10-20).
    expect(store.getImportDialogState().isRunning).toBe(false)
    expectClosedWith(DONE2)

    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })

  it('does not block without a connection: a few documents are written through the console\'s "Add document", and firestoreWrite is not sent (2026-10-23)', async () => {
    const sent = stubImportBackground({ googleConnections: () => ({ data: { available: true, connections: [] } }) })
    await open()

    // Having no connection is not a problem, so there is no card.
    expect(accountCard()).toBeNull()
    expect(checksOf(sent)).toEqual([])

    await chooseFile('x.csv', CSV)

    expect(confirmRows()[1]).toEqual(['Google account', ME])
    expect(runNotes()).toContain(
      'Each document is one Firestore write, plus a few reads the console makes itself to check the ID and open the new ' +
        'document. It takes about a second per document.',
    )
    expect(blockedNotes()).toEqual([])
    expect(startButton().disabled).toBe(false)

    await click(startButton())

    expect(writesOf(sent)).toHaveLength(0)
    expect(mocks.consoleRun).toHaveBeenCalledTimes(1)

    const [writes, options] = mocks.consoleRun.mock.calls[0] ?? []

    expect(writes.map((write: any) => write.write.update.name)).toEqual([
      'projects/demo/databases/(default)/documents/users/u1',
      'projects/demo/databases/(default)/documents/users/u2',
    ])
    expect(options).toMatchObject({ collectionPath: 'users', databasePrefix: 'projects/demo/databases/(default)' })
    expectClosedWith(DONE2)
  })

  it('with too many for the console (101), shows the reason and a button that connects the console account: once connected, it writes with the Google account right there', async () => {
    let connections: unknown[] = []
    const sent = stubImportBackground({
      googleConnections: () => ({ data: { available: true, connections } }),
      googleConnect: () => {
        connections = [{ account: ME, scopes: ['firestore'], expiresAt: 2 }]
        return { data: connections[0] }
      },
      firestoreWrite: () => ({ data: { account: ME, result: { status: Array.from({ length: 101 }, () => ({})) } } }),
    })
    await open()
    await chooseFile('x.csv', csvOf(101))

    expect(startButton().disabled).toBe(true)
    expect(blockedNotes()).toEqual([
      'Through the console, Firexport creates up to 100 documents; this data has 101.',
      // INFO: 2026-11-06: the "If you connect …" ending was removed. The same night the "account · permission name"
      // line was removed too, and only "Allow with that account" to the right of the button is left.
      `Allow with ${ME}`,
    ])

    mocks.trusted.value = false
    await click(buttonWithText('Allow access and import'))
    expect(connectsOf(sent)).toEqual([])

    mocks.trusted.value = true
    await click(buttonWithText('Allow access and import'))
    await flushAsync(3)

    // With the console account as `login_hint`: the list of connections is read again, that account is checked in
    // advance, and the same dialog is then on the Google account route.
    expect(connectsOf(sent)).toEqual([{ scopes: ['firestore'], account: ME }])
    expect(checksOf(sent)).toEqual([{ account: ME, scopes: ['firestore'] }])
    expect(blockedNotes()).toEqual([])
    expect(confirmRows()[1]).toEqual(['Google account', ME])

    await click(startButton())

    expect(writesOf(sent)).toHaveLength(1)
    expect(mocks.consoleRun).not.toHaveBeenCalled()
  })

  it('choosing an account other than the console account in the consent window connects it but does not write with it, and says so', async () => {
    let connections: unknown[] = []
    stubImportBackground({
      googleConnections: () => ({ data: { available: true, connections } }),
      googleConnect: () => {
        connections = [{ account: OTHER, scopes: ['firestore'], expiresAt: 2 }]
        return { data: connections[0] }
      },
    })
    await open()
    await chooseFile('x.csv', csvOf(101))
    await click(buttonWithText('Allow access and import'))
    await flushAsync(3)

    expect(query('.import-blocked .error-row').textContent).toBe('You chose an account other than the console’s.')
    expect(startButton().disabled).toBe(true)
  })

  it('when the signed-in console account has not granted the scope: create only goes through the console, while choosing replace is blocked and "Allow access" asks for the firestore scope with that account', async () => {
    let scopes = ['identityToolkit']
    const sent = stubImportBackground({
      googleConnections: () => ({
        data: { available: true, connections: [{ account: ME, scopes, expiresAt: 1, signedIn: true }] },
      }),
      googleConnect: () => {
        scopes = ['identityToolkit', 'firestore']
        return { data: { account: ME, scopes, expiresAt: 2 } }
      },
    })
    await open()
    await chooseFile('x.csv', CSV)

    expect(accountCard()).toBeNull()
    expect(checksOf(sent)).toEqual([])
    expect(confirmRows()[1]).toEqual(['Google account', ME])
    expect(startButton().disabled).toBe(false)

    await click(query<HTMLInputElement>('input[name="import-mode"][value="overwrite"]'))

    // When blocked, the account line does not speak of the console route: the reason is in the box below (found in the
    // real console on 2026-10-23).
    expect(confirmRows()[1]).toEqual(['Google account', ME])
    expect(blockedNotes()).toEqual(['Through the console, Firexport only creates new documents.', `Allow with ${ME}`])
    expect(startButton().disabled).toBe(true)

    mocks.trusted.value = false
    await click(buttonWithText('Allow access and import'))
    expect(connectsOf(sent)).toEqual([])

    mocks.trusted.value = true
    await click(buttonWithText('Allow access and import'))
    await flushAsync(3)

    expect(connectsOf(sent)).toEqual([{ scopes: ['firestore'], account: ME }])
    expect(blockedNotes()).toEqual([])
    expect(startButton().disabled).toBe(false)
  })

  it('the console route is blocked when there is a value the console cannot enter exactly: row, field and reason', async () => {
    stubImportBackground({ googleConnections: () => ({ data: { available: true, connections: [] } }) })
    await open()
    await pasteText('[{"name":"Kim","at":"2026-01-01T00:00:00.123Z"}]')

    const atType = document.querySelectorAll<HTMLSelectElement>('.import-table tbody select')[1]

    if (!atType) {
      throw new Error('no type select for at')
    }

    await selectValue(atType, 'timestamp')

    expect(blockedNotes()[0]).toBe('Row 1, at: a time with fractions of a second. The console can’t enter it exactly.')
    expect(startButton().disabled).toBe(true)
  })

  it('reads a file that a person dropped on the drop area: its dragover accepts the drop (copy) and does not bubble up to the page', async () => {
    // Dropping files was brought back on 2026-10-13. The risk that a capture listener of the page can read the file
    // while `drop` is dispatched was accepted (see the header comment of FileSection). What is checked here is our
    // side: only a drop by a person, and only inside the area.
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    const pageSaw: string[] = []
    const onPage = (event: Event) => {
      pageSaw.push(event.type)
    }

    document.addEventListener('dragover', onPage)

    expect(await dispatchDrag(query('.import-drop'), 'dragover', [new File([CSV], 'dropped.csv')])).toEqual({
      prevented: true,
      dropEffect: 'copy',
    })
    expect(query('.import-drop').classList.contains('dragging')).toBe(true)
    expect(pageSaw).toEqual([])

    document.removeEventListener('dragover', onPage)

    expect(query('.import-drop .note').textContent).toBe(
      'or drop a CSV, JSON or JSON Lines file here. Files exported by Firexport work as they are.',
    )

    const dropped = await dispatchDrag(query('.import-drop'), 'drop', [new File([CSV], 'dropped.csv')])

    expect(dropped.prevented).toBe(true)
    expect(query('.import-drop').classList.contains('dragging')).toBe(false)
    expect(query('.import-file-name').textContent).toBe('dropped.csv')
    expect(query('.import-file-summary').textContent).toContain('CSV · 2 documents · 4 fields')
  })

  it('does not read a drop that a person did not make (isUserGesture)', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    mocks.trusted.value = false

    expect((await dispatchDrag(query('.import-drop'), 'drop', [new File([CSV], 'dropped.csv')])).prevented).toBe(true)
    expect(document.querySelector('.import-file-name')).toBeNull()
  })

  it('no drop happens outside the drop area (dropEffect none): the drag does not bubble up to the page, and even if something lands, it is not read and the tab does not navigate away to that file', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    const pageSaw: string[] = []
    const onPage = (event: Event) => {
      pageSaw.push(event.type)
    }

    document.addEventListener('dragover', onPage)

    expect(await dispatchDrag(query('.import-head'), 'dragover', [new File([CSV], 'dropped.csv')])).toEqual({
      prevented: true,
      dropEffect: 'none',
    })
    expect(await dispatchDrag(query('.import-confirm'), 'dragover')).toEqual({ prevented: true, dropEffect: 'none' })
    expect(pageSaw).toEqual([])

    document.removeEventListener('dragover', onPage)

    // If it lands anyway, the default action (the browser opens the file and the console tab navigates away) is
    // prevented and nothing is read.
    expect((await dispatchDrag(query('.import-head'), 'drop', [new File([CSV], 'dropped.csv')])).prevented).toBe(true)
    expect(document.querySelector('.import-file-name')).toBeNull()
  })

  it('once sending has started, the drop area accepts no drop either: it is left to the handling of the dialog (none)', async () => {
    // Stays in the sending state: once everything is written, the dialog closes (2026-10-20).
    stubImportBackground({
      googleConnections: connectedAs(ME, ['firestore']),
      firestoreWrite: () => new Promise(() => {}),
    })
    await open()
    await chooseFile('x.csv', CSV)
    await click(startButton())

    expect(await dispatchDrag(query('.import-drop'), 'dragover', [new File([CSV], 'other.csv')])).toEqual({
      prevented: true,
      dropEffect: 'none',
    })

    await dispatchDrag(query('.import-drop'), 'drop', [new File([CSV], 'other.csv')])

    expect(query('.import-file-name').textContent).toBe('x.csv')
  })

  it('the dialog goes away when the page removes the host', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    await act(async () => {
      document.body.querySelector('firexport-import-dialog')?.remove()
      await new Promise((resolve) => setTimeout(resolve, 600))
    })

    expect(store.getImportDialogState().request).toBeNull()
    expect(shadows[0]?.shadowHost.isConnected).toBe(false)
  })
})

// The four from 2026-10-13: text input is accepted as well as files, the collection path is chosen instead of typed,
// files can be dropped ("inside the console" above), and the case where the connected account has nothing to do with
// the project on the screen is handled.
describe('Firestore import dialog: changes of 2026-10-13', () => {
  it('reads pasted text with Read: the format is recognized from the content and the summary says Pasted text', async () => {
    const sent = stubImportBackground({
      googleConnections: connectedAs(ME, ['firestore']),
      firestoreWrite: () => new Promise(() => {}),
    })
    await open()

    expect(query('#import-file').textContent).toContain('Data')
    expect([...document.querySelectorAll('.import-source-switch button')].map((button) => button.textContent)).toEqual([
      'File',
      'Paste text',
    ])

    // It is CSV even without a name (a BOM is accepted too).
    await pasteText(CSV)

    expect(query('.import-paste-text')).toBeTruthy()
    expect(query('.import-file-name').textContent).toBe('Pasted text')
    expect(query('.import-file-summary').textContent).toContain('CSV · 2 documents · 4 fields')
    expect(query<HTMLSelectElement>('#import-id-source').value).toBe('column:Document ID')

    await click(startButton())

    expect(writesOf(sent)[0]?.data.request.writes.map((write: any) => write.update.name)).toEqual([
      'projects/demo/databases/(default)/documents/users/u1',
      'projects/demo/databases/(default)/documents/users/u2',
    ])
    expect(() => structuredClone(writesOf(sent)[0]?.data)).not.toThrow()
    // While sending, both the field and "Read" are locked (the dialog closes once everything is written, so a write
    // that never answers holds it here).
    expect(query<HTMLTextAreaElement>('.import-paste-text').disabled).toBe(true)
  })

  it.each([
    ['JSON map', '{"u1":{"name":"Kim"},"u2":{"name":"Lee"}}', 'JSON keyed by document ID · 2 documents · 1 field'],
    ['JSON array', '[{"name":"Kim"}]', 'JSON array · 1 document · 1 field'],
    ['JSON Lines', '{"name":"Kim"}\n{"name":"Lee","age":3}', 'JSON Lines · 2 documents · 2 fields'],
  ])('recognizes a pasted %s from its content too', async (_label, text, summary) => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()
    await pasteText(text)

    expect(query('.import-file-summary').textContent).toBe(`Pasted text${summary}`)
  })

  // regression (measured 2026-10-13): with 3.7MB pasted, the field took 2 seconds per character, because it kept its
  // value in React state. Now the value is only in the field, and the two ways are only hidden. So the pasted text is
  // still there after switching to the file side and back.
  it('the pasted text is still there after switching to the file side and back: the two ways are only hidden', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()
    await click(buttonWithText('Paste text'))
    await typeInto(query<HTMLTextAreaElement>('.import-paste-text'), CSV)

    expect(query<HTMLElement>('.import-drop').hidden).toBe(true)

    await click(buttonWithText('File'))

    expect(query<HTMLElement>('.import-paste').hidden).toBe(true)
    expect(query<HTMLElement>('.import-drop').hidden).toBe(false)

    await click(buttonWithText('Paste text'))

    expect(query<HTMLTextAreaElement>('.import-paste-text').value).toBe(CSV)
    expect(buttonWithText('Read').disabled).toBe(false)
  })

  it('does not read unless a person pressed Read (isUserGesture): Read is off while the field is empty, and text that cannot be read gets a reason', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()
    await click(buttonWithText('Paste text'))

    expect(buttonWithText('Read').disabled).toBe(true)

    await typeInto(query<HTMLTextAreaElement>('.import-paste-text'), CSV)

    mocks.trusted.value = false
    await click(buttonWithText('Read'))
    expect(document.querySelector('.import-file-name')).toBeNull()

    mocks.trusted.value = true
    await typeInto(query<HTMLTextAreaElement>('.import-paste-text'), '[{"a":1}')
    await click(buttonWithText('Read'))

    expect(query('.error-row').textContent).toBe('This isn’t valid JSON.')
  })

  it('does not use a connection that is not the console account: it goes through the console, with neither a choice nor a warning (2026-10-23)', async () => {
    const sent = stubImportBackground({ googleConnections: connectedAs(OTHER, ['firestore']) })
    await open()
    await chooseFile('x.csv', CSV)

    expect(checksOf(sent)).toEqual([])
    expect(accountCard()).toBeNull()
    expect(document.querySelector('.import-warning')).toBeNull()
    expect(confirmRows()[1]).toEqual(['Google account', ME])

    await click(startButton())

    expect(writesOf(sent)).toHaveLength(0)
    expect(mocks.consoleRun).toHaveBeenCalledTimes(1)
  })

  it('does not write with a Google account when the console account cannot be read: a few go through the console, and with many it says to reload', async () => {
    document.head.innerHTML = ''
    const sent = stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()
    await chooseFile('x.csv', csvOf(101))

    expect(checksOf(sent)).toEqual([])
    expect(confirmRows()[1]?.[1]).toContain('The account signed in to the console')
    expect(blockedNotes()[1]).toBe('Couldn’t tell which Google account the console is signed in with. Reload the page.')
    expect(document.querySelector('.import-blocked button')).toBeNull()
  })

  it('when it stops because of a permission, only says why: there is no way to choose another account (only the console account writes)', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']), firestoreWrite: () => DENIED })
    await open()
    await chooseFile('x.csv', CSV)
    await click(startButton())

    expect(query('.error-row').textContent).toBe('This account can’t write to this database.')
    expect(buttonTexts().some((text) => text.includes('another account'))).toBe(false)
    expect(document.querySelector('.import-account select')).toBeNull()
  })
})

describe('Firestore import dialog: the data comes first (since 2026-10-20)', () => {
  it('the data section comes first and all three steps are visible from the start: there is no separate destination section (2026-10-23) and no connect button', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']) })
    await open()

    // All three steps are visible from the start: before reading, 2 and 3 are dimmed sections with the same numbers.
    // The confirmation lines are inside the dimmed run section.
    expect(sectionOrder()).toEqual(['import-file', 'import-fields-pending', 'import-run-pending'])
    expect(stepNumbers()).toEqual(['1', '2', '3'])
    expect(document.querySelector('.import-account-gate')).toBeNull()
    expect(query('section[aria-labelledby="import-run-pending"] .import-confirm')).toBeTruthy()
    expect(buttonTexts()).not.toContain('Connect another account')
    expect(buttonTexts()).not.toContain('Allow access')

    await chooseFile('x.csv', CSV)

    expect(sectionOrder()).toEqual(['import-file', 'import-fields', 'import-run'])
    expect(stepNumbers()).toEqual(['1', '2', '3'])
  })
})

// 2026-10-23: when something is wrong with the account, say so and let the user fix it. It is not always visible: it
// appears only once that situation is known, and the situation is detected as early as possible.
describe('Firestore import dialog: a problem with the account shows right on opening (2026-10-23)', () => {
  it('when the console account cannot get a token silently, a card appears above the data before a file is chosen: reconnect uses the console account, and the card goes away once it works', async () => {
    let checks = 0
    const sent = stubImportBackground({
      googleConnections: connectedAs(ME, ['firestore']),
      googleCheck: () => {
        checks += 1
        return checks === 1 ? CHECK_FAILED : { data: { account: ME } }
      },
      googleConnect: () => ({ data: { account: ME, scopes: ['firestore'], expiresAt: 2 } }),
    })
    await open()

    expect(sectionOrder()).toEqual(['import-account', 'import-file', 'import-fields-pending', 'import-run-pending'])
    // INFO: 2026-11-06: the line explaining that documents are created through the console in the meantime was removed.
    // The same night the "account · permission name" line was removed too: only [Allow access and import] and, to its
    // right, "Allow with that account" are left.
    expect(accountCard()).toBeNull()
    expect(query('.import-account-gate .note').textContent).toBe(`Allow with ${ME}`)
    expect(document.querySelector('.import-account-gate')).not.toBeNull()

    mocks.trusted.value = false
    await click(buttonWithText('Allow access and import', query('.import-account-gate')))
    expect(connectsOf(sent)).toEqual([])

    mocks.trusted.value = true
    await click(buttonWithText('Allow access and import', query('.import-account-gate')))
    await flushAsync(3)

    expect(connectsOf(sent)).toEqual([{ scopes: ['firestore'], account: ME }])
    expect(checksOf(sent)).toHaveLength(2)
    expect(accountCard()).toBeNull()
    expect(confirmRows()[1]).toEqual(['Google account', ME])
  })

  it('even with that card showing, a few documents are imported through the console: with many, the run section suggests reconnecting', async () => {
    stubImportBackground({ googleConnections: connectedAs(ME, ['firestore']), googleCheck: () => CHECK_FAILED })
    await open()
    await chooseFile('x.csv', CSV)

    expect(document.querySelector('.import-account-gate')).not.toBeNull()
    expect(confirmRows()[1]).toEqual(['Google account', ME])
    expect(startButton().disabled).toBe(false)

    await click(startButton())

    expect(mocks.consoleRun).toHaveBeenCalledTimes(1)
  })

  it('does not start while the check is running: the route is not known yet', async () => {
    stubImportBackground({
      googleConnections: connectedAs(ME, ['firestore']),
      googleCheck: () => new Promise(() => {}),
    })
    await open()
    await chooseFile('x.csv', CSV)

    expect(confirmRows()[1]).toEqual(['Google account', 'Checking the Google account…'])
    expect(runNotes()).toContain('Checking the Google account…')
    expect(startButton().disabled).toBe(true)
  })
})
