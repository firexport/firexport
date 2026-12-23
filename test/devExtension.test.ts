import { describe, expect, it } from 'vitest'

import {
  describeDevExtension,
  describeFreshWorker,
  ensureDevExtension,
  ensureFreshWorker,
  isFresh,
  isHealthy,
  keepDevWindow,
  planWorkerStep,
  watchDevWorker,
} from '../scripts/dev-extension.mjs'
import type {
  DevExtensionCdp,
  DevExtensionState,
  DevWorkerCdp,
  DevWorkerResult,
  DevWorkerRevive,
  DevWindowCdp,
  DevWorkerState,
} from '../scripts/dev-extension.mjs'

// Checking the extension of the browser that `pnpm dev` launched (2026-10-06). **This is a regression test.**
//
// That day no extension UI showed up in the console, in two shapes and without any error: (1) the extension was there,
// but a service worker from the last run tried to connect to the dev server on the old port and failed, so no content
// script was registered; (2) web-ext finished without a warning, but the extension was not there at all. In both cases
// calling `Extensions.loadUnpacked` once more fixed it. What is pinned here is the judgment: when to step in and when
// to leave it alone. CDP itself (that a port session accepts Extensions.*) can only be seen in a real browser.

const DIR = '/repo/.output/chrome-mv3-dev'
const HEALTHY: DevExtensionState = {
  extensionId: 'jffbbophhgjoholadeeehbkecddgajhc',
  enabled: true,
  registeredContentScripts: 1,
}
const NO_SCRIPTS: DevExtensionState = { ...HEALTHY, registeredContentScripts: 0 }
const MISSING: DevExtensionState = { extensionId: null, enabled: false, registeredContentScripts: 0 }

/**
 * A fake CDP that hands out the list of states one by one. The last state is repeated forever. Once loadUnpacked has
 * been called, it hands out `afterLoad`.
 */
function fakeCdp({
  states,
  afterLoad = [HEALTHY],
  browserUp = true,
}: {
  states: DevExtensionState[]
  afterLoad?: DevExtensionState[]
  browserUp?: boolean
}) {
  const loads: string[] = []
  let queue = [...states]

  const cdp: DevExtensionCdp = {
    isBrowserUp: async () => {
      if (!browserUp) {
        throw new Error('ECONNREFUSED')
      }

      return true
    },
    inspect: async () => (queue.length > 1 ? queue.shift() : queue[0]) ?? MISSING,
    loadUnpacked: async (dir) => {
      loads.push(dir)
      queue = [...afterLoad]
    },
  }

  return { cdp, loads }
}

const FAST = { browserTimeoutMs: 50, settleMs: 50, intervalMs: 1, sleep: () => Promise.resolve() }

