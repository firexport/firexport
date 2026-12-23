/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { MINUTE, formatTimestamp, nowMicros, parseTimestamp } from '../entrypoints/app.content/firestore/history/time'
import { flushAsync } from './helpers/firestoreApp'
import { stubImportBackground } from './helpers/importDialog'
import type { Answer, Sent } from './helpers/importDialog'

// **This is a regression test.** The dialog for document history and restoring (firestore/history/DocHistoryDialog.tsx,
// 2026-10-23): the specification of new behavior. The order, by design: connecting the Google account comes first
// (without looking at the plan), once connected the plan, and then it reads right away. Since 2026-11-17 Basic sees and
// restores the current version and the one version right before it. Of the older ones it says only that they exist, and
// 'View with Pro' and going to a time open the pricing dialog (before that it was a locked screen with 0 reads).
//
// What it pins: the order above, the number of reads on Basic and the locked line, the list of versions read and its
// end (when it was created), the difference between the picked version and now, the `commit` and its precondition for
// fields only, the whole document and recreating, stale if the document changed after it was read, not writing a
// version that can no longer be seen because the pass ended in the meantime, sending nothing when the input is not from
// the user, and not sending the path or fields in events.
//
// What it cannot see: the real Google and the real PITR (the rules for times are covered by the fake in
// docHistory.walk), the `isTrusted` of a real user, the closed shadow root, the top layer, and activation in the
// pricing dialog.

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  trusted: { value: true },
  href: {
    value: 'https://console.firebase.google.com/u/1/project/demo/firestore/databases/-default-/data/~2Fusers~2Fu1',
  },
  routeConsole: vi.fn(async (_href: string) => 'spa' as const),
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))
vi.mock('../entrypoints/app.content/consoleLocation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  consoleHref: () => mocks.href.value,
}))
vi.mock('../entrypoints/app.content/consoleRouter', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  routeConsole: mocks.routeConsole,
}))

const { DocHistoryDialogRoot } = await import('../entrypoints/app.content/firestore/history/DocHistoryDialog')
const { getDocHistoryDialogState, resetDocHistoryDialog, showDocHistoryRequest } = await import(
  '../entrypoints/app.content/firestore/history/dialogStore'
)

const PREFIX = 'projects/demo/databases/(default)'
const ACCOUNT = 'dev@example.com'
const PATH = 'users/u1'
const NAME = `${PREFIX}/documents/${PATH}`
const LICENSE = { licenseKey: 'k', instanceId: 'i', licenseKeyId: 4242 }

let root: Root
let container: HTMLDivElement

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

type Event = { at: bigint; fields: { [name: string]: object } | null }

/**
 * The reads of the fake Firestore: the state at that time from a list of events (writes, deletes). PITR is off (the
 * earliest version is 1 hour ago).
 */
function firestoreOf(events: Event[]): Answer {
  return (data) => {
    const request = data.request

    if (request.op === 'getDatabase') {
      return {
        data: {
          account: data.account,
          result: {
            pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED',
            earliestVersionTime: formatTimestamp(nowMicros() - 60n * MINUTE),
          },
        },
      }
    }

    const t = request.readTime === undefined ? nowMicros() : (parseTimestamp(request.readTime) as bigint)
    let createTime: bigint | null = null
    let last: Event | null = null

    for (const event of [...events].sort((a, b) => (a.at < b.at ? -1 : 1))) {
      if (event.at > t) {
        break
      }

      createTime = event.fields === null ? null : (createTime ?? event.at)
      last = event
    }

    if (last === null || last.fields === null || createTime === null) {
      return googleError('NOT_FOUND', 'no entity')(data)
    }

    return {
      data: {
        account: data.account,
        result: {
          name: NAME,
          fields: last.fields,
          createTime: formatTimestamp(createTime),
          updateTime: formatTimestamp(last.at),
        },
      },
    }
  }
}

/**
 * Same as `answer`, but with the database's retention state replaced. If `result` is null, that read is rejected
 * (permission).
 */
function withDatabase(answer: Answer, result: object | null): Answer {
  return (data) =>
    data.request.op !== 'getDatabase'
      ? answer(data)
      : result === null
        ? googleError('PERMISSION_DENIED')(data)
        : { data: { account: data.account, result } }
}

const googleError =
  (code: string, detail = ''): Answer =>
  () => ({ error: { name: 'GoogleApiError', message: detail ? `${code}: ${detail}` : code } })

