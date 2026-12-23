/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { JsQueryScreen } from '../entrypoints/app.content/firestore/jsQuery/JsQueryScreen'
import type { JsQueryError, JsQueryLog } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { countsOf } from '../entrypoints/app.content/firestore/jsQuery/counts'
import { NO_EXPLAINS, addExplainEntry, explainEntryOf } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryExplains } from '../entrypoints/app.content/firestore/jsQuery/explainRows'
import type { JsQueryRun } from '../entrypoints/app.content/firestore/jsQuery/runner'
import { readJsGemini, resetJsGeminiForTest } from '../entrypoints/app.content/firestore/jsQuery/gemini'
import { resetExplainTrackForTest } from '../entrypoints/app.content/firestore/jsQuery/track'
import { resetSchemaScanForTest } from '../entrypoints/app.content/firestore/schema/scan'
import {
  minuteOf,
  noteSchemaCollectionIds,
  resetSchemaStoreForTest,
} from '../entrypoints/app.content/firestore/schema/store'
import { rememberJsQueryCode, setJsQueryScreenTarget } from '../entrypoints/app.content/firestore/jsQuery/screenState'
import { resetScriptMemory } from '../entrypoints/app.content/firestore/jsQuery/reset'
import { jsQueryTemplate, viewedCollectionOf } from '../entrypoints/app.content/firestore/jsQuery/route'
import type { GoogleAccountState } from '../entrypoints/app.content/import/useGoogleAccount'
import {
  resetProjectPlanForTest,
  setPlanDialogOpener,
  startProjectPlan,
} from '../entrypoints/app.content/plan/projectPlan'
import { GOOGLE_API_ERRORS } from '../utils/googleApi'
import { MESSAGES } from '../utils/i18n/messages'
import type { FirestoreTarget } from '../utils/googleApi'
import { GOOGLE_FREE_PROJECT_KEY } from '../utils/googleProject'
import { resetShownChartSource } from '../entrypoints/app.content/firestore/chart/source'
import { resetChartState } from '../entrypoints/app.content/firestore/chart/state'
import type { JsValue } from '../entrypoints/app.content/firestore/jsQuery/protocol'
import { changeValue, click, mountChart, unmountCharts } from './helpers/chartDom'
import { captureDownloads, flushAsync } from './helpers/firestoreApp'
import { signedInAs, stubImportBackground } from './helpers/importDialog'

// **This is a regression test.** The run button of the Script screen (2026-12-16, stage 2;
// firestore/jsQuery/JsQueryScreen.tsx). It is the spec of a new feature. It protects:
//  - The limit of the Free plan: when this is not the active project, `Run` (and Mod+Enter in the editor) only asks for
//    the pricing dialog. Nothing runs and no Google consent window opens.
//  - Run: sends the contents of the editor to the database shown, read-only at first, with the account to use. While
//    running the button is `Stop`.
//  - Without Firestore permission the button is `Allow access and run`. Pressing it first opens the consent window for
//    the console's account, and once granted the code runs without another press.
//  - A run that stopped because it tried to write in read-only mode offers `Turn off read-only and run again`. Pressing
//    it runs again with read-only turned off.
//  - An error opens the Logs tab and adds the original text at the end. Positions are those of the editor (`(2:11)`,
//    `at 2:7`), and positions in the lines the runner adds around the code are left out. An IAM refusal is
//    `Permission denied · PERMISSION_DENIED`, and an account that was not granted access is `Permission denied`.
//  - Stage 3 (2026-12-16): the header line of a table result has `[Export ⋮]` and the chart button (not for a single
//    value). Export covers all of the result. The chart button puts the chart in place of the table, and neither side
//    of `Table | JSON` looks pressed; pressing one closes the chart and goes to that view.
//  - Stage 3: the Gemini field at the top asks the console's Gemini with the current code of the editor and what the
//    user wrote. On an Enterprise database the `db.pipeline()` line is included. The code in the answer replaces the
//    editor and the field is emptied. In a locked project it only asks for the pricing dialog, as running does.
//  - Stage 4 (2026-12-16): the Scan button to the right of the Gemini field. Its name and what it does are in the
//    tooltip, it shows `Scanning N` and ■ while scanning, and afterwards the last line of the tooltip has the number
//    found and the time. It takes the same path as running (pricing dialog → permission), and its reads are
//    `usage: 'script'`. A permission error is one line below the field. A dot appears when a new collection is seen
//    after a scan. An unknown structure is read lightly before asking Gemini and included in the question.
//
// The runner (runner.ts), the sandbox, the editor (CodeMirror), the Google account (useGoogleAccount) and the check for
// real user input are fake. The plan check (projectPlan.ts) and the storage of read-only and the editor contents are
// real.
//
// **What this does not prove:** real runs (test/jsQuery.worker.test.ts, test/jsQuery.runner.test.ts), the real consent
// window, Mod+Enter and the error line marker of CodeMirror, the looks (SCSS), and the place inside the console
// (gate.tsx; checked in the dev browser).

const mocks = vi.hoisted(() => {
  const runs = new Map<string, unknown>()
  const runListeners = new Set<() => void>()
  const googleListeners = new Set<() => void>()
  const google: { current: unknown } = { current: null }

  return {
    runs,
    runListeners,
    google,
    googleListeners,
    /** The contents the editor was changed to by Gemini's code (`replace`). */
    replaced: [] as string[],
    /** The changed-line marks drawn in the editor (the last ones from `replace` or `showMarks`). */
    marks: null as unknown,
    /** The text of the lines selected in the fake editor (`selectedLines`), and the last props it received. */
    selected: [] as string[],
    editor: null as {
      mark: unknown
      fix: { label: string; isDisabled: boolean; onFix: () => void } | null
      onLines: (lines: { from: number; to: number } | null) => void
      onChange: (code: string) => void
    } | null,
    startJsQueryRun: vi.fn(),
    stopJsQueryRun: vi.fn(),
    subscribeGoogle(listener: () => void) {
      googleListeners.add(listener)

      return () => {
        googleListeners.delete(listener)
      }
    },
    readGoogle() {
      return google.current
    },
  }
})

/** The `ui_view` events the screen sent (tracking of the Query explain tab, stage 3). */
const viewed = vi.hoisted(() => ({ uis: [] as unknown[][] }))

vi.mock('../entrypoints/app.content/views', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/views')>()),
  trackUiView: (...args: unknown[]) => viewed.uis.push(args),
}))

vi.mock('../entrypoints/app.content/firestore/jsQuery/runner', () => ({
  jsQueryRunOf: (target: { projectId: string; databaseId: string }) =>
    mocks.runs.get(`${target.projectId}/${target.databaseId}`) ?? null,
  subscribeJsQueryRuns: (listener: () => void) => {
    mocks.runListeners.add(listener)

    return () => {
      mocks.runListeners.delete(listener)
    }
  },
  startJsQueryRun: mocks.startJsQueryRun,
  stopJsQueryRun: mocks.stopJsQueryRun,
}))

vi.mock('../entrypoints/app.content/firestore/jsQuery/sandboxHost', () => ({
  connectSandbox: () => Promise.resolve(),
}))

vi.mock('../entrypoints/app.content/firestore/jsQuery/JsQueryEditor', () => ({
  JsQueryEditor: ({
    initialCode,
    onRun,
    controlRef,
    ...rest
  }: {
    initialCode: string
    onRun: () => void
    controlRef?: { current: object | null }
    mark: unknown
    fix: { label: string; isDisabled: boolean; onFix: () => void } | null
    onLines: (lines: { from: number; to: number } | null) => void
    onChange: (code: string) => void
  }) => {
    mocks.editor = rest

    if (controlRef) {
      controlRef.current = {
        replace: (code: string, marks: unknown) => {
          mocks.replaced.push(code)
          mocks.marks = marks
          rest.onChange(code)
          return true
        },
        restore: (code: string) => {
          mocks.replaced.push(code)
          rest.onChange(code)
        },
        showMarks: (marks: unknown) => {
          mocks.marks = marks
        },
        selectedLines: () => mocks.selected,
        clearSelection: () => {
          mocks.selected = []
          rest.onLines(null)
        },
      }
    }

    return (
      <div className="jq-code" data-code={initialCode}>
        <button type="button" className="fake-mod-enter" onClick={onRun} />
      </div>
    )
  },
}))

