import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'

import { useFeatureOn } from '../../../../utils/featureSwitchStore'
import { getMessages, useMessages } from '../../../../utils/i18n/current'
import { alertFailure } from '../../reportFailure'
import { FirexportBrand, useLogoHidden } from '../../ui/FirexportLogo'
import { CheckIcon, CopyIcon, HelpIcon } from '../../ui/icons'
import { useTopLayer } from '../../ui/useTopLayer'
import { trackConsoleTool } from '../../views'
import type { FirestoreTarget } from '../../../../utils/googleApi'
import { ExplainAskButton, ExplainGeminiBox } from '../explainGemini/ExplainGeminiBox'
import { ExplainIndexPlace, ExplainIndexRow } from '../explainGemini/IndexRow'
import type { IndexPlace } from '../explainGemini/IndexRow'
import { indexJobKey, isAfterBuild, useIndexJob } from '../explainGemini/indexJob'
import { indexIdsOfTree, readIndexPlan } from '../explainGemini/indexPlan'
import { markExplainFixed, readExplainAsk, useExplainAsk } from '../explainGemini/store'
import { PipelineExplainDetail } from '../PipelineExplainCard'
import { QueryExplainDetail } from '../QueryExplainCard'
import { readPipelineExplain } from '../pipelineExplain'
import type { PipelineExplain } from '../pipelineExplain'
import { readPlanIndexes, readQueryExplain } from '../queryExplain'
import { copyToClipboard } from '../util'
import { compareJsCode } from './changes'
import { shownPlaceOf } from './explainRows'
import type { JsQueryExplainRow, JsQueryExplainRun, JsQueryExplains } from './explainRows'
import type { JsCodeChange } from './review'
import { trackExplainCopy, trackExplainExpand } from './track'

// The `Query explain` tab of the script result card (2026-12-19, stage 2; exactly `.qx-*` of the chosen mockup). One
// row per read request the code sent: returned, reads, time. The row data is what the runner recorded for each request
// (explainRows.ts).
//
// - **Columns**: expand · query · returned · reads · time · copy. Reads and time are named `Billed reads` and
//   `Server time` on Standard, `Read units` and `Latency` on Enterprise (the same words as in the summary cards of the
//   query builder and the query editor). The reads column on Enterprise shows read units only. Requests counted by
//   documents (classic queries, document reads, lists) are `—`, and their number is in the `reads` of the toolbar.
// - **A request made only once** shows its real path and values. **A grouped row** writes `*` in place of the document
//   IDs and values that differ per run and adds `×N` (the real ones if the same request was repeated). Expanding a
//   grouped row shows one row per run (only those held; the rest are `N more not shown`), and below them the indexes
//   they used together.
// - **Inside an expanded row** are the parts of the summary card (QueryExplainCard.tsx, PipelineExplainCard.tsx):
//   billing breakdown, scan count bars and indexes used; for a pipeline, data read, rows scanned and the execution
//   tree. Rows without an explanation (documents, lists, classic queries on Enterprise, failures) do not expand.
// - **Copy** is at the right end of a row with an explanation. It copies the original query explain of that row: on
//   Standard the JSON of `explainMetrics` (indented by 2 spaces), for a pipeline the text of `explainStats` as is. A
//   grouped row gives the originals of the runs it holds in the order sent: JSON as one array, texts joined by blank
//   lines. Pressing it neither expands nor collapses the row. The notice is the same as for copying a document in Panel
//   view (PanelDocCopy.tsx).
// - **The total** appears only for two or more requests and adds up only the numbers visible in the cells (`—` is not
//   counted).
// - It does not judge: there are no colors for slow or expensive (the same rule as the summary cards).
//
// Rows start collapsed, and a click expands them.
//
// **✦ — Ask Gemini** (2026-12-19). Before the copy button, the same 28px circle. Pressing it expands that row, and the
// plain-language explanation box appears at the very top of the expanded part (before the run rows and the summary)
// (explainGemini/ExplainGeminiBox.tsx). A grouped row is asked about as one. The ✦ of a row already asked about only
// expands it. If the answer has fixed code, there is `Fix it this way`: it is inserted into the editor (changed-line
// marks and undo, without running it) and the button becomes `✓ Fixed`. A new run removes the box (the key of the
// question belongs to the run).
//
// Index line (pipeline rows on Enterprise; 2026-12-20, explainGemini/IndexRow.tsx): when the index JSON in the answer
// passes the check, `orders ↑status ↓total` and [Create index] appear below the explanation. Creation, progress and the
// before/after comparison are kept per database and key of the row (requests of the same shape). [Run again] runs the
// script again. When a run started after the index was built ends, that row expands by itself and a before/after line
// appears at the very top.