const committed =
  (updateTime: string): Answer =>
  () => ({ data: { account: ACCOUNT, result: { writeResults: [{ updateTime }], commitTime: updateTime } } })

function connected(scopes = ['firestore']): Answer {
  return () => ({ data: { available: true, connections: [{ account: ACCOUNT, scopes, expiresAt: 1 }] } })
}

const license =
  (value: object | null): Answer =>
  () => ({ data: value })

/** A document created 30 minutes ago and edited 20 and 10 minutes ago. */
function threeVersions(): Event[] {
  const now = nowMicros()

  return [
    { at: now - 30n * MINUTE, fields: { name: { stringValue: 'a' }, age: { integerValue: '1' } } },
    { at: now - 20n * MINUTE, fields: { name: { stringValue: 'b' }, age: { integerValue: '1' } } },
    { at: now - 10n * MINUTE, fields: { name: { stringValue: 'c' }, city: { stringValue: 'Seoul' } } },
  ]
}

async function open() {
  act(() => {
    showDocHistoryRequest({ path: PATH, databasePrefix: PREFIX })
  })
  await flushAsync(6)
}

function dialog(): HTMLDialogElement {
  return container.querySelector('dialog.doc-history') as HTMLDialogElement
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((button) => button.textContent === text)
}

function versionButtons(): HTMLButtonElement[] {
  return Array.from(dialog().querySelectorAll<HTMLButtonElement>('.doc-history-version'))
}

async function clickAsync(element: Element | null | undefined) {
  if (!element) {
    throw new Error('no element')
  }

  await act(async () => {
    ;(element as HTMLElement).click()
  })
  await flushAsync(6)
}

function sentOf(sent: Sent[], type: string): any[] {
  return sent.filter((message) => message.type === type).map((message) => message.data)
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.spyOn(console, 'log').mockImplementation(() => {})
  mocks.trusted.value = true
  resetDocHistoryDialog()
  grantIdentity()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root.render(<DocHistoryDialogRoot />)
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
  resetDocHistoryDialog()
  vi.restoreAllMocks()
  mocks.trackConsoleTool.mockReset()
  mocks.trackUiView.mockReset()
  mocks.routeConsole.mockClear()
})

describe('the order: the connection first, then the plan', () => {
  it('without a connection suggests connecting without asking about the plan, and once connected Basic reads too', async () => {
    signInConsole(ACCOUNT)
    let isConnected = false
    const sent = stubImportBackground({
      googleConnections: () => ({
        data: {
          available: true,
          connections: isConnected ? [{ account: ACCOUNT, scopes: ['firestore'], expiresAt: 1 }] : [],
        },
      }),
      googleConnect: () => {
        isConnected = true
        return { data: { account: ACCOUNT, scopes: ['firestore'], expiresAt: 1 } }
      },
      getLicense: license(null),
      firestoreRead: firestoreOf(threeVersions()),
    })

    await open()

    expect(mocks.trackUiView).toHaveBeenCalledWith('panel_doc_history')
    // INFO: 2026-11-06: [Allow access and view document history] with 'Allow with' that account to its right (the
    // account and permission name line was removed that night).
    expect(dialog().querySelector('.doc-edit-hint')?.textContent).toBe(
      `Allow access and view document historyAllow with ${ACCOUNT}`,
    )
    expect(sentOf(sent, 'getLicense')).toEqual([])

    await clickAsync(buttonWithText('Allow access and view document history'))

    expect(sentOf(sent, 'googleConnect')).toEqual([{ scopes: ['firestore'], account: ACCOUNT }])
    expect(sentOf(sent, 'getLicense')).toHaveLength(1)
    expect(versionButtons()).toHaveLength(2)
  })
})

