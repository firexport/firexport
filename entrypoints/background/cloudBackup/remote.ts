import { CLOUD_BACKUP_RETENTION_DAYS, CLOUD_BACKUP_SCHEMA, isEmail, isProjectId } from '../../../utils/cloudBackup'
import type { CloudBackupTarget } from '../../../utils/cloudBackup'
import { GOOGLE_API_ERRORS, GoogleApiError } from '../../../utils/googleApi'
import { sendGoogleApi } from '../google/rest'
import type { GoogleCall } from '../google/rest'

// The Firestore requests of cloud backup (2026-11-03). Building them (pure functions) is separate from sending them
// (the same shape as firestore.ts; the shared sending code is in rest.ts). The token is a Firebase ID token, so
// **security rules apply** (firebase/backups/firestore.rules), the opposite of the IAM path that import and editing
// take.
//
// **Paths are built only inside this module, and the email is only ever the one from the token** (the caller passes
// `BackupSession.email`). Only two paths are built, `backups/{email}` and `backups/{email}/projects/{project}`;
// anything else throws. The database is the named one, `backups`. Reads are one document at a time, and the only list
// is the one used to delete the project documents of one account (`buildListProjects`, 2026-12-13).
//
// Measured 2026-11-03: document names in the `commit` body are **not URL-encoded**. With `%40` in place of `@`, the
// document ID was taken literally and every write was a 403. Only in the URL path is each segment encoded (the server
// decodes it). A `get` of a document that does not exist was a 404 (the rules allow `resource == null`), someone else's
// document a 403, a mismatched `exists: false` a 409 `ALREADY_EXISTS`, and a mismatched `updateTime` a 400
// `FAILED_PRECONDITION`. Creating the settings document and a project document in the same commit is rejected
// (`exists()` in the rules looks at the state before the commit), so the settings document is created first, on its
// own.

const FIRESTORE_ROOT = 'https://firestore.googleapis.com/v1/'

export const BACKUP_DATABASE = 'backups'

export type BackupField = 'settings' | 'quickQueries'

export type RemoteDoc =
  | { kind: 'missing' }
  /**
   * The document of another person with the same address (a different `sub`): the rules denied the read. It can still
   * be overwritten.
   */
  | { kind: 'foreign' }
  | { kind: 'present'; updateTime: string; schema: number | null; text: string | null; disabled: boolean }

export type Precondition = { exists: boolean } | { updateTime: string } | null

export function settingsPath(email: string): string {
  assertEmail(email)

  return `backups/${email}`
}

export function projectPath(email: string, project: string): string {
  assertEmail(email)

  if (!isProjectId(project)) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad project')
  }

  return `backups/${email}/projects/${project}`
}

/** `projects/{p}/databases/backups/documents/{path}`: the name used in the commit body (not encoded). */
export function documentName(target: CloudBackupTarget, path: string): string {
  return `${databaseRoot(target)}/documents/${path}`
}

export function buildGet(target: CloudBackupTarget, path: string): GoogleCall {
  return { method: 'GET', path: `${databaseRoot(target)}/documents/${encodePath(path)}`, query: new URLSearchParams() }
}

/**
 * A write that replaces one whole document. `updatedAt` is the server time (`REQUEST_TIME`), and with `disabled`,
 * `disabledAt` is the server time too. `expireAt` is 24 months from now (the rules accept only the server time ±5
 * days). Because the whole document is written, a field that is not given (`disabledAt`) is deleted.
 */
export function buildWrite(
  target: CloudBackupTarget,
  path: string,
  options: {
    field: BackupField
    text: string
    owner: string
    appVersion: string
    now: number
    disabled?: boolean
    precondition: Precondition
  },
): object {
  const transforms = [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]

  if (options.disabled) {
    if (options.field !== 'settings') {
      throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'disabledAt is only for settings')
    }

    transforms.push({ fieldPath: 'disabledAt', setToServerValue: 'REQUEST_TIME' })
  }

  return {
    update: {
      name: documentName(target, path),
      fields: {
        schema: { integerValue: String(CLOUD_BACKUP_SCHEMA) },
        owner: { stringValue: options.owner },
        [options.field]: { stringValue: options.text },
        appVersion: { stringValue: options.appVersion.slice(0, 32) },
        expireAt: { timestampValue: new Date(options.now + CLOUD_BACKUP_RETENTION_DAYS * 86_400_000).toISOString() },
      },
    },
    updateTransforms: transforms,
    ...(options.precondition ? { currentDocument: options.precondition } : {}),
  }
}

