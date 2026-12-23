import { useSyncExternalStore } from 'react'

import type { GatedLicense } from '../../../utils'
import { requestGetLicense } from '../../../utils'
import { requestGoogleApi } from '../../../utils/googleApi'
import {
  GOOGLE_FREE_PROJECT_KEY,
  freeProjectOf,
  projectAccessOf,
  projectOfConsoleHref,
} from '../../../utils/googleProject'
import type { ProjectAccess } from '../../../utils/googleProject'
import { LICENSE_WATCH_KEYS } from '../../../utils/pass'
import { consoleHref } from '../consoleLocation'
import { liveLicense, remainingMs } from '../licenseGate'

// The console tab's **decision about the active project** (2026-12-13, see the header comment of
// utils/googleProject.ts: the only limit of the free plan is one active project).
//
// The console features are React roots mounted separately on each screen (the fourteen gates in index.ts and the menu
// insertions). So the decision is held in module state, one per tab, and every entry point calls `allowInProject`
// **synchronously, at the click**. The save dialog of an export has to be the first await of the click handler
// (firestore/useApp.tsx), so the background is not asked again here. When the feature is not available, the pricing
// dialog opens (plan/PlanDialogHost.tsx: the feature is visible, and clicking it opens the plan dialog). When there is
// no active project yet, the activation confirmation dialog opens instead of the pricing dialog (2026-12-15,
// plan/ClaimProjectDialog.tsx).
//
// - **The decision** is the same as `projectAccessOf` (utils/googleProject.ts). `licensed` (Pro or a pass, anywhere),
//   `free` (this project is the active project), `unclaimed` (there is no active project yet: [Activate] in the
//   confirmation dialog, or [Activate this project ({ID})] on the Free card when the user opened the pricing dialog),
//   `locked` (another project is active: the line about the one-project limit at the top of the pricing dialog).
// - **What it reads**: the license is the stored one that the background has decided on (`requestGetLicense`, no
//   network), and the active project is a slot in `storage.local`. When either changes, this follows (switching in the
//   popup, activating a license, [Activate this project] in another tab). A pass can end while the tab stays open, so
//   it is checked again with `liveLicense` at the moment of the click (licenseGate.ts).
// - **When it does not know, it does not block** (`null`: still reading, `unknown`: could not read). What the block
//   protects is money, not data (the same reasoning as in the header comment of `googleFreeProjectClaim` in the
//   background), and this is better than every feature dying in a tab that could not read the decision. The paths that
//   read and write with Google permissions are blocked separately on the receiving side (`inProject` in
//   google.message.ts). **It does not hand out Pro either**: while it does not know, the plan is the earlier free one
//   (`hasAllFeatures` is false: export of the values on screen, 1 quick query, the latest 1 entry of document history).
//   This is the same side as the screens that come up as basic when the license cannot be read (licenseGate.ts). Things
//   that attach by themselves (the query explain card, list fields, the columns of the users table) were free before as
//   well, so they are held back only when the project is **known** to be blocked (`isProjectBlocked`).
// - An address outside a project (the console home and so on) has no project (`projectId` null) and is not blocked. The
//   features do not appear in such places.

/** The project of the current console address and the decision for that project. */
export type ProjectPlan = {
  /** The project of the console address. null outside a project. */
  projectId: string | null
  /** null: still reading. `unknown`: could not read (does not block). */
  access: ProjectAccess | 'unknown' | null
  /**
   * The current active project (the code and the storage call it the free project). The line about the one-project
   * limit names this ID.
   */
  freeProject: string | null
}

/**
 * Where the block happened. Sent as `feature` with the `ui_view` of the pricing dialog (docs/analytics.md). The values
 * follow the feature's `console_tool` and `ui_view` names. Once sent, they are a contract.
 */
export type ProjectFeature =
  | 'export'
  | 'doc_copy'
  | 'doc_jump'
  | 'doc_edit'
  | 'doc_history'
  | 'doc_rename'
  | 'collection_rename'
  | 'firestore_import'
  | 'list_fields'
  | 'quick_query'
  | 'editor_builder'
  | 'query_explain_view'
  | 'read_meter'
  | 'auth_user_details'
  | 'auth_add_user'
  | 'auth_edit_user'
  | 'auth_import'
  | 'auth_columns'
  | 'auth_table_expand'
  | 'result_chart'
  | 'script'
  | 'explain_gemini'

