import { useEffect, useMemo, useRef } from 'react'
import type { RefObject } from 'react'

import type { FirestoreTarget } from '../../../../utils/googleApi'
import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { useGoogleAccount } from '../../import/useGoogleAccount'
import type { GoogleAccountState } from '../../import/useGoogleAccount'
import { allowInProject } from '../../plan/projectPlan'
import { CheckIcon, GeminiSparkIcon, PlayCircleIcon } from '../../ui/icons'
import { isUserGesture } from '../../ui/userGesture'
import type { GestureEvent } from '../../ui/userGesture'
import type { PipelineExplain } from '../pipelineExplain'
import { createIndexJob, deleteIndexJob, isAfterBuild, isJobOf, markIndexCompared, useIndexJob } from './indexJob'
import type { IndexEdition, IndexJob, IndexNumbers, IndexSurface } from './indexJob'
import { indexIdOfName } from './indexPlan'
import type { IndexPlan } from './indexPlan'

// The index row of the explanation box and what follows (2026-12-20). It appears only for scripts and the query editor
// on Enterprise (Standard does not create indexes).
//
// - Index row: the `orders ↑status ↓total` chips and their state. [Create index] (without Google access, [Allow access
//   and create index] and "Allow with {console account}") → "Creating index · N%" → "✓ Index created" and [▶ Run again]
//   (for a script Firexport runs it; in the query editor it presses the console's Run). If it already exists, "Already
//   exists". If the access window is closed, "Access needs to be allowed. Nothing was created." and the button stays.
//   If that account has no IAM permission, the message saying so and [Open Indexes tab]. For a limit or a failed build,
//   Google's text as is and [Open Indexes tab].
// - Place of the box: when nothing was asked about that run (it was run again, or the user left and came back). If an
//   index created from the same query is still being created, a box with only the index row. For a run after it was
//   finished, one before/after line: if the tree has the ID of the new index and the read units did not grow,
//   `✓ Used the new index · Read units a → b · Latency a → b`. If it was not used or they grew, the line in the same
//   place has no color and [Delete index] appears.
//
// Creating, deleting, allowing access and running again happen only on a click by the user (`isUserGesture`: these
// write with the user's Google access).

/** The one run drawn by the index row and the place of the box. */
export type IndexPlace = Readonly<{
  /** `indexJobKey` of indexJob.ts: the database and the query. */
  key: string
  target: FirestoreTarget
  surface: IndexSurface
  edition: IndexEdition
  /**
   * The numbers of this run. They become "before" when Create index is pressed, and are "after" for a run after the
   * index was finished.
   */
  numbers: IndexNumbers
  /** The query explain of this run: the index in the answer is checked against it (indexPlan.ts). */
  explain: PipelineExplain
  /**
   * The IDs of the indexes used by the tree of this run. If the ID of the new index is among them, "Used the new
   * index". For a grouped row of a script, those of all its executions.
   */
  indexIds: readonly string[]
  /** When this run arrived (for a script, when it started). */
  arrivedAt: number
  onRerun: () => void
}>

/**
 * Account states in which access has to be granted again. Same as the run button of a script (`GRANT_STATUSES` in
 * JsQueryScreen.tsx).
 */
const GRANT_STATUSES = new Set<GoogleAccountState['status']>(['none', 'scope', 'consent'])

/** The index row of the explanation box: the index to create and its state. */
export function ExplainIndexRow({ place, plan }: { place: IndexPlace; plan: IndexPlan }) {
  const t = useMessages()
  const words = t.explainGemini.index
  const google = useGoogleAccount('firestore')
  const stored = useIndexJob(place.key)
  const job = isJobOf(stored, plan) ? stored : null
  const head = <IndexHead plan={plan} words={words} />

  switch (job?.status) {
    case 'creating':
    case 'building':
      return (
        <>
          {head}
          <Progress percent={job.progress} words={words} />
        </>
      )
    case 'built':
    case 'compared':
      return (
        <>
          {head}
          <span className="qx-gx-ok">
            <span className="icon">
              <CheckIcon />
            </span>
            {words.built}
          </span>
          {job.status === 'built' ? <RerunButton place={place} words={words} /> : null}
        </>
      )
    case 'exists':
      return (
        <>
          {head}
          <span className="qx-gx-prog">{words.exists}</span>
        </>
      )
    case 'deleting':
    case 'deleted':
      return (
        <>
          {head}
          <span className="qx-gx-prog">{job.status === 'deleting' ? words.removing : words.removed}</span>
        </>
      )
    default:
      break
  }

  if (job?.failure?.kind === 'iam' || job?.failure?.kind === 'other') {
    return (
      <>
        {head}
        <span className="qx-gx-err" role="alert">
          {job.failure.kind === 'iam' ? words.noRole : job.failure.text}
        </span>
        <OpenIndexesButton target={place.target} words={words} />
      </>
    )
  }

  if (google.status === 'unavailable') {
    return head
  }

  const needsGrant = GRANT_STATUSES.has(google.status) || job?.failure?.kind === 'consent'
  const create = (event: GestureEvent) => {
    if (!isUserGesture(event) || !allowInProject(place.surface === 'script' ? 'script' : 'explain_gemini')) {
      return
    }

    withGrant(google, needsGrant, (account) =>
      createIndexJob({
        key: place.key,
        target: place.target,
        account,
        surface: place.surface,
        edition: place.edition,
        plan,
        before: place.numbers,
      }),
    )
  }

  return (
    <>
      {head}
      <button
        type="button"
        className="qx-gx-fix"
        disabled={google.status === 'loading' || google.isConnecting}
        onClick={create}
      >
        {needsGrant ? words.allowCreate : words.create}
      </button>
      {needsGrant && google.consoleAccount !== null ? (
        <span className="qx-gx-with">{t.common.allowWith(google.consoleAccount)}</span>
      ) : null}
      <GrantError google={google} notAllowed={words.notAllowed} t={t} />
    </>
  )
}

