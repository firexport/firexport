import { describe, expect, it } from 'vitest'
import {
  buildGet,
  buildListProjects,
  buildWrite,
  documentName,
  parseDocument,
  parseListedProjects,
  projectPath,
  settingsPath,
} from '../entrypoints/background/cloudBackup/remote'
import { hasCloudBackupInBuild } from '../scripts/cloud-backup-release.mjs'
import {
  CLOUD_BACKUP_ENABLE_FROM,
  CLOUD_BACKUP_RETENTION_DAYS,
  CLOUD_BACKUP_WATCHED_KEYS,
  emptyCloudBackupState,
  hasCloudBackup,
  listFieldsProjectsOf,
  mergeForPush,
  quickQueriesByProject,
  restorableSettings,
  settingsBundleFor,
  settingsBundleOf,
  settingsToRestore,
  splitProjectKey,
  toCloudBackupState,
} from '../utils/cloudBackup'

// The pure parts of cloud save (2026-11-03): the contract (utils/cloudBackup.ts), the remote requests
// (cloudBackup/remote.ts) and the switch. The identity flow was merged with the connection flow on 2026-11-06
// (oauth.ts, covered by test/google.oauth.test.ts). The list and delete requests used for deletion were removed that
// day together with deletion; the list came back on 2026-12-13 for deleting the remote quick queries of a free user who
// changed the active project (`buildListProjects`).

const TARGET = { projectId: 'firexport---dev', apiKey: 'k' }

describe('the switch (scripts/cloud-backup-release.mjs)', () => {
  it.each([
    ['off', false, false],
    ['dev', true, false],
    ['all', true, true],
  ] as const)('%s — development %s, production %s', (release, development, production) => {
    expect(hasCloudBackupInBuild('development', release)).toBe(development)
    expect(hasCloudBackupInBuild('production', release)).toBe(production)
  })

  // An expectation pinned on purpose. Since the night of 2026-11-03 it is in every build (dev writes to
  // firexport---dev, production to firexport---prod). A release with this value has to go out on the same day as the
  // landing site's privacy policy and uninstall page and the store's data disclosure.
  it('the current value: in every build', () => {
    expect(hasCloudBackupInBuild('development')).toBe(true)
    expect(hasCloudBackupInBuild('production')).toBe(true)
    expect(hasCloudBackup()).toBe(true)
  })
})

describe('fields to show in the list (2026-12-10): in the settings document, but per account', () => {
  const A = 'a@example.com'
  const B = 'b@example.com'
  const scope = (project: string, collection = 'users') => `projects/${project}/databases/(default)/${collection}`

  it('the bundle of an account keeps only the scopes of projects the console opened with that account; unknown projects and keys that are not scopes go nowhere', () => {
    const local = {
      panelListFields: { [scope('p1')]: ['name'], [scope('p2')]: ['plan'], [scope('p3')]: ['x'], 'not a scope': ['y'] },
    }
    const projects = { p1: A, p2: B }

    expect(settingsBundleFor(local, projects, A).panelListFields).toEqual({ [scope('p1')]: ['name'] })
    expect(settingsBundleFor(local, projects, B).panelListFields).toEqual({ [scope('p2')]: ['plan'] })
    expect(settingsBundleFor(local, projects, 'c@example.com').panelListFields).toBeNull()
    expect(settingsBundleFor({}, projects, A).panelListFields).toBeNull()
    // Other settings keys are the same whatever the account.
    expect(settingsBundleFor({ ...local, exportOptions: { a: 1 } }, projects, B).exportOptions).toEqual({ a: 1 })
  })

  it('of what is to be pulled, leaves out only the scopes of projects opened with another account on this device; ones never opened with any account stay', () => {
    const remote = settingsBundleOf({
      panelListFields: { [scope('p1')]: ['a'], [scope('p2')]: ['b'], [scope('p3')]: ['c'] },
    })
    const restorable = restorableSettings(remote, { p1: A, p2: B }, A)

    expect(restorable.panelListFields).toEqual({ [scope('p1')]: ['a'], [scope('p3')]: ['c'] })
    expect(listFieldsProjectsOf(restorable)).toEqual(['p1', 'p3'])
  })

  it('pulls per scope: for a scope that exists locally the local one wins, and remote ones are added after cleaning them into the shape the console reads', () => {
    const remote = settingsBundleOf({
      panelListFields: {
        [scope('p1')]: ['remote'],
        [scope('p1', 'orders')]: ['total', 'total', 3, 'status', 'at', 'extra'],
        [scope('p1', 'empty')]: [],
        'not a scope': ['x'],
      },
    })

    expect(settingsToRestore({ panelListFields: { [scope('p1')]: ['local'] } }, remote)).toEqual({
      panelListFields: { [scope('p1')]: ['local'], [scope('p1', 'orders')]: ['total', 'status', 'at'] },
    })
    // Without a scope to add, nothing is written.
    expect(
      settingsToRestore({ panelListFields: { [scope('p1')]: ['local'], [scope('p1', 'orders')]: ['x'] } }, remote),
    ).toEqual({})
  })

  it('picking fields wakes the upload, and the sign-in row at the end of the box can send the allow message', () => {
    expect(CLOUD_BACKUP_WATCHED_KEYS).toContain('panelListFields')
    expect(CLOUD_BACKUP_ENABLE_FROM).toContain('list_fields')
  })
})

