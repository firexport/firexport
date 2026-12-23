import { consoleHref } from '../../consoleLocation'
import { readEditorText } from '../consoleEditor'
import { pipelineRunStamp, subscribePipelineRuns } from '../pipeline'
import { queryRunKeyOf } from '../queryRun'
import { cleanQuestion } from '../quickQuery/question'
import { readDatabasePrefix } from '../util'
import { pipelineRunKey } from './source'
import type { ChartSource } from './source'

// The queries made by "Query in plain words" and **the text of their requests** (2026-12-15, result charts).
// That one line goes into the question for the Gemini suggestion (`chartPrompt` in gemini.ts), because what the user
// wanted to see is the best clue for choosing a chart. The rule engine does not read it (that would take a dictionary
// of words in nine languages).
//
// A request belongs **only to the results of the query it made**. It is not attached to the results of a query that was
// edited by hand: the text no longer describes that query.
//
//   Query builder   The run key is the same (`queryRunKeyOf` in queryRun.ts: database, scope, query text). Running the
//                   same query again keeps it.
//   Query editor    When the run's response arrives, the editor text is exactly what the natural language field wrote
//                   (the same check as "Current filter" in currentFilter.ts). It is tied to that one run, and running
//                   the same text again moves it to the new run. If a run arrives with different text, the request is
//                   forgotten. It is also forgotten if the text cannot be read in full.
//
// It lives only in the tab's memory: a reload forgets it. It is text typed by the user, so it goes neither into
// analytics nor into storage. The only place it goes is the console's Gemini input box (where "Query in plain words"
// has already sent the same text). **If the user wrote a value (of a condition) in that text, the value goes along
// too.** This is the only place where values get into the question for the Gemini suggestion.
//
// The functions in this file do not throw.

/** Query builder: the request for each run key. Grows only by as many as were asked in this tab. */
const builderAsked = new Map<string, string>()

/** How many the query builder remembers. Beyond that, the oldest are forgotten first. */
const MAX_BUILDER_ASKED = 20

type EditorAsked = {
  /** The text that the natural language field wrote into the editor. */
  text: string
  question: string
  /** The database's last run at the time of writing. Only a later run can be the run of this request. */
  stampBefore: number
  /** The run in which this request's query ran. null while the response has not arrived. */
  stampId: number | null
}

/** Query editor: the last request of each database (`readDatabasePrefix`). */
const editorAsked = new Map<string, EditorAsked>()

let stopListening: (() => void) | null = null

function sameText(a: string, b: string): boolean {
  const flat = (text: string) =>
    text
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n')
      .trim()

  return flat(a) === flat(b)
}

/**
 * Query builder: the answer of the natural language field was run (call this after the URL has become that query). Ties
 * the request to the run key of the current URL.
 */
export function noteAskedBuilderQuery(question: string, url?: URL): void {
  try {
    const text = cleanQuestion(question)
    const key = queryRunKeyOf(url ?? new URL(consoleHref()))

    if (text === null || key === null) {
      return
    }

    // Inserted again to move it to the end. The order of forgetting is the order of insertion.
    builderAsked.delete(key)
    builderAsked.set(key, text)

    for (const oldest of builderAsked.keys()) {
      if (builderAsked.size <= MAX_BUILDER_ASKED) {
        break
      }

      builderAsked.delete(oldest)
    }
  } catch (e) {
    console.log(e)
  }
}

/**
 * Query editor: the answer of the natural language field was written into the editor and Run was clicked (call this
 * before the response arrives). Reads the editor text now. If it cannot be read in full, nothing is tied.
 */
export function noteAskedEditorQuery(database: string, question: string): void {
  try {
    const text = cleanQuestion(question)
    const read = readEditorText()

    if (text === null || !read.ok) {
      editorAsked.delete(database)
      return
    }

    editorAsked.set(database, {
      text: read.text,
      question: text,
      stampBefore: pipelineRunStamp(database)?.id ?? 0,
      stampId: null,
    })
    stopListening ??= subscribePipelineRuns(onPipelineRun)
  } catch (e) {
    console.log(e)
  }
}

/** A query editor run has arrived. Ties the database's request to that run, or forgets it. */
function onPipelineRun(): void {
  for (const [database, asked] of editorAsked) {
    const stamp = pipelineRunStamp(database)

    // This was a run of another database. The last run of this database is unchanged.
    if (stamp === undefined || stamp.id <= asked.stampBefore || stamp.id === asked.stampId) {
      continue
    }

    const read = readEditorText()

    if (read.ok && sameText(read.text, asked.text)) {
      asked.stampId = stamp.id
    } else {
      editorAsked.delete(database)
    }
  }
}

/** The request that made the query of this run. null if the query did not come from "Query in plain words". */
export function askedQuestionOf(
  source: Pick<ChartSource, 'surface' | 'runKey'>,
  url: URL = new URL(consoleHref()),
): string | null {
  try {
    // Script code does not come from "Query in plain words" (2026-12-16).
    if (source.surface === 'script') {
      return null
    }

    if (source.surface === 'query-builder') {
      const key = queryRunKeyOf(url)

      return key === null ? null : (builderAsked.get(key) ?? null)
    }

    const database = readDatabasePrefix(url)
    const asked = database === null ? undefined : editorAsked.get(database)

    return database !== null &&
      asked !== undefined &&
      asked.stampId !== null &&
      source.runKey === pipelineRunKey(database, asked.stampId)
      ? asked.question
      : null
  } catch (e) {
    console.log(e)

    return null
  }
}

/** @internal For tests only. */
export function resetAskedQueries(): void {
  builderAsked.clear()
  editorAsked.clear()
  stopListening?.()
  stopListening = null
}