vi.mock('../entrypoints/app.content/import/useGoogleAccount', async () => {
  const { useSyncExternalStore } = await import('react')

  return {
    useGoogleAccount: () => useSyncExternalStore(mocks.subscribeGoogle, mocks.readGoogle, mocks.readGoogle),
  }
})

// A click in happy-dom always has `isTrusted: false`, and running accepts only real user input (ui/userGesture.ts).
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => true,
}))

const PROJECT_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data?view=script'
const ACCOUNT = 'dev@example.com'
const CODE = "const snap = await db.collection('orders').limit(20).get()\nconst x = ;\nreturn snap"

let databaseSeq = 0
let runSeq = 0

function setUrl(href: string): void {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (next: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing')
  }

  happyDOM.setURL(href)
}

/** The verdict for `demo`: `free` (the active project) or `locked` (another project is active). */
async function givenPlan(access: 'free' | 'locked', edition: 'STANDARD' | 'ENTERPRISE' = 'STANDARD') {
  setUrl(PROJECT_URL)
  await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: access === 'free' ? 'demo' : 'other' })
  stubImportBackground({
    getLicense: () => ({ data: null }),
    googleConnections: signedInAs(ACCOUNT, ['firestore']),
    firestoreRead: () => ({ data: { account: ACCOUNT, result: { databaseEdition: edition } } }),
  })
  startProjectPlan()
  await flushAsync()
}

function googleState(patch: Partial<GoogleAccountState>): GoogleAccountState {
  return {
    connections: [],
    consoleAccount: ACCOUNT,
    available: true,
    status: 'ready',
    scope: 'firestore',
    account: ACCOUNT,
    connect: vi.fn(async () => true),
    isConnecting: false,
    failure: null,
    project: null,
    ...patch,
  } as GoogleAccountState
}

async function setGoogle(state: GoogleAccountState) {
  await act(async () => {
    mocks.google.current = state

    for (const listener of mocks.googleListeners) {
      listener()
    }
  })
}

function keyOf(target: FirestoreTarget): string {
  return `${target.projectId}/${target.databaseId}`
}

function publish(target: FirestoreTarget, run: JsQueryRun) {
  mocks.runs.set(keyOf(target), run)

  for (const listener of mocks.runListeners) {
    listener()
  }
}

/** The current run of this database. */
function runOf(target: FirestoreTarget): JsQueryRun {
  return must(mocks.runs.get(keyOf(target))) as JsQueryRun
}

async function publishNow(target: FirestoreTarget, run: JsQueryRun) {
  await act(async () => {
    publish(target, run)
  })
}

function runningRun(target: FirestoreTarget, readOnly: boolean, code = CODE): JsQueryRun {
  return {
    id: ++runSeq,
    target,
    code,
    readOnly,
    status: 'running',
    startedAt: Date.UTC(2026, 11, 16, 1, 0, 0),
    endedAt: null,
    reads: 0,
    readUnits: 0,
    writes: 0,
    hasUnknownWrites: false,
    sources: [],
    explains: NO_EXPLAINS,
    isEnterprise: null,
    retrying: null,
    logs: [],
    droppedLogs: 0,
    value: null,
    error: null,
  }
}

function failed(run: JsQueryRun, error: JsQueryError): JsQueryRun {
  return { ...run, status: 'error', endedAt: run.startedAt + 120, error }
}

function finished(run: JsQueryRun, value: JsValue): JsQueryRun {
  return { ...run, status: 'done', endedAt: run.startedAt + 120, value }
}

/**
 * Renders the Script screen of a new database (different in each test, so that the module state of the screen does not
 * mix).
 */
async function showScreen(code = CODE) {
  const target = { projectId: 'demo', databaseId: `db${++databaseSeq}` }

  rememberJsQueryCode(keyOf(target), code)
  setJsQueryScreenTarget(target)

  const { container } = await mountChart(<JsQueryScreen />)

  return { target, container }
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing element')
  }

  return value
}

function runButton(root: ParentNode): HTMLButtonElement {
  return must(root.querySelector<HTMLButtonElement>('button.jq-run'))
}

function stateText(root: ParentNode): string {
  return must(root.querySelector('.jq-state')).textContent ?? ''
}

function logTexts(root: ParentNode): string[] {
  return [...root.querySelectorAll('.jq-log li span')].map((span) => span.textContent ?? '')
}

beforeEach(() => {
  fakeBrowser.reset()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  resetProjectPlanForTest()
  mocks.runs.clear()
  mocks.startJsQueryRun
    .mockReset()
    .mockImplementation((options: { target: FirestoreTarget; readOnly: boolean; code: string }) => {
      const run = runningRun(options.target, options.readOnly, options.code)

      publish(options.target, run)

      return run
    })
  mocks.stopJsQueryRun.mockReset()
  mocks.google.current = googleState({})
  mocks.replaced.length = 0
  mocks.marks = null
  mocks.selected = []
  mocks.editor = null
  resetShownChartSource()
  resetChartState()
  resetJsGeminiForTest()
  resetSchemaStoreForTest()
  resetSchemaScanForTest()
})

afterEach(async () => {
  await unmountCharts()
  viewed.uis = []
  resetExplainTrackForTest()
  setJsQueryScreenTarget(null)
  resetProjectPlanForTest()
  setPlanDialogOpener(null)
  setUrl('about:blank')
})

describe('script run button', () => {
  it('in a blocked project asks for the plan dialog and neither runs nor asks Google', async () => {
    const openPlan = vi.fn()
    const connect = vi.fn(async () => true)

    await givenPlan('locked')
    setPlanDialogOpener(openPlan)
    mocks.google.current = googleState({ status: 'scope', account: null, connect })

    const { container } = await showScreen()

    await click(runButton(container))
    await click(must(container.querySelector('.fake-mod-enter')))

    expect(openPlan).toHaveBeenCalledTimes(2)
    expect(openPlan).toHaveBeenCalledWith({ feature: 'script', access: 'locked' })
    expect(mocks.startJsQueryRun).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    expect(container.querySelector('.jq-res')).toBeNull()
  })

  it('runs the editor code on the shown database, read-only at first, as the ready account, and stops it', async () => {
    await givenPlan('free')

    const { target, container } = await showScreen()

    expect(runButton(container).textContent).toBe('Run')
    expect(must(container.querySelector('.jq-ro')).getAttribute('aria-checked')).toBe('true')

    await click(runButton(container))

    expect(mocks.startJsQueryRun).toHaveBeenCalledTimes(1)
    expect(mocks.startJsQueryRun).toHaveBeenCalledWith({ code: CODE, target, readOnly: true, account: ACCOUNT })
    expect(runButton(container).textContent).toBe('Stop')
    expect(stateText(container)).toContain('Running')

    await click(runButton(container))

    expect(mocks.stopJsQueryRun).toHaveBeenCalledWith(target)
    expect(mocks.startJsQueryRun).toHaveBeenCalledTimes(1)
  })

  it('without Firestore access asks for it with the console account first, then runs once it is granted', async () => {
    const connect = vi.fn(async () => true)

    await givenPlan('free')
    mocks.google.current = googleState({ status: 'scope', account: null, connect })

    const { target, container } = await showScreen()

    expect(runButton(container).textContent).toBe('Allow access and run')

    await click(runButton(container))
    await flushAsync()

    expect(connect).toHaveBeenCalledWith(ACCOUNT)
    expect(mocks.startJsQueryRun).not.toHaveBeenCalled()

    await setGoogle(googleState({ status: 'ready', account: ACCOUNT }))

    expect(mocks.startJsQueryRun).toHaveBeenCalledTimes(1)
    expect(mocks.startJsQueryRun).toHaveBeenCalledWith({ code: CODE, target, readOnly: true, account: ACCOUNT })
  })

  it('does not run when the consent is turned down', async () => {
    const connect = vi.fn(async () => false)

    await givenPlan('free')
    mocks.google.current = googleState({ status: 'consent', account: null, connect })

    const { container } = await showScreen()

    await click(runButton(container))
    await flushAsync()
    await setGoogle(googleState({ status: 'ready', account: ACCOUNT }))

    expect(connect).toHaveBeenCalledTimes(1)
    expect(mocks.startJsQueryRun).not.toHaveBeenCalled()
  })

  it('after a read-only refusal offers turning read-only off, and runs again writable', async () => {
    await givenPlan('free')

    const { target, container } = await showScreen()

    await click(runButton(container))
    await publishNow(target, failed(mocks.startJsQueryRun.mock.results[0]?.value, { kind: 'readOnly' }))

    expect(stateText(container)).toBe('Read-only, so nothing was written')

    const rerun = must(container.querySelector<HTMLButtonElement>('button.jq-act'))

    expect(rerun.textContent).toBe('Turn off read-only and run again')

    await click(rerun)

    expect(must(container.querySelector('.jq-ro')).getAttribute('aria-checked')).toBe('false')
    expect(mocks.startJsQueryRun).toHaveBeenCalledTimes(2)
    expect(mocks.startJsQueryRun.mock.calls[1]?.[0]).toMatchObject({ readOnly: false })
  })
})

