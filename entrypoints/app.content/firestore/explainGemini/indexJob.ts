import { useEffect, useSyncExternalStore } from 'react'

import { GOOGLE_API_ERRORS, GoogleApiError, deniedReasonOf, requestGoogleApi } from '../../../../utils/googleApi'
import type { FirestoreTarget } from '../../../../utils/googleApi'
import { trackConsoleTool } from '../../views'
import { isSamePlan, newIndexOf } from './indexPlan'
import type { IndexPlan } from './indexPlan'

// The one index created by the index row of the explanation box (2026-12-20): request, reading the progress, leaving
// and coming back, failure, deletion, and deciding "Used the new index".
//
// 1. Create: index creation of the Admin API (`firestoreIndex` in the background, with the user's Google access). The
//    body is Gemini's proposal plus the density, multikey and apiScope set by Firexport (`newIndexOf` in indexPlan.ts).
//    The answer comes right away with the operation name and the name of the new index.
// 2. Progress: reads the operation every 5 seconds and shows "Creating index · 37%" from the completed and estimated
//    work of `progressDocuments`. Without an estimate, "Creating index". When finished, "Index created".
// 3. Comparison: when a run of the same query arrives after the index is finished, its numbers are compared with those
//    from before the creation (the "before" summary). If the tree has the ID of the new index, "Used the new index". If
//    the new index was not used or the read units grew, "Delete index".
// 4. Leaving and coming back: the operation name and the "before" summary are kept on the device (`storage.local`) per
//    database and query. Coming back with the same query continues to show the progress, and for a run after the index
//    is finished the comparison appears. Deleted after 7 days. If the text of the query changes, it does not belong to
//    that query and is not shown (it is shown again if the change is undone).
//
// The key is `{projects/p/databases/d}\n{query}`, where the query is the editor text (query editor), or the script code
// plus the key of the row (script). Failed, "Already exists", deleting and deleted are not kept on the device (visible
// only in this tab).

export type IndexSurface = 'script' | 'editor'

export type IndexEdition = 'enterprise' | 'mongo'

/** The numbers to compare: read units and latency (exactly the text drawn in that place). null if unknown. */
export type IndexNumbers = Readonly<{ readUnits: number | null; latency: string | null }>

export type IndexJobStatus =
  | 'creating'
  | 'building'
  | 'built'
  | 'compared'
  | 'exists'
  | 'deleting'
  | 'deleted'
  | 'failed'

/**
 * What failed: `consent` is access (allow again), `iam` means that account has no index permission, `other` is Google's
 * text as is (`text`).
 */
export type IndexFailure = Readonly<{ kind: 'consent' | 'iam' | 'other'; action: 'create' | 'delete'; text: string }>

export type IndexJob = Readonly<{
  key: string
  database: string
  surface: IndexSurface
  edition: IndexEdition
  plan: IndexPlan
  before: IndexNumbers
  status: IndexJobStatus
  operation: string | null
  indexName: string | null
  /** The progress while creating (0 to 99). null without an estimate. */
  progress: number | null
  builtAt: number | null
  after: (IndexNumbers & Readonly<{ used: boolean }>) | null
  failure: IndexFailure | null
  createdAt: number
}>

export type IndexCreateRequest = {
  key: string
  target: FirestoreTarget
  account: string | undefined
  surface: IndexSurface
  edition: IndexEdition
  plan: IndexPlan
  before: IndexNumbers
}

/** Where it is kept on the device: one per database and query. */
export const INDEX_JOBS_KEY = 'explainGeminiIndexJobs'

/** How long it is kept on the device. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000

/** How many are kept on the device, newest first. */
const KEEP_JOBS = 20

/** The interval for reading the operation. */
const POLL_MS = 5_000

/**
 * The states kept on the device: those after the operation name was received. The second or so of waiting for the
 * answer to the create request (`creating`) is not kept.
 */
const KEPT_STATUSES = new Set<IndexJobStatus>(['building', 'built', 'compared'])

