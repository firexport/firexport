import { useMemo } from 'react'
import type { ReactNode } from 'react'

import { getMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { allowInProject } from '../../plan/projectPlan'
import { useConsoleDark } from '../../ui/dialog'
import { Feature } from '../../ui/Feature'
import { trackConsoleTool } from '../../views'
import {
  clickEditorRun,
  focusEditor,
  readEditorText,
  selectEditorResultTab,
  selectedEditorResultTab,
  writeEditorText,
} from '../consoleEditor'
import { pipelineRunStamp, subscribePipelineRuns } from '../pipeline'
import type { PipelineExplain } from '../pipelineExplain'
import { explainMetricsTextOf } from '../queryExplain'
import type { QueryExplain } from '../queryExplain'
import { describeQuery } from '../quickQuery/autoName'
import { builderCurrentFilter } from '../quickQuery/currentFilter'
import { ExplainAskButton, ExplainGeminiBox } from './ExplainGeminiBox'
import type { ExplainFix } from './ExplainGeminiBox'
import { ExplainIndexPlace, ExplainIndexRow } from './IndexRow'
import type { IndexPlace } from './IndexRow'
import { indexJobKey, targetOfDatabase, useIndexJob } from './indexJob'
import { indexIdsOfTree, readIndexPlan } from './indexPlan'
import { explainQuestion } from './question'
import { askExplainGemini, markExplainFixed, readExplainAsk, useExplainAsk } from './store'

// The ✦ and the plain explanation box in the "Query explain" tab of the query builder (Standard) and the query editor
// (Enterprise Native and MongoDB compatibility) (2026-12-19, `.cx` in the mockup). Both use the same query explain tab
// of the console, so building it once puts it in both. Where it goes is decided by the query explain gate of
// checkAndRender.tsx:
//
// - ✦: first in the button row at the top right of the code block (before the view mode button and Copy), in the same
//   40px circle. It appears only for runs that a summary can be made for (the gate's identity check), same as the view
//   mode button. In a blocked project of the Free plan, clicking it opens the pricing dialog.
// - Box: first inside the code block (before the content in every view: Raw, Split or Visual). A new run changes the
//   explanation (the key belongs to the run), so the box goes away.
//
// The question (question.ts): for the query builder, the last run query from the URL
// (`collection: … / filter: … / sort: … / limit: …`, the same English lines as for naming quick queries) and the raw
// `explainMetrics` of that run. It asks for neither a fixed query nor an index (Standard does not create indexes). For
// the query editor, the text of the editor and the explain text of that run; the fixed query comes as one code block
// and the index as one line of JSON.
//
// "Fix it this way" (query editor only) pastes the fixed query into the console's editor (`writeEditorText` in
// consoleEditor.ts, one undo step). It does not run it. Once inserted it reads "✓ Fixed". It does not appear if the
// query in the answer is the same as the current text of the editor.
//
// Index row (query editor only, 2026-12-20, IndexRow.tsx): if the index JSON in the answer passes the check
// (indexPlan.ts), `orders ↑status ↓total` and [Create index] appear below the explanation. Creation, progress and the
// before/after comparison are kept per database and editor text (indexJob.ts). [Run again] presses the console's "Run"
// (`clickEditorRun` in consoleEditor.ts). For a run nothing was asked about (one that was run again), the place of the
// box shows one line with the index progress or the before/after of that query.

/**
 * The query explain the box is shown for: the run chosen by the gate. For the query editor it also carries the database
 * of that run (`projects/{p}/databases/{d}`) and the time it arrived.
 */
export type ConsoleExplain =
  | Readonly<{ surface: 'builder'; explain: QueryExplain }>
  | Readonly<{ surface: 'editor'; explain: PipelineExplain; isMongo: boolean; database: string; arrivedAt: number }>

const keys = new WeakMap<object, string>()
let lastKey = 0

/** The box key of that run. The explain object itself is the identity of the run (same as the gate). */
export function consoleExplainKey(shown: ConsoleExplain): string {
  let key = keys.get(shown.explain)

  if (key === undefined) {
    lastKey += 1
    key = `${shown.surface}:${lastKey}`
    keys.set(shown.explain, key)
  }

  return key
}

/** The button row: ✦ and the button after it (view mode). */
export function ConsoleExplainHead({ shown, children }: { shown: ConsoleExplain; children: ReactNode }) {
  const isDark = useConsoleDark(true)
  const askKey = consoleExplainKey(shown)

  return (
    <div className={`explain-head explain-gemini${isDark ? ' dark' : ''}`}>
      <Feature id="firestore/query/explain-gemini">
        <ExplainAskButton askKey={askKey} className="qx-gem cx-gem" onAsk={() => askConsoleExplain(shown, askKey)} />
      </Feature>
      {children}
    </div>
  )
}

/**
 * The plain explanation box at the very start of the code block. Not drawn if nothing was asked (in the query editor,
 * if there is an index created from that query, its line goes there).
 */
export function ConsoleExplainBox({ shown }: { shown: ConsoleExplain }) {
  const askKey = consoleExplainKey(shown)
  const state = useExplainAsk(askKey)
  const place = useMemo(() => editorIndexPlace(shown), [shown])
  // The index created from that query: even if nothing was asked, one line with its progress or before/after is shown
  // in the place of the box.
  const job = useIndexJob(place?.key ?? null)
  const isDark = useConsoleDark(state !== null || job !== null)
  const code = shown.surface === 'editor' && state?.status === 'answered' ? state.answer.code : null
  const fixed = state?.status === 'answered' ? state.fixed : null
  const indexJson = state?.status === 'answered' ? state.answer.index : null
  // If the query in the answer is the same as the current text of the editor, there is nothing to fix. Checked once,
  // when the answer arrives.
  const isSame = useMemo(() => {
    if (code === null) {
      return true
    }

    const read = readEditorText()

    return read.ok && sameQuery(read.text, code)
  }, [code])
  const plan = useMemo(
    () =>
      place === null || shown.surface !== 'editor'
        ? null
        : readIndexPlan(indexJson, { explain: place.explain, query: place.query, isMongo: shown.isMongo }),
    [indexJson, place, shown],
  )

  if (state === null) {
    return place === null || job === null ? null : (
      <div className={`cx-gemini explain-gemini${isDark ? ' dark' : ''}`}>
        <ExplainIndexPlace place={place} />
      </div>
    )
  }

  const fix: ExplainFix | null =
    code === null || isSame
      ? null
      : {
          isFixed: fixed !== null,
          onFix: () => {
            if (writeEditorText(code) === 'failed') {
              return
            }

            focusEditor()
            markExplainFixed(askKey, code)
            trackConsoleTool('explain_gemini_fix', { surface: 'editor' })
          },
        }

  return (
    <div className={`cx-gemini explain-gemini${isDark ? ' dark' : ''}`}>
      <ExplainGeminiBox
        askKey={askKey}
        fix={fix}
        index={place !== null && plan !== null ? <ExplainIndexRow place={place} plan={plan} /> : null}
      />
    </div>
  )
}

/**
 * Where the index of a query editor run belongs: the database and the current text of the editor. The numbers are the
 * same fields as in the summary card (read units, and the `latency` text of the tree root). null for the query builder
 * or if the editor text cannot be read.
 */
function editorIndexPlace(shown: ConsoleExplain): (IndexPlace & { query: string }) | null {
  if (shown.surface !== 'editor') {
    return null
  }

  const target = targetOfDatabase(shown.database)
  const read = readEditorText()

  if (target === null || !read.ok) {
    return null
  }

  return {
    key: indexJobKey(shown.database, read.text),
    query: read.text,
    target,
    surface: 'editor',
    edition: shown.isMongo ? 'mongo' : 'enterprise',
    numbers: { readUnits: shown.explain.readUnits, latency: shown.explain.root?.stats.latency ?? null },
    explain: shown.explain,
    indexIds: indexIdsOfTree(shown.explain),
    arrivedAt: shown.arrivedAt,
    onRerun: () => {
      rerunInExplainTab(shown.database)
    },
  }
}

/**
 * Limit on waiting for the run that was run again. Past it, the tab is not switched back (the user is already doing
 * something else).
 */
const RERUN_WAIT_MS = 60_000

/**
 * Limit and interval for waiting until the console redraws the query explain tab after the run arrives (measured
 * 2026-12-20: about 0.35 seconds after the response).
 */
const TAB_WAIT_MS = 5_000
const TAB_POLL_MS = 100

/**
 * [Run again]: presses the console's "Run" and, when the response of that run arrives, returns to the tab that was open
 * when it was pressed (Query explain). The console goes straight to the "Results" tab on a run, while in the mockup the
 * before/after line appears where the run was started again (Query explain).
 *
 * During a run the console takes the query explain tab away (the only tab is "Results") and redraws it after the
 * response. When the response arrives the tab is not there yet, so this waits briefly for it to appear and then selects
 * it (measured 2026-12-20).
 */
function rerunInExplainTab(database: string): void {
  const tab = selectedEditorResultTab()
  const before = pipelineRunStamp(database)?.id

  if (clickEditorRun() !== 'clicked' || tab === null) {
    return
  }

  const stop = subscribePipelineRuns(() => {
    if (pipelineRunStamp(database)?.id === before) {
      return
    }

    stop()
    clearTimeout(timer)
    selectTabWhenShown(tab, Date.now() + TAB_WAIT_MS)
  })
  const timer = setTimeout(stop, RERUN_WAIT_MS)
}

/**
 * Selects the tab at that position once it appears in the result card. Gives up if it does not appear within the limit.
 */
function selectTabWhenShown(tab: number, until: number): void {
  if (selectEditorResultTab(tab) || Date.now() >= until) {
    return
  }

  setTimeout(() => selectTabWhenShown(tab, until), TAB_POLL_MS)
}

/** ✦: asks if nothing was asked yet or if it failed. An answered box is already visible. */
function askConsoleExplain(shown: ConsoleExplain, key: string): void {
  const asked = readExplainAsk(key)

  if ((asked !== null && asked.status !== 'failed') || !allowInProject('explain_gemini')) {
    return
  }

  askExplainGemini({
    key,
    surface: shown.surface,
    edition: shown.surface === 'builder' ? 'standard' : shown.isMongo ? 'mongo' : 'enterprise',
    prompt: async () => consoleExplainQuestion(shown, getMessages(), new URL(location.href)),
  })
}

/** The question. Throws if there is no raw explain ("Couldn’t open Gemini"). */
export function consoleExplainQuestion(shown: ConsoleExplain, t: Messages, url: URL): string {
  const words = t.explainGemini.prompt

  if (shown.surface === 'builder') {
    const explain = explainMetricsTextOf(shown.explain)

    if (explain === null) {
      throw new Error('no explain metrics')
    }

    return explainQuestion(
      { surface: 'builder', withIndex: false, query: builderQueryLines(url).join('\n'), explain },
      words,
    )
  }

  const read = readEditorText()

  return explainQuestion(
    { surface: 'editor', withIndex: true, query: read.ok ? read.text : '', explain: shown.explain.text },
    words,
  )
}

/**
 * The last run query of the query builder: one line for the scope, then the conditions, sort and limit (the
 * `describeQuery` lines used for naming quick queries). The console writes `query` to the URL only when it runs, so it
 * is the query of that explanation. If the shape cannot be read, only the scope.
 */
export function builderQueryLines(url: URL): string[] {
  const scopeName = url.searchParams.get('scopeName')
  const scope = scopeName
    ? [`${url.searchParams.get('scopeType') === 'collection_group' ? 'collection group' : 'collection'}: ${scopeName}`]
    : []
  const filter = builderCurrentFilter(url)

  return [...scope, ...((filter === null ? null : describeQuery(filter)) ?? [])]
}

/** Compares without trailing whitespace and blank lines. */
function sameQuery(a: string, b: string): boolean {
  const flat = (text: string) =>
    text
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line !== '')
      .join('\n')

  return flat(a) === flat(b)
}
