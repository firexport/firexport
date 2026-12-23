import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'

import { GoogleApiError } from '../../../../utils/googleApi'
import { getMessages, useMessages } from '../../../../utils/i18n/current'
import { readConsoleLang } from '../../i18n'
import { useGoogleAccount } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import { allowInProject, isProjectBlocked, useProjectPlan } from '../../plan/projectPlan'
import { useConsoleDark } from '../../ui/dialog'
import { GeminiSparkIcon, PlayCircleIcon, UndoIcon } from '../../ui/icons'
import { isUserGesture } from '../../ui/userGesture'
import type { GestureEvent } from '../../ui/userGesture'
import { ChartButton } from '../chart/ChartButton'
import { ChartView } from '../chart/ChartView'
import { useChartScope, useShownChartSource } from '../chart/hooks'
import { jsQueryChartScope, jsQueryChartSource } from '../chart/source'
import { setChartView } from '../chart/state'
import { forgetChartShown } from '../chart/track'
import { askExplainGemini, stopExplainGeminiIn } from '../explainGemini/store'
import { schemaForQuestion } from '../schema/question'
import { clearSchemaScanError, readSchemaScan, startSchemaScan, useSchemaScan } from '../schema/scan'
import { compareJsCode } from './changes'
import { clearJsQueryChart, watchJsQueryChart } from './chart'
import {
  flushJsQueryCode,
  isJsQueryReadOnly,
  saveJsQueryCode,
  setJsQueryReadOnly,
  subscribeJsQueryReadOnly,
} from './codeStore'
import {
  askJsGemini,
  browserTimeZone,
  fitsGemini,
  jsGeminiPrompt,
  readJsGemini,
  refuseLongJsCode,
  registerJsGeminiEditor,
  useIsAskingJsGemini,
} from './gemini'
import type { JsCodeLines, JsGeminiEditor, JsGeminiRequest } from './gemini'
import { jsQueryEditionOf } from './edition'
import { scriptExplainQuestion } from './explainAsk'
import type { JsQueryExplainRow } from './explainRows'
import { JsQueryEditor } from './JsQueryEditor'
import type { JsQueryEditorControl, JsQueryErrorMark } from './JsQueryEditor'
import { JsQueryExportButton, JsQueryExportLayer, useJsQueryExport } from './JsQueryExport'
import { JsQueryGemini } from './JsQueryGemini'
import { JsQueryScan } from './JsQueryScan'
import type { JsQueryExport } from './JsQueryExport'
import { isCodeError, isEmptyResult, lastRunLines, sourcePlace, sourceText } from './lastRun'
import { crashText, exceptionText, googleErrorText, isInactiveProject, isIndexBuilding } from './errorWords'
import { editorStack, isLongText, jsonTokens, logClock, presentJsResult, shownCellText, valueText } from './present'
import type { JsResult, JsResultTable } from './present'
import { JsQueryExplain } from './JsQueryExplain'
import type { JsExplainGemini } from './JsQueryExplain'
import type { JsQueryError, JsQueryLogLevel } from './protocol'
import { asksOf, readJsCodeChange, rememberAsk, setJsCodeChange, useJsCodeChange } from './review'
import type { JsCodeChange } from './review'
import { chartTableOf, jsResultRows } from './rows'
import type { JsResultRows } from './rows'
import { jsQueryTemplate, viewedCollectionOf } from './route'
import { jsQueryRunOf, startJsQueryRun, stopJsQueryRun, subscribeJsQueryRuns } from './runner'
import { trackExplainShown, trackSchemaScan } from './track'
import type { JsQueryRun } from './runner'
import { connectSandbox } from './sandboxHost'
import { sourceKey } from './sources'
import type { JsQuerySource } from './sources'
import {
  jsQueryEnteredFrom,
  preloadedJsQueryCode,
  preloadJsQueryCode,
  readJsQueryCodeReset,
  readJsQueryScreenTarget,
  rememberJsQueryCode,
  subscribeJsQueryCodeReset,
  subscribeJsQueryScreenTarget,
} from './screenState'

// The Script screen (2026-12-16, stage 2). It is shown in the data area that the console left empty (gate.tsx).
//
//   Editor card: toolbar (one line of status on the left; the `Read-only` toggle and `Run` on the right) + editor + Gemini field
//                (asks the console's Gemini with the words written and fills the editor with the code of the answer;
//                JsQueryGemini.tsx · gemini.ts. On 2026-12-17 it moved from above the card to right below the code)
//   Result card: appears after the first run (or as soon as logs arrive, even during it). Tabs `Results | Logs`, and the result
//                header row `Run results` · number of rows · `[Export ⋮]` · `[Chart]` · `Table | JSON`
//
// Stage 3 (2026-12-16): the header row of a table result has `[Export ⋮]` (JsQueryExport.tsx, which exports the whole
// result) and the chart button (the chart of console results, chart.ts). While the chart is shown it takes the place of
// the table or JSON, and neither side of `Table | JSON` looks pressed. Pressing one closes the chart and goes to that
// view. A single value or any other object has neither button.
//
// - There is one run per database and it lives in the console tab (runner.ts), so its state is still there after
//   visiting another view. During a run the result card keeps the previous result dimmed (`stale`). The previous result
//   is held here so that it stays when the run changes (`lastFinished`). The `Logs` tab shows the lines of the run in
//   progress as they arrive.
// - An error opens the `Logs` tab. So does a run without a return value that has logs. The original text and stack of
//   the error are added at the end of the Logs tab.
// - **Run**: only for real user input. It first checks the limit of the Free plan (active project, `allowInProject`).
//   Without Firestore access, `[Allow access and run]` in the place of `Run` opens the consent window and runs right
//   after access is given (the same way as the cut-values dialog, CutValuesDialog.tsx).
// - **Scan** (stage 4; JsQueryScan.tsx, schema/scan.ts): the same way as Run. Only for real user input, it first checks
//   the limit of the Free plan, and before access it opens the consent window and scans right after access is given.
//   When it fails, one line below the Gemini field (`Permission denied`).
// - **Fixing from the code** (2026-12-17; header comment of gemini.ts): when the code in the editor is exactly the code
//   just run (`isRunCode`), the last run is attached to the question (lastRun.ts). When the answer arrives, the toolbar
//   says `2 lines changed · Undo` (`New code · Undo` when almost everything changed), the changed lines are marked and
//   the previous result is dimmed. Running or undoing removes this (review.ts). `Fix` is at the end of the line with
//   the error (in the toolbar when the line is unknown). When the result is empty, the places read and their counts are
//   below it.
// - **The question of the Gemini field** carries the structure of the database (schema/question.ts). When it is not
//   enough, a light scan runs before asking (only when access was given).
// - **✦ of query explain** (2026-12-19; header comment of JsQueryExplain.tsx): like Run, it first checks the limit of
//   the Free plan. The question (explainAsk.ts) carries the code of that run, the explanation of that row, and the same
//   structure as the Gemini field. `Fix it this way` takes the same way as an answer of the Gemini field: changed-line
//   marks and Undo, the previous result dimmed, and a scroll up to the editor card. It does not run the code.