describe('columns of the Authentication user table (2026-12-10)', () => {
  it('puts the raw value into the settings document without splitting by account, because the values are fixed words', () => {
    const local = { authUsersTable: { columns: ['email', 'customClaims'], future: 1 } }

    expect(settingsBundleOf(local).authUsersTable).toEqual({ columns: ['email', 'customClaims'], future: 1 })
    expect(settingsBundleFor(local, { p1: 'a@example.com' }, 'b@example.com').authUsersTable).toEqual({
      columns: ['email', 'customClaims'],
      future: 1,
    })
    expect(settingsBundleOf({}).authUsersTable).toBeNull()
  })

  it('pulls the key as a whole: the remote one is only used when there is none locally', () => {
    const remote = settingsBundleOf({ authUsersTable: { columns: ['email'] } })

    expect(settingsToRestore({}, remote)).toEqual({ authUsersTable: { columns: ['email'] } })
    expect(settingsToRestore({ authUsersTable: { columns: ['phoneNumber'] } }, remote)).toEqual({})
  })

  it('picking columns wakes the upload, and the sign-in row at the end of the box can send the allow message', () => {
    expect(CLOUD_BACKUP_WATCHED_KEYS).toContain('authUsersTable')
    expect(CLOUD_BACKUP_ENABLE_FROM).toContain('auth_columns')
  })
})

describe('bundles', () => {
  it('the settings bundle holds raw values, and a missing key is null', () => {
    expect(settingsBundleOf({ exportOptions: { a: 1, unknown: 'kept' }, other: 1 })).toEqual({
      exportOptions: { a: 1, unknown: 'kept' },
      queryExplainView: null,
      readMeterTabHidden: null,
      displayOptions: null,
      panelListFields: null,
      authUsersTable: null,
    })
  })

  it('pulls per key: only keys missing locally, and nothing is written when the remote one is null', () => {
    expect(
      settingsToRestore(
        { queryExplainView: 'visual' },
        {
          exportOptions: { a: 1 },
          queryExplainView: 'split',
          readMeterTabHidden: null,
          displayOptions: { hideLogo: true },
          panelListFields: null,
          authUsersTable: null,
        },
      ),
    ).toEqual({ exportOptions: { a: 1 }, displayOptions: { hideLogo: true } })
  })

  it('groups quick queries by project and leaves out items whose project cannot be read', () => {
    const byProject = quickQueriesByProject([
      { id: '1', project: 'p1' },
      { id: '2', project: 'p2' },
      { id: '3', project: 'p1' },
      { id: '4', project: 'bad/project' },
      { id: '5' },
      'junk',
    ])

    expect([...byProject]).toEqual([
      [
        'p1',
        [
          { id: '1', project: 'p1' },
          { id: '3', project: 'p1' },
        ],
      ],
      ['p2', [{ id: '2', project: 'p2' }]],
    ])
  })

  it('merge: keeps what other devices created and leaves out what this install sent and then deleted', () => {
    const local = [{ id: 'a', v: 'local' }, { id: 'b' }]
    const remote = [{ id: 'a', v: 'remote' }, { id: 'c' }, { id: 'gone' }, { noId: true }]

    expect(mergeForPush(local, remote, ['a', 'gone'])).toEqual([
      { id: 'a', v: 'local' },
      { id: 'b' },
      { id: 'c' },
      { noId: true },
    ])
  })
})

