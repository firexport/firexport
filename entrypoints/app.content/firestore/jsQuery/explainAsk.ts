import type { Messages } from '../../../../utils/i18n/messages/en'
import { explainQuestion } from '../explainGemini/question'
import { shownPlaceOf } from './explainRows'
import type { JsQueryExplainRow } from './explainRows'
import { fitsGemini, jsCodeRules } from './gemini'

// The question asked with ✦ in the query explain tab of a script (2026-12-19; the frame is explainGemini/question.ts).
// It asks about that one row:
//
// - **Current code**: the whole code of that run (without blank lines). If it is too long for the question
//   (`fitsGemini`, the same limit as the Gemini field), it is left out, and so is the line asking for a fix.
// - **Request asked about**: one line, just as the row shows it: kind and path, conditions, number of times, returned,
//   reads, time. A grouped row keeps its `*` placeholders and its time is the total.
// - **Google's query explanation**: the raw explain of that request (JSON on Standard, text for a pipeline). For a
//   grouped row it is that of the first run, the one being held, so `first run:` is put in front.
// - The code rules are those of the Gemini field (`jsCodeRules` in jsQuery/gemini.ts), except that "avoid composite
//   indexes" is left out, because an index can be the answer. On Enterprise the index JSON line is included. The
//   database structure (schema/question.ts) is read by the screen.

export type ScriptExplainAsk = {
  row: JsQueryExplainRow
  /** The code of that run. */
  code: string
  isEnterprise: boolean
  structure: readonly string[]
  timeZone?: string
}

/** The question. null if the row has no raw explain (✦ does not appear on such a row). */
export function scriptExplainQuestion(
  { row, code, isEnterprise, structure, timeZone }: ScriptExplainAsk,
  t: Messages,
): string | null {
  const explain = row.runs.find((run) => run.raw !== null)?.raw ?? null

  if (explain === null) {
    return null
  }

  return explainQuestion(
    {
      surface: 'script',
      withIndex: isEnterprise,
      rules: jsCodeRules({ isEnterprise, timeZone, withIndex: false }, t.jsQuery.gemini.prompt),
      structure,
      query: fitsGemini(code) ? code : '',
      request: requestLine(row, isEnterprise, t),
      explain,
      isFirstRun: row.times > 1,
    },
    t.explainGemini.prompt,
  )
}

/**
 * The request asked about: `Pipeline orders · once · Returned 5 · Read units 4,112 · Latency 1,420.36 ms`. Unknown
 * numbers are left out.
 */
export function requestLine(row: JsQueryExplainRow, isEnterprise: boolean, t: Messages): string {
  const { path, cond } = shownPlaceOf(row)
  const number = (value: number) => value.toLocaleString(t.intl)
  // The reads column on Enterprise is read units: the same name and number as the column on the screen
  // (JsQueryExplain.tsx).
  const isUnits = isEnterprise
  const reads = isUnits ? row.readUnits : row.reads
  const readsLabel = isUnits ? t.pipelineExplain.readUnits : t.queryExplain.reads
  const timeLabel = isUnits ? t.pipelineExplain.latency : t.queryExplain.serverTime
  const time = (ms: number) =>
    isUnits ? `${ms.toLocaleString(t.intl, { maximumFractionDigits: 2 })} ms` : t.queryExplain.milliseconds(ms)

  return [
    `${t.jsQuery.explain.kinds[row.kind]} ${path}`,
    ...(cond === '' ? [] : [cond]),
    t.explainGemini.prompt.times(row.times),
    ...(row.returned === null ? [] : [`${t.queryExplain.returned} ${number(row.returned)}`]),
    ...(reads === null ? [] : [`${readsLabel} ${number(reads)}`]),
    ...(row.ms === null
      ? []
      : [`${row.times > 1 ? t.explainGemini.prompt.sum(timeLabel) : timeLabel} ${time(row.ms)}`]),
  ].join(' · ')
}
