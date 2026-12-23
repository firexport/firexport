import type { FirestoreTarget } from '../../../../utils/googleApi'
import { firstShapes, schemaPrompt } from './prompt'
import type { SchemaPrompt, SchemaPromptWords } from './prompt'
import { LIGHT_SCAN_TIMEOUT_MS, databaseOfTarget, lightScanFor, needsLightScan, readSchemaScan } from './scan'
import { isSchemaIgnored, loadSchema } from './store'

// The structure included in the question of the Gemini field (2026-12-16, script stage 4). It reads the collected
// structure and, if that is not enough, does a light scan first (scan.ts). When 20 seconds pass or the user stops it
// with ■, it asks with what has been read so far. After 20 seconds the scan still runs to the end for the next question
// to use (■ stops the scan too). Without an account (before access is allowed) it does not read and includes only what
// is known. While a full Scan is running, that fills it in, so no light scan is done.

export type SchemaForQuestion = {
  target: FirestoreTarget
  /** The Google account, only once access is allowed (`ready`). If null, nothing is read. */
  account: string | null
  /** What the user typed. Collections named in it are included first. */
  request: string
  /** The path of the open collection (`users/u1/orders`), included first. null if there is none. */
  entered: string | null
  signal: AbortSignal
  /** A light scan is starting (`Reading structure…` below the box). */
  onLightScan: () => void
  words: SchemaPromptWords
}

/**
 * The structure lines of the question. Does not throw: if it cannot be read, there are no lines (it asks without the
 * structure).
 */
export async function schemaForQuestion({
  target,
  account,
  request,
  entered,
  signal,
  onLightScan,
  words,
}: SchemaForQuestion): Promise<SchemaPrompt> {
  try {
    const database = databaseOfTarget(target)

    if (isSchemaIgnored(database)) {
      return { lines: [], collections: 0 }
    }

    let schema = await loadSchema(database)

    if (
      account !== null &&
      !signal.aborted &&
      readSchemaScan(database).status !== 'scanning' &&
      needsLightScan(schema)
    ) {
      onLightScan()
      await lightScanWithin({ target, account }, firstShapes(schema, { entered, request }), signal)
      schema = await loadSchema(database)
    }

    return schemaPrompt(schema, { first: firstShapes(schema, { entered, request }), words })
  } catch (e) {
    console.log(e)
    return { lines: [], collections: 0 }
  }
}

/**
 * Waits for the light scan up to `LIGHT_SCAN_TIMEOUT_MS`. After that it returns at once (the scan keeps running). If
 * `signal` is aborted (■), new requests of the scan stop too.
 */
async function lightScanWithin(
  access: { target: FirestoreTarget; account: string },
  first: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  const scan = lightScanFor(
    access,
    first.map((shape) => shape.split('/')[0] ?? shape),
  )
  const stop = () => scan.controller.abort()
  let timer: ReturnType<typeof setTimeout> | undefined
  let resolveWait = () => {}

  signal.addEventListener('abort', stop)

  try {
    await Promise.race([
      scan.promise,
      new Promise<void>((resolve) => {
        resolveWait = resolve
        timer = setTimeout(resolve, LIGHT_SCAN_TIMEOUT_MS)

        if (signal.aborted) {
          resolve()
        } else {
          signal.addEventListener('abort', () => resolve(), { once: true })
        }
      }),
    ])
  } finally {
    clearTimeout(timer)
    resolveWait()
    signal.removeEventListener('abort', stop)
  }
}