describe('script errors', () => {
  it('a syntax error opens the log tab with the editor position', async () => {
    await givenPlan('free')

    const { target, container } = await showScreen()

    await click(runButton(container))
    await publishNow(
      target,
      failed(mocks.startJsQueryRun.mock.results[0]?.value, {
        kind: 'syntax',
        message: "SyntaxError: Unexpected token ';'",
        line: 2,
        column: 11,
      }),
    )

    expect(stateText(container)).toBe('Syntax error·line 2')
    expect(must(container.querySelector('.jq-tab.on')).textContent).toContain('Logs')
    expect(logTexts(container)).toEqual(["SyntaxError: Unexpected token ';' (2:11)"])
  })

  it('an exception shows its stack at editor positions', async () => {
    await givenPlan('free')

    const { target, container } = await showScreen()

    await click(runButton(container))
    await publishNow(
      target,
      failed(mocks.startJsQueryRun.mock.results[0]?.value, {
        kind: 'exception',
        name: 'TypeError',
        message: 'boom',
        code: null,
        line: 2,
        stack: ['TypeError: boom', '    at code:2:7', '    at main (code:5:3)'].join('\n'),
        indexUrl: null,
      }),
    )

    expect(stateText(container)).toBe('Error·TypeError: boom·line 2')
    expect(logTexts(container)).toEqual(['TypeError: boom\n    at 2:7\n    at main (5:3)'])
  })

  it('an IAM refusal names its code, and a missing grant says permission denied alone', async () => {
    await givenPlan('free')

    const { target, container } = await showScreen()

    await click(runButton(container))

    const started = mocks.startJsQueryRun.mock.results[0]?.value
    const message = '7 PERMISSION_DENIED: Missing or insufficient permissions.'

    await publishNow(
      target,
      failed(started, {
        kind: 'exception',
        name: 'Error',
        message,
        code: 'PERMISSION_DENIED',
        line: 1,
        stack: `Error: ${message}\n    at code:1:20`,
        indexUrl: null,
      }),
    )

    expect(stateText(container)).toBe('Permission denied·PERMISSION_DENIED')
    expect(logTexts(container)).toEqual([`Error: ${message}\n    at 1:20`])

    await publishNow(target, failed(started, { kind: 'google', code: GOOGLE_API_ERRORS.consentRequired, detail: '' }))

    expect(stateText(container)).toBe('Permission denied')
  })

  it('a name the runner lacks gets a log row with its line', async () => {
    await givenPlan('free')

    const { target, container } = await showScreen()

    await click(runButton(container))
    await publishNow(
      target,
      failed(mocks.startJsQueryRun.mock.results[0]?.value, { kind: 'unavailable', name: 'onSnapshot', line: 1 }),
    )

    expect(stateText(container)).toBe('onSnapshot is not available')
    expect(logTexts(container)).toEqual(['onSnapshot is not available\n    at 1'])
  })

  /** A run in progress ends with this error. */
  async function failWith(error: JsQueryError, counts: Partial<Pick<JsQueryRun, 'reads' | 'writes'>> = {}) {
    await givenPlan('free')

    const shown = await showScreen()

    await click(runButton(shown.container))
    await publishNow(shown.target, failed({ ...mocks.startJsQueryRun.mock.results[0]?.value, ...counts }, error))

    return shown
  }

  const BOOM: JsQueryError = {
    kind: 'exception',
    name: 'Error',
    message: 'boom',
    code: null,
    line: 3,
    stack: 'Error: boom\n    at code:3:7',
    indexUrl: null,
  }

  it('keeps the numbers read and written when it fails while writing, and shows none written when nothing was', async () => {
    const { target, container } = await failWith(BOOM, { reads: 1, writes: 7 })
    const run = runOf(target)

    expect(stateText(container)).toBe('Error·Error: boom·line 3·1 read·7 writes')

    await publishNow(target, failed(run, { kind: 'exit', code: 1 }))
    expect(stateText(container)).toContain('·1 read·7 writes')

    await publishNow(target, failed(run, { kind: 'google', code: GOOGLE_API_ERRORS.consentRequired, detail: '' }))
    expect(stateText(container)).toBe('Permission denied·1 read·7 writes')

    await publishNow(target, failed({ ...run, writes: 0 }, BOOM))
    expect(stateText(container)).toBe('Error·Error: boom·line 3')

    await publishNow(target, failed({ ...run, writes: 0, hasUnknownWrites: true }, BOOM))
    expect(stateText(container)).toBe('Error·Error: boom·line 3·1 read·writes unknown')
  })

  it('offers to create a missing index or to view the status of one being built, also when wrapped and rethrown', async () => {
    const url = 'https://console.firebase.google.com/v1/r/project/demo/firestore/indexes?create_composite=x'
    const missing = `9 FAILED_PRECONDITION: The query requires an index. You can create it here: ${url}`
    const building = `9 FAILED_PRECONDITION: The query requires an index. That index is currently building and cannot be used yet. See its status here: ${url}`
    const index = { ...BOOM, message: missing, code: 'FAILED_PRECONDITION', stack: `Error: ${missing}`, indexUrl: url }
    const { target, container } = await failWith(index)
    const run = runOf(target)
    const action = () => must(container.querySelector('button.jq-act')).textContent

    expect(stateText(container)).toBe('An index is required')
    expect(action()).toContain('Create index')

    await publishNow(target, failed(run, { ...index, message: building, stack: `Error: ${building}` }))
    expect(stateText(container)).toBe('The index is being built')
    expect(action()).toContain('View index')

    await publishNow(
      target,
      failed(run, { ...index, message: 'wrapped', stack: `Error: wrapped\nCaused by: Error: ${building}` }),
    )
    expect(stateText(container)).toBe('The index is being built')
  })

  it('shows our wording instead of internal codes and browser text, in the status line and the log', async () => {
    const google = (code: string, detail = ''): JsQueryError => ({ kind: 'google', code, detail })
    const crashed = (message: string): JsQueryError => ({ kind: 'crashed', message })
    const { target, container } = await failWith({ kind: 'unsettled' })
    const run = runOf(target)

    expect(stateText(container)).toBe('An await never finishes')
    expect(logTexts(container)).toEqual(['An await never finishes'])

    const cases: [JsQueryError, string][] = [
      [google(GOOGLE_API_ERRORS.projectLimit, 'other-project'), 'Not the active project'],
      [google(GOOGLE_API_ERRORS.projectUnclaimed), 'Not the active project'],
      [google(GOOGLE_API_ERRORS.unreachable), 'Could not reach Google'],
      [google(GOOGLE_API_ERRORS.consentRequired), 'Permission denied'],
      [crashed(''), 'The script runner stopped'],
      [crashed('Error: Extension context invalidated.'), 'The extension was updated. Reload the page'],
      [
        crashed(
          'Error: A listener indicated an asynchronous response by returning true, but the message channel closed',
        ),
        'The script runner stopped',
      ],
    ]

    for (const [error, text] of cases) {
      await publishNow(target, failed(run, error))
      expect(stateText(container)).toBe(text)
      expect(logTexts(container)).toEqual([text])
    }

    await publishNow(target, failed(run, crashed('RangeError: Invalid array length')))
    expect(stateText(container)).toBe('Error·RangeError: Invalid array length')
  })

  it('says it could not connect instead of an internal name when the network never worked', async () => {
    const message = 'Failed to fetch (NETWORK_ERROR)'
    const { container } = await failWith({ ...BOOM, message, code: 'UNAVAILABLE', line: null, stack: '' })

    expect(stateText(container)).toBe('Error·Could not reach Google')
  })
})

