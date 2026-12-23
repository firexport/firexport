import { describe, expect, it } from 'vitest'

import {
  EMPTY_IMPORT_TARGET,
  destinationOfConsoleUrl,
  importTargetOfConsoleUrl,
  isCollectionPath,
} from '../entrypoints/app.content/firestore/import/target'

// **This is a regression test** for the destination of the Firestore import
// (entrypoints/app.content/firestore/import/target.ts, 2026-10-12). The `importTargetOfConsoleUrl` and
// `isCollectionPath` cases of the old version (utils/importTarget.ts) are unchanged except for the path: the query
// builder uses `scopeName`, Panel view the `~2F` path after `data/`. The two that carried the target in the extension
// page's query (`importPageUrl`, `readImportTarget`) and `openImport` were dropped in the move to the console dialog.
//
// What is newly pinned is `destinationOfConsoleUrl`, the destination at the moment the import icon of a panel is
// pressed. The project and database come from the URL at that moment, the collection is **the path of the panel that
// holds the icon** (not the deepest collection in the URL). If any of them is malformed, or this is not a Firestore
// database screen, the result is null and the dialog does not open (it does not fill in `(default)` the way
// `importTargetOfConsoleUrl` does).

const CONSOLE = 'https://console.firebase.google.com'

describe('importTargetOfConsoleUrl', () => {
  it.each([
    [
      'query builder: scopeName',
      `${CONSOLE}/project/demo/firestore/databases/-default-/data/~2Fusers?view=query-view&scopeType=collection&scopeName=%2Fusers`,
      { projectId: 'demo', databaseId: '(default)', collectionPath: 'users' },
    ],
    [
      'query builder: subcollection',
      `${CONSOLE}/project/demo/firestore/databases/-default-/data?view=query-view&scopeName=%2Fusers%2Fu1%2Forders`,
      { projectId: 'demo', databaseId: '(default)', collectionPath: 'users/u1/orders' },
    ],
    [
      'query builder: a collection group is not a single collection',
      `${CONSOLE}/project/demo/firestore/databases/-default-/data?view=query-view&scopeType=collection_group&scopeName=orders`,
      { projectId: 'demo', databaseId: '(default)', collectionPath: '' },
    ],
    [
      'query builder: no scopeName',
      `${CONSOLE}/project/demo/firestore/databases/-default-/data/query?view=query-view`,
      { projectId: 'demo', databaseId: '(default)', collectionPath: '' },
    ],
    [
      'Panel view: with a document open, its collection',
      `${CONSOLE}/u/1/project/demo/firestore/databases/data/data/~2Fusers~2Fu1`,
      { projectId: 'demo', databaseId: 'data', collectionPath: 'users' },
    ],
    [
      'Panel view: subcollection',
      `${CONSOLE}/project/demo/firestore/databases/-default-/data/~2Fusers~2Fu1~2Forders`,
      { projectId: 'demo', databaseId: '(default)', collectionPath: 'users/u1/orders' },
    ],
    [
      'Panel view: %2F in a name is not a separator',
      `${CONSOLE}/project/demo/firestore/databases/-default-/data/~2Fa%2Fb`,
      { projectId: 'demo', databaseId: '(default)', collectionPath: '' },
    ],
    [
      'top of the data tab',
      `${CONSOLE}/project/demo/firestore/databases/-default-/data`,
      { projectId: 'demo', databaseId: '(default)', collectionPath: '' },
    ],
    [
      'rules tab: up to the database',
      `${CONSOLE}/project/demo/firestore/databases/orders-db/rules`,
      { projectId: 'demo', databaseId: 'orders-db', collectionPath: '' },
    ],
    [
      'Authentication: project only',
      `${CONSOLE}/project/demo/authentication/users`,
      { projectId: 'demo', databaseId: '(default)', collectionPath: '' },
    ],
    ['not the console', 'https://example.com/project/demo/firestore/databases/-default-/data', EMPTY_IMPORT_TARGET],
    ['not a URL', 'not a url', EMPTY_IMPORT_TARGET],
    ['missing', undefined, EMPTY_IMPORT_TARGET],
  ])('%s', (_label, href, target) => {
    expect(importTargetOfConsoleUrl(href)).toEqual(target)
  })
})

describe('isCollectionPath', () => {
  it.each([
    ['users', true],
    ['users/u1/orders', true],
    ['users/u1', false],
    ['', false],
    ['users//orders', false],
    ['../x', false],
    ['__x__', false],
    [`${'a'.repeat(1501)}`, false],
  ])('%s → %s', (path, expected) => {
    expect(isCollectionPath(path)).toBe(expected)
  })
})

describe('destinationOfConsoleUrl', () => {
  const PANEL = `${CONSOLE}/project/demo/firestore/databases/-default-/data/~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1`

  it('takes the project and database from the URL and the collection from the panel that holds the icon, even an ancestor collection panel', () => {
    expect(destinationOfConsoleUrl(PANEL, 'fx_parent')).toEqual({
      projectId: 'demo',
      databaseId: '(default)',
      collectionPath: 'fx_parent',
    })
    expect(destinationOfConsoleUrl(PANEL, 'fx_parent/pa/fx_group')).toEqual({
      projectId: 'demo',
      databaseId: '(default)',
      collectionPath: 'fx_parent/pa/fx_group',
    })
  })

  it('named database, multi-account prefix, domain-scoped project', () => {
    expect(
      destinationOfConsoleUrl(
        `${CONSOLE}/u/1/project/example.com:p-1/firestore/databases/orders-db/data/~2Fusers`,
        'users',
      ),
    ).toEqual({ projectId: 'example.com:p-1', databaseId: 'orders-db', collectionPath: 'users' })
  })

  it.each([
    ['not a collection path (a document path)', PANEL, 'fx_parent/pa'],
    ['empty path', PANEL, ''],
    [
      'malformed database segment: not filled in with (default)',
      `${CONSOLE}/project/demo/firestore/databases/Bad_DB/data`,
      'users',
    ],
    ['not a Firestore database screen', `${CONSOLE}/project/demo/authentication/users`, 'users'],
    ['database list', `${CONSOLE}/project/demo/firestore/databases`, 'users'],
    ['not the console', 'https://example.com/project/demo/firestore/databases/-default-/data', 'users'],
    ['not a URL', 'not a url', 'users'],
  ])('%s → null', (_label, href, path) => {
    expect(destinationOfConsoleUrl(href, path)).toBeNull()
  })
})