type JsQueryMessages = ReturnType<typeof useMessages>['jsQuery']
type ResultTab = 'result' | 'log' | 'explain'
type ResultView = 'table' | 'json'

/** The last finished run of each database, shown dimmed while a new run is in progress. */
const lastFinished = new Map<string, JsQueryRun>()
/**
 * The whole table result of a run (used by export and chart), converted once on first use. null if it is not a table
 * result.
 */
const resultRows = new WeakMap<JsQueryRun, JsResultRows | null>()

const GRANT_STATUSES = new Set<GoogleAccountState['status']>(['none', 'scope', 'consent'])
export function JsQueryScreen() {
  const screen = useSyncExternalStore(subscribeJsQueryScreenTarget, readJsQueryScreenTarget, readJsQueryScreenTarget)
  // When changing the active project deletes the stored code (`resetJsQueryCodeState` in screenState.ts), the screen is
  // rebuilt and the editor starts with its initial contents.
  const codeReset = useSyncExternalStore(subscribeJsQueryCodeReset, readJsQueryCodeReset, readJsQueryCodeReset)

  if (screen === null) {
    return null
  }

  return <JsQueryDatabase key={`${screen.key}:${codeReset}`} targetKey={screen.key} target={screen.target} />
}

function JsQueryDatabase({ targetKey, target }: { targetKey: string; target: JsQueryRun['target'] }) {
  const t = useMessages().jsQuery
  const isDark = useConsoleDark(true)
  const google = useGoogleAccount('firestore')
  const googleRef = useRef(google)
  const run = useSyncExternalStore(
    subscribeJsQueryRuns,
    () => jsQueryRunOf(target),
    () => jsQueryRunOf(target),
  )
  const readOnly = useSyncExternalStore(
    subscribeJsQueryReadOnly,
    () => isJsQueryReadOnly(targetKey),
    () => isJsQueryReadOnly(targetKey),
  )
  const [initialCode, setInitialCode] = useState<string | null>(() => firstCode(targetKey))
  const codeRef = useRef(initialCode ?? '')
  const editorRef = useRef<JsQueryEditorControl | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState<'load' | 'grant' | null>(null)
  const [pendingScan, setPendingScan] = useState<'load' | 'grant' | null>(null)
  const [tab, setTab] = useState<ResultTab>(() => (run === null ? 'result' : tabAfter(run)))
  const [view, setView] = useState<ResultView>('table')
  const [, setTick] = useState(0)
  const [lines, setLines] = useState<JsCodeLines | null>(null)
  const change = useJsCodeChange(targetKey)
  const isAsking = useIsAskingJsGemini()
  const [isRunCode, setIsRunCode] = useState(false)

  googleRef.current = google

  if (run !== null && run.status !== 'running') {
    lastFinished.set(targetKey, run)
  }

  const shown = run !== null && run.status !== 'running' ? run : (lastFinished.get(targetKey) ?? null)
  const isRunning = run?.status === 'running'
  // Logs follow the run in progress. Until its first line arrives they are those of the previous run. The Results tab
  // keeps the previous result dimmed.
  const logged = isRunning && (run.logs.length > 0 || run.droppedLogs > 0) ? run : shown
  const isFirstLog = shown === null && logged !== null
  // Query explain follows the run in progress from the start. Rows appear as responses come back.
  const explained = isRunning ? run : shown
  // On the first run the card appears once there is something to show: the first log line or the first request.
  const carded = logged ?? (isRunning && run.explains.requests > 0 ? run : null)
  const explainedRun = explained ?? carded
  const explainedRef = useRef(explainedRun)

  explainedRef.current = explainedRun
  const database = `projects/${target.projectId}/databases/${target.databaseId}`
  const scan = useSchemaScan(database)
  const chartScope = jsQueryChartScope(database)
  const exporter = useJsQueryExport()
  const result = useMemo(() => (shown?.status === 'done' ? presentJsResult(shown.value) : null), [shown])
  const rowsOf = useCallback(() => (shown === null ? null : rowsOfRun(shown, database)), [shown, database])
  // The chart run of the table result on screen. Rows are first converted when the chart is drawn.
  const chartSource = useMemo(
    () =>
      shown === null || result?.kind !== 'table'
        ? null
        : jsQueryChartSource({
            database,
            runId: shown.id,
            arrivedAt: shown.endedAt ?? shown.startedAt,
            rowCount: result.table.total,
            table: () => chartTableOf(rowsOfRun(shown, database)),
          }),
    [shown, result, database],
  )

  // Set before painting, so that the button and the chart area do not draw the new result one frame late.
  useLayoutEffect(() => {
    if (chartSource === null) {
      clearJsQueryChart(chartScope)
      return
    }

    return watchJsQueryChart(chartSource)
  }, [chartSource, chartScope])

  useEffect(() => () => clearJsQueryChart(chartScope), [chartScope])

  // Reads it here if it could not be preloaded (the page was opened directly by a reload).
  useEffect(() => {
    if (initialCode !== null) {
      return
    }

    let isLive = true

    preloadJsQueryCode(targetKey).then(() => {
      if (isLive) {
        const code = firstCode(targetKey) ?? ''

        codeRef.current = code
        setInitialCode(code)
      }
    })

    return () => {
      isLive = false
    }
  }, [initialCode, targetKey])

  // The answer of the Gemini field goes into the editor of this database. When the screen is rebuilt, the new editor
  // receives it (gemini.ts).
  useEffect(() => {
    const fill: JsGeminiEditor = (answer, request) => {
      const before = codeRef.current
      const isFix = request.lines !== null || request.isErrorFix
      const { code, marks, count, reindented, isNew } = compareJsCode(before, answer, { isFix })

      if (count === 0 && reindented === 0) {
        return 'same'
      }

      // When only the indentation changed there are no lines to mark, and only the count is shown.
      if (!(editorRef.current?.replace(code, isNew || count === 0 ? null : marks) ?? false)) {
        return null
      }

      rememberAsk(targetKey, code, request.ask, isNew ? [] : request.asks)
      setJsCodeChange(targetKey, { before, count: count === 0 ? reindented : count, isNew, isFix })

      return isNew ? 'new' : 'edit'
    }

    return registerJsGeminiEditor(targetKey, fill)
  }, [targetKey])

  // The marks of changed lines follow `change`: they are removed when it is cleared, and drawn again when the editor
  // was rebuilt after visiting another view.
  useEffect(() => {
    editorRef.current?.showMarks(change === null ? null : marksOf(change, codeRef.current))
  }, [change, initialCode])

  // Whether the code in the editor is exactly the code of the last run. During edits `onCodeChange` checks it.
  useEffect(() => {
    setIsRunCode(run !== null && run.code === codeRef.current)
  }, [run?.id, initialCode])

  // Starts the sandbox in advance, so that the first run does not wait for the iframe (one hidden iframe preloads the
  // SDK bundle).
  useEffect(() => {
    connectSandbox().catch((e) => console.log(e))

    return () => {
      void flushJsQueryCode()
    }
  }, [])

  // Counts the elapsed time during a run.
  useEffect(() => {
    if (!isRunning) {
      return
    }

    const timer = setInterval(() => setTick((tick) => tick + 1), 100)

    return () => clearInterval(timer)
  }, [isRunning])

  // When it ends, decides which tab to open: Logs on an error, and Logs when there is no return value but there are
  // logs.
  const finishedKey = run !== null && run.status !== 'running' ? `${run.id}:${run.status}` : null

  // Decided only once, at the moment it ends, and not again when other values of the run change.
  useEffect(() => {
    if (run !== null && run.status !== 'running') {
      // If query explain was open it stays open, so that the rows that appeared during the run can still be seen after
      // it ends.
      setTab((current) => (current === 'explain' ? current : tabAfter(run)))
    }
  }, [finishedKey])

  // On the first run there is no result yet, so the card that appears with the first log line is on the Logs tab.
  useLayoutEffect(() => {
    if (isFirstLog) {
      setTab((current) => (current === 'explain' ? current : 'log'))
    }
  }, [isFirstLog])

  const start = useCallback(() => {
    if (jsQueryRunOf(target)?.status === 'running') {
      return
    }

    void flushJsQueryCode()

    try {
      const code = codeRef.current
      startJsQueryRun({
        code,
        target,
        readOnly: isJsQueryReadOnly(targetKey),
        account: googleRef.current.account ?? undefined,
      })

      setJsCodeChange(targetKey, null)
    } catch (e) {
      console.log(e)
    }
  }, [target, targetKey])

  /** Requests a run. The caller has already checked that it is real user input. */
  const requestRun = useCallback(() => {
    if (jsQueryRunOf(target)?.status === 'running' || !allowInProject('script')) {
      return
    }

    const current = googleRef.current

    if (current.status === 'loading') {
      setPending('load')
      return
    }

    if (GRANT_STATUSES.has(current.status)) {
      current
        .connect(current.consoleAccount ?? undefined)
        .then((ok) => {
          if (ok) {
            setPending('grant')
          }
        })
        .catch((e) => console.log(e))
      return
    }

    start()
  }, [start, target])

  // Performs the requested run once access was given or the account has been read.
  useEffect(() => {
    if (pending === null || google.status === 'loading') {
      return
    }

    if (google.status === 'ready') {
      setPending(null)
      start()
    } else if (pending === 'load') {
      setPending(null)
    }
  }, [pending, google.status, start])

  const onGesture = (action: () => void) => (event: GestureEvent) => {
    if (isUserGesture(event)) {
      action()
    }
  }

  const onCodeChange = useCallback(
    (code: string) => {
      codeRef.current = code
      rememberJsQueryCode(targetKey, code)
      saveJsQueryCode(targetKey, code)
      setIsRunCode(jsQueryRunOf(target)?.code === code)

      // Coming back to the code before the change with ⌘/Ctrl + Z counts as an undo.
      if (readJsCodeChange(targetKey)?.before === code) {
        setJsCodeChange(targetKey, null)
      }
    },
    [target, targetKey],
  )

  const undoChange = () => {
    if (change !== null) {
      editorRef.current?.restore(change.before)
      setJsCodeChange(targetKey, null)
    }
  }

  /**
   * The Gemini field. Like Run, it first checks the limit of the Free plan. When the code is too long for the question,
   * it does not ask and only puts the reason below the field. The question is built after reading the edition of the
   * database (`db.pipeline()` for Enterprise) and its structure (with a light scan when it is not enough;
   * schema/question.ts). What the fix uses (selected lines, last run, earlier requests) is that of the moment of the
   * press.
   */
  const askGemini = (text: string, isErrorFix = false) => {
    if (!allowInProject('script')) {
      return
    }

    const code = codeRef.current
    const selected = isErrorFix ? [] : (editorRef.current?.selectedLines() ?? [])
    const lastRun = run !== null && run.status !== 'running' && run.code === code ? run : null
    const asks = asksOf(targetKey, code)
    const request = {
      key: targetKey,
      ask: text.trim(),
      asks,
      lines: selected.length > 0 ? lines : null,
      isErrorFix,
      lastRun: lastRunKind(lastRun),
    }

    if (!fitsGemini(code)) {
      refuseLongJsCode(request)
      return
    }

    const current = googleRef.current
    const account = current.status === 'ready' ? current.account : null
    const words = t.gemini.prompt
    const entered = jsQueryEnteredFrom(targetKey) ?? viewedCollectionOf(new URL(location.href))

    clearSchemaScanError(database)
    askJsGemini({
      ...request,
      prompt: async ({ signal, onLightScan }) => {
        const [isEnterprise, structure] = await Promise.all([
          jsQueryEditionOf(targetKey, target, account).then((edition) => edition === true),
          schemaForQuestion({
            target,
            account,
            request: text,
            entered: entered === '' ? null : entered,
            signal,
            onLightScan,
            words: {
              structure: words.structure,
              groups: words.groups,
              noDocuments: words.noDocuments,
              missing: words.missing,
              keyedMap: words.keyedMap,
            },
          }),
        ])
        const prompt = jsGeminiPrompt(
          {
            request: text,
            code,
            isEnterprise,
            structure: structure.lines,
            selected,
            lastRun: lastRunLines({ run: lastRun, asks, code }, t),
            canDecline: lastRun?.status === 'done' || lastRun?.status === 'stopped',
            timeZone: browserTimeZone(),
          },
          words,
        )

        if (prompt === null) {
          throw new Error('empty request')
        }

        return { text: prompt, collections: structure.collections }
      },
    })
  }

  /**
   * ✦ of query explain: asks about that row (explainGemini/store.ts). Like Run, it first checks the limit of the Free
   * plan. The question carries the code of that run, the explanation of that row, and the same structure as the Gemini
   * field (with a light scan when it is not enough, only when access was given).
   */
  const askExplain = useCallback(
    (row: JsQueryExplainRow, key: string) => {
      const asked = explainedRef.current

      if (asked === null || !allowInProject('script')) {
        return
      }

      const current = googleRef.current
      const account = current.status === 'ready' ? current.account : null
      const isEnterprise = asked.isEnterprise ?? asked.explains.rows.some((each) => each.readUnits !== null)
      const entered = jsQueryEnteredFrom(targetKey) ?? viewedCollectionOf(new URL(location.href))

      clearSchemaScanError(database)
      askExplainGemini({
        key,
        surface: 'script',
        edition: isEnterprise ? 'enterprise' : 'standard',
        prompt: async ({ signal, onLightScan }) => {
          const messages = getMessages()
          const words = messages.jsQuery.gemini.prompt
          const structure = await schemaForQuestion({
            target,
            account,
            request: asked.code,
            entered: entered === '' ? null : entered,
            signal,
            onLightScan,
            words: {
              structure: words.structure,
              groups: words.groups,
              noDocuments: words.noDocuments,
              missing: words.missing,
              keyedMap: words.keyedMap,
            },
          })
          const question = scriptExplainQuestion(
            { row, code: asked.code, isEnterprise, structure: structure.lines, timeZone: browserTimeZone() },
            messages,
          )

          if (question === null) {
            throw new Error('no query explain')
          }

          return question
        },
      })
    },
    [database, target, targetKey],
  )

  /**
   * `Fix it this way`: inserts the code of the answer into the editor (the same way as an answer of the Gemini field).
   * Returns the inserted change, or null if it could not be inserted (no lines changed, or no editor).
   */
  const fixFromExplain = useCallback(
    (answer: string): JsCodeChange | null => {
      const before = codeRef.current
      const { code, marks, count, reindented, isNew } = compareJsCode(before, answer, { isFix: true })

      if (count === 0 && reindented === 0) {
        return null
      }

      if (!(editorRef.current?.replace(code, isNew || count === 0 ? null : marks) ?? false)) {
        return null
      }

      const next: JsCodeChange = { before, count: count === 0 ? reindented : count, isNew, isFix: true }

      setJsCodeChange(targetKey, next)
      // Scrolls up to the editor card so that the changed lines are visible.
      cardRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })

      return next
    },
    [targetKey],
  )

  const explainId = explainedRun?.id ?? null
  const explainCode = explainedRun?.code ?? ''
  const explainStartedAt = explainedRun?.startedAt ?? 0
  // The index line appears only on Enterprise (explainGemini/IndexRow.tsx). While the edition is unknown, it is decided
  // by whether the rows have read units (the same as the columns of the query explain tab).
  const explainIsEnterprise =
    explainedRun?.isEnterprise ?? explainedRun?.explains.rows.some((row) => row.readUnits !== null) ?? false

  // A new run removes the explanation boxes of the previous run. If one was being asked, it stops (and closes the
  // Gemini panel too, like ■).
  useEffect(() => {
    if (explainId === null) {
      return
    }

    return () => {
      stopExplainGeminiIn(`${targetKey}:${explainId}:`)
    }
  }, [targetKey, explainId])

  const explainGemini = useMemo<JsExplainGemini | null>(
    () =>
      explainId === null
        ? null
        : {
            scope: `${targetKey}:${explainId}`,
            code: explainCode,
            change,
            onAsk: askExplain,
            onFix: fixFromExplain,
            index: explainIsEnterprise ? { target, startedAt: explainStartedAt, onRerun: requestRun } : null,
          },
    [
      targetKey,
      explainId,
      explainCode,
      change,
      askExplain,
      fixFromExplain,
      explainIsEnterprise,
      target,
      explainStartedAt,
      requestRun,
    ],
  )

  /** Starts a scan. The caller has already checked the limit and the access. When it ends, sends `script_scan`. */
  const scanNow = useCallback(() => {
    clearSchemaScanError(database)

    const started = startSchemaScan({ target, account: googleRef.current.account ?? undefined })

    started?.then(trackSchemaScan).catch((e) => console.log(e))
  }, [database, target])

  /** Requests a scan, the same way as a run (limit of the Free plan → access). */
  const requestScan = useCallback(() => {
    if (readSchemaScan(database).status === 'scanning' || !allowInProject('script')) {
      return
    }

    const current = googleRef.current

    if (current.status === 'loading') {
      setPendingScan('load')
      return
    }

    if (GRANT_STATUSES.has(current.status)) {
      current
        .connect(current.consoleAccount ?? undefined)
        .then((ok) => {
          if (ok) {
            setPendingScan('grant')
          }
        })
        .catch((e) => console.log(e))
      return
    }

    scanNow()
  }, [database, scanNow])

  // Performs the requested scan once access was given or the account has been read.
  useEffect(() => {
    if (pendingScan === null || google.status === 'loading') {
      return
    }

    if (google.status === 'ready') {
      setPendingScan(null)
      scanNow()
    } else if (pendingScan === 'load') {
      setPendingScan(null)
    }
  }, [pendingScan, google.status, scanNow])

  const rerunWritable = () => {
    setJsQueryReadOnly(targetKey, false)
    requestRun()
  }

  /** `Fix` on an error: with the words written in the field if there are any, otherwise with `Fix the error`. */
  const fixError = () => {
    const typed = readJsGemini().text.trim()

    askGemini(typed === '' ? t.gemini.prompt.fixError : typed, true)
  }

  const needsGrant = GRANT_STATUSES.has(google.status) && !isRunning
  const error = run?.status === 'error' ? run.error : null
  // Marked only when the editor holds the code of that run (otherwise the lines would be off). The same error gives the
  // same object, so it is not marked again on every render (when the text is edited, the mark moves along with its
  // characters).
  const mark = useMemo(
    () => (change === null && run?.code === codeRef.current ? errorMarkOf(error) : null),
    [error, change, initialCode],
  )
  const canFix = change === null && isRunCode && isCodeError(error) && fitsGemini(codeRef.current)

  return (
    <div className={`jq${isDark ? ' dark' : ''}`}>
      <div className="jq-card" ref={cardRef}>
        <div className="jq-bar">
          <StatusLine
            run={run}
            change={change}
            onUndo={onGesture(undoChange)}
            onIndex={openIndexPage}
            onRerunWritable={onGesture(rerunWritable)}
            onFix={canFix && mark === null ? onGesture(fixError) : null}
            isFixDisabled={isAsking}
          />
          <div className="jq-right">
            <button
              type="button"
              className="jq-ro"
              role="switch"
              aria-checked={readOnly}
              onClick={onGesture(() => setJsQueryReadOnly(targetKey, !readOnly))}
            >
              <span className={`jq-sw${readOnly ? ' on' : ''}`}>
                <span>
                  <CheckIcon />
                </span>
              </span>
              {t.readOnly}
            </button>
            {isRunning ? (
              <button type="button" className="jq-run" onClick={onGesture(() => stopJsQueryRun(target))}>
                <span className="icon">
                  <StopCircleIcon />
                </span>
                {t.stop}
              </button>
            ) : (
              <button type="button" className="jq-run" onClick={onGesture(requestRun)}>
                <span className="icon">
                  <PlayCircleIcon />
                </span>
                {needsGrant ? t.allowAndRun : t.run}
              </button>
            )}
          </div>
        </div>
        {initialCode === null ? (
          <div className="jq-code" />
        ) : (
          <JsQueryEditor
            initialCode={initialCode}
            onChange={onCodeChange}
            onRun={requestRun}
            mark={mark}
            fix={canFix && mark !== null ? { label: t.errors.fix, isDisabled: isAsking, onFix: fixError } : null}
            onLines={setLines}
            controlRef={editorRef}
          />
        )}
        <div className="jq-foot">
          <JsQueryGemini
            onAsk={askGemini}
            lines={lines}
            onClearLines={() => editorRef.current?.clearSelection()}
            aside={
              <JsQueryScan
                database={database}
                needsGrant={GRANT_STATUSES.has(google.status)}
                onScan={onGesture(requestScan)}
              />
            }
            scanError={scan.status === 'failed' ? scanErrorText(t, scan.error) : null}
          />
        </div>
      </div>
      {carded !== null ? (
        <ResultCard
          run={shown ?? carded}
          logged={carded}
          explained={explainedRun ?? carded}
          explainGemini={explainGemini}
          result={result}
          isStale={isRunning || change !== null}
          tab={tab}
          onTab={setTab}
          view={view}
          onView={setView}
          exporter={exporter}
          rowsOf={rowsOf}
          chartScope={chartScope}
        />
      ) : null}
      <JsQueryExportLayer exporter={exporter} />
    </div>
  )
}

