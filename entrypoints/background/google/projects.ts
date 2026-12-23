import { GOOGLE_PROJECT_PATTERN } from '../../../utils/googleApi'
import type { GoogleApiMessages } from '../../../utils/googleApi'
import { sendGoogleApi } from './rest'

// The Firebase projects an account can see (2026-11-18): Firebase Management API `projects.list`
// (`GET https://firebase.googleapis.com/v1beta1/projects`, scope `projects` = `firebase.readonly`). Used by the active
// project select in the popup (`googleProjectList` in google.message.ts, popup/AccountView.tsx). It asks for 100 per
// page (the server may return fewer) until `nextPageToken` is empty, for at most `PAGE_LIMIT` pages. Deleted projects
// do not come (the default of `showDeleted`). Page tokens are short-lived, so they are not stored (per the reference).
// Rows whose project ID is malformed are dropped.

export const FIREBASE_MANAGEMENT_ROOT = 'https://firebase.googleapis.com/v1beta1/'

const PAGE_SIZE = 100
const PAGE_LIMIT = 20

/** One row of `projects.list` for one account. The caller (google.message.ts) adds which account it belongs to. */
export type FirebaseProjectItem = Omit<GoogleApiMessages['googleProjectList']['res']['projects'][number], 'accounts'>

export async function listFirebaseProjects(
  accessToken: string,
  root = FIREBASE_MANAGEMENT_ROOT,
): Promise<FirebaseProjectItem[]> {
  const projects: FirebaseProjectItem[] = []
  let pageToken = ''

  for (let page = 0; page < PAGE_LIMIT; page++) {
    const query = new URLSearchParams({ pageSize: String(PAGE_SIZE) })

    if (pageToken) {
      query.set('pageToken', pageToken)
    }

    const body = await sendGoogleApi(root, { method: 'GET', path: 'projects', query }, accessToken)

    for (const item of Array.isArray(body?.results) ? body.results : []) {
      const projectId = item?.projectId

      if (typeof projectId === 'string' && GOOGLE_PROJECT_PATTERN.test(projectId)) {
        projects.push({ projectId, displayName: typeof item.displayName === 'string' ? item.displayName : '' })
      }
    }

    pageToken = typeof body?.nextPageToken === 'string' ? body.nextPageToken : ''

    if (!pageToken) {
      break
    }
  }

  return projects
}