describe('logs and status while running', () => {
  const log = (text: string, at = 5): JsQueryLog => ({ level: 'log', text, at })

  const isDimmed = (root: ParentNode) => must(root.querySelector('.jq-res')).classList.contains('stale')
  const tabs = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>('.jq-tab')]
  const openTab = (root: ParentNode) => must(root.querySelector('.jq-tab.on')).textContent

  async function started() {
    await givenPlan('free')

    const shown = await showScreen()

    await click(runButton(shown.container))

    return { ...shown, run: runOf(shown.target) }
  }

  it('first run: the card appears on the Logs tab with the first log line, and lines are added as they come', async () => {
    const { target, container, run } = await started()

    expect(container.querySelector('.jq-res')).toBeNull()

    await publishNow(target, { ...run, logs: [log('a')] })
    expect(openTab(container)).toBe('Logs1')
    expect(logTexts(container)).toEqual(['a'])
    expect(isDimmed(container)).toBe(false)

    await publishNow(target, { ...run, logs: [log('a'), log('b')] })
    expect(logTexts(container)).toEqual(['a', 'b'])

    await click(must(tabs(container)[0]))
    expect(openTab(container)).toBe('Results')
    expect(container.querySelector('.jq-res')?.textContent).not.toContain('No return value')
  })

  it('follows down to the last line at the moment of the end when viewing the bottom, and stays put when scrolled up', async () => {
    const { target, container, run } = await started()
    const scrolled: number[] = []

    await publishNow(target, { ...run, logs: [log('a')] })

    const list = must(container.querySelector('.jq-log'))

    Object.defineProperties(list, {
      scrollHeight: { get: () => 500 },
      clientHeight: { get: () => 100 },
      scrollTop: { get: () => scrolled.at(-1) ?? 0, set: (top: number) => scrolled.push(top) },
    })

    await publishNow(target, finished({ ...run, logs: [log('a'), log('b')] }, 42))
    expect(scrolled).toEqual([500])

    await click(must(tabs(container)[0]))
    await click(must(tabs(container)[1]))
    expect(scrolled).toEqual([500])
  })

  it('run again: the Logs tab belongs to the new run from its first line, and the Results tab dims the earlier result', async () => {
    const { target, container, run } = await started()

    await publishNow(target, finished({ ...run, logs: [log('old')] }, 42))
    await click(runButton(container))

    const next = runOf(target)

    await publishNow(target, { ...next, logs: [log('new')] })
    expect(openTab(container)).toBe('Results')
    expect(container.querySelector('.jq-res')?.textContent).toContain('42')
    expect(isDimmed(container)).toBe(true)

    await click(must(tabs(container)[1]))
    expect(logTexts(container)).toEqual(['new'])
    expect(isDimmed(container)).toBe(false)
  })

  it('while retrying after a refusal by Google, shows the name of the refusal next to Running, and removes it on success', async () => {
    const { target, container, run } = await started()

    await publishNow(target, { ...run, retrying: 'RESOURCE_EXHAUSTED' })
    expect(stateText(container)).toContain('·RESOURCE_EXHAUSTED')

    await publishNow(target, { ...run, retrying: 'NETWORK_ERROR' })
    expect(stateText(container)).toContain('·Could not reach Google')

    await publishNow(target, { ...run, retrying: null })
    expect(stateText(container)).not.toContain('RESOURCE_EXHAUSTED')
    expect(stateText(container)).not.toContain('Could not reach Google')
  })
})

// 2026-12-19 query explain, stage 2: the third tab of the result card. What the rows look like is covered by
// test/jsQuery.explain.render.test.tsx. This looks at the tab and its badge, which run is drawn while running, and
// which tab is open afterwards.
describe('Query explain tab', () => {
  const BASE = 'https://firestore.googleapis.com/v1/projects/demo/databases/db/documents'
  const request = (collection: string) => ({
    url: `${BASE}:runQuery?$alt=json%3Benum-encoding=int`,
    method: 'POST',
    headers: {},
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }] } }),
  })
  const response = {
    status: 200,
    headers: {},
    body: JSON.stringify([
      {
        document: {},
        explainMetrics: {
          planSummary: { indexesUsed: [{ query_scope: 'Collection', properties: '(__name__ ASC)' }] },
          executionStats: { resultsReturned: '1', executionDuration: '0.004s', readOperations: '1' },
        },
      },
    ]),
  }
  /** The rows of a run that sent one query per collection. */
  const explainsOf = (...collections: string[]): JsQueryExplains =>
    collections.reduce((explains, collection, index) => {
      const sent = request(collection)

      return addExplainEntry(explains, must(explainEntryOf(index + 1, sent, response, countsOf(sent, response))))
    }, NO_EXPLAINS)

  const isDimmed = (root: ParentNode) => must(root.querySelector('.jq-res')).classList.contains('stale')
  const tabs = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>('.jq-tab')]
  const openTab = (root: ParentNode) => must(root.querySelector('.jq-tab.on')).textContent
  const paths = (root: ParentNode) => [...root.querySelectorAll('.qx-path')].map((path) => path.textContent)

  async function started() {
    await givenPlan('free')

    const shown = await showScreen()

    await click(runButton(shown.container))

    return { ...shown, run: runOf(shown.target) }
  }

  it('the third tab after Results and Logs: the badge is the number of requests, and the tab opened at the end stays the same', async () => {
    const { target, container, run } = await started()

    await publishNow(target, finished({ ...run, explains: explainsOf('orders', 'users') }, 42))

    expect(tabs(container).map((tab) => tab.textContent)).toEqual(['Results', 'Logs', 'Query explain2'])
    expect(openTab(container)).toBe('Results')

    await click(must(tabs(container)[2]))

    expect(openTab(container)).toBe('Query explain2')
    expect(must(tabs(container)[2]).getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.jq-head')?.textContent).toBe('Query explain2 requests')
    expect(paths(container)).toEqual(['orders', 'users'])
  })

  it('no badge when no request was sent, and the tab says No queries sent', async () => {
    const { target, container, run } = await started()

    await publishNow(target, finished(run, 42))
    await click(must(tabs(container)[2]))

    expect(openTab(container)).toBe('Query explain')
    expect(container.querySelector('.jq-none')?.textContent).toBe('No queries sent')
  })

  it('first run: the card appears with the first request, and the badge counts up the requests', async () => {
    const { target, container, run } = await started()

    expect(container.querySelector('.jq-res')).toBeNull()

    await publishNow(target, { ...run, explains: explainsOf('orders') })
    expect(tabs(container).map((tab) => tab.textContent)).toEqual(['Results', 'Logs', 'Query explain1'])
    // The open tab is Results, which is still empty.
    expect(openTab(container)).toBe('Results')
    expect(container.querySelector('.jq-res')?.textContent).not.toContain('No return value')

    await publishNow(target, { ...run, explains: explainsOf('orders', 'users') })
    expect(must(tabs(container)[2]).textContent).toBe('Query explain2')

    await click(must(tabs(container)[2]))
    expect(paths(container)).toEqual(['orders', 'users'])
    expect(isDimmed(container)).toBe(false)
  })

  it('run again: the tab follows the current run from the start, and stays open afterwards if it was being viewed', async () => {
    const { target, container, run } = await started()

    await publishNow(target, finished({ ...run, explains: explainsOf('old') }, 42))
    await click(must(tabs(container)[2]))
    expect(paths(container)).toEqual(['old'])

    await click(runButton(container))

    const next = runOf(target)

    // Before a response arrives: an empty tab, not the rows of the earlier run, and not dimmed.
    expect(must(tabs(container)[2]).textContent).toBe('Query explain')
    expect(paths(container)).toEqual([])
    expect(container.querySelector('.jq-none')?.textContent).toBe('')
    expect(isDimmed(container)).toBe(false)

    await publishNow(target, { ...next, explains: explainsOf('orders') })
    expect(paths(container)).toEqual(['orders'])
    expect(isDimmed(container)).toBe(false)

    await publishNow(target, finished({ ...next, explains: explainsOf('orders', 'users') }, 7))
    expect(openTab(container)).toBe('Query explain2')
    expect(paths(container)).toEqual(['orders', 'users'])
  })

  it('the Results tab keeps the earlier result dimmed while running, and only the badge has the number of the current run', async () => {
    const { target, container, run } = await started()

    await publishNow(target, finished({ ...run, explains: explainsOf('a', 'b', 'c') }, 42))
    await click(runButton(container))
    await publishNow(target, { ...runOf(target), explains: explainsOf('orders') })

    expect(openTab(container)).toBe('Results')
    expect(isDimmed(container)).toBe(true)
    expect(must(tabs(container)[2]).textContent).toBe('Query explain1')
  })

  it('the Query explain tab being viewed stays open when the first log line arrives', async () => {
    const { target, container, run } = await started()

    await publishNow(target, { ...run, explains: explainsOf('orders') })
    await click(must(tabs(container)[2]))
    await publishNow(target, {
      ...run,
      explains: explainsOf('orders'),
      logs: [{ level: 'log', text: 'a', at: 5 }],
    })

    expect(openTab(container)).toBe('Query explain1')
  })

  // Stage 3 (2026-12-19): one `script_explain` of `ui_view` when the tab shows that run. Once per run.
  it('one script_explain when the tab is opened: switching tabs does not send it again, and running again with the tab open sends another', async () => {
    const explainViews = () => viewed.uis.filter(([ui]) => ui === 'script_explain')
    const { target, container, run } = await started()

    await publishNow(target, finished({ ...run, explains: explainsOf('orders') }, 42))
    expect(explainViews()).toEqual([])

    await click(must(tabs(container)[2]))
    expect(explainViews()).toEqual([['script_explain', { edition: 'unknown' }]])

    await click(must(tabs(container)[0]))
    await click(must(tabs(container)[2]))
    expect(explainViews()).toHaveLength(1)

    await click(runButton(container))
    await publishNow(target, finished({ ...runOf(target), isEnterprise: true, explains: explainsOf('users') }, 7))
    expect(explainViews()).toHaveLength(2)
  })

  it('the columns are named Read units and Latency on an Enterprise database', async () => {
    const { target, container, run } = await started()

    await publishNow(target, finished({ ...run, isEnterprise: true, explains: explainsOf('orders') }, 42))
    await click(must(tabs(container)[2]))

    expect([...container.querySelectorAll('.qx-th > span')].slice(3).map((cell) => cell.textContent)).toEqual([
      'Read units',
      'Latency',
    ])
  })
})

