// The current address of the console tab, and full navigations inside the console. The document ID go-to control
// (PanelGoTo, panelList), the document copy (PanelDocCopy) and, since 2026-09-30, the Authentication users export
// (auth/useApp.tsx), the user details card (auth/UserDetails.tsx), the Firestore rules export (rules/useApp.tsx: the
// database for the file name) and the indexes export (indexes/useApp.tsx: the project and database, and whether the
// user left during the run) touch the console's location only through these two. In the extension it is simply
// `location`.
//
// Reading and writing were gathered in this one place because of the onboarding tour (demo/, 2026-09-29 to 2026-11-23):
// the tour put these controls on a mirror console on the landing site's welcome page and swapped out this module. The
// tour was deleted, and the module stays to keep the places that touch the console's location in one spot.

/** The current URL of the console tab. */
export function consoleHref(): string {
  return location.href
}

/**
 * Goes to another address inside the console **with a full page load**. If it can be reached by SPA, that way is tried
 * first (consoleRouter.ts).
 */
export function loadConsoleHref(href: string): void {
  location.href = href
}
