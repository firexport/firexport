import { GOOGLE_PROJECT_PATTERN } from './googleApi'

// The free project of the features that use Google access (2026-11-18). On the free plan, the features that use the
// permissions of the user's Google account are limited to one project. The features that borrow the console's data or
// UI had no project limit then (since 2026-12-13 they are limited too, see below).
//
// - **Basic reads and writes in one project only** with the permissions of the user's Google account (`firestoreRead`,
//   `firestoreWrite`, `authUsersWrite`, `authUserRead`, `authUserUpdate` and `authUserCreate` of the background; the
//   receiving side blocks, message/google.message.ts). Advanced (passes included) works in every project.
// - **The first project used becomes the free project.** **Since 2026-11-20 the user confirms once before it is set**
//   (a paid plan has no such confirmation). The dialog shows [Activate this project ({ID})] right there
//   (app.content/ui/ProjectGate.tsx), and pressing it makes `googleFreeProjectClaim` set it **only when there is
//   none**. The receiving side neither reads nor writes a project that is `unclaimed` (`google_api_project_unclaimed`),
//   so there is no way for it to be set automatically. Before that (2026-11-18 to 11-19) the receiving side set it
//   silently **after** the call had succeeded.
// - **It can be changed at any time.** Changing it locks the previous project. **Only the select of the popup changes
//   it** (since the third version of the same day; popup/AccountView.tsx, and the background accepts
//   `googleFreeProjectSet` only from an extension page). The dialogs of the console only have the line about the limit
//   of one project and [Activate all projects] (app.content/ui/ProjectGate.tsx).
// - **On the screen it is the "active project"** (since the same day). In code, storage and messages it is named free
//   project (`freeProject`).
// - There is one per installation (`storage.local`), regardless of the console account and the Google account.
// - Signing in with Google itself (cloud save) does not depend on the project.
//
// **2026-12-13: the only limit of the free plan is one active project.** The features that do not use Google access
// cannot be used outside the active project either: a feature is visible, but pressing it to use it opens the plan
// dialog. The earlier limits per feature (1 quick query, only the 1 latest entry of document history, exports only for
// Pro) are gone: in the active project the free plan has every feature, and in any other project it has none (the path
// that presses the console included). app.content/plan/projectPlan.ts is where the console holds the decision and
// blocks at each entry point. The receiving side that reads and writes with Google access (the background) keeps
// blocking as before.
// - **Setting it for the first time needs no sign-in**: the project in the console address (`projectOfConsoleHref`) is
//   confirmed with [Activate this project ({ID})] in the pricing dialog. Before that, it was asked only after Google
//   access had been allowed.
// - **Changing it needs sign-in and access to the project list.** Only the select of the popup changes it, as before
//   (popup/AccountView.tsx).

/**
 * The `storage.local` key that holds the ID of the free project. The background writes it and the dialogs in the
 * console tab listen to it (when it changes, they ask again).
 */
export const GOOGLE_FREE_PROJECT_KEY = 'googleFreeProject'

/**
 * Whether the features that use Google access can be used in that project. `licensed`: Advanced, so anywhere. `free`:
 * this project is the free project. `unclaimed`: there is no free project yet (this project becomes it when the user
 * confirms, and is not used before that). `locked`: another project is the free project.
 */
export type ProjectAccess = 'licensed' | 'free' | 'unclaimed' | 'locked'

/** A pure function: the receiving side in the background and the tests share it. */
export function projectAccessOf(licensed: boolean, freeProject: string | null, projectId: string): ProjectAccess {
  if (licensed) {
    return 'licensed'
  }

  if (freeProject === null) {
    return 'unclaimed'
  }

  return freeProject === projectId ? 'free' : 'locked'
}

/** Stored value → free project. A value with the wrong shape counts as none. */
export function freeProjectOf(value: unknown): string | null {
  return typeof value === 'string' && GOOGLE_PROJECT_PATTERN.test(value) ? value : null
}

/**
 * The project in a console address (`/project/{p}/…`, including the multi-account prefix `/u/1/`). null when there is
 * none or the shape is wrong. This is where the active project is set for the first time (2026-12-13: it is set to the
 * project the console shows, without signing in). The shape check is the same as for the free project
 * (`freeProjectOf`).
 */
export function projectOfConsoleHref(href: string): string | null {
  let pathname: string

  try {
    pathname = new URL(href).pathname
  } catch {
    return null
  }

  const segments = pathname.split('/')
  const at = segments.indexOf('project')
  const raw = at === -1 ? undefined : segments[at + 1]

  if (!raw) {
    return null
  }

  try {
    return freeProjectOf(decodeURIComponent(raw))
  } catch {
    return null
  }
}