const jobs = new Map<string, IndexJob>()
const polling = new Set<string>()
const listeners = new Set<() => void>()

let loaded: Promise<void> | null = null

/**
 * The key for that database and query. Queries are compared without leading and trailing whitespace, blank lines and
 * whitespace at line ends.
 */
export function indexJobKey(database: string, query: string): string {
  return `${database}\n${normalizeQuery(query)}`
}

export function normalizeQuery(query: string): string {
  return query
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .join('\n')
}

/**
 * The job of that key. The first call reads from the device and, if it is still being created, starts reading the
 * progress again.
 */
export function useIndexJob(key: string | null): IndexJob | null {
  const read = () => (key === null ? null : (jobs.get(key) ?? null))
  const job = useSyncExternalStore(subscribe, read, read)

  useEffect(() => {
    if (key !== null) {
      loadIndexJobs()
        .then(() => resumePolling(key))
        .catch((e) => console.log(e))
    }
  }, [key])

  return job
}

export function readIndexJob(key: string): IndexJob | null {
  return jobs.get(key) ?? null
}

/** Whether the job is for this index: even for the same query, if another index was proposed, a new one is created. */
export function isJobOf(job: IndexJob | null, plan: IndexPlan): job is IndexJob {
  return job !== null && isSamePlan(job.plan, plan)
}

/** Creates it, replacing the earlier job of the same key. Does nothing if one is already being created. */
export async function createIndexJob(request: IndexCreateRequest): Promise<void> {
  await loadIndexJobs()

  const current = jobs.get(request.key)

  if (current !== undefined && isSamePlan(current.plan, request.plan) && isBusy(current.status)) {
    return
  }

  const job: IndexJob = {
    key: request.key,
    database: databaseOf(request.target),
    surface: request.surface,
    edition: request.edition,
    plan: request.plan,
    before: request.before,
    status: 'creating',
    operation: null,
    indexName: null,
    progress: null,
    builtAt: null,
    after: null,
    failure: null,
    createdAt: Date.now(),
  }

  put(job)

  try {
    const { result } = await requestGoogleApi('firestoreIndex', {
      account: request.account,
      target: request.target,
      request: { op: 'createIndex', collectionGroup: request.plan.collectionGroup, index: newIndexOf(request.plan) },
    })
    const operation = typeof result?.name === 'string' ? result.name : null
    const indexName = typeof result?.metadata?.index === 'string' ? result.metadata.index : null

    if (jobs.get(job.key) !== job) {
      return
    }

    const next: IndexJob = { ...job, status: 'building', operation, indexName }

    put(next)
    track(next, 'created', {})

    if (operation === null) {
      put({ ...next, status: 'failed', failure: { kind: 'other', action: 'create', text: 'no operation' } })
      return
    }

    resumePolling(job.key)
  } catch (e) {
    console.log(e)

    if (jobs.get(job.key) !== job) {
      return
    }

    if (e instanceof GoogleApiError && e.code === 'ALREADY_EXISTS') {
      put({ ...job, status: 'exists' })
      track(job, 'exists', {})
      return
    }

    const failure = failureOf(e, 'create')

    put({ ...job, status: 'failed', failure })
    track(job, 'failed', { failure_reason: failure.kind, action: 'create' })
  }
}

/**
 * A run after the index was finished has been compared: the comparison appears. The same run is not compared again (if
 * already compared, it stays as it is).
 */
export function markIndexCompared(key: string, after: IndexNumbers & { used: boolean }): void {
  const job = jobs.get(key)

  if (job?.status !== 'built') {
    return
  }

  const next: IndexJob = { ...job, status: 'compared', after }

  put(next)
  track(next, 'compared', {
    used: after.used,
    ...(job.before.readUnits === null ? {} : { read_units_before: job.before.readUnits }),
    ...(after.readUnits === null ? {} : { read_units_after: after.readUnits }),
  })
}

/**
 * "Delete index": only that one index, with the same access. There is no confirmation (it can be created again, and on
 * Enterprise queries do not fail without it).
 */
