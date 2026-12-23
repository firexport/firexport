// The text of the blob Worker for one run (2026-12-16, stage 1 of scripts). sandbox.ts makes a Worker from this text,
// and the test harness (test/helpers/jsQueryHarness.ts) runs the same text in worker_threads. It looks like this.
//
//   importScripts(self.__fxBundleUrl = "<bundle>")   ← stack.ts uses this URL to spot the bundle's positions in a stack
//   ;(function () {                                  ← the names live in this function scope, see INFO below
//   const __fx = self.__fxJsQuery
//   let { db, admin, … } = __fx.env(<target>, <first line>, <shape of the code>)
//   __fx.main(async function () {                    ← the editor content is the body of an async function
//   <editor content>                                 ← this is line `USER_CODE_LINE`
//   ;return __fx.tail(typeof run === "function" ? run : undefined, <whether to call run() at the end>)
//   }, <where we inserted return before the last expression>)
//   })()
//
// INFO: The names are not placed at the top level of the Worker. Top-level lexical names are in their TDZ while
// importScripts evaluates the bundle, so references in the bundle such as `console` would throw (found by experiment).
// They are not function parameters either: the common `const db = admin.firestore()` in the user's code would collide
// with the parameter and be a SyntaxError. A name in the outer function is simply shadowed by a declaration of the same
// name in the inner function. It is `let` and not `const` because otherwise an undeclared `db = admin.firestore()`
// would give an error about assigning to a constant the user never made.

import { DYNAMIC_IMPORT } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import type { JsQueryStart } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import type { Rehearsal } from './rehearsal'
import type { ReturnAt } from './state'

/**
 * The names the user's code uses directly (what `makeEnv` in env.ts returns). The names of the pipeline functions are
 * added to these: the build defines them as `__JSQUERY_PIPELINE_NAMES__`, and sandbox.ts passes them in.
 */
export const CORE_NAMES = [
  'db',
  'admin',
  'getFirestore',
  'Firestore',
  'FieldValue',
  'FieldPath',
  'Filter',
  'AggregateField',
  'Timestamp',
  'GeoPoint',
  'VectorValue',
  'WriteBatch',
  'BulkWriter',
  'Transaction',
  'DocumentReference',
  'DocumentSnapshot',
  'QueryDocumentSnapshot',
  'CollectionReference',
  'CollectionGroup',
  'Query',
  'QuerySnapshot',
  'WriteResult',
  'GrpcStatus',
  'Pipelines',
  'execute',
  'MinKey',
  'MaxKey',
  'BsonObjectId',
  'BsonTimestamp',
  'Bytes',
  'Decimal128Value',
  'RegexValue',
  'Int32Value',
  'console',
  'require',
  'process',
  'Buffer',
  'setImmediate',
  'clearImmediate',
  'global',
  'module',
  'exports',
  '__filename',
  '__dirname',
  DYNAMIC_IMPORT,
] as const

/**
 * Which line of the blob (from 1) the first editor line is: the one after the five lines in the picture in the header
 * comment above.
 */
export const USER_CODE_LINE = 6

/** Where codeShape.ts inserted `return (`. null if it did not. */
function returnAtOf({ code, plain }: JsQueryStart): ReturnAt | null {
  if (code === plain) {
    return null
  }

  let at = 0

  while (code[at] === plain[at]) {
    at += 1
  }

  const before = code.slice(0, at).split('\n')

  return [before.length, before.at(-1)?.length ?? 0]
}

export function workerSource(options: {
  bundleUrl: string
  start: JsQueryStart
  pipelineNames: readonly string[]
  /** Sends no requests and only checks whether the code opens another project (rehearsal.ts). */
  rehearsal?: Rehearsal
}): string {
  // INFO: If `count += 1` picked up the pipeline function of that name, the function's text would be written to a
  // document. Without the name, it is a ReferenceError, as in Node.
  const { code, target, callsRun, assigned, usesDb, ownsDb, opensApp, idle } = options.start
  const pipelineNames = options.pipelineNames.filter((name) => !assigned.includes(name))
  // INFO: If the code assigns to `global.db`, we do not provide `db`: as in Node, the code sees the global one
  // (`if (!global.db) global.db = …`).
  const names = [...new Set([...CORE_NAMES, ...pipelineNames])].filter(
    (name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'run' && !(ownsDb && name === 'db'),
  )
  const shape = { usesDb, ownsDb, opensApp, idle }
  const header = [
    `${options.rehearsal ? `self.__fxRehearsal = ${JSON.stringify(options.rehearsal)};` : ''}importScripts(self.__fxBundleUrl = ${JSON.stringify(options.bundleUrl)})`,
    ';(function () {',
    'const __fx = self.__fxJsQuery',
    `let { ${names.join(', ')} } = __fx.env(${JSON.stringify(target)}, ${USER_CODE_LINE}, ${JSON.stringify(shape)})`,
    '__fx.main(async function () {',
  ]

  // INFO: If the number of header lines changes, USER_CODE_LINE must change too: the editor line numbers come from it.
  if (header.length + 1 !== USER_CODE_LINE) {
    throw new Error('workerSource: header length changed')
  }

  return [
    ...header,
    code,
    `;return __fx.tail(typeof run === "function" ? run : undefined, ${callsRun})`,
    `}, ${JSON.stringify(returnAtOf(options.start))})`,
    '})()',
    '',
  ].join('\n')
}
