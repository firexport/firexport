// The globals of the script Worker and the state of one run. Other modules share it: a Worker is new for every run, so
// one module is enough for the state.

import type { WorkerToSandbox } from '../../entrypoints/app.content/firestore/jsQuery/protocol'
import type { Rehearsal } from './rehearsal'

type Scope = {
  postMessage(message: WorkerToSandbox): void
  addEventListener(type: string, listener: (event: any) => void): void
  location: { href: string }
  [name: string]: any
}

/**
 * A line (from 1) and column (from 0) in the editor. It is not an object: V8 uses the key of a nearby object as the
 * name of a nameless function (`at __fx.main.line`).
 */
export type ReturnAt = [line: number, column: number]

export const scope = self as unknown as Scope

/** Which rehearsal this is (rehearsal.ts). workerSource.ts writes it before the bundle. null for a real run. */
export const rehearsal: Rehearsal | null = scope.__fxRehearsal ?? null
export const isRehearsal = rehearsal !== null

export const runState = {
  /** Whether `end` has been sent. Later logs and errors are discarded. */
  finished: false,
  /**
   * Goes up every time a request or a timer moves, so that `drain` does not miss work that starts and ends in a brief
   * moment.
   */
  activity: 0,
  /** Which line of the blob the user's code starts at: editor line = blob line − this value. Set by `env`. */
  lineOffset: 0,
  /** Where `return (` was inserted before the last expression. null if it was not. Set by `main`. */
  returnAt: null as ReturnAt | null,
}
