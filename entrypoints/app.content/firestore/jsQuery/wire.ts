import type { JsQueryHttpRequest, JsQueryHttpResponse } from './protocol'

// Reads one request of a script and its response. Shared by counting (counts.ts), places read (sources.ts), structure
// (schema/collect.ts) and run management (runner.ts). Pure functions only.
//
// - An address is split **before decoding**. Document and collection IDs can contain both `:` and `%2F`; decoding first
//   would make the end of `co:lon` read as a verb like `:runQuery`.
// - A database ID can start with `documents` (`documents-prod`), so it is read by position, not by searching for text.
// - A response body is parsed only once per response (`answerOf`), so that a large response is not parsed again by
//   every reader.

export type RequestPlace = {
  projectId: string
  databaseId: string
  /** The `:verb` at the end of the path (`runQuery` …). null for a document or collection path. GET has no verb. */
  rpc: string | null
  /** The segments below `documents` (decoded). Without the verb. */
  segments: string[]
}

const DOCUMENTS_PATH = /^\/v1\/projects\/([^/]+)\/databases\/([^/]+)\/documents((?:[/:].*)?)$/

/** What the request's address points to. null if it is not a Firestore data API address. */
export function placeOfRequest(request: JsQueryHttpRequest): RequestPlace | null {
  try {
    const match = typeof request.url === 'string' ? DOCUMENTS_PATH.exec(new URL(request.url).pathname) : null

    if (match === null) {
      return null
    }

    const raw = match[3] ?? ''
    const colon = request.method.toUpperCase() === 'GET' ? -1 : raw.indexOf(':', raw.lastIndexOf('/') + 1)
    const path = colon === -1 ? raw : raw.slice(0, colon)

    return {
      projectId: decodeURIComponent(match[1] ?? ''),
      databaseId: decodeURIComponent(match[2] ?? ''),
      rpc: colon === -1 ? null : raw.slice(colon + 1),
      segments: path
        .split('/')
        .filter((segment) => segment !== '')
        .map((segment) => decodeURIComponent(segment)),
    }
  } catch {
    return null
  }
}

const answers = new WeakMap<JsQueryHttpResponse, { json: any }>()

/** The response body (JSON). null if it cannot be read. */
export function answerOf(response: JsQueryHttpResponse): any {
  let answer = answers.get(response)

  if (answer === undefined) {
    answer = { json: parseJson(response.body) }
    answers.set(response, answer)
  }

  return answer.json
}

/** The request body (JSON). null if there is none or it cannot be read. */
export function bodyOf(request: JsQueryHttpRequest): any {
  return parseJson(request.body ?? '')
}

export function isOk(response: JsQueryHttpResponse): boolean {
  return response.status >= 200 && response.status < 300
}

/**
 * Names of the failures that the SDK retries by itself. The HTTP status also identifies HTML answers from a proxy (502
 * …).
 */
const RETRIED_CODES = new Set(['RESOURCE_EXHAUSTED', 'UNAVAILABLE', 'ABORTED', 'INTERNAL', 'DEADLINE_EXCEEDED'])
const RETRIED_STATUSES: { readonly [status: number]: string } = {
  429: 'RESOURCE_EXHAUSTED',
  500: 'INTERNAL',
  502: 'UNAVAILABLE',
  503: 'UNAVAILABLE',
  504: 'DEADLINE_EXCEEDED',
}

/** Google's status name (`RESOURCE_EXHAUSTED` …) if this is a failure the SDK will retry, otherwise null. */
export function retriedCodeOf(response: JsQueryHttpResponse): string | null {
  if (response.status < 400) {
    return null
  }

  const answer = answerOf(response)
  // Errors of a streaming RPC arrive wrapped in an array.
  const code = (Array.isArray(answer) ? answer[0] : answer)?.error?.status

  return typeof code === 'string'
    ? RETRIED_CODES.has(code)
      ? code
      : null
    : (RETRIED_STATUSES[response.status] ?? null)
}

// ---------------------------------------------------------------- Pipelines

export type PipelineStage = { name: string; args: PipelineValue[]; options: unknown }
export type PipelineValue = { referenceValue?: unknown; stringValue?: unknown; pipelineValue?: { stages?: unknown } }

/** The stages of an `executePipeline` request. */
export function pipelineStagesOf(body: any): PipelineStage[] {
  return stagesOf(body?.structuredPipeline?.pipeline)
}

/** The stages of one pipeline (`{ stages }`). Anything of the wrong shape becomes a stage with an empty name. */
export function stagesOf(pipeline: unknown): PipelineStage[] {
  return arrayOf((pipeline as { stages?: unknown } | null | undefined)?.stages).map((stage) => {
    const { name, args, options } = (stage ?? {}) as { name?: unknown; args?: unknown; options?: unknown }

    return { name: typeof name === 'string' ? name : '', args: arrayOf(args) as PipelineValue[], options }
  })
}

/**
 * Subpipelines inside the expressions of a stage (such as `toArrayExpression()`). Only one level: the caller looks
 * inside those again.
 */
export function nestedPipelinesOf(stage: PipelineStage): PipelineStage[][] {
  const found: PipelineStage[][] = []
  const stack: unknown[] = [stage.args, stage.options]

  while (stack.length > 0) {
    const value = stack.pop()

    if (value === null || typeof value !== 'object') {
      continue
    }

    const stages = (value as PipelineValue).pipelineValue?.stages

    if (Array.isArray(stages)) {
      found.push(stagesOf({ stages }))
      continue
    }

    for (const child of Object.values(value)) {
      stack.push(child)
    }
  }

  return found
}

/** Pipeline stages that write (SDK 9.4.1 pipelines/stage.js). The rest are `READ_STAGES` in protocol.ts. */
const WRITE_STAGES = new Set(['delete', 'update', 'insert', 'upsert'])

/** The name of the stage that writes, the last one. null if there is none. */
export function writeStageOf(stages: readonly PipelineStage[]): string | null {
  return stages.findLast(({ name }) => WRITE_STAGES.has(name))?.name ?? null
}

/** The results of a pipeline response, joining the `results` of each part. */
export function pipelineResultsOf(answer: unknown): unknown[] {
  return arrayOf(answer).flatMap((element) => arrayOf((element as { results?: unknown } | null)?.results))
}

// ---------------------------------------------------------------- Other

function parseJson(text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