// Since 2026-11-17 free users can see and restore up to the one most recent past version. Of the older ones it says
// only that they exist; seeing or restoring them is paid.
describe('Basic: the current version and the one right before it', () => {
  it('reads only the one version to show and whether there is an older one, which is mentioned without its time or value', async () => {
    signInConsole(ACCOUNT)
    const events = threeVersions()
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(null),
      firestoreRead: firestoreOf(events),
    })

    await open()

    // getDatabase + the current version + the one before it (to show) + the one before that (only whether it exists),
    // not the ten of Advanced.
    expect(sentOf(sent, 'firestoreRead').map((read) => read.request.op)).toEqual([
      'getDatabase',
      'getDocument',
      'getDocument',
      'getDocument',
    ])
    expect(versionButtons().map((button) => button.title)).toEqual([
      formatTimestamp(events[2]?.at as bigint),
      formatTimestamp(events[1]?.at as bigint),
    ])
    expect(versionButtons()[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(dialog().querySelector('.doc-history-older')?.textContent).toBe('There are older versions.')
    // There is neither the time of the oldest version ('Created …') nor a way to load more; 'View with Pro' is in that
    // place.
    expect(dialog().querySelector('.doc-history-end')?.textContent).toBe('')
    expect(dialog().textContent).not.toContain(formatTimestamp(events[0]?.at as bigint))
    expect(buttonWithText('Load older versions')).toBeUndefined()
    expect(buttonWithText('View with Pro')).toBeDefined()
    expect(dialog().querySelector('.doc-edit-summary')?.textContent).toBe('3 reads')
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_history',
      expect.objectContaining({
        stage: 'read',
        outcome: 'loaded',
        count_versions: 3,
        count_reads: 3,
        older_locked: true,
      }),
    )
  })

  it('has no locked line when there is no older version, and says when the document was created', async () => {
    signInConsole(ACCOUNT)
    const now = nowMicros()
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(null),
      firestoreRead: firestoreOf([
        { at: now - 20n * MINUTE, fields: { name: { stringValue: 'a' } } },
        { at: now - 10n * MINUTE, fields: { name: { stringValue: 'b' } } },
      ]),
    })

    await open()

    expect(versionButtons()).toHaveLength(2)
    expect(dialog().querySelector('.doc-history-older')).toBeNull()
    expect(buttonWithText('View with Pro')).toBeUndefined()
    expect(dialog().querySelector('.doc-history-end')?.textContent).toMatch(/^Created /)
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_history',
      expect.objectContaining({ stage: 'read', outcome: 'loaded', older_locked: false }),
    )
  })

  it('restores the version that can be seen: the whole document, with the current version as the precondition', async () => {
    signInConsole(ACCOUNT)
    const events = threeVersions()
    const restoredAt = formatTimestamp(nowMicros())
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(null),
      firestoreRead: firestoreOf(events),
      firestoreWrite: committed(restoredAt),
    })

    await open()
    await clickAsync(buttonWithText('Restore this version'))
    await clickAsync(buttonWithText('Restore'))

    expect(sentOf(sent, 'firestoreWrite').map((write) => write.request.writes)).toEqual([
      [
        {
          update: { name: NAME, fields: events[1]?.fields },
          currentDocument: { updateTime: formatTimestamp(events[2]?.at as bigint) },
        },
      ],
    ])
    // The restored one is the new current version, and the one right before it (the current version before the restore)
    // is the version that can be seen, so a restore can itself be undone.
    expect(versionButtons().map((button) => button.title)).toEqual([
      restoredAt,
      formatTimestamp(events[2]?.at as bigint),
    ])
    expect(dialog().querySelector('.doc-history-older')).not.toBeNull()
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_history',
      expect.objectContaining({ stage: 'restore', outcome: 'restored', restore_kind: 'document' }),
    )
  })

  it('restores fields only as well', async () => {
    signInConsole(ACCOUNT)
    const events = threeVersions()
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(null),
      firestoreRead: firestoreOf(events),
      firestoreWrite: committed(formatTimestamp(nowMicros())),
    })

    await open()
    await clickAsync(dialog().querySelector('.doc-history-change input'))
    await clickAsync(buttonWithText('Restore 1 field'))
    await clickAsync(buttonWithText('Restore'))

    expect(sentOf(sent, 'firestoreWrite')[0]?.request.writes[0]?.updateMask).toEqual({ fieldPaths: ['age'] })
  })

  it("'View with Pro' closes the dialog and opens the pricing dialog", async () => {
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(null),
      firestoreRead: firestoreOf(threeVersions()),
    })

    await open()
    await clickAsync(buttonWithText('View with Pro'))

    expect(getDocHistoryDialogState().request).toBeNull()
    expect(mocks.trackUiView).toHaveBeenCalledWith('pricing_modal', { from: 'doc_history' })
    expect(container.querySelector('.overlay')).not.toBeNull()
  })

  it('going to a time is marked as Pro, and a click opens the pricing dialog without reading', async () => {
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(null),
      firestoreRead: firestoreOf(threeVersions()),
    })

    await open()

    expect(dialog().querySelector('.doc-history-jump .doc-edit-label')?.textContent).toBe('Go to a time · Pro')

    const input = dialog().querySelector<HTMLInputElement>('.doc-history-jump input') as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

    act(() => {
      setValue?.call(input, '2026-11-17T09:00:00')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await clickAsync(buttonWithText('Go'))

    expect(sentOf(sent, 'firestoreRead')).toHaveLength(4)
    expect(getDocHistoryDialogState().request).toBeNull()
    expect(mocks.trackUiView).toHaveBeenCalledWith('pricing_modal', { from: 'doc_history' })
  })

  it('a document that does not exist now: recreates the last version, and says only that older ones exist', async () => {
    signInConsole(ACCOUNT)
    const now = nowMicros()
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(null),
      firestoreRead: firestoreOf([
        { at: now - 40n * MINUTE, fields: { name: { stringValue: 'first' } } },
        { at: now - 30n * MINUTE, fields: { name: { stringValue: 'last' } } },
        { at: now - 10n * MINUTE, fields: null },
      ]),
      firestoreWrite: committed(formatTimestamp(now)),
    })

    await open()

    expect(dialog().querySelector('.doc-history-deleted')).not.toBeNull()
    expect(versionButtons()).toHaveLength(1)
    expect(dialog().querySelector('.doc-history-older')).not.toBeNull()

    await clickAsync(buttonWithText('Recreate from this version'))
    await clickAsync(buttonWithText('Restore'))

    expect(sentOf(sent, 'firestoreWrite')[0]?.request.writes).toEqual([
      { update: { name: NAME, fields: { name: { stringValue: 'last' } } }, currentDocument: { exists: false } },
    ])
  })

  it('does not write a version that can no longer be seen because the pass ended in the meantime, and the list shrinks', async () => {
    signInConsole(ACCOUNT)
    let current: object | null = LICENSE
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: () => ({ data: current }),
      firestoreRead: firestoreOf(threeVersions()),
      firestoreWrite: committed('t'),
    })

    await open()

    expect(versionButtons()).toHaveLength(3)

    await clickAsync(versionButtons()[2])
    await clickAsync(buttonWithText('Restore this version'))
    current = null
    await clickAsync(buttonWithText('Restore'))

    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
    expect(dialog().querySelector('.doc-rename-summary')).toBeNull()
    expect(versionButtons()).toHaveLength(2)
    expect(dialog().querySelector('.doc-history-older')).not.toBeNull()
  })
})