describe('state', () => {
  it('an unknown shape is the empty state', () => {
    expect(toCloudBackupState(null)).toEqual(emptyCloudBackupState())
    expect(toCloudBackupState({ schema: 2, mode: 'on' })).toEqual(emptyCloudBackupState())
  })

  it('filters field by field: drops bad emails, projects and records', () => {
    const state = toCloudBackupState({
      schema: 1,
      mode: 'on',
      accounts: ['a@x.com', 'A@X.com', 'nope', 'a@x.com'],
      console: { account: 'a@x.com', projects: { p1: 'a@x.com', 'bad/p': 'a@x.com', p2: 'nope' } },
      settings: { 'a@x.com': { hash: 'h', updateTime: 't', at: 1 }, 'x@y.com': { hash: 1 } },
      projects: { 'a@x.com/p1': { hash: 'h', updateTime: 't', at: 1, sentIds: ['q', 2] }, junk: {} },
      issues: { 'a@x.com': { code: 'reconnect', at: 1 }, 'b@x.com': { code: 'what', at: 1 } },
    })

    expect(state.accounts).toEqual(['a@x.com'])
    expect(state.console.projects).toEqual({ p1: 'a@x.com' })
    expect(Object.keys(state.settings)).toEqual(['a@x.com'])
    expect(state.projects).toEqual({
      'a@x.com/p1': { hash: 'h', updateTime: 't', at: 1, sentIds: ['q'], pulled: false },
    })
    expect(state.issues).toEqual({ 'a@x.com': { code: 'reconnect', at: 1 } })
  })

  it('the deletion marks (purge, purgeExcept) keep only enabled accounts and well-formed projects; if nothing is left, the field is absent', () => {
    const state = toCloudBackupState({
      schema: 1,
      mode: 'on',
      accounts: ['a@x.com'],
      purge: { 'a@x.com': ['p1', 'bad/p', 'p1'], 'b@x.com': ['p2'] },
      purgeExcept: { 'a@x.com': 'p3', 'b@x.com': 'p4' },
    })

    expect(state.purge).toEqual({ 'a@x.com': ['p1'] })
    expect(state.purgeExcept).toEqual({ 'a@x.com': 'p3' })

    const empty = toCloudBackupState({
      schema: 1,
      mode: 'on',
      accounts: ['a@x.com'],
      purge: { 'a@x.com': ['bad/p'] },
      purgeExcept: { 'a@x.com': 'bad/p' },
    })

    expect('purge' in empty).toBe(false)
    expect('purgeExcept' in empty).toBe(false)
  })

  it('the key of a sync record is account/project', () => {
    expect(splitProjectKey('a@x.com/p1')).toEqual({ account: 'a@x.com', project: 'p1' })
    expect(splitProjectKey('a@x.com')).toBeNull()
    expect(splitProjectKey('nope/p1')).toBeNull()
  })
})

