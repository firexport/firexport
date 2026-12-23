import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// **This is a regression test.** The import inside the console (2026-10-12) **does not pass anything received from the
// bridge on to a write**. The modules that receive window messages of the console page (the bridge receivers: cache,
// list, run results, Auth users, indexes) are in the same isolated world, so if the import dialog reads even one of
// those values, values made up by the page (destination, account, documents) could mix into a write that goes out with
// the user's Google permissions. The destination is the URL and the panel path at the moment the icon was pressed, and
// the account is one in the background's connection list.
//
// So this follows the **runtime import graph** of the import modules from the source (type-only imports are erased, so
// they are left out) and asserts that it reaches neither the bridge receivers nor the barrels that re-export them. It
// is a test that reads source code; it does not look at dynamic `import()` or `require` (these modules do not use
// them).
//
// The Authentication import (2026-10-12, `entrypoints/app.content/auth/import`) is a starting point too. Its entrance
// (until 2026-10-26 the icon to the right of Export, now the "Add user" split button) does not import the gate of
// Export (auth/checkAndRender.tsx, which reaches `auth/capture.ts` through App and useApp). That is why the check for
// the users page is separate, in auth/usersPage.ts.
//
// The custom claims dialog of 2026-10-24 (`entrypoints/app.content/auth/claims`; since 2026-10-26 only the rows and the
// model of claims are left) is a starting point too. So is editing a user from 2026-10-26
// (`entrypoints/app.content/auth/editUser`, in the place of that dialog): it changes the email, password, disabled
// state, providers and claims with the user's `identitytoolkit` scope, and it reads the values to edit from the server
// and not from the record the card was showing (the bridge, `auth/capture.ts`). Its entry point (the row menu,
// editUser/menu.ts) is inside this graph too and reads the UID from the UID cell of the row (the console DOM), not from
// the bridge cache.
//
// The "Add user" split button and the advanced "Add user" dialog of 2026-10-26 (`entrypoints/app.content/auth/addUser`)
// are a starting point too: that dialog creates users with the user's `identitytoolkit` scope and accepts passwords.
// The destination is the URL at the moment "Advanced" was pressed (auth/usersProject.ts), and the content is only the
// fields that a person typed. The text of the console button that the split button reads (addUser/consoleButton.ts) is
// only shown on the screen and does not go into a write.

const ROOT = process.cwd()

/** Where the import modules live: every file inside is a starting point. */
const IMPORT_DIRS = [
  'entrypoints/app.content/import',
  'entrypoints/app.content/firestore/import',
  'entrypoints/app.content/auth/import',
  'entrypoints/app.content/auth/claims',
  'entrypoints/app.content/auth/addUser',
  'entrypoints/app.content/auth/editUser',
]

/** Shared UI modules that only the import uses. */
const IMPORT_FILES = [
  'entrypoints/app.content/ui/userGesture.ts',
  'entrypoints/app.content/ui/dialog.ts',
  'entrypoints/app.content/ui/consoleMenu.ts',
]

/** The bridge receivers and the barrels that re-export them (without the extension, relative to the repository). */
const BRIDGE_MODULES = [
  'entrypoints/app.content/firestore/saveData',
  'entrypoints/app.content/firestore/store',
  'entrypoints/app.content/firestore/documentList',
  'entrypoints/app.content/firestore/pipeline',
  'entrypoints/app.content/auth/capture',
  'entrypoints/app.content/indexes/capture',
  'entrypoints/app.content/firestore/index',
  'entrypoints/app.content/auth/index',
  'entrypoints/app.content/indexes/index',
]

const EXTENSIONS = ['.ts', '.tsx', '/index.ts', '/index.tsx']

function startFiles(): string[] {
  const files = [...IMPORT_FILES]

  for (const dir of IMPORT_DIRS) {
    for (const name of readdirSync(join(ROOT, dir))) {
      if (/\.tsx?$/.test(name)) {
        files.push(`${dir}/${name}`)
      }
    }
  }

  return files
}

