import { GOOGLE_PROJECT_PATTERN } from '../../../utils/googleApi'
import { consoleHref } from '../consoleLocation'
import { projectOfConsoleUrl } from './users'
import { isAuthUsersPage } from './usersPage'

/**
 * The place to write to, frozen at the moment a dialog that writes opens: the project ID if the console URL is the
 * users page now (with its shape checked), otherwise null (taken out of the import icon on 2026-10-26; that icon was
 * removed the same day, and 'Advanced' and 'Several at once' of the 'Add user' split button (addUser/AddUserButton.tsx)
 * use it now). It does not look at the bridge cache (capture.ts) (test/import.bridge.test.ts).
 */
export function usersPageProject(): string | null {
  const url = new URL(consoleHref())
  const projectId = isAuthUsersPage(url) ? projectOfConsoleUrl(url) : null

  return projectId !== null && GOOGLE_PROJECT_PATTERN.test(projectId) ? projectId : null
}