/** What ✦ needs. The screen (JsQueryScreen.tsx) builds it from the run. */
export type JsExplainGemini = Readonly<{
  /** The first part of the question's key: database and run. A new run changes the key, which removes the box. */
  scope: string
  /** The code of that run. When the code of the answer is the same as this, `Fix it this way` is not shown. */
  code: string
  /**
   * The change in the editor that has not been run yet (review.ts). If this box inserted it, the button is `✓ Fixed`.
   */
  change: JsCodeChange | null
  /** Asks about that row. `key` is the key of the box. */
  onAsk: (row: JsQueryExplainRow, key: string) => void
  /** Inserts the fixed code into the editor. Returns the inserted change, or null if it could not be inserted. */
  onFix: (code: string) => JsCodeChange | null
  /** The index line, on Enterprise only. null if there is none. */
  index: JsExplainIndex | null
}>

/** What the index line needs: the database of that run, when it started, and running it again. */
export type JsExplainIndex = Readonly<{ target: FirestoreTarget; startedAt: number; onRerun: () => void }>

type Props = {
  explains: JsQueryExplains
  /**
   * Whether that database is Enterprise. Decides the names of the columns and the number in the reads column. While it
   * is unknown, it is read from the rows.
   */
  isEnterprise: boolean | null
  /**
   * These are the rows of a run in progress, so it does not say `No queries sent` even when nothing has been sent yet.
   */
  isRunning: boolean
  /** ✦. Without it, only copy is at the end of the row. */
  gemini?: JsExplainGemini | null
}

/** How long the copied notice stays up, the same as for the document copy icon (PanelDocCopy.tsx). */
const COPIED_MS = 1_800

export function JsQueryExplain({ explains, isEnterprise, isRunning, gemini = null }: Props) {
  const t = useMessages()
  const words = t.jsQuery.explain
  const { rows, omitted, requests } = explains
  const isUnits = isEnterprise ?? rows.some((row) => row.readUnits !== null)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const [isHelpOpen, setIsHelpOpen] = useState(false)
  const helpId = useId()

  const toggle = useCallback((key: string) => {
    setOpen((current) => {
      const next = new Set(current)

      if (!next.delete(key)) {
        next.add(key)
      }

      return next
    })
  }, [])

  const head = (
    <div className="jq-head">
      <h2>{words.title}</h2>
      {requests > 0 ? <span className="jq-count">{words.requests(requests)}</span> : null}
    </div>
  )

  if (rows.length === 0 && omitted === null) {
    return (
      <>
        {head}
        <div className="jq-none">{isRunning ? '' : words.none}</div>
      </>
    )
  }

  const number = (value: number) => value.toLocaleString(t.intl)
  /**
   * The sum of the numbers visible in the cells. `—` is not counted, and for a column without a single number the sum
   * is `—` too (null).
   */
  const sum = (pick: (row: JsQueryExplainRow) => number | null, rest: number): number | null =>
    rest > 0 || rows.some((row) => pick(row) !== null)
      ? rows.reduce((total, row) => total + (pick(row) ?? 0), rest)
      : null

  return (
    <>
      {head}
      <div className="qx">
        <div className="qx-row qx-th">
          <span />
          <span>{words.query}</span>
          <span>{t.queryExplain.returned}</span>
          <span>
            {isUnits ? t.pipelineExplain.readUnits : t.queryExplain.reads}
            {isUnits ? (
              // The shape of the help button is that of the summary card (`.query-explain .help`).
              <span className="query-explain">
                <button
                  type="button"
                  className="help"
                  aria-label={t.queryExplain.helpAbout(t.pipelineExplain.readUnits)}
                  aria-expanded={isHelpOpen}
                  aria-controls={helpId}
                  title={t.pipelineExplain.helpReadUnits}
                  onClick={() => setIsHelpOpen((isOpen) => !isOpen)}
                >
                  <span className="icon">
                    <HelpIcon />
                  </span>
                </button>
              </span>
            ) : null}
          </span>
          <span>{isUnits ? t.pipelineExplain.latency : t.queryExplain.serverTime}</span>
        </div>
        {rows.map((row) => (
          <ExplainItem
            key={row.key}
            row={row}
            isUnits={isUnits}
            isOpen={open.has(row.key)}
            onToggle={toggle}
            gemini={gemini}
            isRunning={isRunning}
          />
        ))}
        {omitted !== null ? (
          <div className="qx-row">
            <span />
            <span className="qx-q qx-omit">{words.omitted(omitted.times)}</span>
            <span className="qx-num">{number(omitted.returned)}</span>
            <span className="qx-num">{number(isUnits ? omitted.readUnits : omitted.reads)}</span>
            <span className="qx-num none">—</span>
          </div>
        ) : null}
        {requests > 1 ? (
          <div className="qx-row qx-total">
            <span />
            <span>{words.total}</span>
            <Num value={sum((row) => row.returned, omitted?.returned ?? 0)} intl={t.intl} />
            <Num
              value={
                isUnits
                  ? sum((row) => row.readUnits, omitted?.readUnits ?? 0)
                  : sum((row) => row.reads, omitted?.reads ?? 0)
              }
              intl={t.intl}
            />
            <span />
          </div>
        ) : null}
      </div>
      <p className="qx-help" id={helpId} hidden={!isHelpOpen}>
        {isHelpOpen ? t.pipelineExplain.helpReadUnits : ''}
      </p>
    </>
  )
}