export async function deleteIndexJob(key: string, target: FirestoreTarget, account: string | undefined): Promise<void> {
  const job = jobs.get(key)

  if (job === undefined || job.indexName === null || job.status === 'deleting' || job.status === 'deleted') {
    return
  }

  const deleting: IndexJob = { ...job, status: 'deleting', failure: null }

  put(deleting)

  try {
    await requestGoogleApi('firestoreIndex', {
      account,
      target,
      request: { op: 'deleteIndex', index: job.indexName },
    })

    if (jobs.get(key) === deleting) {
      put({ ...deleting, status: 'deleted' })
      track(job, 'deleted', {})
    }
  } catch (e) {
    console.log(e)

    if (jobs.get(key) === deleting) {
      const failure = failureOf(e, 'delete')

      put({ ...job, failure })
      track(job, 'failed', { failure_reason: failure.kind, action: 'delete' })
    }
  }
}

/**
 * Whether the comparison should appear: the run arrived after the index was finished. `arrivedAt` is when that run
 * arrived (for a script, when it started).
 */
export function isAfterBuild(job: IndexJob | null, arrivedAt: number): boolean {
  return job?.status === 'built' && job.builtAt !== null && arrivedAt > job.builtAt
}

/** The progress, from completed and estimated work (never above 99 before the end). null without an estimate. */
export function progressOf(metadata: unknown): number | null {
  const progress = (metadata as { progressDocuments?: { completedWork?: unknown; estimatedWork?: unknown } } | null)
    ?.progressDocuments
  const completed = Number(progress?.completedWork)
  const estimated = Number(progress?.estimatedWork)

  if (!Number.isFinite(completed) || !Number.isFinite(estimated) || estimated <= 0) {
    return null
  }

  return Math.max(0, Math.min(99, Math.floor((completed / estimated) * 100)))
}

/** For tests: makes it read from the device again and empties the jobs. */
export function resetIndexJobsForTest(): void {
  jobs.clear()
  polling.clear()
  loaded = null
  notify()
}

function isBusy(status: IndexJobStatus): boolean {
  return status === 'creating' || status === 'building' || status === 'deleting'
}

function resumePolling(key: string): void {
  const job = jobs.get(key)

  if (job?.status !== 'building' || job.operation === null || polling.has(key)) {
    return
  }

  polling.add(key)
  setTimeout(() => {
    poll(key).catch((e) => console.log(e))
  }, POLL_MS)
}

async function poll(key: string): Promise<void> {
  const job = jobs.get(key)

  if (job?.status !== 'building' || job.operation === null) {
    polling.delete(key)
    return
  }

  try {
    const { result } = await requestGoogleApi('firestoreIndex', {
      target: targetOf(job.database),
      request: { op: 'getOperation', operation: job.operation },
    })
    const current = jobs.get(key)

    if (current?.status !== 'building' || current.operation !== job.operation) {
      polling.delete(key)
      return
    }

    if (result?.done === true) {
      polling.delete(key)

      if (result.error !== undefined) {
        const text = typeof result.error?.message === 'string' ? result.error.message : 'index build failed'

        put({ ...current, status: 'failed', failure: { kind: 'other', action: 'create', text } })
        track(current, 'failed', { failure_reason: 'other', action: 'create' })
        return
      }

      const indexName = typeof result.response?.name === 'string' ? result.response.name : current.indexName
      const built: IndexJob = { ...current, status: 'built', indexName, progress: null, builtAt: Date.now() }

      put(built)
      track(built, 'built', {})
      return
    }

    put({ ...current, progress: progressOf(result?.metadata) })
  } catch (e) {
    // Read again next time: a brief network or token failure does not make it let go of the progress.
    console.log(e)
  }

  polling.delete(key)
  resumePolling(key)
}