// Between the path and the versions there is only the one retention line (since 2026-11-02; the description and account
// lines were removed).
describe('the retention line', () => {
  it("when off it is the last hour, and 'Turn on 7 days' closes the dialog and goes to the disaster recovery tab of that database", async () => {
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: firestoreOf(threeVersions()),
    })

    await open()

    expect(dialog().querySelector('.doc-edit-lead')).toBeNull()
    expect(dialog().querySelectorAll('.doc-edit-body > .doc-edit-note')).toHaveLength(1)
    expect(dialog().querySelector('.doc-edit-path')?.textContent).toBe('Document/users/u1')

    await clickAsync(buttonWithText('Turn on 7 days'))

    expect(getDocHistoryDialogState().request).toBeNull()
    expect(mocks.routeConsole).toHaveBeenCalledWith(
      'https://console.firebase.google.com/u/1/project/demo/firestore/databases/-default-/disasterrecovery',
    )
  })

  it('when on it is the last 7 days, without a button', async () => {
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: withDatabase(firestoreOf(threeVersions()), {
        pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_ENABLED',
        earliestVersionTime: formatTimestamp(nowMicros() - 7n * 24n * 60n * MINUTE),
      }),
    })

    await open()

    expect(dialog().querySelector('.doc-history-pitr')?.textContent).toBe('You can restore from the last 7 days.')
    expect(buttonWithText('Turn on 7 days')).toBeUndefined()
  })

  it('says nothing when the retention state cannot be read, and still reads the versions', async () => {
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: withDatabase(firestoreOf(threeVersions()), null),
    })

    await open()

    expect(versionButtons()).toHaveLength(3)
    expect(dialog().querySelector('.doc-history-pitr')).toBeNull()
  })
})

