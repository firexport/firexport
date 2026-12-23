/**
 * Whether this is the **users** page of Authentication: `/project/{p}/authentication/users` (including the
 * multi-account prefix `/u/1/project/…`). The other tabs of Authentication (sign-in method, templates, settings, …) and
 * Firestore are not. Searching does not change the URL (measured).
 *
 * It is shared by the gate (checkAndRender.tsx: Export, the user details icon, the 'Add user' split button) and by the
 * code that opens the dialogs that write (auth/usersProject.ts, which checks again on click). It was taken out of the
 * gate on 2026-10-12: if the icon imported the gate, the Export modules (down to the bridge receiver `capture.ts`)
 * would enter the import module's graph (test/import.bridge.test.ts).
 */
export function isAuthUsersPage(url: URL): boolean {
  if (url.host !== 'console.firebase.google.com') {
    return false
  }

  const segments = url.pathname.split('/')
  const project = segments.indexOf('project')

  return (
    project !== -1 &&
    Boolean(segments[project + 1]) &&
    segments[project + 2] === 'authentication' &&
    segments[project + 3] === 'users'
  )
}

/**
 * The console's Refresh button for the user list, the same as the Export anchor (`AUTH_USERS_ANCHOR` in
 * checkAndRender.tsx). A dialog clicks it after writing: the console calls `accounts:query` again, and the table and
 * the user details card get the new values (import 2026-10-12, custom claims 2026-10-24). It accepted an untrusted
 * `click()` too (measured). It lives here so that nothing has to import the gate (the same reason as above).
 */
export const RELOAD_USERS_BUTTON = 'user-search-bar [data-test-id="reload-user-button"]'