describe('ensureDevExtension', () => {
  it('does nothing when healthy: an ordinary run does not reload the extension for no reason', async () => {
    const { cdp, loads } = fakeCdp({ states: [HEALTHY] })

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST })

    expect(result.outcome).toBe('ok')
    expect(loads).toEqual([])
  })

  it('waits and leaves it alone when it becomes healthy soon (before the worker has connected)', async () => {
    const { cdp, loads } = fakeCdp({ states: [MISSING, NO_SCRIPTS, NO_SCRIPTS, HEALTHY] })

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST, settleMs: 10_000 })

    expect(result.outcome).toBe('ok')
    expect(loads).toEqual([])
  })

  it('loads the path when the extension never appears: the day web-ext silently failed to load it', async () => {
    const { cdp, loads } = fakeCdp({ states: [MISSING] })

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST })

    expect(result.outcome).toBe('loaded')
    expect(loads).toEqual([DIR])
  })

  it('loads it again when the extension is there but its content scripts never are: the day a worker from the last run is running', async () => {
    const { cdp, loads } = fakeCdp({ states: [NO_SCRIPTS] })

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST })

    expect(result.outcome).toBe('reloaded')
    expect(loads).toEqual([DIR])
  })

  it('is still_broken when loading again does not help: loads only once (does not repeat it)', async () => {
    const { cdp, loads } = fakeCdp({ states: [NO_SCRIPTS], afterLoad: [NO_SCRIPTS] })

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST })

    expect(result.outcome).toBe('still_broken')
    expect(loads).toEqual([DIR])
  })

  it('does nothing and returns no_browser when the browser never comes up', async () => {
    const { cdp, loads } = fakeCdp({ states: [HEALTHY], browserUp: false })

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST })

    expect(result.outcome).toBe('no_browser')
    expect(loads).toEqual([])
  })

  it('does not step in when dev ends in the meantime', async () => {
    const { cdp, loads } = fakeCdp({ states: [MISSING] })

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST, isAlive: () => false })

    expect(result.outcome).toBe('stopped')
    expect(loads).toEqual([])
  })

  it('looks again on the next turn when inspecting throws (the worker is just being replaced)', async () => {
    let calls = 0
    const loads: string[] = []
    const cdp: DevExtensionCdp = {
      isBrowserUp: async () => true,
      inspect: async () => {
        calls += 1

        if (calls < 3) {
          throw new Error('target closed')
        }

        return HEALTHY
      },
      loadUnpacked: async (dir) => {
        loads.push(dir)
      },
    }

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST, settleMs: 10_000 })

    expect(result.outcome).toBe('ok')
    expect(loads).toEqual([])
  })

  it('when CDP rejects the reload, returns error instead of throwing: this check must not kill the dev server', async () => {
    const cdp: DevExtensionCdp = {
      isBrowserUp: async () => true,
      inspect: async () => MISSING,
      loadUnpacked: async () => {
        throw new Error("'Extensions.loadUnpacked' wasn't found")
      },
    }

    const result = await ensureDevExtension({ port: 9333, extensionDir: DIR, cdp, ...FAST })

    expect(result.outcome).toBe('error')
  })
})

describe('isHealthy', () => {
  it('is healthy only when the extension is there, is enabled and has at least one content script', () => {
    expect(isHealthy(HEALTHY)).toBe(true)
    expect(isHealthy(NO_SCRIPTS)).toBe(false)
    expect(isHealthy(MISSING)).toBe(false)
    expect(isHealthy({ ...HEALTHY, enabled: false })).toBe(false)
    expect(isHealthy(null)).toBe(false)
  })
})

describe('describeDevExtension', () => {
  it('says a line when healthy too: "Opened browser" does not mean that the extension was loaded', () => {
    expect(describeDevExtension({ outcome: 'ok', state: HEALTHY }, DIR)).toContain('content scripts registered: 1')
  })

  it('says what it did when it stepped in', () => {
    expect(describeDevExtension({ outcome: 'loaded', before: MISSING, state: HEALTHY }, DIR)).toContain(
      'was not in the browser',
    )
    expect(describeDevExtension({ outcome: 'reloaded', before: NO_SCRIPTS, state: HEALTHY }, DIR)).toContain(
      'a service worker from the last run',
    )
  })

  it('says nothing for a dev that has ended', () => {
    expect(describeDevExtension({ outcome: 'stopped' }, DIR)).toBeNull()
  })
})

// Whether the running service worker is the build on disk (2026-10-08). **This is a regression test.**
//
// The check above does not catch the worker of that day: the extension is loaded, and an old worker can connect to the
// dev server and register content scripts too. But the background.js on disk had `var PASS_MS = passLengthMs("3")`
// (WXT_DEV_PASS_MINUTES=3) while the source of the running worker had `PASS_MS = 2592e5` from the build before it.
// Calling chrome.runtime.reload() in the worker fixed it. What is pinned here is the judgment: leave it alone when the
// sources are equal character by character, reload only once when they still differ after being given time to match,
// and do not step in when the source could not be read. That Debugger.getScriptSource returns the same characters as
// the disk can only be seen in a real browser.

const WORKER_URL = 'chrome-extension://jffbbophhgjoholadeeehbkecddgajhc/background.js'
const BUILT = 'var PASS_MS = passLengthMs("3");'
const OLD_BUILD = 'var PASS_MS = 2592e5;'

/**
 * A disabled extension: there is no worker. This is the shape that `Extensions.getExtensions` showed after
 * runtime.reload() on 2026-12-04.
 */
const DISABLED = { disabled: true } as const