function rowsOfRun(run: JsQueryRun, database: string): JsResultRows | null {
  if (!resultRows.has(run)) {
    resultRows.set(run, run.status === 'done' ? jsResultRows(run.value, database) : null)
  }

  return resultRows.get(run) ?? null
}

/**
 * The marks of changed lines. Not drawn when the compared text, including blank lines, differs from the editor because
 * of further edits by hand (the positions would be off).
 */
function marksOf(change: JsCodeChange, code: string) {
  if (change.isNew) {
    return null
  }

  const compared = compareJsCode(change.before, code, { isFix: change.isFix })

  return compared.code === code && !compared.isNew ? compared.marks : null
}

/** The kind of the last run attached to the question (analytics). */
function lastRunKind(run: JsQueryRun | null): JsGeminiRequest['lastRun'] {
  if (run === null || run.status === 'running') {
    return 'none'
  }

  return run.status === 'done' && isEmptyResult(run.value) ? 'empty' : run.status
}

/**
 * The contents of the editor when first opened: the stored code, or else two lines for the collection that was being
 * viewed. null if not read yet.
 */
function firstCode(key: string): string | null {
  const stored = preloadedJsQueryCode(key)

  if (stored === undefined) {
    return null
  }

  if (stored !== null) {
    return stored
  }

  return jsQueryTemplate(jsQueryEnteredFrom(key) ?? viewedCollectionOf(new URL(location.href)))
}