// 2026-11-17: a loading indicator, so that the height is never 0 while the dialog is open and data is being fetched
// from Google.
describe('while reading: a spinner in place of the history', () => {
  it('shows the spinner until the first read finishes, then the history', async () => {
    signInConsole(ACCOUNT)
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const read = firestoreOf(threeVersions())
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: async (data) => {
        await gate
        return read(data)
      },
    })

    await open()

    expect(dialog().querySelector('.doc-edit-loading')).not.toBeNull()
    expect(dialog().querySelector('.doc-history-columns')).toBeNull()
    expect(dialog().querySelector('.doc-edit-summary')?.textContent).toBe('Reading versions…')

    release()
    await flushAsync(12)

    expect(dialog().querySelector('.doc-edit-loading')).toBeNull()
    expect(versionButtons()).toHaveLength(3)
  })

  it('shows it while the list of connections is read too, and suggests connecting instead when there is no connection', async () => {
    signInConsole(ACCOUNT)
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    stubImportBackground({
      googleConnections: async () => {
        await gate
        return { data: { available: true, connections: [] } }
      },
    })

    await open()

    expect(dialog().querySelector('.doc-edit-loading')).not.toBeNull()
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()

    release()
    await flushAsync(6)

    expect(dialog().querySelector('.doc-edit-loading')).toBeNull()
    expect(buttonWithText('Allow access and view document history')).toBeDefined()
  })

  it('shows why it stopped instead of the spinner when reading failed', async () => {
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: withDatabase(googleError('PERMISSION_DENIED'), null),
    })

    await open()

    expect(dialog().querySelector('.doc-edit-loading')).toBeNull()
    expect(dialog().querySelector('.doc-edit-stopped')).not.toBeNull()
  })
})