/** The relative paths of the **runtime** imports and re-exports of that file (type-only ones are left out). */
function runtimeSpecifiers(source: string): string[] {
  const specifiers: string[] = []
  const statement = /^\s*(import|export)\s+([^;'"]*?)\s*from\s*'([^']+)'|^\s*import\s+'([^']+)'/gm

  for (const match of source.matchAll(statement)) {
    const clause = match[2] ?? ''
    const specifier = match[3] ?? match[4]

    if (!specifier || clause.startsWith('type ')) {
      continue
    }

    specifiers.push(specifier)
  }

  return specifiers
}

/** A relative path as a file relative to the repository. null if it is not a relative path (react, `#imports`, wxt). */
function resolve(from: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) {
    return null
  }

  const base = join(dirname(join(ROOT, from)), specifier)

  for (const extension of EXTENSIONS) {
    if (existsSync(base + extension)) {
      return relative(ROOT, base + extension)
    }
  }

  // Something that is not TS, like scss.
  return existsSync(base) ? relative(ROOT, base) : null
}

function withoutExtension(path: string): string {
  return path.replace(/\.tsx?$/, '')
}

/** File reached from the starting points → the path by which it was first reached (who imported it). */
function runtimeGraph(): Map<string, string[]> {
  const reached = new Map<string, string[]>()
  const queue: Array<{ file: string; trail: string[] }> = startFiles().map((file) => ({ file, trail: [file] }))

  while (queue.length > 0) {
    const next = queue.shift()

    if (!next || reached.has(next.file)) {
      continue
    }

    reached.set(next.file, next.trail)

    if (!/\.tsx?$/.test(next.file)) {
      continue
    }

    for (const specifier of runtimeSpecifiers(readFileSync(join(ROOT, next.file), 'utf8'))) {
      const file = resolve(next.file, specifier)

      if (file !== null && !reached.has(file)) {
        queue.push({ file, trail: [...next.trail, file] })
      }
    }
  }

  return reached
}

describe('the import modules do not reach the bridge receivers', () => {
  it('there are starting points: with an empty list this test would look at nothing', () => {
    const files = startFiles()

    expect(files).toEqual(
      expect.arrayContaining([
        'entrypoints/app.content/import/dialogHost.tsx',
        'entrypoints/app.content/import/RunSection.tsx',
        'entrypoints/app.content/firestore/import/FirestoreImport.tsx',
        'entrypoints/app.content/firestore/import/PanelImport.tsx',
        'entrypoints/app.content/auth/import/AuthImport.tsx',
        'entrypoints/app.content/auth/import/run.ts',
        'entrypoints/app.content/auth/addUser/AddUserButton.tsx',
        'entrypoints/app.content/auth/addUser/AddUserDialog.tsx',
      ]),
    )
  })

  it('the runtime import graph has neither the bridge receivers nor their barrels', () => {
    const graph = runtimeGraph()
    const hits = [...graph.entries()]
      .filter(([file]) => BRIDGE_MODULES.includes(withoutExtension(file)))
      .map(([, trail]) => trail.join(' → '))

    expect(hits).toEqual([])
    // The graph was really followed: it reaches the shared parts and the message tables.
    expect(graph.has('entrypoints/app.content/firestore/panelDoc.ts')).toBe(true)
    expect(graph.has('utils/googleApi.ts')).toBe(true)
    expect(graph.has('entrypoints/app.content/auth/users.ts')).toBe(true)
    expect(graph.has('entrypoints/app.content/auth/usersPage.ts')).toBe(true)
    // The Export gate of Authentication and its app are not reached. If they were, the graph would go on to
    // `auth/capture.ts`.
    expect(graph.has('entrypoints/app.content/auth/checkAndRender.tsx')).toBe(false)
    expect(graph.has('entrypoints/app.content/auth/App.tsx')).toBe(false)
  })

  it('the way of following leaves out type-only imports and counts re-exports', () => {
    expect(
      runtimeSpecifiers(
        [
          "import type { Value } from './store'",
          "import { a } from './a'",
          "import { type B, c } from './c'",
          "export { d } from './d'",
          "export type { E } from './e'",
          "import './side.scss'",
        ].join('\n'),
      ),
    ).toEqual(['./a', './c', './d', './side.scss'])
  })
})