/** One row. It is not redrawn when requests are added to other rows during a run. */
const ExplainItem = memo(function ExplainItem({
  row,
  isUnits,
  isOpen,
  onToggle,
  gemini,
  isRunning,
}: {
  row: JsQueryExplainRow
  isUnits: boolean
  isOpen: boolean
  onToggle: (key: string) => void
  gemini: JsExplainGemini | null
  isRunning: boolean
}) {
  const t = useMessages()
  const words = t.jsQuery.explain
  const { path, cond } = shownPlaceOf(row)
  const error = errorOf(row)
  const can = canOpen(row)
  const isShown = can && isOpen
  const hasRaw = row.runs.some((run) => run.raw !== null)
  // When asking Gemini about query explain is turned off (2026-12-20, utils/featureSwitches.ts), there is neither the ✦
  // nor the answer box. The query builder and the query editor share the same switch.
  const isGeminiOn = useFeatureOn('firestore/query/explain-gemini')
  const askKey = gemini !== null && hasRaw && isGeminiOn ? `${gemini.scope}:${row.key}` : null
  const place = useMemo(
    () => (gemini?.index == null || isRunning ? null : scriptIndexPlace(row, gemini.index, t.intl)),
    [gemini?.index, isRunning, row, t.intl],
  )
  const job = useIndexJob(place?.key ?? null)
  const isFresh = place !== null && isAfterBuild(job, place.arrivedAt)
  const toggle = () => {
    if (!isShown) {
      trackExplainExpand(row)
    }

    onToggle(row.key)
  }

  // A run started after the index was built has ended: expands that row to show the before/after line at the very top.
  useEffect(() => {
    if (isFresh && can && !isOpen) {
      onToggle(row.key)
    }
  }, [isFresh])
  /** ✦: expands that row, and asks if it has not been asked yet or the asking failed. */
  const ask = () => {
    if (gemini === null || askKey === null) {
      return
    }

    if (!isShown) {
      toggle()
    }

    const asked = readExplainAsk(askKey)

    if (asked === null || asked.status === 'failed') {
      gemini.onAsk(row, askKey)
    }
  }
  const cells = (
    <>
      <span className="qx-chev">{can ? <ChevronIcon /> : null}</span>
      <span className="qx-q">
        <span className="qx-kind">{words.kinds[row.kind]}</span>
        <code className="qx-path">{path}</code>
        {row.times > 1 ? <span className="qx-times">{words.times(row.times)}</span> : null}
        {cond !== '' ? <code className="qx-cond">{cond}</code> : null}
        {error !== null ? (
          <span className="qx-error">
            <span className="icon">
              <ErrorIcon />
            </span>
            {error}
          </span>
        ) : null}
      </span>
      <Num value={row.returned} intl={t.intl} />
      <Num value={isUnits ? row.readUnits : row.reads} intl={t.intl} />
      <Time ms={row.ms} isUnits={isUnits} />
      {hasRaw ? (
        <span className="qx-act">
          {askKey !== null ? <ExplainAskButton askKey={askKey} className="qx-gem" onAsk={ask} /> : null}
          <ExplainCopy row={row} />
        </span>
      ) : null}
    </>
  )

  return (
    <div className={`qx-item${isShown ? ' open' : ''}`}>
      {can ? (
        // INFO: Not a button, because the row holds a copy button and a button cannot contain a button.
        <div
          className="qx-row can"
          role="button"
          tabIndex={0}
          aria-expanded={isShown}
          onClick={toggle}
          onKeyDown={(event) => {
            // A key pressed on a button inside the row (copy) belongs to that button.
            if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault()
              toggle()
            }
          }}
        >
          {cells}
        </div>
      ) : (
        <div className="qx-row">{cells}</div>
      )}
      {isShown ? <ExplainOpened row={row} isUnits={isUnits} askKey={askKey} gemini={gemini} place={place} /> : null}
    </div>
  )
})

