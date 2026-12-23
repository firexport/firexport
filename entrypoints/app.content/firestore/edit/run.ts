import type { CachedDocument } from '../store'
import type { ValueObj } from '../value'
import {
  cancelConsoleForm,
  countChildNodes,
  findFieldNode,
  hideConsoleForms,
  performOp,
  readConsoleFormError,
} from './console'
import type { DriverFailure } from './console'
import { arrayLength, consoleTypeLabel, matchesValue, valueAtPath } from './model'
import type { EditOp, FieldPath } from './model'
import { fieldNodeType } from '../panelDoc'

// Runs the editing of a whole document at once (2026-10-14): presses the operations of the plan (`planOps` in model.ts)
// in the console one after another (console.ts), and **after each operation waits until its write is done.**
//
// Why it waits: even when a single value inside a map or array is edited, the console **reassembles the entire
// top-level field from its own screen state and writes that** (measured: editing `m.k` sends the whole map with
// `updateMask=m`). That state is what arrived through Listen. If the next operation on the same field is pressed before
// the previous one has come back through Listen, the console assembles from the old state and undoes the previous
// operation. So "done" means **both of these hold**: that document in our cache (the same Listen, store.ts) is a new
// version (`updateTime`) with the expected value at that path, and the console's field panel draws that node with that
// type too (or the deleted node is gone). The console's form must be closed as well.
//
// There are three kinds of failure: before the press (the node, button or field is missing, or the console does not
// accept the value), the console put a warning in the form (the server rejected it; that text is carried along), and
// running out of time. **It is not atomic.** On failure it stops there, and the earlier operations have already been
// written; it returns how many were.
//
// **A failure before the press is tried two more times** (2026-10-15: on an Enterprise database, the 6th of 8
// operations once stopped with "Firexport couldn't operate the console's field editor for this change." About 250
// writes with the same screen, a hidden tab, type changes and 5ms polling did not reproduce it). Such a failure comes
// **before** update, add or delete is pressed, and the opened form is closed with Cancel, so the operation was not
// written and pressing again does not write twice. If it was a momentary state of the console, this gets past it; if it
// keeps happening, it stops and carries where it stopped (`step`). The one thing not retried is failing to find the
// button of the delete confirmation, because the Shift click has already gone out.

/**
 * The upper limit for waiting on one operation. One console write takes a few hundred ms (measured); this leaves plenty
 * for a slow network.
 */
export const OP_TIMEOUT_MS = 20_000
const POLL_MS = 100
/** The waits before retrying an operation that failed before the press. Two of them. */
export const PRESS_RETRY_DELAYS_MS = [300, 800]

export type RunFailure =
  | DriverFailure
  /** The console put a warning in the form: the server rejected it. `detail` is that text. */
  | 'rejected'
  /** The cache or the screen did not reach the expected value in time. */
  | 'timeout'
  /** The field panel disappeared from the screen (the user went to another document). */
  | 'no_panel'

export type RunResult =
  | { outcome: 'saved'; done: number }
  /** At the start, the document was not the version it had when the dialog opened. Nothing was pressed. */
  | { outcome: 'stale'; done: 0 }
  | {
      outcome: 'failed'
      done: number
      failure: RunFailure
      detail: string | null
      op: EditOp
      /**
       * The `updateTime` of that document in the cache at the moment it stopped, which is the version after the earlier
       * operations were written. When continuing with the remaining operations, this shows whether there was another
       * write in the meantime. It is also set for a failure where it is unknown whether the stopped operation was
       * written (`timeout`); the caller decides whether to continue (`canContinue`).
       */
      updateTime: string | null
    }

export type RunOptions = {
  ops: EditOp[]
  /** The `updateTime` of the document when the dialog opened. */
  baseUpdateTime: string | null
  /** `projects/{p}/databases/{db}`, for comparing references. */
  databasePrefix: string
  /** The document in the cache now (store.ts). undefined if there is none. */
  readDocument: () => CachedDocument | undefined
  /** The field panel of the document now. null if it is gone from the screen. */
  findFieldsPanel: () => HTMLElement | null
  onProgress?: (done: number) => void
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  timeoutMs?: number
}