// 2026-12-19 query explain, stage 1: pipelines on Enterprise are billed in read units. They are written separately
// instead of being added to document reads (only those present).
describe('reads and read units', () => {
  async function doneWith(rest: Partial<JsQueryRun>) {
    await givenPlan('free')

    const shown = await showScreen()

    await click(runButton(shown.container))
    await publishNow(shown.target, finished({ ...mocks.startJsQueryRun.mock.results[0]?.value, ...rest }, 1))
    await flushAsync()

    return stateText(shown.container)
  }

  it('reads only: read units are not written', async () => {
    expect(await doneWith({ reads: 5 })).toBe('Done·0.12s·5 reads·0 writes')
  })

  it('read units only: reads are not written', async () => {
    expect(await doneWith({ readUnits: 41 })).toBe('Done·0.12s·41 read units·0 writes')
  })

  it('both: written separately', async () => {
    expect(await doneWith({ reads: 1, readUnits: 1 })).toBe('Done·0.12s·1 read·1 read unit·0 writes')
  })

  it('0 reads when there is neither', async () => {
    expect(await doneWith({})).toBe('Done·0.12s·0 reads·0 writes')
  })
})

describe('script result head', () => {
  const ORDERS: JsValue = {
    $fx: 'querySnapshot',
    size: 2,
    docs: [
      { $fx: 'document', id: 'o2', path: 'orders/o2', exists: true, data: { total: 5, status: 'paid' } },
      { $fx: 'document', id: 'o1', path: 'orders/o1', exists: true, data: { total: 3, status: 'refunded' } },
    ],
  }

  async function finish(value: JsValue) {
    await givenPlan('free')

    const shown = await showScreen()

    await click(runButton(shown.container))
    await publishNow(shown.target, finished(mocks.startJsQueryRun.mock.results[0]?.value, value))
    await flushAsync()

    return shown
  }

  function head(root: ParentNode): Element {
    return must(root.querySelector('.jq-head'))
  }

  function segment(root: ParentNode): string[] {
    return [...head(root).querySelectorAll('.jq-seg button')].map(
      (button) => `${button.textContent}${button.classList.contains('on') ? ' on' : ''}`,
    )
  }

  it('a table result gets export and chart buttons after the count — a single value gets neither', async () => {
    const { target, container } = await finish(ORDERS)

    expect([...head(container).children].map((child) => child.className)).toEqual([
      '',
      'jq-count',
      'wrapper',
      'rc-toggle',
      'jq-seg',
    ])

    await publishNow(target, finished(runningRun(target, true), 42))

    expect(container.querySelector('.jq-head .wrapper')).toBeNull()
    expect(container.querySelector('.jq-head .rc-toggle')).toBeNull()
  })

  it('export writes the result rows to a file', async () => {
    const { container } = await finish(ORDERS)
    const downloads = captureDownloads()

    await click(must(head(container).querySelector('button.primary.export')))
    await flushAsync()

    expect(downloads).toHaveLength(1)
    expect(await downloads[0]?.blob.text()).toBe(
      '\ufeff"Document ID","status","total"\n"o2","paid","5"\n"o1","refunded","3"',
    )
  })

  it('the chart button puts the chart in place of the table, and the table segment brings the table back', async () => {
    const { container } = await finish(ORDERS)

    expect(segment(container)).toEqual(['Table on', 'JSON'])

    await click(must(head(container).querySelector('button.rc-toggle')))

    expect(container.querySelector('.jq-chart .rc')).not.toBeNull()
    expect(container.querySelector('.jq-table')).toBeNull()
    expect(segment(container)).toEqual(['Table', 'JSON'])

    await click(must([...head(container).querySelectorAll('.jq-seg button')][0]))

    expect(container.querySelector('.jq-chart')).toBeNull()
    expect(container.querySelector('.jq-table')).not.toBeNull()
    expect(segment(container)).toEqual(['Table on', 'JSON'])
  })
})

describe('result card: value shapes', () => {
  const T = MESSAGES.en.jsQuery

  async function finish(value: JsValue, sources: JsQueryRun['sources'] = []) {
    await givenPlan('free')

    const shown = await showScreen()

    await click(runButton(shown.container))

    const run = finished({ ...runOf(shown.target), sources }, value)

    await publishNow(shown.target, run)
    await flushAsync()

    return { ...shown, run }
  }

  const missing = (id: string): JsValue => ({
    $fx: 'document',
    id,
    path: `users/${id}`,
    exists: false,
    data: null,
  })

  function cells(root: ParentNode): string[][] {
    return [...root.querySelectorAll('.jq-table tbody tr')].map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? ''),
    )
  }

  function sourceLines(root: ParentNode): string[] {
    return [...root.querySelectorAll('.jq-sources li')].map((line) => line.textContent ?? '')
  }

  it('says that a document is missing in its row, so it can be told from an empty document', async () => {
    const { container } = await finish(
      [{ $fx: 'document', id: 'u1', path: 'users/u1', exists: true, data: { n: 1 } }, missing('nope')],
      [{ path: 'users', kind: 'documents', count: 1 }],
    )

    expect(cells(container)).toEqual([
      ['u1', '1'],
      [`nope${T.missingDocument}`, ''],
    ])
    expect(container.querySelectorAll('.jq-table td.id em')).toHaveLength(1)
    // A document was found, so this is not an empty result.
    expect(container.querySelector('.jq-sources')).toBeNull()
  })

  it('shows the places read when there are only missing documents or the value is null or nothing, and only if some place has 0', async () => {
    const empty: JsQueryRun['sources'] = [{ path: 'users', kind: 'documents', count: 0 }]
    const { target, container, run } = await finish(missing('nope'), empty)
    const line = [`users${T.sources.documents(0)}`]

    expect(sourceLines(container)).toEqual(line)

    await publishNow(target, { ...run, id: ++runSeq, value: null })
    expect(sourceLines(container)).toEqual(line)

    await publishNow(target, { ...run, id: ++runSeq, value: { $fx: 'undefined' } })
    expect(sourceLines(container)).toEqual(line)

    await publishNow(target, {
      ...run,
      id: ++runSeq,
      value: { $fx: 'undefined' },
      sources: [{ path: 'users', kind: 'documents', count: 3 }],
    })
    expect(container.querySelector('.jq-sources')).toBeNull()
    expect(container.textContent).toContain(T.noValue)
  })

  it('tells a place with conditions and a place in another database apart', async () => {
    const { container } = await finish({ $fx: 'querySnapshot', size: 0, docs: [] }, [
      { path: 'users', kind: 'documents', count: 0, filtered: true },
      { path: 'users', kind: 'documents', count: 0, database: 'other' },
    ])

    expect(sourceLines(container)).toEqual([`users${T.sources.matching(0)}`, `other/users${T.sources.documents(0)}`])
  })

  it('a short value is shown large, and multi-line or long text is shown as is in a box', async () => {
    const text = JSON.stringify([{ a: 1 }], null, 2)
    const { target, container, run } = await finish(text)

    expect(container.querySelector('.jq-value.long')?.textContent).toBe(text)

    await publishNow(target, { ...run, id: ++runSeq, value: 42 })
    expect(container.querySelector('.jq-value')?.className).toBe('jq-value')

    await publishNow(target, { ...run, id: ++runSeq, value: { $fx: 'collectionReference', path: 'users' } })
    expect(container.querySelector('.jq-value')?.textContent).toBe('CollectionReference(users)')
  })

  it('the screen survives a value of an unknown shape', async () => {
    const { container } = await finish({ $fx: 'querySnapshot' } as unknown as JsValue)

    expect(container.querySelector('button.jq-run')).not.toBeNull()
    expect(container.querySelector('.jq-json')).not.toBeNull()
  })

  it('does not redraw the cells of the earlier result while the next run is running', async () => {
    let drawn = 0
    const cell = {
      get x() {
        drawn += 1

        return 1
      },
    }
    const { target, container } = await finish([{ cell }])
    const before = drawn

    expect(before).toBeGreaterThan(0)

    const next = runningRun(target, true)

    await publishNow(target, next)
    await publishNow(target, { ...next, reads: 10 })
    await publishNow(target, { ...next, reads: 20 })

    expect(stateText(container)).toContain('20')
    expect(drawn).toBe(before)
  })
})