/**
 * Opens the pricing dialog (the confirmation dialog for `unclaimed`). PlanDialogHost.tsx sets it from the entry point.
 * When it is not set (tests, before the context exists), the feature is only blocked.
 */
type PlanDialogOpener = (request: { feature: ProjectFeature; access: 'unclaimed' | 'locked' }) => void

/**
 * The upper limit of one timer, for the same reason as in licenseGate.ts (it catches up within 1 minute after waking
 * from sleep or after the wall clock moved).
 */
const RECHECK_MS = 60_000

const IDLE: ProjectPlan = { projectId: null, access: null, freeProject: null }

let started = false
/** undefined: not known yet. */
let license: GatedLicense | null | undefined
let freeProject: string | null | undefined
let licenseFailed = false
let freeProjectFailed = false
/** When license reads overlap, only the last one is used. */
let licenseRead = 0
let snapshot: ProjectPlan = IDLE
let expiryTimer: ReturnType<typeof setTimeout> | null = null
let opener: PlanDialogOpener | null = null
const listeners = new Set<() => void>()

/**
 * Starts reading and listens for changes. The entry point (index.ts) calls it once in `main`. Calling it twice has the
 * effect of one call. Never throws.
 */
export function startProjectPlan(): void {
  if (started) {
    return
  }

  started = true
  browser.storage.onChanged.addListener(onStorageChanged)
  loadLicense()
  loadFreeProject()
  emit()
}

/** The console address changed (`onUrlChanged` in index.ts), so the user may have moved to another project. */
export function syncProjectPlanLocation(): void {
  emit()
}

/** Sets what opens the pricing dialog (PlanDialogHost.tsx). */
export function setPlanDialogOpener(next: PlanDialogOpener | null): void {
  opener = next
}

/**
 * The decision **right now**, synchronous. It takes the address and the end of a pass as of this moment (it is not the
 * snapshot).
 */
export function currentProjectPlan(): ProjectPlan {
  const projectId = projectOfConsoleHref(consoleHref())
  const known = freeProject ?? null

  if (projectId === null) {
    return { projectId: null, access: null, freeProject: known }
  }

  return { projectId, access: projectAccessFor(projectId), freeProject: known }
}

/**
 * The decision for the given project, synchronous. The same rule as `access` of `currentProjectPlan`, but for the
 * project passed in and not the one in the console address. Console usage asks with the project of the database it
 * counted (2026-12-13, firestore/readMeter.ts: the free plan counts the active project only). null: still reading,
 * `unknown`: could not read.
 */
export function projectAccessFor(projectId: string): ProjectAccess | 'unknown' | null {
  if (licenseFailed || freeProjectFailed) {
    return 'unknown'
  }

  if (license === undefined || freeProject === undefined) {
    return null
  }

  return projectAccessOf(liveLicense(license) !== null, freeProject, projectId)
}

/**
 * Whether the free plan is blocked in this project: another project is active (`locked`) or there is none yet
 * (`unclaimed`). Does not block when it does not know.
 */
export function isProjectBlocked(plan: ProjectPlan): plan is ProjectPlan & { access: 'unclaimed' | 'locked' } {
  return plan.projectId !== null && (plan.access === 'locked' || plan.access === 'unclaimed')
}

/**
 * Whether this project has every feature, that is, whether it is **known** to be Pro or the active project. In the
 * active project the free plan equals Pro (the number of quick queries, document history, exporting original values:
 * the places that used to split by plan look at this). When it does not know (still reading, could not read) the answer
 * is false, which leaves the earlier free plan (see the header comment). Synchronous.
 */
export function hasAllFeatures(plan: ProjectPlan = currentProjectPlan()): boolean {
  return plan.access === 'licensed' || plan.access === 'free'
}

/**
 * The gatekeeper of the entry points, called **synchronously** where the user clicked. true when the feature can be
 * used. Otherwise it opens the pricing dialog and returns false (the feature then does nothing). When there is no
 * active project yet, it opens the confirmation dialog instead of the pricing dialog, and its [Activate] is the
 * confirmation (2026-12-15, ClaimProjectDialog.tsx). A project is never chosen automatically.
 */