/**
 * An expanded row: the plain-language explanation of ✦ at the very top, one row per run for a grouped row, and the
 * parts of the summary card below.
 */
function ExplainOpened({
  row,
  isUnits,
  askKey,
  gemini,
  place,
}: {
  row: JsQueryExplainRow
  isUnits: boolean
  askKey: string | null
  gemini: JsExplainGemini | null
  place: ScriptIndexPlace | null
}) {
  const t = useMessages()
  const words = t.jsQuery.explain
  const isGroup = row.times > 1
  const detail = useMemo(() => detailOf(row), [row])
  const asked = useExplainAsk(askKey ?? '')

  return (
    <>
      {askKey !== null && gemini !== null && asked !== null ? (
        <ScriptExplainBox askKey={askKey} gemini={gemini} place={place} />
      ) : place !== null ? (
        <ExplainIndexPlace place={place} />
      ) : null}
      {isGroup ? (
        <div className="qx-runs">
          {row.runs.map((run) => (
            <div key={run.seq} className="qx-row qx-run">
              <span />
              <span className="qx-q">
                <code className="qx-runpath">{runTextOf(row, run)}</code>
                {run.error !== null ? (
                  <span className="qx-scanned err">{run.error}</span>
                ) : run.scanned !== null ? (
                  <span className="qx-scanned">
                    {row.kind === 'pipeline'
                      ? t.pipelineExplain.scanned(run.scanned)
                      : words.entriesScanned(run.scanned)}
                  </span>
                ) : null}
              </span>
              <Num value={run.returned} intl={t.intl} />
              <Num value={isUnits ? run.readUnits : run.reads} intl={t.intl} />
              <Time ms={run.ms} isUnits={isUnits} />
            </div>
          ))}
          {row.times > row.runs.length ? (
            <div className="qx-row qx-run">
              <span />
              <span className="qx-q qx-omit">{words.omitted(row.times - row.runs.length)}</span>
              <span />
              <span />
              <span />
            </div>
          ) : null}
        </div>
      ) : null}
      {detail !== null ? <div className="qx-detail">{detail}</div> : null}
    </>
  )
}

function Num({ value, intl }: { value: number | null; intl: string }) {
  return (
    <span className={`qx-num${value === null ? ' none' : ''}`}>
      {value === null ? '—' : value.toLocaleString(intl)}
    </span>
  )
}

/**
 * Time: on Standard `18ms` as in the summary card, on Enterprise `14.21 ms` like the latency in the query editor's
 * card.
 */
function Time({ ms, isUnits }: { ms: number | null; isUnits: boolean }) {
  const t = useMessages()

  return (
    <span className={`qx-num${ms === null ? ' none' : ''}`}>
      {ms === null
        ? '—'
        : isUnits
          ? `${ms.toLocaleString(t.intl, { maximumFractionDigits: 2 })} ms`
          : t.queryExplain.milliseconds(ms)}
    </span>
  )
}

/**
 * The copy button: the original query explain of that row. The icon briefly becomes a check and the copy notice appears
 * below the button.
 */
