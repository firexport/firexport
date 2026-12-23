import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { mainCheckout } from '../scripts/dev-paths.mjs'

// Which checkout the profile of the development browser belongs to (2026-10-27). This pins that `pnpm dev` in a
// worktree uses the `.dev-profile` of the main checkout: before that, every worktree came up with a new profile without
// a sign-in, and someone had to sign in again each time. `mainCheckout` alone makes the decision, and PROFILE_ROOT only
// appends `.dev-profile` to its result. That a real browser comes up signed in with that profile cannot be seen here.

let dir: string

beforeEach(() => {
  // The tmpdir of macOS is a /var → /private/var link. git writes real paths, so the side to compare is made a real
  // path too.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'firexport-devpaths-')))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]) {
  // Keeps the user's global settings (signing, hooks, default branch) out of this.
  const config = ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'init.defaultBranch=main']

  execFileSync('git', [...config, ...args], { cwd, stdio: 'ignore' })
}

describe('mainCheckout', () => {
  it('returns the main checkout for a real git worktree', () => {
    const main = join(dir, 'main')
    const worktree = join(main, '.claude', 'worktrees', 'feature')

    mkdirSync(main)
    git(main, 'init', '-q')
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init')
    git(main, 'worktree', 'add', '-q', '-b', 'feature', worktree)

    expect(mainCheckout(worktree)).toBe(main)
    expect(mainCheckout(main)).toBe(main)
  })

  it('does the same for a worktree outside the repository: looks at where .git points, not at the location', () => {
    const main = join(dir, 'main')
    const worktree = join(dir, 'elsewhere')

    mkdirSync(main)
    git(main, 'init', '-q')
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init')
    git(main, 'worktree', 'add', '-q', '-b', 'feature', worktree)

    expect(mainCheckout(worktree)).toBe(main)
  })

  it('resolves a gitdir and commondir written as relative paths too (worktree.useRelativePaths of git 2.48)', () => {
    const main = join(dir, 'main')
    const worktree = join(dir, 'wt')
    const gitDir = join(main, '.git', 'worktrees', 'wt')

    mkdirSync(gitDir, { recursive: true })
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), 'gitdir: ../main/.git/worktrees/wt\r\n')
    writeFileSync(join(gitDir, 'commondir'), '../..\n')

    expect(mainCheckout(worktree)).toBe(main)
  })

  it('without .git (a copy unpacked from git archive) it is the directory itself', () => {
    expect(mainCheckout(dir)).toBe(dir)
  })

  it('without commondir (a submodule) it is the directory itself', () => {
    const gitDir = join(dir, 'super', '.git', 'modules', 'sub')
    const sub = join(dir, 'super', 'sub')

    mkdirSync(gitDir, { recursive: true })
    mkdirSync(sub)
    writeFileSync(join(sub, '.git'), `gitdir: ${gitDir}\n`)

    expect(mainCheckout(sub)).toBe(sub)
  })

  it('when the common directory is not .git (a worktree of a bare repository) it is the directory itself', () => {
    const bare = join(dir, 'repo.git')
    const gitDir = join(bare, 'worktrees', 'wt')
    const worktree = join(dir, 'wt')

    mkdirSync(gitDir, { recursive: true })
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitDir}\n`)
    writeFileSync(join(gitDir, 'commondir'), '../..\n')

    expect(mainCheckout(worktree)).toBe(worktree)
  })

  it('when the .git file has no gitdir line it is the directory itself', () => {
    writeFileSync(join(dir, '.git'), 'nonsense\n')

    expect(mainCheckout(dir)).toBe(dir)
  })
})