describe('remote requests (cloudBackup/remote.ts)', () => {
  it('paths only accept a lowercase email and a project ID', () => {
    expect(settingsPath('a@x.com')).toBe('backups/a@x.com')
    expect(projectPath('a@x.com', 'p1')).toBe('backups/a@x.com/projects/p1')
    expect(() => settingsPath('A@x.com')).toThrow('bad email')
    expect(() => settingsPath('a@x.com/../b@y.com')).toThrow('bad email')
    expect(() => projectPath('a@x.com', 'a/b')).toThrow('bad project')
  })

  it('names in a commit are not encoded; only URL paths are, segment by segment (measured 2026-11-03)', () => {
    expect(documentName(TARGET, 'backups/a@x.com')).toBe(
      'projects/firexport---dev/databases/backups/documents/backups/a@x.com',
    )
    expect(buildGet(TARGET, 'backups/a@x.com').path).toBe(
      'projects/firexport---dev/databases/backups/documents/backups/a%40x.com',
    )
  })

  it('writes are whole documents; updatedAt is the server time and expireAt is 24 months later', () => {
    const now = Date.UTC(2026, 10, 3)
    const write = buildWrite(TARGET, 'backups/a@x.com', {
      field: 'settings',
      text: '{}',
      owner: 'sub-a',
      appVersion: '1.5.0',
      now,
      precondition: { exists: false },
    }) as any

    expect(write.update.fields).toEqual({
      schema: { integerValue: '1' },
      owner: { stringValue: 'sub-a' },
      settings: { stringValue: '{}' },
      appVersion: { stringValue: '1.5.0' },
      expireAt: { timestampValue: new Date(now + CLOUD_BACKUP_RETENTION_DAYS * 86_400_000).toISOString() },
    })
    expect(write.updateTransforms).toEqual([{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }])
    expect(write.currentDocument).toEqual({ exists: false })
    expect(CLOUD_BACKUP_RETENTION_DAYS).toBe(730)
  })

  it('disabledAt only goes into the settings document, as the server time', () => {
    const write = buildWrite(TARGET, 'backups/a@x.com', {
      field: 'settings',
      text: '{}',
      owner: 's',
      appVersion: '',
      now: 0,
      disabled: true,
      precondition: null,
    }) as any

    expect(write.updateTransforms).toContainEqual({ fieldPath: 'disabledAt', setToServerValue: 'REQUEST_TIME' })
    expect(write.currentDocument).toBeUndefined()
    expect(() =>
      buildWrite(TARGET, 'backups/a@x.com/projects/p', {
        field: 'quickQueries',
        text: '[]',
        owner: 's',
        appVersion: '',
        now: 0,
        disabled: true,
        precondition: null,
      }),
    ).toThrow('disabledAt is only for settings')
  })

  it('the project list asks for the projects of that account only with its own owner, and reads only the project IDs from the response (2026-12-13)', () => {
    const call = buildListProjects(TARGET, 'a@x.com', 'sub-a')

    expect(call.method).toBe('POST')
    expect(call.path).toBe('projects/firexport---dev/databases/backups/documents/backups/a%40x.com:runQuery')
    // `list` in the rules only opens documents whose owner is one's own sub. Without the condition it is rejected.
    expect((call.body as any).structuredQuery.where).toEqual({
      fieldFilter: { field: { fieldPath: 'owner' }, op: 'EQUAL', value: { stringValue: 'sub-a' } },
    })

    const root = 'projects/firexport---dev/databases/backups/documents'

    expect(
      parseListedProjects(TARGET, [
        { document: { name: `${root}/backups/a@x.com/projects/p1` } },
        { document: { name: `${root}/backups/a@x.com/projects/p-2` } },
        // Another database, a malformed ID and a row without a document (with no results only readTime comes) are
        // dropped.
        { document: { name: 'projects/other/databases/backups/documents/backups/a@x.com/projects/p3' } },
        { document: { name: `${root}/backups/a@x.com/projects/-bad` } },
        { readTime: 't' },
      ]),
    ).toEqual(['p1', 'p-2'])
    expect(parseListedProjects(TARGET, { error: {} })).toEqual([])
  })

  it('reads a document: schema, text, disabledAt', () => {
    expect(
      parseDocument(
        {
          updateTime: 'u',
          fields: {
            schema: { integerValue: '2' },
            settings: { stringValue: '{}' },
            disabledAt: { timestampValue: 't' },
          },
        },
        'settings',
      ),
    ).toEqual({ kind: 'present', updateTime: 'u', schema: 2, text: '{}', disabled: true })
  })
})