function ExplainCopy({ row }: { row: JsQueryExplainRow }) {
  const t = useMessages()
  const isLogoHidden = useLogoHidden()
  const [isCopied, setIsCopied] = useState(false)
  const [toastStyle, setToastStyle] = useState<CSSProperties | undefined>(undefined)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // INFO: The notice goes on the top layer, because the result card clips what overflows (ui/useTopLayer.ts).
  const toastRef = useTopLayer(isCopied)
  const timerRef = useRef<number | null>(null)
  const label = isCopied ? (isLogoHidden ? t.panelDoc.copiedPlain : t.panelDoc.copied) : t.jsQuery.explain.copy

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    },
    [],
  )

  // Places the notice by the viewport coordinates of the button (the same way as the document copy icon).
  useLayoutEffect(() => {
    const button = buttonRef.current

    if (!isCopied || button === null) {
      return
    }

    const anchor = button.getBoundingClientRect()

    setToastStyle({ right: window.innerWidth - anchor.right, top: anchor.bottom + 6 })
  }, [isCopied])

  const copy = async () => {
    const text = explainCopyText(row)

    if (text === null) {
      return
    }

    try {
      await copyToClipboard(text)
      trackExplainCopy(row)
      setIsCopied(true)

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }

      timerRef.current = window.setTimeout(() => {
        setIsCopied(false)
      }, COPIED_MS)
    } catch (e) {
      console.log(e)
      alertFailure(getMessages().panelDoc.copyFailed, 'Firestore, script', 'Copy', e)
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`qx-copy${isCopied ? ' done' : ''}`}
        title={label}
        aria-label={label}
        onClick={(event) => {
          // Does not expand or collapse the row.
          event.stopPropagation()
          void copy()
        }}
      >
        <span className="icon">{isCopied ? <CheckIcon /> : <CopyIcon />}</span>
      </button>
      <div
        ref={toastRef}
        popover="manual"
        role="status"
        className={`copied-toast${isCopied ? ' open' : ''}`}
        style={toastStyle}
      >
        <span className="label">{isLogoHidden ? t.panelDoc.copiedPlain : t.panelDoc.copiedBy}</span>
        <FirexportBrand size={14} />
      </div>
    </>
  )
}

/**
 * The plain-language explanation at the top of an expanded row. `Fix it this way` appears only when the code of the
 * answer differs from the code of that run. Inserting it brings up the changed-line marks and Undo in the editor (done
 * by the screen), and the button is `✓ Fixed` as long as that change remains. After an undo it is `Fix it this way`
 * again.
 */
function ScriptExplainBox({
  askKey,
  gemini,
  place,
}: {
  askKey: string
  gemini: JsExplainGemini
  place: ScriptIndexPlace | null
}) {
  const state = useExplainAsk(askKey)
  const code = state?.status === 'answered' ? state.answer.code : null
  const fixed = state?.status === 'answered' ? state.fixed : null
  const indexJson = state?.status === 'answered' ? state.answer.index : null
  const canFix = useMemo(() => {
    if (code === null) {
      return false
    }

    const compared = compareJsCode(gemini.code, code, { isFix: true })

    return compared.count > 0 || compared.reindented > 0
  }, [code, gemini.code])
  const plan = useMemo(
    () =>
      place === null
        ? null
        : readIndexPlan(indexJson, { explain: place.explain, query: `${gemini.code}\n${place.query}`, isMongo: false }),
    [indexJson, place, gemini.code],
  )

  return (
    <ExplainGeminiBox
      askKey={askKey}
      index={place !== null && plan !== null ? <ExplainIndexRow place={place} plan={plan} /> : null}
      fix={
        canFix && code !== null
          ? {
              isFixed: fixed !== null && fixed === gemini.change,
              onFix: () => {
                const change = gemini.onFix(code)

                if (change !== null) {
                  markExplainFixed(askKey, change)
                  trackConsoleTool('explain_gemini_fix', { surface: 'script' })
                }
              },
            }
          : null
      }
    />
  )
}

/** The index place of a script row. Carries the path and conditions of the row along, for the check. */
type ScriptIndexPlace = IndexPlace & Readonly<{ query: string }>

/**
 * The index place of a pipeline row, only when there is a run whose explanation could be read. The numbers are those of
 * the row's cells (read units, latency `1,420.36 ms`). For a grouped row, 'Used the new index' holds if the tree of at
 * least one of the runs used the new index. The key is the database and the key of the row: requests of the same shape
 * are the same query even when other parts of the code change.
 */