/**
 * The console's rail button and Gemini panel (chat screen), attached next to the screen. Sending draws the user's line
 * as plain text.
 */
function mountGeminiPanel() {
  const rail = document.createElement('button')
  const modal = document.createElement('helios-modal')

  rail.dataset.testId = 'chatButton'
  modal.innerHTML = '<fire-m3-sidebar class="is-closed"><div class="screen"></div></fire-m3-sidebar>'
  document.body.append(rail, modal)

  const sidebar = modal.querySelector('fire-m3-sidebar') as HTMLElement
  const screen = sidebar.querySelector('.screen') as HTMLElement

  rail.addEventListener('click', () => {
    sidebar.classList.replace('is-closed', 'is-open')
    screen.innerHTML =
      '<div class="messages"></div><fire-helios-input><textarea name="message"></textarea>' +
      '<button data-test-id="sendMessageButton"></button></fire-helios-input>'
  })

  return {
    prompt: () => screen.querySelector('textarea')?.value ?? null,
    /** The user sends, and Gemini finishes its answer. */
    answer: (html: string) => {
      const user = document.createElement('fire-helios-message')
      const system = document.createElement('fire-helios-message')
      const prompt = screen.querySelector('textarea')?.value ?? ''

      user.innerHTML = '<div class="helios-message is-user"><div class="helios-response"><p></p></div></div>'
      ;(user.querySelector('p') as HTMLElement).textContent = prompt
      system.innerHTML = `<div class="helios-message is-system"><div class="helios-response">${html}</div></div>`
      screen.querySelector('.messages')?.append(user, system)
    },
    remove: () => {
      rail.remove()
      modal.remove()
    },
  }
}

function pill(root: ParentNode): HTMLInputElement {
  return must(root.querySelector<HTMLInputElement>('.jq-ask input'))
}

async function press(input: HTMLInputElement) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

describe('script Gemini pill', () => {
  it('asks with the editor code and the words — Enterprise adds db.pipeline() — and the answer replaces the code', async () => {
    await givenPlan('free', 'ENTERPRISE')

    const { container } = await showScreen()
    const panel = mountGeminiPanel()

    try {
      vi.useFakeTimers()
      await changeValue(pill(container), 'totals per customer')
      await press(pill(container))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })

      const prompt = panel.prompt() ?? ''

      expect(prompt).toContain('- This is an Enterprise database, so db.pipeline() can be used too.')
      expect(prompt).toContain(`Current code:\n${CODE}\n\nRequest: totals per customer`)
      expect(pill(container).readOnly).toBe(true)
      expect(must(container.querySelector('.jq-ask-line')).textContent).toBe('Waiting for Gemini…')

      panel.answer('<fire-code-block><div class="fire-code-block">return 42</div></fire-code-block>')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })

      expect(mocks.replaced).toEqual(['return 42'])
      expect(pill(container).value).toBe('')
      expect(container.querySelector('.jq-ask-line')).toBeNull()
    } finally {
      vi.useRealTimers()
      panel.remove()
    }
  })

  it('a code-less answer leaves the words with a line under the pill', async () => {
    await givenPlan('free')

    const { container } = await showScreen()
    const panel = mountGeminiPanel()

    try {
      vi.useFakeTimers()
      await changeValue(pill(container), 'send a welcome mail')
      await press(pill(container))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })

      expect(panel.prompt()).not.toContain('db.pipeline()')

      panel.answer('<p>Firestore code can’t send mail.</p>')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })

      expect(mocks.replaced).toEqual([])
      expect(pill(container).value).toBe('send a welcome mail')
      expect(must(container.querySelector('.jq-ask-line.err')).textContent).toBe('Couldn’t write the code')
    } finally {
      vi.useRealTimers()
      panel.remove()
    }
  })

  it('does not ask when the code is too long: the editor and the panel stay as they are, with the reason below the field', async () => {
    await givenPlan('free')

    const { container } = await showScreen(`return '${'a'.repeat(11_000)}'`)
    const panel = mountGeminiPanel()

    try {
      vi.useFakeTimers()
      await changeValue(pill(container), 'sort the result by name')
      await press(pill(container))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })

      expect(panel.prompt() ?? '').toBe('')
      expect(mocks.replaced).toEqual([])
      expect(pill(container).value).toBe('sort the result by name')
      expect(pill(container).readOnly).toBe(false)
      expect(must(container.querySelector('.jq-ask-line.err')).textContent).toBe(
        'The code is too long to send to Gemini',
      )
    } finally {
      vi.useRealTimers()
      panel.remove()
    }
  })

  it('the field stops at the length that goes into the question, so the text shown is sent without being cut', async () => {
    await givenPlan('free')

    const { container } = await showScreen()

    expect(pill(container).maxLength).toBe(2_000)
  })

  it('in a blocked project asks for the plan dialog and does not ask Gemini', async () => {
    await givenPlan('locked')

    const openPlan = vi.fn()

    setPlanDialogOpener(openPlan)

    const { container } = await showScreen()

    await changeValue(pill(container), 'totals')
    await press(pill(container))

    expect(openPlan).toHaveBeenCalledWith({ feature: 'script', access: 'locked' })
    expect(readJsGemini().status).toBe('idle')
  })
})