/** Developer mode was off and was turned on: what chrome://extensions said on 2026-12-04. */
const REVIVED: DevWorkerRevive = {
  developerModeBefore: false,
  developerModeAfter: true,
  disableReasons: ['unsupportedDeveloperExtension'],
}

type WorkerRead = string | null | typeof DISABLED

/**
 * A fake CDP that hands out worker sources one by one. The last one is repeated forever. null means 'there is a worker
 * but its source could not be read', DISABLED means 'the extension is disabled and there is no worker'. After a reload
 * it hands out `afterReload`, and after a revive `afterRevive`.
 */
function fakeWorker({
  sources,
  afterReload = [BUILT],
  afterRevive = [BUILT],
}: {
  sources: WorkerRead[]
  afterReload?: WorkerRead[]
  afterRevive?: WorkerRead[]
}) {
  const reloads: string[] = []
  const revives: string[] = []
  let queue = [...sources]
  let reads = 0
  let inFlight = 0
  let maxInFlight = 0

  const cdp: DevWorkerCdp = {
    readWorker: async () => {
      reads += 1
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await Promise.resolve()
      inFlight -= 1

      const read = queue.length > 1 ? queue.shift() : queue[0]

      if (typeof read === 'object' && read !== null) {
        return { extensionId: HEALTHY.extensionId, enabled: false, workerUrl: null, source: null }
      }

      return { extensionId: HEALTHY.extensionId, enabled: true, workerUrl: WORKER_URL, source: read ?? null }
    },
    reloadExtension: async (dir) => {
      reloads.push(dir)
      queue = [...afterReload]
      return 'runtime.reload'
    },
    reviveExtension: async (dir) => {
      revives.push(dir)
      queue = [...afterRevive]
      return REVIVED
    },
  }

  return {
    cdp,
    reloads,
    revives,
    reads: () => reads,
    maxInFlight: () => maxInFlight,
  }
}

const readBuilt = () => BUILT

