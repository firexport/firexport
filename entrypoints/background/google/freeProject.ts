import { GOOGLE_FREE_PROJECT_KEY, freeProjectOf } from '../../../utils/googleProject'

// Where the free project of the features that use Google access is stored (2026-11-18, see the header comment of
// utils/googleProject.ts). message/google.message.ts makes the decision; this only reads and writes one entry of
// `storage.local`. The two writes (set when there is none, and change) are queued one after another: even if [Activate
// this project] is pressed in two tabs at almost the same time, the one that finishes first decides, and the later one
// does not overwrite it.

let chain: Promise<unknown> = Promise.resolve()

function serialized<T>(run: () => Promise<T>): Promise<T> {
  const next = chain.then(run, run)

  chain = next.catch(() => undefined)

  return next
}

/** The current free project. null when there is none or its shape is wrong. */
export async function readFreeProject(): Promise<string | null> {
  const stored = await browser.storage.local.get(GOOGLE_FREE_PROJECT_KEY)

  return freeProjectOf(stored?.[GOOGLE_FREE_PROJECT_KEY])
}

/**
 * Makes this project the free project if there is none yet: the user pressed [Activate this project ({ID})] in a
 * console dialog (2026-11-20, `googleFreeProjectClaim`). If there already is one, it is left alone (only
 * `setFreeProject` from the popup changes it). Until 2026-11-19 the receiving side called this by itself **after**
 * Basic had read or written with Google access for the first time.
 */
export function claimFreeProject(projectId: string): Promise<void> {
  return serialized(async () => {
    if ((await readFreeProject()) === null) {
      await browser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: projectId })
    }
  })
}

/** Changes the free project to this one (the user pressed [Activate this project]). */
export function setFreeProject(projectId: string): Promise<void> {
  return serialized(async () => {
    await browser.storage.local.set({ [GOOGLE_FREE_PROJECT_KEY]: projectId })
  })
}
