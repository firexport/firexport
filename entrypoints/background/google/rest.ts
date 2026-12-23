import { GoogleApiError } from '../../../utils/googleApi'

// The shared code that sends Google's public REST calls with the user's OAuth token (2026-10-12). Firestore
// (firestore.ts) and Identity Toolkit (identityToolkit.ts) both use it: both answer in the same
// `{ error: { code, message, status, details } }` shape (measured for Identity Toolkit with the 401 of an
// unauthenticated POST), and getting a new token on a 401 (`withToken` in google.message.ts) relies on the same code
// (`UNAUTHENTICATED`).
//
// The caller builds a `GoogleCall` with a pure function and it is sent here. Changing `root` sends it to the emulator
// (Firestore `http://127.0.0.1:8080/v1/`, Auth `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/`; both accept
// `Bearer owner`).

export type GoogleCall = {
  /** `DELETE` is only used for deleting an index (2026-12-20, firestoreAdmin.ts). */
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  query: URLSearchParams
  body?: object
  /** Extra headers. Nobody sends any at the moment (the place for `X-Goog-User-Project`, see identityToolkit.ts). */
  headers?: Record<string, string>
}

/**
 * Sends the call. On 2xx it returns the response JSON, otherwise it throws a `GoogleApiError` whose code is Google's
 * status (`PERMISSION_DENIED` …). It does not retry: getting a new token on a 401 is the caller's job
 * (google.message.ts), and the backoff for 429 and 503 is decided by each feature.
 */
export async function sendGoogleApi(root: string, call: GoogleCall, accessToken: string): Promise<any> {
  const search = call.query.toString()
  let response: Response

  try {
    response = await fetch(`${root}${call.path}${search ? `?${search}` : ''}`, {
      method: call.method,
      headers: {
        ...call.headers,
        Authorization: `Bearer ${accessToken}`,
        ...(call.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: call.body ? JSON.stringify(call.body) : undefined,
    })
  } catch {
    // INFO: a CORS rejection ends up here too (TypeError). A page has no way to tell the two apart.
    throw new GoogleApiError('NETWORK_ERROR')
  }

  const text = await response.text()
  let body: any = null

  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = null
  }

  if (!response.ok) {
    throw googleError(response.status, body)
  }

  if (body === null) {
    throw new GoogleApiError(`HTTP_${response.status}`, 'not json')
  }

  return body
}

/**
 * The error JSON of a Google API (`{ error: { code, message, status } }`) to a code. Without a status, it is guessed
 * from the HTTP status. If a 403 has an ErrorInfo `reason` (`SERVICE_DISABLED`, `USER_PROJECT_DENIED` …), it is put in
 * front of the detail text as `<reason>: `, because the same `PERMISSION_DENIED` calls for different actions (granting
 * the scope again, the consumer project's API, IAM). The UI reads it with `deniedReasonOf`.
 */
export function googleError(httpStatus: number, body: any): GoogleApiError {
  const status = typeof body?.error?.status === 'string' ? body.error.status : null
  const message = typeof body?.error?.message === 'string' ? body.error.message : ''
  const reason = httpStatus === 403 ? errorInfoReason(body?.error?.details) : null
  const fallback: Record<number, string> = {
    400: 'INVALID_ARGUMENT',
    401: 'UNAUTHENTICATED',
    403: 'PERMISSION_DENIED',
    404: 'NOT_FOUND',
    409: 'ABORTED',
    429: 'RESOURCE_EXHAUSTED',
    503: 'UNAVAILABLE',
  }
  const detail = reason === null ? message : message ? `${reason}: ${message}` : reason

  return new GoogleApiError(status ?? fallback[httpStatus] ?? `HTTP_${httpStatus}`, detail)
}

/**
 * The `reason` of the first `google.rpc.ErrorInfo` in `details`. Dropped unless it is a name of only uppercase letters,
 * digits and underscores (so that it does not blur the `<reason>: ` prefix of the detail text).
 */
function errorInfoReason(details: unknown): string | null {
  if (!Array.isArray(details)) {
    return null
  }

  for (const detail of details) {
    if (
      typeof detail?.['@type'] === 'string' &&
      detail['@type'].endsWith('google.rpc.ErrorInfo') &&
      typeof detail.reason === 'string' &&
      /^[A-Z][A-Z0-9_]{0,63}$/.test(detail.reason)
    ) {
      return detail.reason
    }
  }

  return null
}