export async function runEditOps(options: RunOptions): Promise<RunResult> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? OP_TIMEOUT_MS

  // INFO: if the document changed after the dialog opened (another tab, another person, the console), do not press
  // anything. The editor was built from the old version: an array index may point at a different element, and the value
  // the user saw and edited is not the current one.
  const start = options.readDocument()

  if (start === undefined || start.updateTime !== options.baseUpdateTime) {
    return { outcome: 'stale', done: 0 }
  }

  const restore = hideConsoleForms()

  try {
    for (const [index, op] of options.ops.entries()) {
      const panel = options.findFieldsPanel()

      if (panel === null) {
        return {
          outcome: 'failed',
          done: index,
          failure: 'no_panel',
          detail: null,
          op,
          updateTime: options.readDocument()?.updateTime ?? null,
        }
      }

      const before = options.readDocument()
      const expected = expectationOf(op, before?.fields ?? {})
      const stopped = (failure: RunFailure, detail: string | null): RunResult => ({
        outcome: 'failed',
        done: index,
        failure,
        detail,
        op,
        updateTime: options.readDocument()?.updateTime ?? null,
      })

      let pressed = performOp(panel, op)

      for (const delay of PRESS_RETRY_DELAYS_MS) {
        if (pressed.ok || !isRetryable(pressed)) {
          break
        }

        console.log(
          '[firexport] doc edit: could not press the console, trying again',
          pressed.failure,
          pressed.step,
          op.type,
        )
        await sleep(delay)

        const again = options.findFieldsPanel()

        if (again === null) {
          return stopped('no_panel', null)
        }

        pressed = performOp(again, op)
      }

      if (!pressed.ok) {
        console.log('[firexport] doc edit: could not press the console', pressed.failure, pressed.step, op.type)
        return stopped(pressed.failure, pressed.step ?? null)
      }

      const deadline = now() + timeoutMs

      for (;;) {
        await sleep(POLL_MS)

        const form = pressed.form

        if (form?.isConnected) {
          const error = readConsoleFormError(form)

          if (error !== null) {
            cancelConsoleForm(form)
            return stopped('rejected', error)
          }
        }

        const after = options.readDocument()
        const currentPanel = options.findFieldsPanel()

        if (
          !form?.isConnected &&
          after !== undefined &&
          after.updateTime !== before?.updateTime &&
          expected.inCache(after.fields, options.databasePrefix) &&
          currentPanel !== null &&
          expected.onScreen(currentPanel)
        ) {
          break
        }

        if (now() >= deadline) {
          if (form?.isConnected) {
            cancelConsoleForm(form)
          }

          return stopped('timeout', null)
        }
      }

      options.onProgress?.(index + 1)
    }

    return { outcome: 'saved', done: options.ops.length }
  } finally {
    restore()
  }
}

/**
 * Whether this failure came before the press, so that retrying does not write twice. If the button of the delete
 * confirmation was not found, the Shift click has already gone out. bytes fails however often it is tried.
 */
function isRetryable(pressed: { failure: DriverFailure; step?: string }): boolean {
  return pressed.failure !== 'bytes' && pressed.step !== 'delete confirm'
}

/**
 * Whether the remaining operations may continue from where it stopped: only **when it is certain that the stopped
 * operation was not written.** That holds for a failure before the press, for the screen disappearing (nothing was
 * pressed) and for a server rejection (the console showed the rejection in the form). On a timeout the write may have
 * arrived late, and doing it again would append to an array twice or delete a different element. A rejection is not
 * continued either, because sending the same value again gets the same rejection (start over after fixing it).
 */
export function canContinue(result: Extract<RunResult, { outcome: 'failed' }>): boolean {
  return result.failure !== 'timeout' && result.failure !== 'rejected' && result.updateTime !== null
}

type Expectation = {
  inCache: (fields: { [name: string]: ValueObj }, databasePrefix: string) => boolean
  onScreen: (fieldsPanel: HTMLElement) => boolean
}

/**
 * What the finished operation looks like, decided from the cache **before** the press (adding to an array appends after
 * the length at that time, deleting from an array makes it one shorter).
 */
function expectationOf(op: EditOp, before: { [name: string]: ValueObj }): Expectation {
  if (op.type === 'delete') {
    if (op.parentKind === 'array') {
      const parent = op.path.slice(0, -1)
      const length = arrayLength(valueAtPath(before, parent)) ?? 0

      return {
        inCache: (fields) => arrayLength(valueAtPath(fields, parent)) === length - 1,
        onScreen: (panel) => countChildNodes(panel, parent) === length - 1,
      }
    }

    return {
      inCache: (fields) => valueAtPath(fields, op.path) === undefined,
      onScreen: (panel) => findFieldNode(panel, op.path) === null,
    }
  }

  let path: FieldPath

  if (op.type === 'edit') {
    path = op.path
  } else if (op.parentKind === 'array') {
    path = [...op.parent, String(arrayLength(valueAtPath(before, op.parent)) ?? 0)]
  } else {
    path = [...op.parent, op.name ?? '']
  }

  const label = consoleTypeLabel(op.value.kind)

  return {
    inCache: (fields, databasePrefix) => matchesValue(valueAtPath(fields, path), op.value, databasePrefix),
    onScreen: (panel) => {
      const node = findFieldNode(panel, path)
      return node !== null && fieldNodeType(node) === label
    },
  }
}