function scriptIndexPlace(row: JsQueryExplainRow, index: JsExplainIndex, intl: string): ScriptIndexPlace | null {
  if (row.kind !== 'pipeline') {
    return null
  }

  const explains = row.runs.flatMap((run) => {
    // Reads the same text as the summary of the expanded row (`detailOf`).
    const explain = run.raw === null ? null : readPipelineExplain(run.raw)

    return explain === null ? [] : [explain]
  })
  const [first] = explains

  if (first === undefined) {
    return null
  }

  const database = `projects/${index.target.projectId}/databases/${index.target.databaseId}`

  return {
    key: indexJobKey(database, row.key),
    query: `${row.path}\n${row.cond}`,
    target: index.target,
    surface: 'script',
    edition: 'enterprise',
    numbers: {
      readUnits: row.readUnits,
      latency: row.ms === null ? null : `${row.ms.toLocaleString(intl, { maximumFractionDigits: 2 })} ms`,
    },
    explain: first,
    indexIds: [...new Set(explains.flatMap((explain: PipelineExplain) => indexIdsOfTree(explain)))],
    arrivedAt: index.startedAt,
    onRerun: index.onRerun,
  }
}

/** Whether there is anything to expand: a grouped row needs run rows, a request made only once needs an explanation. */
function canOpen(row: JsQueryExplainRow): boolean {
  return row.times > 1 ? row.runs.length > 0 : row.runs[0]?.raw != null
}

/**
 * The error text of a row: that of the request when it was made only once, and for a grouped row the first text when
 * all the runs it holds failed.
 */
function errorOf(row: JsQueryExplainRow): string | null {
  const first = row.runs[0]

  return first !== undefined && row.runs.every((run) => run.error !== null) ? first.error : null
}

/**
 * What a run row of a grouped row says: whatever differs from the row (the real path, the real values). If nothing
 * differs (the same request was repeated), the path.
 */
function runTextOf(row: JsQueryExplainRow, run: JsQueryExplainRun): string {
  const parts = [run.path !== row.path ? run.path : '', run.cond !== row.cond ? run.cond : ''].filter(
    (part) => part !== '',
  )

  return parts.length > 0 ? parts.join(' · ') : run.path !== '' ? run.path : run.cond
}

// The collection ID of the index table: the last segment of the path (`specialties/*/workers`, `…/workers` →
// `workers`).
function collectionIdOf(path: string): string | null {
  const id = path.split('/').at(-1) ?? ''

  return id === '' || id === '…' ? null : id
}

/** The summary inside an expanded row. null if there is nothing to draw. */
function detailOf(row: JsQueryExplainRow): ReactNode {
  const raw = row.runs.find((run) => run.raw !== null)?.raw ?? null

  if (raw === null) {
    return null
  }

  if (row.kind === 'pipeline') {
    // INFO: A grouped pipeline draws only the run rows. Row counts and times in the execution tree differ per run, so
    // no single one is shown to represent them.
    const explain = row.times > 1 ? null : readPipelineExplain(raw)

    return explain === null ? null : <PipelineExplainDetail explain={explain} />
  }

  const metrics = parsed(raw)
  // For a grouped row only the indexes used together. The numbers are in the run rows.
  const explain = row.times > 1 ? null : readQueryExplain([{ explainMetrics: metrics }])
  const indexes = explain?.indexes ?? readPlanIndexes(metrics)

  if (explain === null && indexes === null) {
    return null
  }

  return <QueryExplainDetail explain={explain} indexes={indexes} collectionId={collectionIdOf(row.path)} />
}

function parsed(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch (e) {
    console.log(e)
    return null
  }
}

/**
 * The text copied from that row: the original query explain. On Standard the JSON of `explainMetrics` (indented by 2
 * spaces), for a pipeline the text of `explainStats` as is. For a grouped row, those of the runs it holds in the order
 * sent: JSON as one array, texts joined by blank lines. null for a row that holds no explanation at all.
 */
export function explainCopyText(row: JsQueryExplainRow): string | null {
  const raws = row.runs.flatMap((run) => (run.raw === null ? [] : [run.raw]))

  if (raws.length === 0) {
    return null
  }

  if (row.kind === 'pipeline') {
    return raws.join('\n\n')
  }

  const values = raws.map((raw) => parsed(raw))

  return JSON.stringify(row.times > 1 ? values : values[0], null, 2)
}

function Svg({ d }: { d: string }) {
  return (
    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 -960 960 960" fill="currentColor">
      <path d={d} />
    </svg>
  )
}

function ChevronIcon() {
  return <Svg d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z" />
}

function ErrorIcon() {
  return (
    <Svg d="M480-280q17 0 28.5-11.5T520-320q0-17-11.5-28.5T480-360q-17 0-28.5 11.5T440-320q0 17 11.5 28.5T480-280Zm-40-160h80v-240h-80v240Zm40 360q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z" />
  )
}