// Fixing from the code (2026-12-17). Five scenes: asking about an empty result, asking with selected lines, new code,
// `Fix` on an error, and undo. The editor is fake (the real one is in test/jsQuery.editor.render.test.tsx).
describe('fixing from the code', () => {
  const COUNT = [
    "const snap = await db.collection('specialties').get()",
    '',
    'const counts = {}',
    'for (const doc of snap.docs) {',
    "  counts[doc.id] = (await doc.ref.collection('workers').count().get()).data().count",
    '}',
    'return counts',
  ].join('\n')
  const EXPECTED = COUNT.replace('.get()\n', '.listDocuments()\n')
  const T = MESSAGES.en.jsQuery

  let panel: ReturnType<typeof mountGeminiPanel>

  beforeEach(() => {
    panel = mountGeminiPanel()
  })

  afterEach(() => {
    vi.useRealTimers()
    panel.remove()
  })

  /** The screen after code has been run to the end. From then on time is fake. */
  async function ran(end: (run: JsQueryRun) => JsQueryRun, code = COUNT) {
    await givenPlan('free')

    const shown = await showScreen(code)

    await click(runButton(shown.container))

    const run = mocks.startJsQueryRun.mock.results[0]?.value as JsQueryRun

    await publishNow(shown.target, end(run))
    await flushAsync()
    vi.useFakeTimers()

    return shown
  }

  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })

  async function askFor(container: ParentNode, words: string) {
    await changeValue(pill(container), words)
    await press(pill(container))
    await tick()
  }

  async function answer(code: string) {
    const html = code
      .split('\n')
      .filter((line) => line !== '')
      .join('<br>')

    panel.answer(`<fire-code-block><div class="fire-code-block">${html}</div></fire-code-block>`)
    await tick()
  }

  const act_ = (root: ParentNode) => root.querySelector<HTMLButtonElement>('.jq-bar .jq-act')
  const isStale = (root: ParentNode) => must(root.querySelector('.jq-res')).classList.contains('stale')

  const empty = (run: JsQueryRun) => ({
    ...finished(run, {}),
    sources: [{ path: 'specialties', kind: 'documents' as const, count: 0 }],
  })

  it('the places read and their counts appear below an empty result: asking includes the last run, only changed lines are marked, and the earlier result is dimmed', async () => {
    const { container } = await ran(empty)

    expect(must(container.querySelector('.jq-sources')).textContent).toBe('specialties0 documents')

    await askFor(container, 'why is it empty?')

    const prompt = panel.prompt() ?? ''

    expect(prompt).toContain(
      [T.gemini.prompt.lastRun, 'Result: empty object', 'Read: specialties 0 documents', '', 'Request: why'].join('\n'),
    )
    expect(prompt).toContain(`- ${T.gemini.prompt.change}\n- ${T.gemini.prompt.decline}`)

    await answer(EXPECTED)

    // The blank line left out of the question is back.
    expect(mocks.replaced).toEqual([EXPECTED])
    expect(mocks.marks).toEqual({ added: [1], removed: [{ line: 1, text: COUNT.split('\n')[0] }] })
    expect(stateText(container)).toBe('1 line changed')
    expect(isStale(container)).toBe(true)
    expect(pill(container).value).toBe('')

    // Running removes the marks.
    await click(runButton(container))
    expect(mocks.startJsQueryRun.mock.calls[1]?.[0]).toMatchObject({ code: EXPECTED })
    expect(mocks.marks).toBeNull()
    expect(act_(container)).toBeNull()
  })

  it('undo gives the earlier code and the earlier result, and a follow-up question includes the earlier request', async () => {
    const { container } = await ran(empty)

    await askFor(container, 'count workers')
    await answer(EXPECTED)
    await askFor(container, 'sort by name')

    // This code has not been run yet, so there is no last run, only the earlier request.
    expect(panel.prompt()).toContain('return counts\n\nEarlier request: count workers\n\nRequest: sort by name')
    expect(panel.prompt()).not.toContain(T.gemini.prompt.lastRun)
    await act(async () => {
      must(container.querySelector<HTMLButtonElement>('.jq-send.stop')).click()
    })

    await click(must(act_(container)))

    expect(mocks.replaced.at(-1)).toBe(COUNT)
    expect(stateText(container)).toContain('Done')
    expect(isStale(container)).toBe(false)
  })

  it('an answer that changes almost everything is new code, without marking lines', async () => {
    const { container } = await ran((run) => finished(run, { a: 1 }))

    expect(container.querySelector('.jq-sources')).toBeNull()

    await askFor(container, 'reservations per month')
    await answer("const all = await db.collection('reservations').get()\nreturn all.size")

    expect(mocks.marks).toBeNull()
    expect(stateText(container)).toBe('New code')
    expect(act_(container)?.textContent).toBe('Undo')
  })

  it('selected lines are attached before the field and their text is included in the question, and × clears them', async () => {
    const { container } = await ran((run) => finished(run, { a: 1 }))

    mocks.selected = COUNT.split('\n').slice(3, 5)
    await act(async () => mocks.editor?.onLines({ from: 4, to: 5 }))

    expect(must(container.querySelector('.jq-lines')).textContent).toBe('Lines 4–5')

    await askFor(container, 'skip zeros')

    expect(panel.prompt()).toContain(`- ${T.gemini.prompt.selectedOnly}`)
    expect(panel.prompt()).not.toContain(T.gemini.prompt.decline)
    expect(panel.prompt()).toContain(`${T.gemini.prompt.selected}\nfor (const doc of snap.docs) {\n  counts[doc.id]`)
    // While asking, the lines asked about are shown without the ×.
    expect(must(container.querySelector('.jq-lines')).querySelector('button')).toBeNull()

    await act(async () => {
      must(container.querySelector<HTMLButtonElement>('.jq-send.stop')).click()
    })
    await click(must(container.querySelector<HTMLButtonElement>('.jq-lines button')))
    expect(container.querySelector('.jq-lines')).toBeNull()
  })

  it('error: Fix is on that line of the editor when the line is known, otherwise in the toolbar. It asks without anything written by the user', async () => {
    const error = (line: number | null): JsQueryError => ({
      kind: 'exception',
      name: 'TypeError',
      message: 'snap.data is not a function',
      code: null,
      line,
      stack: '',
      indexUrl: null,
    })
    const { target, container } = await ran((run) => failed(run, error(1)))

    expect(mocks.editor?.mark).toEqual({ line: 1, column: null })
    expect(act_(container)).toBeNull()

    await act(async () => mocks.editor?.fix?.onFix())
    await tick()

    expect(panel.prompt()).toContain(
      "Error: TypeError: snap.data is not a function (const snap = await db.collection('specialties').get())",
    )
    expect(panel.prompt()).toContain('Request: Fix the error')
    expect(mocks.editor?.fix?.isDisabled).toBe(true)

    await act(async () => {
      must(container.querySelector<HTMLButtonElement>('.jq-send.stop')).click()
    })
    await publishNow(target, failed(runningRun(target, true, COUNT), error(null)))

    expect(mocks.editor?.fix).toBeNull()
    expect(act_(container)?.textContent).toBe('Fix')

    // Edited code is not the code of that run.
    await act(async () => mocks.editor?.onChange(`${COUNT}\n`))
    expect(act_(container)).toBeNull()
  })

  it('a permission error has no Fix, because it is not about the code', async () => {
    const { container } = await ran((run) =>
      failed(run, {
        kind: 'exception',
        name: 'Error',
        message: 'Missing or insufficient permissions.',
        code: 'PERMISSION_DENIED',
        line: 1,
        stack: '',
        indexUrl: null,
      }),
    )

    expect(mocks.editor?.fix ?? null).toBeNull()
    expect(container.textContent).not.toContain('Fix')
  })

  it('an answer that there is nothing to fix is not an error, and the code and the result stay as they are', async () => {
    const { container } = await ran(empty)

    await askFor(container, 'is this right?')
    panel.answer('<p>specialties has no documents.</p>')
    await tick()

    const line = must(container.querySelector('.jq-ask-line'))

    expect(line.textContent).toBe('Answered without code')
    expect(line.classList.contains('err')).toBe(false)
    expect(mocks.replaced).toEqual([])
    expect(isStale(container)).toBe(false)
  })

  it('says no lines changed when the answer is the same as the current code, without touching the editor', async () => {
    const { container } = await ran(empty)

    await askFor(container, 'again')
    await answer(COUNT)

    expect(must(container.querySelector('.jq-ask-line')).textContent).toBe('No lines changed')
    expect(mocks.replaced).toEqual([])
  })

  it('also inserts an answer that only fixes indentation: no line marks, but the number of changed lines and Undo appear', async () => {
    const flat = 'if (true) {\nreturn 1\n}'
    const { container } = await ran((run) => finished(run, 1), flat)

    await askFor(container, 'fix the indentation')
    panel.answer(
      '<fire-code-block><div class="fire-code-block">if (true) {<br>&nbsp;&nbsp;return 1<br>}</div></fire-code-block>',
    )
    await tick()

    expect(mocks.replaced).toEqual(['if (true) {\n  return 1\n}'])
    expect(mocks.marks).toEqual({ added: [], removed: [] })
    expect(stateText(container)).toBe('1 line changed')

    await click(must(act_(container)))
    expect(mocks.replaced.at(-1)).toBe(flat)
  })
})

