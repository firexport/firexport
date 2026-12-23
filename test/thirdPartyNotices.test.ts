import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noticesText, packageDirOf } from '../scripts/third-party-notices.mjs'

// This is a regression test. It asserts the notice file that goes into the distribution
// (scripts/third-party-notices.mjs) as the correct behavior.

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function addPackage(name: string, license: string | null, version = '1.0.0'): string {
  const dir = path.join(root, 'node_modules', name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, license: 'MIT' }))

  if (license !== null) {
    fs.writeFileSync(path.join(dir, 'LICENSE'), license)
  }

  return dir
}

describe('packageDirOf', () => {
  it('gives the folder of the innermost package in a pnpm path, including scopes and queries', () => {
    expect(packageDirOf('/r/node_modules/.pnpm/react@19.0.0/node_modules/react/index.js')).toBe(
      '/r/node_modules/.pnpm/react@19.0.0/node_modules/react',
    )
    expect(packageDirOf('\0/r/node_modules/@scope/pkg/a.js?commonjs-module')).toBe('/r/node_modules/@scope/pkg')
  })

  it('our own code and virtual modules are null', () => {
    expect(packageDirOf('/r/utils/a.ts')).toBeNull()
    expect(packageDirOf('\0vite/preload-helper')).toBeNull()
  })
})

describe('noticesText', () => {
  it('lists packages with the same license text as one group, and the text is the same whatever the insertion order', () => {
    const dirs = [addPackage('b-pkg', 'SAME TEXT'), addPackage('a-pkg', 'SAME TEXT'), addPackage('c-pkg', 'OTHER TEXT')]
    const text = noticesText(dirs)

    expect(text).toContain('a-pkg 1.0.0 (MIT)\nb-pkg 1.0.0 (MIT)\n\nSAME TEXT')
    expect(text).toContain('c-pkg 1.0.0 (MIT)\n\nOTHER TEXT')
    expect(noticesText([...dirs].reverse())).toBe(text)
  })

  it('says that a package shipped with a patch was modified', () => {
    expect(noticesText([addPackage('patched', 'TEXT', '2.0.0')], ['patched@2.0.0'])).toContain(
      'patched 2.0.0 (MIT) - modified by Firexport',
    )
  })

  it('has the notice for code copied into the source even when the package is not in the bundle', () => {
    const text = noticesText([])

    expect(text).toContain('Copyright (c) 2015 Firebase')
    expect(text).toContain('Temani Afif')
    expect(text).toContain('Material Symbols')
  })

  it('throws when a package without a license text comes in', () => {
    expect(() => noticesText([addPackage('no-licence', null)])).toThrow('no-licence@1.0.0')
  })
})