function tabAfter(run: JsQueryRun): ResultTab {
  if (run.status === 'error') {
    return 'log'
  }

  // Without a return value (also when stopped), opens the logs if there are any.
  const hasValue = run.status === 'done' && presentJsResult(run.value).kind !== 'none'

  return !hasValue && (run.logs.length > 0 || run.droppedLogs > 0) ? 'log' : 'result'
}

function errorMarkOf(error: JsQueryError | null): JsQueryErrorMark | null {
  if (error?.kind === 'syntax' && error.line !== null) {
    return { line: error.line, column: error.column ?? null }
  }

  if ((error?.kind === 'exception' && error.indexUrl === null) || error?.kind === 'unavailable') {
    return error.line === null ? null : { line: error.line, column: null }
  }

  return null
}

/**
 * Create index: opens the console's index creation page that Google wrote in the error in a new tab. Does not open it
 * if it is not a console URL.
 */
function openIndexPage(url: string) {
  if (url.startsWith('https://console.firebase.google.com/')) {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

function seconds(run: JsQueryRun): number {
  return Math.max(0, (run.endedAt ?? Date.now()) - run.startedAt) / 1000
}

function writesText(run: JsQueryRun, t: JsQueryMessages): string {
  return run.hasUnknownWrites ? t.status.writesUnknown : t.status.writes(run.writes)
}

/**
 * The number of reads. Document reads and read units (pipelines on Enterprise) are written separately, not added up.
 * Only those that exist, and `0 reads` when there are neither.
 */
function ReadsText({ run }: { run: JsQueryRun }) {
  const t = useMessages().jsQuery

  return (
    <>
      {run.reads > 0 || run.readUnits === 0 ? t.status.reads(run.reads) : null}
      {run.reads > 0 && run.readUnits > 0 ? <i>·</i> : null}
      {run.readUnits > 0 ? t.status.readUnits(run.readUnits) : null}
    </>
  )
}

function StatusLine({
  run,
  change,
  onUndo,
  onIndex,
  onRerunWritable,
  onFix,
  isFixDisabled,
}: {
  run: JsQueryRun | null
  /** Code that Gemini changed and that has not been run yet. Shown in place of the state of the previous run. */
  change: JsCodeChange | null
  onUndo: (event: GestureEvent) => void
  onIndex: (url: string) => void
  onRerunWritable: (event: GestureEvent) => void
  /** `Fix` for an error whose line is unknown. When the line is known it is on that line (null). */
  onFix: ((event: GestureEvent) => void) | null
  isFixDisabled: boolean
}) {
  const t = useMessages().jsQuery
  const dot = <i>·</i>

  if (change !== null && run?.status !== 'running') {
    return (
      <>
        <div className="jq-state" role="status">
          <span className="icon">
            <GeminiSparkIcon />
          </span>
          <b>{change.isNew ? t.change.isNew : t.change.lines(change.count)}</b>
        </div>
        <button type="button" className="jq-act" onClick={onUndo}>
          <span className="icon">
            <UndoIcon />
          </span>
          {t.change.undo}
        </button>
      </>
    )
  }

  if (run === null) {
    return <div className="jq-state" />
  }

  if (run.status === 'running') {
    return (
      <div className="jq-state">
        <span className="jq-spin" />
        <b>{t.status.running}</b>
        {dot}
        {t.status.elapsed(seconds(run))}
        {dot}
        <ReadsText run={run} />
        {run.writes > 0 || run.hasUnknownWrites ? (
          <>
            {dot}
            {writesText(run, t)}
          </>
        ) : null}
        {run.retrying !== null ? (
          <>
            {dot}
            <span className="msg">{googleErrorText(run.retrying, t) ?? run.retrying}</span>
          </>
        ) : null}
      </div>
    )
  }

  if (run.status === 'done' || run.status === 'stopped') {
    const isDone = run.status === 'done'

    return (
      <div className={`jq-state ${isDone ? 'ok' : 'stop'}`}>
        <span className="icon">{isDone ? <DoneIcon /> : <StopCircleIcon />}</span>
        <b>{isDone ? t.status.done : t.status.stopped}</b>
        {dot}
        {isDone ? t.status.took(seconds(run)) : t.status.elapsed(seconds(run))}
        {dot}
        <ReadsText run={run} />
        {dot}
        {writesText(run, t)}
      </div>
    )
  }

  const error = run.error
  const fix =
    onFix === null ? null : (
      <button type="button" className="jq-act" disabled={isFixDisabled} onClick={onFix}>
        <span className="icon">
          <GeminiSparkIcon />
        </span>
        {t.errors.fix}
      </button>
    )
  const failed = (body: ReactNode, action: ReactNode = fix) => (
    <>
      <div className="jq-state err">
        <span className="icon">
          <ErrorIcon />
        </span>
        {body}
        {/* Stopped in the middle of writing. Whether it is safe to run again is told by the number already written. */}
        {run.writes > 0 || run.hasUnknownWrites ? (
          <>
            {dot}
            <ReadsText run={run} />
            {dot}
            {writesText(run, t)}
          </>
        ) : null}
      </div>
      {action}
    </>
  )

  switch (error?.kind) {
    case 'syntax':
      return failed(
        <>
          <b>{t.errors.syntax}</b>
          {error.line !== null ? (
            <>
              {dot}
              {t.errors.line(error.line)}
            </>
          ) : null}
        </>,
      )

    case 'exception':
      if (error.indexUrl !== null) {
        const url = error.indexUrl

        const isBuilding = isIndexBuilding(error)

        return failed(
          <b>{isBuilding ? t.errors.indexBuilding : t.errors.index}</b>,
          <button type="button" className="jq-act" onClick={(event) => isUserGesture(event) && onIndex(url)}>
            {isBuilding ? t.errors.viewIndex : t.errors.createIndex}
            <span className="icon">
              <OpenIcon />
            </span>
          </button>,
        )
      }

      if (error.code === 'PERMISSION_DENIED') {
        return failed(
          <>
            <b>{t.errors.permission}</b>
            {dot}
            {error.code}
          </>,
        )
      }

      return failed(
        <>
          <b>{t.errors.error}</b>
          {dot}
          <span className="msg">{exceptionText(error, t)}</span>
          {error.line !== null ? (
            <>
              {dot}
              {t.errors.line(error.line)}
            </>
          ) : null}
        </>,
      )

    case 'unavailable':
      return failed(<b>{t.errors.unavailable(error.name)}</b>)

    case 'readOnly':
      return failed(
        <b>{t.errors.readOnly}</b>,
        <button type="button" className="jq-act" onClick={onRerunWritable}>
          {t.errors.rerunWritable}
        </button>,
      )

    case 'google': {
      const text = googleErrorText(error.code, t)

      return failed(
        text !== null ? (
          <b>{text}</b>
        ) : (
          <>
            <b>{t.errors.error}</b>
            {dot}
            <span className="msg">{error.code}</span>
          </>
        ),
      )
    }

    case 'exit':
      return failed(
        <>
          <b>{t.errors.error}</b>
          {dot}
          <span className="msg">{`process.exit(${error.code})`}</span>
        </>,
      )

    case 'unsettled':
      return failed(<b>{t.errors.unsettled}</b>)

    case 'crashed': {
      const text = crashText(error.message, t)

      return failed(
        text !== null ? (
          <b>{text}</b>
        ) : (
          <>
            <b>{t.errors.error}</b>
            {dot}
            <span className="msg">{error.message}</span>
          </>
        ),
      )
    }

    default:
      return failed(<b>{t.errors.error}</b>)
  }
}

type LogRow = { key: string; level: JsQueryLogLevel; clock: string; text: string }

/**
 * The lines of the Logs tab: the logs of the run with the original text and stack of the error added at the end
 * (`SyntaxError: … (3:24)`, `… \n    at 2:25`).
 */
function logRowsOf(run: JsQueryRun, t: JsQueryMessages): LogRow[] {
  const rows: LogRow[] = run.logs.map((log, index) => ({
    key: String(index),
    level: log.level,
    clock: logClock(run.startedAt, log),
    text: log.text,
  }))
  const tail = errorLogText(run.error, t)

  if (tail !== null) {
    rows.push({
      key: 'error',
      level: 'error',
      clock: logClock(run.startedAt, { at: (run.endedAt ?? run.startedAt) - run.startedAt }),
      text: tail,
    })
  }

  return rows
}

function errorLogText(error: JsQueryError | null, t: JsQueryMessages): string | null {
  switch (error?.kind) {
    case 'syntax':
      return error.line === null
        ? error.message
        : `${error.message} (${error.line}${error.column == null ? '' : `:${error.column}`})`
    case 'exception':
      return error.stack !== '' ? editorStack(error.stack) : `${error.name}: ${error.message}`
    case 'unavailable':
      return `${t.errors.unavailable(error.name)}${error.line === null ? '' : `\n    at ${error.line}`}`
    case 'readOnly':
      return t.errors.readOnly
    case 'google':
      // The detail text of an active-project error is the ID of that project, not the reason of the error.
      return error.detail === '' || isInactiveProject(error.code)
        ? (googleErrorText(error.code, t) ?? error.code)
        : `${googleErrorText(error.code, t) ?? error.code}: ${error.detail}`
    case 'exit':
      return `process.exit(${error.code})`
    case 'unsettled':
      return t.errors.unsettled
    case 'crashed':
      return crashText(error.message, t) ?? error.message
    default:
      return null
  }
}

function ResultCard({
  run,
  logged,
  explained,
  explainGemini,
  result,
  isStale,
  tab,
  onTab,
  view,
  onView,
  exporter,
  rowsOf,
  chartScope,
}: {
  run: JsQueryRun
  /** The run of the Logs tab. During a run it differs from the run of the result. */
  logged: JsQueryRun
  /** The run of the query explain tab. During a run it is the run in progress. */
  explained: JsQueryRun
  /** ✦ of query explain, for `explained`. */
  explainGemini: JsExplainGemini | null
  result: JsResult | null
  isStale: boolean
  tab: ResultTab
  onTab: (tab: ResultTab) => void
  view: ResultView
  onView: (view: ResultView) => void
  exporter: JsQueryExport
  rowsOf: () => JsResultRows | null
  chartScope: string
}) {
  const t = useMessages().jsQuery
  // Does not rebuild the lines for the read count, which changes with every request.
  const logs = useMemo(() => logRowsOf(logged, t), [logged.logs, logged.error, t])
  const errors = logs.filter((log) => log.level === 'error').length
  const count = logs.length + logged.droppedLogs
  const isLive = logged.status === 'running'
  const isExplainLive = explained.status === 'running'
  const requests = explained.explains.requests
  // A tab that draws the run in progress is not dimmed.
  const isLiveTab = (isLive && tab === 'log') || (isExplainLive && tab === 'explain')

  // The query explain tab showed that run. Once per run (track.ts filters the rest).
  useEffect(() => {
    if (tab === 'explain') {
      trackExplainShown(explained)
    }
  }, [tab, explained.id])

  return (
    <div className={`jq-card jq-res${isStale && !isLiveTab ? ' stale' : ''}`}>
      <div className="jq-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'result'}
          className={`jq-tab${tab === 'result' ? ' on' : ''}`}
          onClick={() => onTab('result')}
        >
          {t.tabs.result}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'log'}
          className={`jq-tab${tab === 'log' ? ' on' : ''}`}
          onClick={() => onTab('log')}
        >
          {t.tabs.log}
          {count > 0 ? <span className={`n${errors > 0 ? ' err' : ''}`}>{t.count(count)}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'explain'}
          className={`jq-tab${tab === 'explain' ? ' on' : ''}`}
          onClick={() => onTab('explain')}
        >
          {t.tabs.explain}
          {requests > 0 ? <span className="n">{t.count(requests)}</span> : null}
        </button>
      </div>
      {tab === 'log' ? (
        <LogView key={logged.id} logs={logs} dropped={logged.droppedLogs} isLive={isLive} />
      ) : tab === 'explain' ? (
        <JsQueryExplain
          key={explained.id}
          explains={explained.explains}
          isEnterprise={explained.isEnterprise}
          isRunning={isExplainLive}
          gemini={explainGemini}
        />
      ) : run.status === 'running' ? (
        <div className="jq-none" />
      ) : (
        <ResultBody
          run={run}
          result={result}
          view={view}
          onView={onView}
          exporter={exporter}
          rowsOf={rowsOf}
          chartScope={chartScope}
        />
      )}
    </div>
  )
}

type LogViewProps = {
  logs: LogRow[]
  dropped: number
  /** The logs of a run in progress. When the bottom is in view, it scrolls down with new lines. */
  isLive: boolean
}

const LogView = memo(function LogView({ logs, dropped, isLive }: LogViewProps) {
  const t = useMessages().jsQuery
  const listRef = useRef<HTMLOListElement>(null)
  const isAtEnd = useRef(true)
  // Follows down through the render at the moment it ends (the error line and the last batch).
  const wasLive = useRef(isLive)

  useLayoutEffect(() => {
    if (wasLive.current && isAtEnd.current && listRef.current !== null) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }

    wasLive.current = isLive
  }, [logs, dropped, isLive])

  if (logs.length === 0) {
    return <div className="jq-none">{t.noLogs}</div>
  }

  return (
    <ol
      className="jq-log"
      ref={listRef}
      onScroll={({ currentTarget: list }) => {
        isAtEnd.current = list.scrollHeight - list.scrollTop - list.clientHeight < 24
      }}
    >
      {logs.map((log) => (
        <LogLine key={log.key} level={log.level} clock={log.clock} text={log.text} />
      ))}
      {dropped > 0 ? (
        <li className="more">
          <time />
          <span>{t.droppedLogs(dropped)}</span>
        </li>
      ) : null}
    </ol>
  )
})

