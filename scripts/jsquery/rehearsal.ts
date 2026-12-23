// Rehearsal (2026-12-17): code that may open two projects (`rehearses`, codeShape.ts) is first run without requests.
// The runner works only in the one project open in the console, and a key alone does not tell which project it is
// (env.ts). If we stopped only on meeting the second one, the documents already deleted through the first one would be
// the ones here.
//
// The same code runs in a new Worker, but no requests go out. Every first read finds one document (so the code gets
// past `if (snap.empty) return`), and its fields can be used as anything (anything.ts). Writes get a success answer,
// logs are discarded, and timers do not wait (clock.ts). If the code opens a second project, the run ends with that
// error; in every other case, however the rehearsal ended, the code runs for real.
//
// This is not meant to catch everything (2026-12-18): code that opens a second project only depending on a value in a
// document gets through. The analysis that looked for several accounts in the text of the code was removed: in trying
// to catch more of the rare two-project code, it rejected common code that uses just one project.

import type {
  JsQueryHttpRequest,
  JsQueryHttpResponse,
  JsQueryStart,
} from '../../entrypoints/app.content/firestore/jsQuery/protocol'

/**
 * With `namesEnv`, an empty environment variable has its own name as its value. In a real run they are all empty, so
 * `STAGING_ID` and `PROD_ID` look like the same project. Because the code may take a different branch than in the real
 * run (`if (process.env.X)`), only what was opened through an environment variable is considered (refuse.ts).
 */
export type Rehearsal = { namesEnv: boolean }

/** The rehearsals that run side by side. */
export function rehearsalsOf({ plain }: Pick<JsQueryStart, 'plain'>): Rehearsal[] {
  return [{ namesEnv: false }, ...(/\bprocess\b/.test(plain) ? [{ namesEnv: true }] : [])]
}

/**
 * How long to wait for a rehearsal (in milliseconds). Code that computes for a long time must also get to its real run
 * soon. It normally finishes in 0.1 seconds.
 */
export const REHEARSAL_MS = 1000

const TRANSACTION = 'cmVoZWFyc2Fs'
const NAME = 'rehearsal'
/** Documents of a collection group are below another document: `doc.ref.parent.parent.id`. */
const UNDER = `${NAME}/${NAME}/`
/**
 * How many times to answer that a document exists: `while ((await ref(randomId()).get()).exists)` asks for a new one
 * every time.
 */
const MOST_FOUND = 200
/**
 * Code that asks the same thing this many times never ends: with made-up answers,
 * `while (left > 0) left -= (await q.limit(500).get()).size` does not go down.
 */
const MOST_ASKED = 500
const WRITE = /^(?:commit|batchWrite|beginTransaction|rollback)$/
const asked = new Map<string, number>()
let found = 0

/**
 * The answer for each request. Documents exist only the first time something is asked, so code that loops until
 * everything is deleted ends too. null if the code would never end however long it ran.
 */
export function rehearsalAnswer(request: JsQueryHttpRequest): JsQueryHttpResponse | null {
  const { pathname } = new URL(request.url)
  const [path = '', rpc] = decodeURIComponent(pathname)
    .replace(/^\/v\w+\//, '')
    .split(/:(?=\w+$)/)
  const body = JSON.parse(request.body || '{}')
  const question = `${request.url} ${request.body ?? ''}`
  const isFound = found < MOST_FOUND && !asked.has(question)
  const now = new Date().toISOString()
  const begun = body.newTransaction ? { transaction: TRANSACTION } : {}
  const writes: unknown[] = body.writes ?? []
  const documentAt = (name: string) => ({ name, fields: {}, createTime: now, updateTime: now })

  const times = (asked.get(question) ?? 0) + 1

  asked.set(question, times)
  found += Number(isFound)

  if (times > MOST_ASKED && !WRITE.test(rpc ?? '')) {
    return null
  }

  return { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify(answer()) }

  function pipelineDocument() {
    const [source] = body.structuredPipeline?.pipeline?.stages ?? []
    const { referenceValue, stringValue } = source?.args?.at(-1) ?? {}

    return referenceValue !== undefined
      ? documentAt(`${path}/documents${referenceValue}/${NAME}`)
      : source?.name === 'collection_group'
        ? documentAt(`${path}/documents/${UNDER}${stringValue}/${NAME}`)
        : { fields: {} }
  }

  function answer(): unknown {
    switch (rpc) {
      case 'batchGet':
        return [
          ...(body.newTransaction ? [begun] : []),
          ...(body.documents ?? []).map((name: string) =>
            isFound ? { found: documentAt(name), readTime: now } : { missing: name, readTime: now },
          ),
        ]
      case 'runQuery': {
        const { collectionId = NAME, allDescendants = false } = body.structuredQuery?.from?.[0] ?? {}

        return [
          {
            ...begun,
            readTime: now,
            ...(isFound
              ? { document: documentAt(`${path}/${allDescendants ? UNDER : ''}${collectionId}/${NAME}`) }
              : {}),
          },
        ]
      }
      case 'runAggregationQuery': {
        const aggregations: { alias: string; avg?: unknown }[] = body.structuredAggregationQuery?.aggregations ?? []

        return [
          {
            ...begun,
            result: {
              aggregateFields: Object.fromEntries(
                aggregations.map(({ alias, avg }) => [
                  alias,
                  avg && !isFound ? { nullValue: null } : { integerValue: isFound ? '1000' : '0' },
                ]),
              ),
            },
            readTime: now,
          },
        ]
      }
      case 'executePipeline':
        return [{ ...begun, executionTime: now, ...(isFound ? { results: [pipelineDocument()] } : {}) }]
      case 'commit':
        return { writeResults: writes.map(() => ({ updateTime: now })), commitTime: now }
      case 'batchWrite':
        return { writeResults: writes.map(() => ({ updateTime: now })), status: writes.map(() => ({})) }
      case 'beginTransaction':
        return { transaction: TRANSACTION }
      // There are never collections below a document, so code that walks down ends.
      case 'listCollectionIds':
        return isFound && path.endsWith('/documents') ? { collectionIds: [NAME] } : {}
      // `listDocuments()` reads the collection's address without an rpc name.
      case undefined:
        return isFound && request.method === 'GET' ? { documents: [documentAt(`${path}/${NAME}`)] } : {}
      default:
        return {}
    }
  }
}