export function buildCommit(target: CloudBackupTarget, writes: object[]): GoogleCall {
  return {
    method: 'POST',
    path: `${databaseRoot(target)}/documents:commit`,
    query: new URLSearchParams(),
    body: { writes },
  }
}

/**
 * The runQuery that reads the list of the account's project documents (2026-12-13: when a free user changes the active
 * project, all remote quick queries of the other projects are deleted; see `requestCloudPurgeExcept` in engine.ts).
 * Other devices may have uploaded projects too, so the records of this install are not enough. `list` in the rules
 * opens only documents whose `owner` is the caller's own `sub`, so the query carries exactly that condition. It is the
 * same request that "Delete from cloud", removed on 2026-11-06, used.
 */
export function buildListProjects(target: CloudBackupTarget, email: string, sub: string): GoogleCall {
  return {
    method: 'POST',
    path: `${databaseRoot(target)}/documents/${encodePath(settingsPath(email))}:runQuery`,
    query: new URLSearchParams(),
    body: {
      structuredQuery: {
        from: [{ collectionId: 'projects' }],
        where: { fieldFilter: { field: { fieldPath: 'owner' }, op: 'EQUAL', value: { stringValue: sub } } },
        select: { fields: [{ fieldPath: 'owner' }] },
      },
    },
  }
}

/**
 * The project IDs from a runQuery response. Rows that are not `backups/…/projects/{p}` of this database, or whose ID
 * has another shape, are dropped. A pure function.
 */
export function parseListedProjects(target: CloudBackupTarget, body: unknown): string[] {
  const prefix = documentName(target, 'backups/')
  const projects: string[] = []

  for (const row of Array.isArray(body) ? body : []) {
    const name = row?.document?.name
    const project =
      typeof name === 'string' && name.startsWith(prefix) ? /\/projects\/([^/]+)$/.exec(name)?.[1] : undefined

    if (project !== undefined && isProjectId(project)) {
      projects.push(project)
    }
  }

  return projects
}

/** Reads the document JSON. A pure function. */
export function parseDocument(body: any, field: BackupField): RemoteDoc {
  const fields = body?.fields ?? {}
  const schemaText = fields.schema?.integerValue
  const schema = typeof schemaText === 'string' && /^\d+$/.test(schemaText) ? Number(schemaText) : null
  const text = typeof fields[field]?.stringValue === 'string' ? fields[field].stringValue : null

  return {
    kind: 'present',
    updateTime: typeof body?.updateTime === 'string' ? body.updateTime : '',
    schema,
    text,
    disabled: fields.disabledAt !== undefined,
  }
}

export async function getDocument(
  target: CloudBackupTarget,
  idToken: string,
  path: string,
  field: BackupField,
): Promise<RemoteDoc> {
  try {
    return parseDocument(await sendGoogleApi(FIRESTORE_ROOT, buildGet(target, path), idToken), field)
  } catch (e) {
    if (e instanceof GoogleApiError && e.code === 'NOT_FOUND') {
      return { kind: 'missing' }
    }

    if (e instanceof GoogleApiError && e.code === 'PERMISSION_DENIED') {
      return { kind: 'foreign' }
    }

    throw e
  }
}

/** Commits. Returns the `updateTime` of each write. */
export async function commit(target: CloudBackupTarget, idToken: string, writes: object[]): Promise<string[]> {
  const body = await sendGoogleApi(FIRESTORE_ROOT, buildCommit(target, writes), idToken)
  const results = Array.isArray(body?.writeResults) ? body.writeResults : []

  return writes.map((_, index) =>
    typeof results[index]?.updateTime === 'string' ? results[index].updateTime : String(body?.commitTime ?? ''),
  )
}

/** The project IDs of the account's project documents (`buildListProjects`). */
export async function listProjects(
  target: CloudBackupTarget,
  idToken: string,
  email: string,
  sub: string,
): Promise<string[]> {
  return parseListedProjects(
    target,
    await sendGoogleApi(FIRESTORE_ROOT, buildListProjects(target, email, sub), idToken),
  )
}

function databaseRoot(target: CloudBackupTarget): string {
  return `projects/${target.projectId}/databases/${BACKUP_DATABASE}`
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

function assertEmail(email: string) {
  if (!isEmail(email)) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad email')
  }
}