/** One log line. When new lines arrive during a run, the thousands of lines before them are not redrawn. */
const LogLine = memo(function LogLine({ level, clock, text }: Omit<LogRow, 'key'>) {
  return (
    <li className={level === 'warn' || level === 'error' ? level : undefined}>
      <time>{clock}</time>
      <span>{text}</span>
    </li>
  )
})

function ResultBody({
  run,
  result,
  view,
  onView,
  exporter,
  rowsOf,
  chartScope,
}: {
  run: JsQueryRun
  result: JsResult | null
  view: ResultView
  onView: (view: ResultView) => void
  exporter: JsQueryExport
  rowsOf: () => JsResultRows | null
  chartScope: string
}) {
  const t = useMessages().jsQuery
  const locale = readConsoleLang()
  const chartSource = useShownChartSource()
  const chart = useChartScope(chartScope)
  const plan = useProjectPlan()
  // The chart button and area appear only when the run of this screen is set (chart.ts). A locked project shows no
  // chart, only the table (the button is there and pressing it opens the pricing dialog).
  const hasChart = chartSource?.surface === 'script' && chartSource.scope === chartScope
  const isChart = hasChart && chart.view === 'chart' && chartSource.rowCount > 0 && !isProjectBlocked(plan)

  const sources = useMemo(() => sourcesUnder(run, result), [run, result])

  // Ended with an error or a stop, so there is no result.
  if (result === null) {
    return <div className="jq-none">{t.noValue}</div>
  }

  if (result.kind === 'none') {
    return (
      <>
        <div className="jq-none">{t.noValue}</div>
        <ReadSources sources={sources} />
      </>
    )
  }

  if (result.kind === 'value') {
    const text = valueText(result.value, locale)

    return (
      <>
        <div className="jq-head">
          <h2>{t.resultTitle}</h2>
        </div>
        <div className={`jq-value${isLongText(text) ? ' long' : ''}`}>{text}</div>
        <ReadSources sources={sources} />
      </>
    )
  }

  if (result.kind === 'json') {
    return (
      <>
        <div className="jq-head">
          <h2>{t.resultTitle}</h2>
        </div>
        <JsonView json={result.json} />
        <ReadSources sources={sources} />
      </>
    )
  }

  const { table } = result
  const isCut = table.total > table.rows.length
  const isTable = !isChart && view === 'table'
  const isJson = !isChart && view === 'json'
  // Pressing `Table | JSON` while the chart is shown closes the chart and goes to that view (the same as closing it
  // with the chart button).
  const show = (next: ResultView) => {
    if (isChart) {
      forgetChartShown()
      setChartView(chartScope, 'table')
    }

    onView(next)
  }

  return (
    <>
      <div className="jq-head">
        <h2>{t.resultTitle}</h2>
        <span className={`jq-count${isCut ? ' cut' : ''}`}>
          {isCut ? t.rowsCut(table.rows.length, table.total) : t.rows(table.total)}
        </span>
        <JsQueryExportButton exporter={exporter} total={table.total} rows={rowsOf} />
        {hasChart ? <ChartButton /> : null}
        <span className="jq-seg">
          <button
            type="button"
            className={isTable ? 'on' : undefined}
            aria-pressed={isTable}
            onClick={() => show('table')}
          >
            {t.views.table}
          </button>
          <button
            type="button"
            className={isJson ? 'on' : undefined}
            aria-pressed={isJson}
            onClick={() => show('json')}
          >
            JSON
          </button>
        </span>
      </div>
      {isChart ? (
        <div className="jq-chart">
          <ChartView />
        </div>
      ) : view === 'json' ? (
        <JsonView json={result.json} />
      ) : (
        <ResultTable table={table} locale={locale} />
      )}
      <ReadSources sources={sources} />
    </>
  )
}