describe('ensureFreshWorker', () => {
  it('does nothing when the running worker equals the disk: an ordinary run does not reload the extension for no reason', async () => {
    const { cdp, reloads } = fakeWorker({ sources: [BUILT] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('fresh')
    expect(reloads).toEqual([])
  })

  it('waits and leaves it alone when it is an old build for a moment after a rebuild and WXT reloads it by itself', async () => {
    const { cdp, reloads } = fakeWorker({ sources: [OLD_BUILD, OLD_BUILD, BUILT] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST, settleMs: 10_000 })

    expect(result.outcome).toBe('fresh')
    expect(reloads).toEqual([])
  })

  it('reloads once when it stays an old build: 2026-10-08 (the extension was loaded, but PASS_MS was that of the previous build)', async () => {
    const { cdp, reloads } = fakeWorker({ sources: [OLD_BUILD] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('refreshed')
    expect(reloads).toEqual([DIR])

    if (result.outcome === 'refreshed') {
      expect(result.before.running).not.toBe(result.before.built)
      expect(result.state.running).toBe(result.state.built)
      expect(result.via).toBe('runtime.reload')
    }
  })

  it('is still_stale when it is an old build even after a reload: reloads only once (does not repeat it)', async () => {
    const { cdp, reloads } = fakeWorker({ sources: [OLD_BUILD], afterReload: [OLD_BUILD] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('still_stale')
    expect(reloads).toEqual([DIR])
  })

  it('does not step in when the worker source can never be read: there is no evidence of a difference', async () => {
    const { cdp, reloads } = fakeWorker({ sources: [null] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('unverified')
    expect(reloads).toEqual([])
  })

  it('does not step in when the last reading failed, even if an earlier one differed: it is unknown whether they still differ', async () => {
    let calls = 0
    const reloads: string[] = []
    const cdp: DevWorkerCdp = {
      readWorker: async () => {
        calls += 1

        if (calls > 1) {
          throw new Error('target closed')
        }

        return { extensionId: HEALTHY.extensionId, enabled: true, workerUrl: WORKER_URL, source: OLD_BUILD }
      },
      reloadExtension: async (dir) => {
        reloads.push(dir)
        return 'runtime.reload'
      },
      reviveExtension: async (dir) => {
        reloads.push(dir)
        return REVIVED
      },
    }

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('unverified')
    expect(reloads).toEqual([])
  })

  it('looks again on the next turn when reading the disk throws because WXT is writing', async () => {
    const { cdp, reloads } = fakeWorker({ sources: [BUILT] })
    let reads = 0
    const flakyRead = () => {
      reads += 1

      if (reads < 3) {
        throw new Error('ENOENT')
      }

      return BUILT
    }

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt: flakyRead, ...FAST, settleMs: 10_000 })

    expect(result.outcome).toBe('fresh')
    expect(reloads).toEqual([])
  })

  it('does not step in when dev ends in the meantime', async () => {
    const { cdp, reloads } = fakeWorker({ sources: [OLD_BUILD] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST, isAlive: () => false })

    expect(result.outcome).toBe('stopped')
    expect(reloads).toEqual([])
  })

  it('when CDP rejects the reload, returns error instead of throwing: this check must not kill the dev server', async () => {
    const cdp: DevWorkerCdp = {
      readWorker: async () => ({
        extensionId: HEALTHY.extensionId,
        enabled: true,
        workerUrl: WORKER_URL,
        source: OLD_BUILD,
      }),
      reloadExtension: async () => {
        throw new Error("'Extensions.loadUnpacked' wasn't found")
      },
      reviveExtension: async () => REVIVED,
    }

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('error')
  })

  // The reloaded extension got disabled (2026-12-04). **This is a regression test.** In the first run of a worktree,
  // reloading an old worker with runtime.reload() disabled the extension as `unsupportedDeveloperExtension`, and
  // without a worker it stopped with `✖ … (running ?, …)`. It was a profile with developer mode off: web-ext turns it
  // on in Preferences, but Chrome does not trust a value whose MAC does not match. Turning developer mode on and
  // loading the extension again fixed it.

  it('when a reload disables the extension, turns developer mode on and revives it: 2026-12-04', async () => {
    const { cdp, reloads, revives } = fakeWorker({ sources: [OLD_BUILD], afterReload: [DISABLED] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('refreshed')
    expect(reloads).toEqual([DIR])
    expect(revives).toEqual([DIR])

    if (result.outcome === 'refreshed') {
      expect(result.before.running).not.toBe(result.before.built)
      expect(result.state.running).toBe(result.state.built)
      expect(result.revived).toEqual(REVIVED)
    }
  })

  it('when a reading attached to a worker going down right after a reload times out and throws, reads once more and then judges', async () => {
    // Nine times out of twenty-eight in a temporary profile on 2026-12-04: attached to a worker going down,
    // Debugger.enable did not answer, and that reading threw after the time to match had passed, so no reading was left
    // to judge by (it did not see the disabled extension and stopped with still_stale).
    const fake = fakeWorker({ sources: [OLD_BUILD], afterReload: [DISABLED] })
    const { readWorker, reloadExtension } = fake.cdp
    let hang = false

    fake.cdp.reloadExtension = async (dir) => {
      hang = true
      return reloadExtension(dir)
    }
    fake.cdp.readWorker = async (dir) => {
      if (hang) {
        hang = false
        await new Promise((resolve) => setTimeout(resolve, FAST.settleMs + 30))
        throw new Error('Debugger.enable did not respond within 2000ms')
      }

      return readWorker(dir)
    }

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp: fake.cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('refreshed')
    expect(fake.reloads).toEqual([DIR])
    expect(fake.revives).toEqual([DIR])
  })

  it('is still_stale when a revive does not help: one reload and one revive, no more', async () => {
    const { cdp, reloads, revives } = fakeWorker({
      sources: [OLD_BUILD],
      afterReload: [DISABLED],
      afterRevive: [DISABLED],
    })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('still_stale')
    expect(reloads).toEqual([DIR])
    expect(revives).toEqual([DIR])

    if (result.outcome === 'still_stale') {
      expect(result.via).toBe('runtime.reload')
      expect(result.revived).toEqual(REVIVED)
      expect(result.state?.enabled).toBe(false)
    }
  })

  it('does not reload again when it is an old build after a revive: the revive has already loaded it again', async () => {
    const { cdp, reloads, revives } = fakeWorker({
      sources: [OLD_BUILD],
      afterReload: [DISABLED],
      afterRevive: [OLD_BUILD],
    })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('still_stale')
    expect(reloads).toEqual([DIR])
    expect(revives).toEqual([DIR])
  })

  it('when it was disabled from the start (the day WXT reloaded it by itself and it got disabled), only revives it without a reload', async () => {
    const { cdp, reloads, revives } = fakeWorker({ sources: [DISABLED] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('revived')
    expect(reloads).toEqual([])
    expect(revives).toEqual([DIR])
  })

  it('waits and leaves it alone when it is disabled for a moment and enabled again by itself (during a reload)', async () => {
    const { cdp, reloads, revives } = fakeWorker({ sources: [DISABLED, DISABLED, BUILT] })

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST, settleMs: 10_000 })

    expect(result.outcome).toBe('fresh')
    expect(reloads).toEqual([])
    expect(revives).toEqual([])
  })

  it('when CDP rejects the revive, returns error instead of throwing', async () => {
    const { cdp } = fakeWorker({ sources: [OLD_BUILD], afterReload: [DISABLED] })
    cdp.reviveExtension = async () => {
      throw new Error('The chrome://extensions tab was not ready within 10000ms')
    }

    const result = await ensureFreshWorker({ extensionDir: DIR, cdp, readBuilt, ...FAST })

    expect(result.outcome).toBe('error')
  })
})

describe('planWorkerStep', () => {
  const fresh: DevWorkerState = { extensionId: 'x', enabled: true, workerUrl: WORKER_URL, running: 'a', built: 'a' }
  const stale: DevWorkerState = { ...fresh, running: 'b' }
  const disabled: DevWorkerState = { extensionId: 'x', enabled: false, workerUrl: null, running: null, built: null }

  it('has nothing to do when they match, or when the source could not be read', () => {
    expect(planWorkerStep(fresh)).toBeNull()
    expect(planWorkerStep(null)).toBeNull()
  })

  it('reloads an old build, only while nothing has been done yet', () => {
    expect(planWorkerStep(stale, [])).toBe('reload')
    expect(planWorkerStep(stale, ['reload'])).toBeNull()
    expect(planWorkerStep(stale, ['revive'])).toBeNull()
    expect(planWorkerStep(stale, ['reload', 'revive'])).toBeNull()
  })

  it('revives when the extension is disabled and has no worker, only once', () => {
    expect(planWorkerStep(disabled, [])).toBe('revive')
    expect(planWorkerStep(disabled, ['reload'])).toBe('revive')
    expect(planWorkerStep(disabled, ['revive'])).toBeNull()
    expect(planWorkerStep(disabled, ['reload', 'revive'])).toBeNull()
  })

  it('does not step in when it is enabled and only the worker is missing, or when there is no extension at all: there is no evidence that it was disabled', () => {
    expect(planWorkerStep({ ...disabled, enabled: true })).toBeNull()
    expect(planWorkerStep({ ...disabled, enabled: true, workerUrl: WORKER_URL })).toBeNull()
    expect(planWorkerStep({ ...disabled, extensionId: null })).toBeNull()
  })
})

describe('isFresh', () => {
  it('is fresh only when the worker source was read and equals the disk', () => {
    expect(isFresh({ extensionId: 'x', enabled: true, workerUrl: WORKER_URL, running: 'a', built: 'a' })).toBe(true)
    expect(isFresh({ extensionId: 'x', enabled: true, workerUrl: WORKER_URL, running: 'a', built: 'b' })).toBe(false)
    expect(isFresh({ extensionId: 'x', enabled: true, workerUrl: WORKER_URL, running: null, built: null })).toBe(false)
    expect(isFresh(null)).toBe(false)
  })
})

describe('describeFreshWorker', () => {
  const state: DevWorkerState = {
    extensionId: 'x',
    enabled: true,
    workerUrl: WORKER_URL,
    running: 'aaaaaaaaaaaa',
    built: 'aaaaaaaaaaaa',
  }
  const stale = { ...state, running: 'bbbbbbbbbbbb' }
  const disabled: DevWorkerState = { extensionId: 'x', enabled: false, workerUrl: null, running: null, built: null }

  it('says a line at launch even when they match, and nothing on a rebuild when they match', () => {
    expect(describeFreshWorker({ outcome: 'fresh', state }, { trigger: 'start' })).toContain('background.js')
    expect(describeFreshWorker({ outcome: 'fresh', state }, { trigger: 'rebuild' })).toBeNull()
  })

  it('says in one line what it did when it reloaded', () => {
    const result: DevWorkerResult = { outcome: 'refreshed', before: stale, state, via: 'runtime.reload' }

    for (const trigger of ['start', 'rebuild'] as const) {
      const line = describeFreshWorker(result, { trigger })

      expect(line).toContain('chrome.runtime.reload()')
      expect(line).not.toContain('\n')
    }
  })

  it('when a reload disabled it and it was revived, says in one line why it was disabled and that developer mode was turned on', () => {
    const result: DevWorkerResult = {
      outcome: 'refreshed',
      before: stale,
      state,
      via: 'runtime.reload',
      revived: REVIVED,
    }
    const line = describeFreshWorker(result)

    expect(line).toMatch(/^⚠/)
    expect(line).toContain('unsupportedDeveloperExtension')
    expect(line).toContain('developer mode was off')
    expect(line).toContain('with developer mode turned on and Extensions.loadUnpacked')
    expect(line).not.toContain('\n')
  })

  it('also says one line when it was disabled from the start and was revived', () => {
    const line = describeFreshWorker(
      { outcome: 'revived', before: disabled, state, revived: REVIVED },
      { trigger: 'rebuild' },
    )

    expect(line).toMatch(/^⚠/)
    expect(line).toContain('The extension was disabled')
    expect(line).not.toContain('\n')
  })

  it('does not say that it turned developer mode on when it was on already', () => {
    const revived: DevWorkerRevive = { developerModeBefore: true, developerModeAfter: true, disableReasons: [] }
    const line = describeFreshWorker({ outcome: 'revived', before: disabled, state, revived })

    expect(line).toContain('developer mode was on')
    expect(line).not.toContain('developer mode turned on')
  })

  it('when a revive does not help, says with ✖ what it did and that it is still disabled', () => {
    const line = describeFreshWorker({
      outcome: 'still_stale',
      before: stale,
      state: disabled,
      via: 'runtime.reload',
      revived: REVIVED,
    })

    expect(line).toMatch(/^✖/)
    expect(line).toContain('chrome.runtime.reload()')
    expect(line).toContain('developer mode turned on')
    expect(line).toContain('still disabled')
  })

  it('says nothing for a dev that has ended', () => {
    expect(describeFreshWorker({ outcome: 'stopped' })).toBeNull()
  })
})

describe('watchDevWorker', () => {
  it('looks once after launch and again every time background.js is rebuilt', async () => {
    const { cdp, reloads } = fakeWorker({ sources: [BUILT] })
    const lines: string[] = []
    let watched = ''
    let onChange: () => Promise<void> | undefined = () => undefined

    const { done } = watchDevWorker({
      extensionDir: DIR,
      cdp,
      readBuilt,
      ...FAST,
      say: (line) => lines.push(line),
      watch: (file, listener) => {
        watched = file
        onChange = listener
        return () => undefined
      },
    })

    await done

    expect(watched.endsWith('background.js')).toBe(true)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('✔')

    // It was rebuilt, but the worker stays an old build.
    const stale = fakeWorker({ sources: [OLD_BUILD] })
    Object.assign(cdp, stale.cdp)
    await onChange()

    expect(stale.reloads).toEqual([DIR])
    expect(reloads).toEqual([])
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('⚠')
  })

  it('when another rebuild comes while a check is running, does not overlap but looks once more after it ends', async () => {
    const fake = fakeWorker({ sources: [BUILT] })
    let onChange: () => Promise<void> | undefined = () => undefined

    const { done } = watchDevWorker({
      extensionDir: DIR,
      cdp: fake.cdp,
      readBuilt,
      ...FAST,
      say: () => undefined,
      watch: (_file, listener) => {
        onChange = listener
        return () => undefined
      },
    })

    // The check after launch is still running. Two rebuilds are merged into one.
    onChange()
    onChange()
    await done

    expect(fake.maxInFlight()).toBe(1)
    expect(fake.reads()).toBe(2)
  })
})

// Opens the window of the development browser in the background (2026-12-15, because the development browser kept
// jumping to the front). Chrome comes up without a window through `--no-startup-window`, and keepDevWindow opens the
// window. What is pinned here is when it opens: once every time the browser starts anew, after the extension is
// healthy, and only when there is no page. That the window really does not come to the front can only be seen in a real
// browser (measured with a temporary profile on 2026-12-15).
describe('keepDevWindow', () => {
  /** Hands out one of browserIds per polling turn and stops when they run out (isAlive false). */
  function fakeWindowCdp({
    browserIds,
    states = [HEALTHY],
    hasPage = false,
  }: {
    browserIds: (string | null)[]
    states?: DevExtensionState[]
    hasPage?: boolean
  }) {
    const ids = [...browserIds]
    const events: string[] = []
    let alive = true
    const queue = [...states]

    const cdp: DevWindowCdp = {
      browserId: async () => {
        if (ids.length === 0) {
          alive = false
          throw new Error('done')
        }

        const id = ids.shift() ?? null

        if (id === null) {
          throw new Error('ECONNREFUSED')
        }

        return id
      },
      inspect: async () => {
        const state = (queue.length > 1 ? queue.shift() : queue[0]) ?? MISSING
        events.push(`inspect:${state.registeredContentScripts}`)
        return state
      },
      hasPage: async () => hasPage,
      openBackgroundWindow: async (url) => {
        events.push(`open:${url}`)
      },
    }

    return { cdp, events, isAlive: () => alive }
  }

  const URL = 'https://console.firebase.google.com/'
  const WINDOW_FAST = { settleMs: 50, intervalMs: 1, pollMs: 1, sleep: () => Promise.resolve() }

  it('opens the window once when the browser is up and the extension is healthy: not again for the same browser', async () => {
    const { cdp, events, isAlive } = fakeWindowCdp({
      browserIds: [null, 'ws://b/1', 'ws://b/1', 'ws://b/1'],
      states: [NO_SCRIPTS, HEALTHY],
    })

    await keepDevWindow({ port: 9333, extensionDir: DIR, url: URL, cdp, isAlive, ...WINDOW_FAST }).done

    expect(events).toEqual(['inspect:0', 'inspect:1', `open:${URL}`])
  })

  it('opens it again when the browser starts again (a restart by WXT)', async () => {
    const { cdp, events, isAlive } = fakeWindowCdp({ browserIds: ['ws://b/1', 'ws://b/1', null, 'ws://b/2'] })

    await keepDevWindow({ port: 9333, extensionDir: DIR, url: URL, cdp, isAlive, ...WINDOW_FAST }).done

    expect(events.filter((event) => event.startsWith('open:'))).toEqual([`open:${URL}`, `open:${URL}`])
  })

  it('opens it after settleMs even if the extension never becomes healthy: it does not leave a browser without a window', async () => {
    const { cdp, events, isAlive } = fakeWindowCdp({ browserIds: ['ws://b/1'], states: [MISSING] })

    await keepDevWindow({ port: 9333, extensionDir: DIR, url: URL, cdp, isAlive, ...WINDOW_FAST }).done

    expect(events.at(-1)).toBe(`open:${URL}`)
  })

  it('does not open one when there already is a page', async () => {
    const { cdp, events, isAlive } = fakeWindowCdp({ browserIds: ['ws://b/1'], hasPage: true })

    await keepDevWindow({ port: 9333, extensionDir: DIR, url: URL, cdp, isAlive, ...WINDOW_FAST }).done

    expect(events.filter((event) => event.startsWith('open:'))).toEqual([])
  })

  it('when the window cannot be opened, reports it through onError and does not throw', async () => {
    const { cdp, isAlive } = fakeWindowCdp({ browserIds: ['ws://b/1'] })
    const errors: unknown[] = []
    cdp.openBackgroundWindow = async () => {
      throw new Error('Target.createTarget rejected')
    }

    await keepDevWindow({
      port: 9333,
      extensionDir: DIR,
      url: URL,
      cdp,
      isAlive,
      ...WINDOW_FAST,
      onError: (error) => errors.push(error),
    }).done

    expect(errors).toHaveLength(1)
  })
})