describe('when changing the active project clears the last code (2026-12-16, utils/scriptStorage.ts)', () => {
  it('the open screen is rebuilt and the editor returns to its initial contents', async () => {
    const { container } = await showScreen('return "old"')

    expect(must(container.querySelector('.jq-code')).getAttribute('data-code')).toBe('return "old"')

    await act(async () => {
      resetScriptMemory()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(must(container.querySelector('.jq-code')).getAttribute('data-code')).toBe(
      jsQueryTemplate(viewedCollectionOf(new URL(location.href))),
    )
  })
})

describe('script scan button', () => {
  /**
   * The verdict for `demo` and a fake Firestore: top-level `users` and `logs`, with one document per collection (field
   * `name`). `hold` holds back document reads (the state while scanning). `fail` rejects everything except the edition
   * with that code.
   */
  async function givenFirestore({
    access = 'free',
    fail = null,
    hold = false,
  }: {
    access?: 'free' | 'locked'
    fail?: string | null
    hold?: boolean
  } = {}) {
    let release: () => void = () => {}
    const gate = hold
      ? new Promise<void>((resolve) => {
          release = resolve
        })
      : Promise.resolve()

    setUrl(PROJECT_URL)
    await fakeBrowser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: access === 'free' ? 'demo' : 'other' })

    const sent = stubImportBackground({
      getLicense: () => ({ data: null }),
      googleConnections: signedInAs(ACCOUNT, ['firestore']),
      firestoreRead: async (data: any) => {
        const { request, target } = data

        if (request.op === 'getDatabase') {
          return { data: { account: ACCOUNT, result: { databaseEdition: 'STANDARD' } } }
        }

        if (fail !== null) {
          return { error: { name: 'GoogleApiError', message: fail } }
        }

        if (request.op === 'listCollectionIds') {
          return {
            data: { account: ACCOUNT, result: request.parent === '' ? { collectionIds: ['users', 'logs'] } : {} },
          }
        }

        await gate

        const id = request.structuredQuery.from[0].collectionId
        const name = `projects/demo/databases/${target.databaseId}/documents/${id}/d1`

        return { data: { account: ACCOUNT, result: [{ document: { name, fields: { name: { stringValue: 'x' } } } }] } }
      },
    })

    startProjectPlan()
    await flushAsync()

    return { sent, release: () => release() }
  }

  function scanButton(root: ParentNode): HTMLButtonElement {
    return must(root.querySelector<HTMLButtonElement>('button.jq-scan'))
  }

  function documentReads(sent: { type: string; data?: any }[]) {
    return sent.filter(({ type, data }) => type === 'firestoreRead' && data?.request?.op !== 'getDatabase')
  }

  it('sits right of the Gemini pill as a round icon button — its name and what it does are the tooltip', async () => {
    await givenFirestore()

    const { container } = await showScreen()
    const row = must(container.querySelector('.jq-askrow'))

    expect(row.firstElementChild?.classList.contains('jq-ask')).toBe(true)
    expect(row.lastElementChild).toBe(scanButton(container))
    expect(scanButton(container).getAttribute('aria-label')).toBe('Scan')
    expect(must(container.querySelector('.jq-tip b')).textContent).toBe('Scan')
    expect(must(container.querySelector('.jq-tip')).textContent).toContain(
      'Reads a few documents in each collection to tell Gemini the structure',
    )
    expect(container.querySelector('.jq-tip .last')).toBeNull()
    expect(container.querySelector('.jq-scan-dot')).toBeNull()
  })

  it('scans with the granted account — Scanning N with a stop while it runs, then the last scan ends the tooltip', async () => {
    const { sent, release } = await givenFirestore({ hold: true })
    const { target, container } = await showScreen()

    await click(scanButton(container))
    await flushAsync()

    expect(scanButton(container).classList.contains('scanning')).toBe(true)
    expect(scanButton(container).textContent).toBe('Scanning 2')
    expect(scanButton(container).getAttribute('aria-label')).toBe('Stop scan')

    release()
    await flushAsync(6)

    expect(scanButton(container).classList.contains('scanning')).toBe(false)
    expect(must(container.querySelector('.jq-tip .last')).textContent).toMatch(/^2 collections · \d{2}:\d{2}$/)

    const reads = documentReads(sent)

    expect(reads.length).toBe(5)
    expect(
      reads.every(
        ({ data }) =>
          data.usage === 'script' && data.account === ACCOUNT && data.target.databaseId === target.databaseId,
      ),
    ).toBe(true)
  })

  it('the stop ends the scan where it is', async () => {
    const { sent, release } = await givenFirestore({ hold: true })
    const { container } = await showScreen()

    await click(scanButton(container))
    await flushAsync()
    await click(scanButton(container))
    release()
    await flushAsync(6)

    expect(scanButton(container).classList.contains('scanning')).toBe(false)
    expect(must(container.querySelector('.jq-tip .last')).textContent).toMatch(/^2 collections · /)
    // One top-level list and two document reads that had already gone out. It does not ask for the lists below.
    expect(documentReads(sent).map(({ data }) => data.request.op)).toEqual([
      'listCollectionIds',
      'runQuery',
      'runQuery',
    ])
  })

  it('without Firestore access it is named Allow access and scan, asks with the console account, then scans', async () => {
    const { sent } = await givenFirestore()
    const connect = vi.fn(async () => true)

    mocks.google.current = googleState({ status: 'scope', account: null, connect })

    const { container } = await showScreen()

    expect(scanButton(container).getAttribute('aria-label')).toBe('Allow access and scan')

    await click(scanButton(container))
    await flushAsync()

    expect(connect).toHaveBeenCalledWith(ACCOUNT)
    expect(documentReads(sent)).toEqual([])

    await setGoogle(googleState({}))
    await flushAsync(6)

    expect(documentReads(sent).length).toBe(5)
  })

  it('in a blocked project asks for the plan dialog and does not scan', async () => {
    const { sent } = await givenFirestore({ access: 'locked' })
    const openPlan = vi.fn()

    setPlanDialogOpener(openPlan)

    const { container } = await showScreen()

    await click(scanButton(container))
    await flushAsync()

    expect(openPlan).toHaveBeenCalledWith({ feature: 'script', access: 'locked' })
    expect(documentReads(sent)).toEqual([])
  })

  it('a permission error is a line under the pill', async () => {
    await givenFirestore({ fail: 'PERMISSION_DENIED' })

    const { container } = await showScreen()

    await click(scanButton(container))
    await flushAsync(4)

    expect(must(container.querySelector('.jq-ask-line.err')).textContent).toBe('Permission denied')
    expect(container.querySelector('.jq-tip .last')).toBeNull()
  })

  it('asking Gemini first reads the structure it does not know, then puts the real fields in the question', async () => {
    const { sent } = await givenFirestore()
    const { container } = await showScreen('return 1')
    const panel = mountGeminiPanel()

    try {
      vi.useFakeTimers()
      await changeValue(pill(container), 'count users')
      await press(pill(container))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })

      expect(panel.prompt()).toContain(
        `${MESSAGES.en.jsQuery.gemini.prompt.structure}\n- users: name(string)\n- logs: name(string)\n\nCurrent code:\nreturn 1`,
      )
      expect(
        documentReads(sent).map(({ data }) => [
          data.request.op,
          data.request.structuredQuery?.limit ?? null,
          data.usage,
        ]),
      ).toEqual([
        ['listCollectionIds', null, 'script'],
        ['runQuery', 10, 'script'],
        ['runQuery', 10, 'script'],
        // The collection lists under the first documents.
        ['listCollectionIds', null, 'script'],
        ['listCollectionIds', null, 'script'],
      ])
    } finally {
      vi.useRealTimers()
      panel.remove()
    }
  })

  it('a collection first seen after the last scan puts a dot on the button', async () => {
    await givenFirestore()

    const { target, container } = await showScreen()

    await click(scanButton(container))
    await flushAsync(6)
    expect(container.querySelector('.jq-scan-dot')).toBeNull()

    await act(async () => {
      noteSchemaCollectionIds(`projects/demo/databases/${target.databaseId}`, '', ['fresh'], {
        complete: false,
        now: minuteOf(Date.now()) + 1,
      })
    })

    expect(container.querySelector('.jq-scan-dot')).not.toBeNull()
  })
})