function failureOf(e: unknown, action: IndexFailure['action']): IndexFailure {
  if (!(e instanceof GoogleApiError)) {
    return { kind: 'other', action, text: e instanceof Error ? e.message : String(e) }
  }

  if (
    e.code === GOOGLE_API_ERRORS.consentRequired ||
    e.code === GOOGLE_API_ERRORS.consentCancelled ||
    e.code === 'UNAUTHENTICATED' ||
    deniedReasonOf(e) === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'
  ) {
    return { kind: 'consent', action, text: '' }
  }

  if (e.code === 'PERMISSION_DENIED' && deniedReasonOf(e) !== 'SERVICE_DISABLED') {
    return { kind: 'iam', action, text: '' }
  }

  return { kind: 'other', action, text: e.detail ? `${e.code}: ${e.detail}` : e.code }
}

function put(job: IndexJob): void {
  jobs.set(job.key, job)
  notify()
  save().catch((e) => console.log(e))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function loadIndexJobs(): Promise<void> {
  loaded ??= browser.storage.local
    .get(INDEX_JOBS_KEY)
    .then((stored) => {
      const now = Date.now()
      const list: unknown = (stored as Record<string, unknown>)[INDEX_JOBS_KEY]

      for (const raw of Array.isArray(list) ? list : []) {
        const job = keptJobOf(raw)

        // What already changed in this tab wins.
        if (job !== null && now - job.createdAt < KEEP_MS && !jobs.has(job.key)) {
          jobs.set(job.key, job)
        }
      }

      notify()
    })
    .catch((e) => {
      console.log(e)
    })

  return loaded
}

async function save(): Promise<void> {
  const now = Date.now()
  const kept = [...jobs.values()]
    .filter((job) => KEPT_STATUSES.has(job.status) && now - job.createdAt < KEEP_MS)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, KEEP_JOBS)
    .map(({ failure: _failure, ...job }) => job)

  await browser.storage.local.set({ [INDEX_JOBS_KEY]: kept })
}

/**
 * What was read from the device. Dropped if it does not have the right shape (we wrote it, but it may be an old
 * version).
 */
function keptJobOf(raw: unknown): IndexJob | null {
  const job = raw as Partial<IndexJob> | null

  if (
    typeof job?.key !== 'string' ||
    typeof job.database !== 'string' ||
    (job.surface !== 'script' && job.surface !== 'editor') ||
    (job.edition !== 'enterprise' && job.edition !== 'mongo') ||
    typeof job.plan?.collectionGroup !== 'string' ||
    !Array.isArray(job.plan.fields) ||
    typeof job.status !== 'string' ||
    !KEPT_STATUSES.has(job.status) ||
    typeof job.createdAt !== 'number' ||
    targetOf(job.database).projectId === ''
  ) {
    return null
  }

  return {
    key: job.key,
    database: job.database,
    surface: job.surface,
    edition: job.edition,
    plan: job.plan,
    before: job.before ?? { readUnits: null, latency: null },
    status: job.status,
    operation: typeof job.operation === 'string' ? job.operation : null,
    indexName: typeof job.indexName === 'string' ? job.indexName : null,
    progress: typeof job.progress === 'number' ? job.progress : null,
    builtAt: typeof job.builtAt === 'number' ? job.builtAt : null,
    after: job.after ?? null,
    failure: null,
    createdAt: job.createdAt,
  }
}

function databaseOf(target: FirestoreTarget): string {
  return `projects/${target.projectId}/databases/${target.databaseId}`
}

function targetOf(database: string): FirestoreTarget {
  return targetOfDatabase(database) ?? { projectId: '', databaseId: '' }
}

/** `projects/{p}/databases/{d}` → that database. null if it does not have that shape. */
export function targetOfDatabase(database: string): FirestoreTarget | null {
  const match = /^projects\/([^/]+)\/databases\/([^/]+)$/.exec(database)

  return match?.[1] === undefined || match[2] === undefined ? null : { projectId: match[1], databaseId: match[2] }
}

function track(
  job: IndexJob,
  stage: 'created' | 'built' | 'compared' | 'deleted' | 'exists' | 'failed',
  detail: { [key: string]: string | number | boolean },
): void {
  trackConsoleTool('explain_gemini_index', { surface: job.surface, edition: job.edition, stage, ...detail })
}