describe('Advanced: reads and restores', () => {
  it('reads right away: the current version and the ones before it, when it was created, the number of reads', async () => {
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: firestoreOf(threeVersions()),
    })

    await open()

    const reads = sentOf(sent, 'firestoreRead')

    expect(reads[0]).toEqual({
      account: ACCOUNT,
      target: { projectId: 'demo', databaseId: '(default)' },
      request: { op: 'getDatabase' },
    })
    expect(reads.slice(1).map((read) => read.request.op)).toEqual([
      'getDocument',
      'getDocument',
      'getDocument',
      'getDocument',
    ])
    expect(versionButtons()).toHaveLength(3)
    expect(versionButtons()[0]?.textContent).toContain('Now')
    expect(dialog().querySelector('.doc-history-end')?.textContent).toMatch(/^Created /)
    expect(dialog().querySelector('.doc-history-pitr')?.textContent).toBe(
      'You can only restore from the last hour.Turn on 7 days',
    )
    expect(dialog().querySelector('.doc-edit-summary')?.textContent).toBe('4 reads')
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_history',
      expect.objectContaining({
        stage: 'read',
        outcome: 'loaded',
        pitr: 'disabled',
        deleted: false,
        count_versions: 3,
        count_reads: 4,
      }),
    )
  })

  it('an account that is not signed in but has the Firestore permission (an old connection) reads as before, without suggesting to sign in (since 2026-11-06)', async () => {
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: () => ({
        data: {
          available: true,
          connections: [{ account: ACCOUNT, scopes: ['firestore'], expiresAt: 1, signedIn: false }],
        },
      }),
      getLicense: license(LICENSE),
      firestoreRead: firestoreOf(threeVersions()),
    })

    await open()

    expect(versionButtons()).toHaveLength(3)
    expect(sentOf(sent, 'firestoreRead').every((read) => read.account === ACCOUNT)).toBe(true)
    expect(dialog().querySelector('.doc-edit-hint')).toBeNull()
    expect(buttonWithText('Allow access and view document history')).toBeUndefined()
    expect(dialog().textContent).not.toContain('Allow access')
    expect(sentOf(sent, 'googleConnect')).toEqual([])
  })

  it('the difference between the picked version and now: restoring just one field sends the mask of that field with the current version as the precondition', async () => {
    signInConsole(ACCOUNT)
    const events = threeVersions()
    const restoredAt = formatTimestamp(nowMicros())
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: firestoreOf(events),
      firestoreWrite: committed(restoredAt),
    })

    await open()
    await clickAsync(versionButtons()[2])

    const rows = Array.from(dialog().querySelectorAll('.doc-history-change')).map((row) => [
      row.querySelector('.doc-history-field')?.textContent,
      row.querySelector('.doc-history-kind')?.textContent,
    ])

    expect(rows).toEqual([
      ['age', 'Comes back'],
      ['city', 'Goes away'],
      ['name', 'Changes'],
    ])

    const nameBox = Array.from(dialog().querySelectorAll<HTMLInputElement>('.doc-history-change input')).at(2)

    await clickAsync(nameBox)
    await clickAsync(buttonWithText('Restore 1 field'))

    expect(dialog().querySelector('.doc-rename-summary')?.textContent).toContain('Restore 1 field to the version from')
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])

    await clickAsync(buttonWithText('Restore'))

    expect(sentOf(sent, 'firestoreWrite')).toEqual([
      {
        account: ACCOUNT,
        target: { projectId: 'demo', databaseId: '(default)' },
        request: {
          op: 'commit',
          writes: [
            {
              update: { name: NAME, fields: { name: { stringValue: 'a' } } },
              updateMask: { fieldPaths: ['name'] },
              currentDocument: { updateTime: formatTimestamp(events[2]?.at as bigint) },
            },
          ],
        },
      },
    ])
    expect(dialog().textContent).toContain('Restored. The console updates by itself.')
    // The restored one is the new current version, and the old current version becomes a past version.
    expect(versionButtons()).toHaveLength(4)
    expect(versionButtons()[0]?.title).toBe(restoredAt)
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_history',
      expect.objectContaining({ stage: 'restore', outcome: 'restored', restore_kind: 'fields', count_fields: 1 }),
    )
  })

  it('writes nothing and says to reload the history when the document changed after it was read', async () => {
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: firestoreOf(threeVersions()),
      firestoreWrite: googleError('FAILED_PRECONDITION', 'the stored version does not match'),
    })

    await open()
    await clickAsync(versionButtons()[1])
    await clickAsync(buttonWithText('Restore this version'))
    await clickAsync(buttonWithText('Restore'))

    expect(dialog().querySelector('.doc-edit-stopped')?.textContent).toContain(
      'The document changed after Firexport read it.',
    )
    expect(buttonWithText('Reload history')).toBeDefined()
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_history',
      expect.objectContaining({ stage: 'restore', outcome: 'stale', restore_kind: 'document' }),
    )
  })

  it('finds the last version of a document that does not exist now and recreates it, with the precondition that it does not exist', async () => {
    signInConsole(ACCOUNT)
    const now = nowMicros()
    const events: Event[] = [
      { at: now - 40n * MINUTE, fields: { name: { stringValue: 'gone' } } },
      { at: now - 10n * MINUTE, fields: null },
    ]
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: firestoreOf(events),
      firestoreWrite: committed(formatTimestamp(now)),
    })

    await open()

    expect(dialog().querySelector('.doc-history-deleted')?.textContent).toContain('Doesn’t exist now')
    // The 'deleted' line is right above the last version found. It stays there (below the new current version) after
    // recreating too.
    const listOrder = () =>
      Array.from(dialog().querySelectorAll('.doc-history-list li')).map((li) =>
        li.classList.contains('doc-history-gap')
          ? 'gap'
          : li.classList.contains('doc-history-deleted')
            ? 'none'
            : 'version',
      )

    expect(listOrder()).toEqual(['none', 'gap', 'version'])
    expect(dialog().querySelectorAll('.doc-history-change input')).toHaveLength(0)

    await clickAsync(buttonWithText('Recreate from this version'))
    await clickAsync(buttonWithText('Restore'))

    expect(sentOf(sent, 'firestoreWrite')[0]?.request.writes).toEqual([
      { update: { name: NAME, fields: { name: { stringValue: 'gone' } } }, currentDocument: { exists: false } },
    ])
    expect(listOrder()).toEqual(['version', 'gap', 'version'])
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_history',
      expect.objectContaining({ stage: 'restore', outcome: 'restored', restore_kind: 'recreate' }),
    )
  })

  it('does not restore when the input is not from the user', async () => {
    signInConsole(ACCOUNT)
    const sent = stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: firestoreOf(threeVersions()),
      firestoreWrite: committed('t'),
    })

    await open()
    await clickAsync(versionButtons()[1])
    mocks.trusted.value = false
    await clickAsync(buttonWithText('Restore this version'))

    expect(dialog().querySelector('.doc-rename-summary')).toBeNull()
    expect(sentOf(sent, 'firestoreWrite')).toEqual([])
  })

  it('sends no path, field or value in events', async () => {
    signInConsole(ACCOUNT)
    stubImportBackground({
      googleConnections: connected(),
      getLicense: license(LICENSE),
      firestoreRead: firestoreOf(threeVersions()),
      firestoreWrite: committed('t'),
    })

    await open()
    await clickAsync(versionButtons()[1])
    await clickAsync(buttonWithText('Restore this version'))
    await clickAsync(buttonWithText('Restore'))

    const events = JSON.stringify([...mocks.trackConsoleTool.mock.calls, ...mocks.trackUiView.mock.calls])

    expect(events).not.toContain('users')
    expect(events).not.toContain('Seoul')
    expect(events).not.toContain('city')
  })
})