/**
 * The result table. During a run the screen is redrawn ten times a second, and the thousands of cells of the previous
 * result are not redrawn each time.
 */
const ResultTable = memo(function ResultTable({ table, locale }: { table: JsResultTable; locale: string }) {
  const t = useMessages().jsQuery
  const missing = new Set(table.missing)

  return (
    <div className="jq-tablewrap">
      <table className="jq-table">
        <thead>
          <tr>
            {table.hasIdColumn ? <th>{t.documentId}</th> : null}
            {table.columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, column) =>
                table.hasIdColumn && column === 0 && typeof cell === 'string' ? (
                  <td key={column} className="id">
                    {cell}
                    {missing.has(index) ? <em>{t.missingDocument}</em> : null}
                  </td>
                ) : (
                  <td key={column}>{shownCellText(cell, locale)}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
})

const NO_SOURCES: readonly JsQuerySource[] = []

/**
 * The places read to show below the result, only when the result is empty. When there is no value or it is null, only
 * if some place gave 0: for code without `return` that is normal, not an empty result.
 */
function sourcesUnder(run: JsQueryRun, result: JsResult | null): readonly JsQuerySource[] {
  if (result === null || !isEmptyResult(run.value)) {
    return NO_SOURCES
  }

  return result.kind === 'table' || result.kind === 'json' || run.sources.some(isNothing) ? run.sources : NO_SOURCES
}

/** The number of places shown below an empty result. */
const SHOWN_SOURCES = 6

/**
 * The places read and their counts below an empty result: `specialties 0 documents`. Places with 0 come first (the
 * reason is usually there).
 */
function ReadSources({ sources }: { sources: readonly JsQuerySource[] }) {
  const t = useMessages().jsQuery

  if (sources.length === 0) {
    return null
  }

  const shown = [...sources.filter(isNothing), ...sources.filter((source) => !isNothing(source))].slice(
    0,
    SHOWN_SOURCES,
  )

  return (
    <ul className="jq-sources">
      {shown.map((source) => (
        <li key={sourceKey(source)}>
          <span>{sourcePlace(source)}</span>
          <b className={isNothing(source) ? 'none' : undefined}>{sourceText(source, t)}</b>
        </li>
      ))}
    </ul>
  )
}

function isNothing(source: JsQuerySource): boolean {
  return source.kind === 'documents' && source.count === 0
}

const JsonView = memo(function JsonView({ json }: { json: unknown }) {
  const tokens = useMemo(() => jsonTokens(json), [json])

  return (
    <pre className="jq-json">
      {tokens.map((token, index) =>
        token.kind === 'plain' ? (
          token.text
        ) : (
          <span
            key={index}
            className={`j-${token.kind === 'literal' ? 'lit' : token.kind === 'number' ? 'num' : token.kind === 'key' ? 'key' : 'str'}`}
          >
            {token.text}
          </span>
        ),
      )}
    </pre>
  )
})

function Svg({ d, viewBox = '0 -960 960 960' }: { d: string; viewBox?: string }) {
  return (
    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox={viewBox} fill="currentColor">
      <path d={d} />
    </svg>
  )
}

const CIRCLE =
  'M480-80q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q134 0 227-93t93-227q0-134-93-227t-227-93q-134 0-227 93t-93 227q0 134 93 227t227 93Zm0-320Z'

function StopCircleIcon() {
  return <Svg d={`M320-320h320v-320H320v320Z${CIRCLE}`} />
}

function DoneIcon() {
  return (
    <Svg d="m424-296 282-282-56-56-226 226-114-114-56 56 170 170Zm56 216q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z" />
  )
}

function ErrorIcon() {
  return (
    <Svg d="M480-280q17 0 28.5-11.5T520-320q0-17-11.5-28.5T480-360q-17 0-28.5 11.5T440-320q0 17 11.5 28.5T480-280Zm-40-160h80v-240h-80v240Zm40 360q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z" />
  )
}

function OpenIcon() {
  return (
    <Svg d="M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h280v80H200v560h560v-280h80v280q0 33-23.5 56.5T760-120H200Zm188-212-56-56 372-372H560v-80h280v280h-80v-144L388-332Z" />
  )
}

function CheckIcon() {
  return <Svg d="M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z" />
}

/** The reason a scan failed: for a permission problem the same `Permission denied` as Run, otherwise `Error · code`. */
function scanErrorText(t: JsQueryMessages, error: unknown): string {
  if (error instanceof GoogleApiError) {
    return error.code === 'PERMISSION_DENIED'
      ? t.errors.permission
      : (googleErrorText(error.code, t) ?? `${t.errors.error} · ${error.code}`)
  }

  return t.errors.error
}