export function allowInProject(feature: ProjectFeature): boolean {
  const plan = currentProjectPlan()

  if (!isProjectBlocked(plan)) {
    return true
  }

  if (opener === null) {
    console.log(`Firexport: no plan dialog for ${feature}`)
  } else {
    opener({ feature, access: plan.access })
  }

  return false
}

/**
 * The decision the screen draws with. Things that attach by themselves (the query explain card, list fields, the
 * columns of the users table) do not attach in a blocked project.
 */
export function useProjectPlan(): ProjectPlan {
  return useSyncExternalStore(subscribeProjectPlan, getSnapshot, getSnapshot)
}

/**
 * Makes this project the active project, only while there is none (`googleFreeProjectClaim` in the background, without
 * sign-in). [Activate] in the confirmation dialog and [Activate this project ({ID})] in the pricing dialog call it
 * where the user clicked. true when this project can now be used. A failure throws.
 */
export async function claimProject(projectId: string): Promise<boolean> {
  const res = await requestGoogleApi('googleFreeProjectClaim', { projectId })
  const claimed = freeProjectOf(res?.freeProject)

  // INFO: The answer is applied right away, without waiting for the storage change (`onStorageChanged`). If another
  // project was already active, that project is the answer.
  if (claimed !== null) {
    freeProject = claimed
    freeProjectFailed = false
  }

  emit()

  return res?.access === 'free' || res?.access === 'licensed'
}

/**
 * Called when the decision changes. The gates outside React (the query explain card, firestore/checkAndRender.tsx)
 * attach and detach again with it. It reports the same thing as `useProjectPlan`.
 */
export function subscribeProjectPlan(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): ProjectPlan {
  return snapshot
}

function emit(): void {
  scheduleExpiry()

  const next = currentProjectPlan()

  if (
    next.projectId === snapshot.projectId &&
    next.access === snapshot.access &&
    next.freeProject === snapshot.freeProject
  ) {
    return
  }

  snapshot = next

  for (const listener of listeners) {
    listener()
  }
}

/**
 * Decides again at the moment a pass ends, because the free-plan decision of this tab starts then. Even when the end is
 * far away, it checks again each time the upper limit of one timer passes.
 */
function scheduleExpiry(): void {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer)
    expiryTimer = null
  }

  const left = license ? remainingMs(license) : Number.POSITIVE_INFINITY

  if (!Number.isFinite(left) || left <= 0) {
    return
  }

  expiryTimer = setTimeout(
    () => {
      expiryTimer = null
      emit()
    },
    Math.min(left + 1, RECHECK_MS),
  )
}

function loadLicense(): void {
  const read = ++licenseRead

  requestGetLicense().then(
    (next) => {
      if (read === licenseRead) {
        license = next
        licenseFailed = false
        emit()
      }
    },
    (e) => {
      console.log(e)

      if (read === licenseRead) {
        licenseFailed = true
        emit()
      }
    },
  )
}

function loadFreeProject(): void {
  browser.storage.local.get(GOOGLE_FREE_PROJECT_KEY).then(
    (stored) => {
      freeProject = freeProjectOf(stored?.[GOOGLE_FREE_PROJECT_KEY])
      freeProjectFailed = false
      emit()
    },
    (e) => {
      console.log(e)
      freeProjectFailed = true
      emit()
    },
  )
}

function onStorageChanged(changes: Record<string, { newValue?: unknown }>, areaName: string): void {
  if (areaName === 'local' && Object.hasOwn(changes, GOOGLE_FREE_PROJECT_KEY)) {
    freeProject = freeProjectOf(changes[GOOGLE_FREE_PROJECT_KEY]?.newValue)
    freeProjectFailed = false
    emit()
  }

  if (areaName === 'sync' && LICENSE_WATCH_KEYS.some((key) => Object.hasOwn(changes, key))) {
    loadLicense()
  }
}

/** Tests only: puts the module state back to the start. */
export function resetProjectPlanForTest(): void {
  if (started) {
    browser.storage.onChanged.removeListener(onStorageChanged)
  }

  if (expiryTimer !== null) {
    clearTimeout(expiryTimer)
  }

  started = false
  license = undefined
  freeProject = undefined
  licenseFailed = false
  freeProjectFailed = false
  licenseRead = 0
  snapshot = IDLE
  expiryTimer = null
  opener = null
  listeners.clear()
}