/**
 * The place of the box, when nothing was asked about that run. If there is an index created from the same query: a box
 * with only the index row while it is being created, and one before/after line for a run after it was finished. If
 * there is nothing, nothing is drawn.
 */
export function ExplainIndexPlace({ place }: { place: IndexPlace }) {
  const job = useIndexJob(place.key)
  const isFresh = isAfterBuild(job, place.arrivedAt)
  const indexName = job?.indexName ?? null
  const compared = useMemo(
    () =>
      isFresh
        ? {
            ...place.numbers,
            used: indexName !== null && place.indexIds.includes(indexIdOfName(indexName)),
          }
        : null,
    [isFresh, indexName, place],
  )
  const lineRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (compared !== null) {
      markIndexCompared(place.key, compared)
    }
  }, [compared, place.key])

  // The first comparison after running again: scrolls to the center so that the line is visible.
  useEffect(() => {
    if (isFresh) {
      lineRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [isFresh])

  if (job === null) {
    return null
  }

  const after = compared ?? job.after

  if (after !== null && job.status !== 'creating' && job.status !== 'building') {
    return <IndexEffect job={job} after={after} place={place} lineRef={lineRef} />
  }

  if (job.status !== 'creating' && job.status !== 'building' && job.status !== 'built') {
    return null
  }

  return (
    <div className="qx-gx">
      <span className="qx-gx-spark" aria-hidden="true">
        <GeminiSparkIcon />
      </span>
      <div className="qx-gx-body">
        <div className="qx-gx-acts">
          <ExplainIndexRow place={place} plan={job.plan} />
        </div>
      </div>
    </div>
  )
}

/**
 * The before/after line: green if the new index was used and the read units did not grow, otherwise without color and
 * with [Delete index].
 */
function IndexEffect({
  job,
  after,
  place,
  lineRef,
}: {
  job: IndexJob
  after: IndexNumbers & { used: boolean }
  place: IndexPlace
  lineRef: RefObject<HTMLDivElement | null>
}) {
  const t = useMessages()
  const words = t.explainGemini.index
  const units = (value: number | null) => (value === null ? null : value.toLocaleString(t.intl))
  const isWorse = job.before.readUnits !== null && after.readUnits !== null && after.readUnits > job.before.readUnits
  const changes = [
    { label: t.pipelineExplain.readUnits, from: units(job.before.readUnits), to: units(after.readUnits) },
    { label: t.pipelineExplain.latency, from: job.before.latency, to: after.latency },
  ].flatMap(({ label, from, to }) =>
    from === null || to === null
      ? []
      : [
          <span key={label}>
            {label} {from} → <b>{to}</b>
          </span>,
        ],
  )

  if (after.used && !isWorse) {
    return (
      <div ref={lineRef} className="qx-gx ok" role="status">
        <span className="icon">
          <CheckIcon />
        </span>
        <b>{words.used}</b>
        {changes}
      </div>
    )
  }

  return (
    <div ref={lineRef} className="qx-gx off" role="status">
      <b>{after.used ? words.used : words.unused}</b>
      {changes}
      <span className="qx-gx-acts">
        <IndexDelete job={job} place={place} words={words} />
      </span>
    </div>
  )
}

/** [Delete index] and what follows: deletes only that one index, with the same access. Does not ask. */
function IndexDelete({ job, place, words }: { job: IndexJob; place: IndexPlace; words: IndexWords }) {
  const t = useMessages()
  const google = useGoogleAccount('firestore')

  if (job.status === 'deleting' || job.status === 'deleted') {
    return <span className="qx-gx-prog">{job.status === 'deleting' ? words.removing : words.removed}</span>
  }

  const failure = job.failure?.action === 'delete' ? job.failure : null
  const needsGrant = GRANT_STATUSES.has(google.status) || failure?.kind === 'consent'
  const remove = (event: GestureEvent) => {
    if (!isUserGesture(event)) {
      return
    }

    withGrant(google, needsGrant, (account) => deleteIndexJob(job.key, place.target, account))
  }

  return (
    <>
      <button
        type="button"
        className="qx-gx-more"
        disabled={google.status === 'loading' || google.isConnecting}
        onClick={remove}
      >
        {words.remove}
      </button>
      {failure?.kind === 'iam' || failure?.kind === 'other' ? (
        <>
          <span className="qx-gx-err" role="alert">
            {failure.kind === 'iam' ? words.noRoleRemove : failure.text}
          </span>
          <OpenIndexesButton target={place.target} words={words} />
        </>
      ) : (
        <GrantError google={google} notAllowed={words.notAllowedRemove} t={t} />
      )}
    </>
  )
}

type IndexWords = Messages['explainGemini']['index']

/** The index to create: the collection and the field chips (↑ ascending, ↓ descending, array). */
function IndexHead({ plan, words }: { plan: IndexPlan; words: IndexWords }) {
  return (
    <span className="qx-gx-ix">
      <code>{plan.collectionGroup}</code>
      {plan.fields.map((field) => (
        <span key={field.fieldPath} className="f">
          {'arrayConfig' in field ? words.array : field.order === 'ASCENDING' ? '↑' : '↓'} {field.fieldPath}
        </span>
      ))}
    </span>
  )
}

function Progress({ percent, words }: { percent: number | null; words: IndexWords }) {
  return (
    <span className="qx-gx-prog" role="status">
      {percent === null ? null : (
        <span className="qx-gx-bar" aria-hidden="true">
          <span className="qx-gx-fill" style={{ width: `${percent}%` }} />
        </span>
      )}
      {percent === null ? words.building : words.buildingPercent(percent)}
    </span>
  )
}

function RerunButton({ place, words }: { place: IndexPlace; words: IndexWords }) {
  return (
    <button
      type="button"
      className="qx-gx-fix"
      onClick={(event) => {
        if (isUserGesture(event)) {
          place.onRerun()
        }
      }}
    >
      <span className="icon">
        <PlayCircleIcon />
      </span>
      {words.rerun}
    </button>
  )
}

function OpenIndexesButton({ target, words }: { target: FirestoreTarget; words: IndexWords }) {
  return (
    <button type="button" className="qx-gx-more" onClick={() => openIndexesTab(target)}>
      {words.openTab}
    </button>
  )
}

/**
 * A failure of the access window: if it was closed, the text of that place (nothing was created or deleted); for other
 * failures, the text of the connection line.
 */
function GrantError({ google, notAllowed, t }: { google: GoogleAccountState; notAllowed: string; t: Messages }) {
  if (google.failure === null) {
    return null
  }

  return (
    <span className="qx-gx-err" role="alert">
      {google.failure === 'cancelled' ? notAllowed : t.importDialog.accountErrors[google.failure]}
    </span>
  )
}

/**
 * With access, does it right away. Without it, opens one window with the console's account (data and project list
 * access) and does it once allowed. If the window is closed, does nothing.
 */
function withGrant(
  google: GoogleAccountState,
  needsGrant: boolean,
  run: (account: string | undefined) => Promise<void>,
): void {
  if (!needsGrant) {
    run(google.account ?? undefined).catch((e) => console.log(e))
    return
  }

  const account = google.consoleAccount ?? undefined

  google
    .connect(account)
    .then((ok) => (ok ? run(account) : undefined))
    .catch((e) => console.log(e))
}

/**
 * The console's Indexes tab, keeping the account prefix (`/u/1`) of the current address. Opens in a new tab (leaves the
 * text and results of the current screen as they are).
 */
function openIndexesTab(target: FirestoreTarget): void {
  const prefix = location.pathname.split('/project/')[0] ?? ''
  const database = target.databaseId === '(default)' ? '-default-' : target.databaseId

  window.open(
    `${location.origin}${prefix}/project/${encodeURIComponent(target.projectId)}/firestore/databases/${encodeURIComponent(database)}/indexes`,
    '_blank',
    'noopener',
  )
}
