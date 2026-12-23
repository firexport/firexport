/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  REDRAW_MS,
  noteRealtimeFrames,
  realtimeRunOf,
  resetRealtimeRuns,
  subscribeRealtimeRuns,
} from '../entrypoints/app.content/firestore/realtimeRun'

// **This is a regression test.** The record of 'Real-time results' runs of the query builder (2026-12-15,
// firestore/realtimeRun.ts; the result chart reads it). It assumes the sequence of Listen responses measured that day
// in the real console (firexport-test `fx_bulk_1k`, limit 100; see the header comment of that file):
//
//   First run     ADD · 100 documents · CURRENT · snapshot · RESET · 100 documents · CURRENT · snapshot
//   Run again     (REMOVE of the old target) · ADD with a new number · snapshot · CURRENT · snapshot   ← if the server can resume, no document arrives at all
//
// The frames below are written by hand in that shape (the keys and value types of `targetChange` and `documentChange`).
// Resume tokens are left out: they are not read.
// It protects:
//  - A result is published only at a **snapshot where all targets are consistent** (a targetChange without a target +
//    readTime), and only for targets that have received CURRENT. Documents are in name order.
//  - If the documents are the same (name and both times), it is not a new version, even when all of them arrive again
//    after a RESET. If they change, it is a new version of the same run, and versions come at most once per second (the
//    first version at once, later ones when the second is up, with the last consistent result).
//  - Running again (a target with a new number) is a new run, and it starts from the last consistent documents of the
//    previous target with the same URL key, so there is a result even if the server sends no documents. A RESET empties
//    it. If a removed number is added again, it is the same run and starts empty; if a number that was not removed is
//    added again (the stream was reopened), the documents stay.
//  - The result of a removed target stays too (the table keeps its last result). Per database, the keys of up to eight
//    removed targets are remembered.
//  - Targets added while the URL is not a query builder URL (Panel view), or is the query builder URL of another
//    database, are not counted.
//  - Nothing throws: elements with the wrong shape are skipped, and if one listener throws, the others are still
//    called.
//  - It is filled from the same message that the document cache (saveData.tsx) receives.
//
// **What this does not prove:** that the real console always sends things in this order (it was only measured four
// times on that day), whether the screen shows a 'Real-time results' run (gate.tsx tells), and whether a resumed result
// equals the console's table (chart/source.ts compares the result counts).

const CONSOLE = 'https://console.firebase.google.com/u/0/project/firexport-test/firestore/databases'
const DATABASE = 'projects/firexport-test/databases/(default)'
const OTHER_DATABASE = 'projects/firexport-test/databases/enerprise-mode'
const DOCUMENTS = `${DATABASE}/documents/fx_bulk_1k`

const QUERY = '1|LIM|3/100'
const OTHER_QUERY = '1|LIM|2/50'

const T0 = Date.UTC(2026, 11, 15, 5, 33, 50)

function builderUrl(query = QUERY, database = '-default-', scopeName = '/fx_bulk_1k'): URL {
  const url = new URL(`${CONSOLE}/${database}/data/~2Ffx_bulk_1k`)

  url.searchParams.set('view', 'query-view')
  url.searchParams.set('scopeType', 'collection')
  url.searchParams.set('scopeName', scopeName)
  url.searchParams.set('query', query)

  return url
}

/** Panel view: no query. Targets added there are the scope targets of that screen. */
const PANEL = new URL(`${CONSOLE}/-default-/data/~2Ffx_bulk_1k`)

type Payload = Record<string, unknown>

/** The elements of one frame, in the shape the interceptor carries: `[[number, [payload]], …]`. */
function frame(...payloads: Payload[]): unknown[] {
  return payloads.map((payload, index) => [index + 1, [payload]])
}

function add(...ids: number[]): Payload {
  return { targetChange: { targetChangeType: 'ADD', targetIds: ids } }
}

function remove(...ids: number[]): Payload {
  return { targetChange: { targetChangeType: 'REMOVE', targetIds: ids } }
}

function current(...ids: number[]): Payload {
  return { targetChange: { targetChangeType: 'CURRENT', targetIds: ids, readTime: '2026-12-15T05:33:50.903739Z' } }
}

function reset(...ids: number[]): Payload {
  return { targetChange: { targetChangeType: 'RESET', targetIds: ids } }
}

/** A snapshot where all targets are consistent: it has no type and no target, only a time. */
function consistent(): Payload {
  return { targetChange: { readTime: '2026-12-15T05:33:50.903739Z' } }
}

function docName(id: string): string {
  return `${DOCUMENTS}/${id}`
}

function change(id: string, targetIds: number[], over: { value?: number; updateTime?: string } = {}): Payload {
  return {
    documentChange: {
      document: {
        name: docName(id),
        fields: { n: { integerValue: String(over.value ?? 1) } },
        createTime: '2026-09-23T05:14:09.747407Z',
        updateTime: over.updateTime ?? '2026-09-23T05:14:09.747407Z',
      },
      targetIds,
    },
  }
}

function changes(ids: string[], targetIds: number[]): Payload[] {
  return ids.map((id) => change(id, targetIds))
}

/** Receives one frame as the stream of that database. */
function receive(url: URL, ...payloads: Payload[]): void {
  noteRealtimeFrames([frame(...payloads)], DATABASE, url)
}

/**
 * The first run, in exactly the measured sequence (ADD · documents · CURRENT · snapshot · RESET · documents · CURRENT ·
 * snapshot).
 */
function firstRun(targetId: number, ids: string[], url = builderUrl()): void {
  receive(url, add(targetId), ...changes(ids, [targetId]), current(targetId), consistent())
  receive(url, reset(targetId), ...changes(ids, [targetId]), current(targetId), consistent())
}

function namesOf(url = builderUrl()): string[] | null {
  return realtimeRunOf(url)?.documents.map((document) => document.name.slice(DOCUMENTS.length + 1)) ?? null
}

let logged: unknown[][]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  resetRealtimeRuns()

  logged = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args)
  })
})

afterEach(() => {
  resetRealtimeRuns()
  vi.useRealTimers()
})

describe('a realtime run', () => {
  it('is published at the first consistent snapshot after its target is current', () => {
    const url = builderUrl()

    receive(url, add(1004), ...changes(['a', 'b', 'c'], [1004]))
    expect(realtimeRunOf(url)).toBeNull()

    // Even at a consistent snapshot, nothing is published while the target is not CURRENT yet.
    receive(url, consistent())
    expect(realtimeRunOf(url)).toBeNull()

    receive(url, current(1004))
    expect(realtimeRunOf(url)).toBeNull()

    receive(url, consistent())

    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 1, updatedAt: T0 })
    expect(namesOf(url)).toEqual(['a', 'b', 'c'])
    expect(realtimeRunOf(url)?.documents[0]).toEqual({
      name: docName('a'),
      fields: { n: { integerValue: '1' } },
      createTime: '2026-09-23T05:14:09.747407Z',
      updateTime: '2026-09-23T05:14:09.747407Z',
    })
    expect(logged).toEqual([])
  })

  it('holds its documents in name order, not the order they came in', () => {
    firstRun(1004, ['d2', 'd10', 'd0', 'd1'])

    expect(namesOf()).toEqual(['d0', 'd1', 'd10', 'd2'])
  })

  it('is not published again when a reset sends the same documents', () => {
    const listener = vi.fn()
    subscribeRealtimeRuns(listener)

    firstRun(1004, ['a', 'b', 'c'])

    expect(listener).toHaveBeenCalledTimes(1)
    expect(realtimeRunOf(builderUrl())).toMatchObject({ id: 1, version: 1 })
  })

  it('is a run with no documents when the query finds nothing', () => {
    const url = builderUrl()

    receive(url, add(1004), current(1004), consistent())

    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 1, documents: [] })
  })

  it('gets a new version when a value changes — the first at once, then at most once a second', () => {
    const url = builderUrl()
    const listener = vi.fn()
    subscribeRealtimeRuns(listener)

    firstRun(1004, ['a', 'b'])
    expect(listener).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(100)
    receive(url, change('a', [1004], { value: 2, updateTime: '2026-12-15T05:34:00Z' }), consistent())

    // The second is not up yet: the published version stays.
    expect(realtimeRunOf(url)?.version).toBe(1)

    vi.advanceTimersByTime(400)
    receive(url, change('b', [1004], { value: 3, updateTime: '2026-12-15T05:34:01Z' }), consistent())
    expect(realtimeRunOf(url)?.version).toBe(1)

    vi.advanceTimersByTime(REDRAW_MS - 500 - 1)
    expect(listener).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)

    // The one last consistent result from the wait: a single version that has both changes.
    expect(listener).toHaveBeenCalledTimes(2)
    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 2, updatedAt: T0 + REDRAW_MS })
    expect(realtimeRunOf(url)?.documents.map((document) => document.fields.n)).toEqual([
      { integerValue: '2' },
      { integerValue: '3' },
    ])

    // A change after the second is up is published at once.
    vi.advanceTimersByTime(REDRAW_MS)
    receive(url, change('a', [1004], { value: 4, updateTime: '2026-12-15T05:34:02Z' }), consistent())

    expect(realtimeRunOf(url)?.version).toBe(3)
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('does not publish half a change — only what was consistent at the last snapshot', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b'])
    vi.advanceTimersByTime(REDRAW_MS)

    // A change before the snapshot arrives is not published.
    receive(url, change('c', [1004]))
    expect(namesOf(url)).toEqual(['a', 'b'])

    receive(url, consistent())
    expect(namesOf(url)).toEqual(['a', 'b', 'c'])
  })

  it('drops documents that leave the target, however they leave', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b', 'c', 'd'])
    vi.advanceTimersByTime(REDRAW_MS)

    receive(
      url,
      // Its value changed and it left the query: it is in another target and drops out of this one.
      { documentChange: { ...(change('a', [7]).documentChange as Payload), removedTargetIds: [1004] } },
      { documentDelete: { document: docName('b'), removedTargetIds: [1004], readTime: '2026-12-15T05:34:00Z' } },
      { documentRemove: { document: docName('c'), removedTargetIds: [1004], readTime: '2026-12-15T05:34:00Z' } },
      consistent(),
    )

    expect(namesOf(url)).toEqual(['d'])
    expect(realtimeRunOf(url)?.version).toBe(2)
  })

  it('stays after its target is removed — the table keeps the last result', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b'])
    receive(url, remove(1004))

    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 1 })
    expect(namesOf(url)).toEqual(['a', 'b'])

    // Nothing more arrives for a removed target.
    receive(url, change('c', [1004]), consistent())
    expect(namesOf(url)).toEqual(['a', 'b'])
  })
})

describe('running the same query again', () => {
  it('is a new run that starts from the documents of the run before — the server may send none', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b', 'c'])

    // Measured (2026-12-15, target 1012): ADD · snapshot · CURRENT · snapshot, and not a single document arrived.
    receive(url, remove(1004), add(1006))
    receive(url, consistent())
    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 1 })

    receive(url, current(1006), consistent())

    expect(realtimeRunOf(url)).toMatchObject({ id: 2, version: 1 })
    expect(namesOf(url)).toEqual(['a', 'b', 'c'])
  })

  it('takes only what changed since then on top of those documents', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b', 'c'])
    receive(
      url,
      remove(1004),
      add(1006),
      change('d', [1006]),
      { documentRemove: { document: docName('a'), removedTargetIds: [1006] } },
      current(1006),
    )
    receive(url, { documentDelete: { document: docName('b'), removedTargetIds: [1006] } }, consistent())

    expect(realtimeRunOf(url)).toMatchObject({ id: 2, version: 1 })
    expect(namesOf(url)).toEqual(['c', 'd'])
  })

  it('starts empty when the server resets the new target', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b', 'c'])
    receive(url, remove(1004), add(1006), reset(1006), ...changes(['x', 'y'], [1006]), current(1006), consistent())

    expect(realtimeRunOf(url)).toMatchObject({ id: 2, version: 1 })
    expect(namesOf(url)).toEqual(['x', 'y'])
  })

  it('starts from what the run before started from when that run was removed before it was ever current', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b', 'c'])
    // Ran twice in quick succession: 1006 was removed without ever becoming consistent.
    receive(url, remove(1004), add(1006), change('d', [1006]), remove(1006), add(1008))
    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 1 })

    receive(url, current(1008), consistent())

    expect(realtimeRunOf(url)).toMatchObject({ id: 3, version: 1 })
    expect(namesOf(url)).toEqual(['a', 'b', 'c'])
  })

  it('does not take the documents of another query', () => {
    const other = builderUrl(OTHER_QUERY)

    firstRun(1004, ['a', 'b', 'c'])
    receive(other, add(1006), current(1006), consistent())

    expect(realtimeRunOf(other)).toMatchObject({ id: 2, version: 1, documents: [] })
    expect(namesOf(builderUrl())).toEqual(['a', 'b', 'c'])
  })

  it('is the same run, started empty, when the SDK listens to a removed target again under its own number', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b', 'c'])
    receive(url, remove(1004), add(1004))

    // The published version stands until a new snapshot.
    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 1 })

    receive(url, ...changes(['a', 'b'], [1004]), current(1004), consistent())

    // It is the same run, so the one second between versions still applies.
    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 1 })

    vi.advanceTimersByTime(REDRAW_MS)

    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 2 })
    expect(namesOf(url)).toEqual(['a', 'b'])
  })

  it('keeps the documents when the stream opens again and adds a target that was never removed', () => {
    const url = builderUrl()

    firstRun(1004, ['a', 'b'])
    vi.advanceTimersByTime(REDRAW_MS)

    receive(url, add(1004))
    // Nothing is published before it is consistent with the server again.
    receive(url, change('c', [1004]), consistent())
    expect(namesOf(url)).toEqual(['a', 'b'])

    receive(url, current(1004), consistent())

    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 2 })
    expect(namesOf(url)).toEqual(['a', 'b', 'c'])
  })

  it('drops the wait of the run before', () => {
    const url = builderUrl()
    const listener = vi.fn()
    subscribeRealtimeRuns(listener)

    firstRun(1004, ['a'])
    receive(url, change('a', [1004], { value: 2, updateTime: '2026-12-15T05:34:00Z' }), consistent())
    receive(url, remove(1004), add(1006))
    vi.advanceTimersByTime(REDRAW_MS)

    // The waiting version of the previous run does not come out: the screen shows the new run.
    expect(listener).toHaveBeenCalledTimes(1)
    expect(realtimeRunOf(url)).toMatchObject({ id: 1, version: 1 })
  })
})

describe('which targets count', () => {
  it('counts no target added outside the query builder — a panel view listens to its own range', () => {
    receive(PANEL, add(2), ...changes(['a', 'b'], [2]), current(2), consistent())

    expect(realtimeRunOf(PANEL)).toBeNull()
    expect(realtimeRunOf(builderUrl())).toBeNull()
  })

  it('counts no target added while the page shows the query builder of another database', () => {
    const otherDatabase = builderUrl(QUERY, 'enerprise-mode')

    receive(otherDatabase, add(1004), ...changes(['a'], [1004]), current(1004), consistent())

    expect(realtimeRunOf(otherDatabase)).toBeNull()
    expect(realtimeRunOf(builderUrl())).toBeNull()
  })

  it('keeps the runs of each database apart', () => {
    const otherDatabase = builderUrl(QUERY, 'enerprise-mode')

    firstRun(1004, ['a'])
    noteRealtimeFrames(
      [frame(add(1004), change('z', [1004]), current(1004), consistent())],
      OTHER_DATABASE,
      otherDatabase,
    )

    expect(namesOf(builderUrl())).toEqual(['a'])
    expect(realtimeRunOf(otherDatabase)?.documents.map((document) => document.name)).toEqual([docName('z')])
  })

  it('reads the run of each URL — the last target added for its key', () => {
    const other = builderUrl(OTHER_QUERY)

    firstRun(1004, ['a'])
    receive(other, remove(1004), add(1006), reset(1006), change('b', [1006]), current(1006), consistent())

    expect(realtimeRunOf(builderUrl())).toMatchObject({ id: 1 })
    expect(realtimeRunOf(other)).toMatchObject({ id: 2 })
    expect(realtimeRunOf(PANEL)).toBeNull()
  })

  it('remembers the removed targets of eight keys per database', () => {
    const urls = Array.from({ length: 9 }, (_, index) => builderUrl(`1|LIM|2/${index + 1}`))

    urls.forEach((url, index) => {
      const id = 2000 + index * 2

      receive(url, add(id), change(`d${index}`, [id]), current(id), consistent(), remove(id))
    })

    expect(realtimeRunOf(urls[0] as URL)).toBeNull()
    expect(namesOf(urls[1])).toEqual(['d1'])
    expect(namesOf(urls[8])).toEqual(['d8'])
  })

  it('keeps targets that are still listening, however many keys there are', () => {
    const urls = Array.from({ length: 9 }, (_, index) => builderUrl(`1|LIM|2/${index + 1}`))

    urls.forEach((url, index) => {
      const id = 2000 + index * 2

      receive(url, add(id), change(`d${index}`, [id]), current(id), consistent())
    })

    expect(namesOf(urls[0])).toEqual(['d0'])
    expect(namesOf(urls[8])).toEqual(['d8'])
  })
})

describe('listeners', () => {
  it('hears every new version and stops hearing once it stops listening', () => {
    const url = builderUrl()
    const listener = vi.fn()
    const stop = subscribeRealtimeRuns(listener)

    firstRun(1004, ['a'])
    vi.advanceTimersByTime(REDRAW_MS)
    receive(url, change('b', [1004]), consistent())

    expect(listener).toHaveBeenCalledTimes(2)

    stop()
    vi.advanceTimersByTime(REDRAW_MS)
    receive(url, change('c', [1004]), consistent())

    expect(listener).toHaveBeenCalledTimes(2)
    expect(realtimeRunOf(url)?.version).toBe(3)
  })

  it('keeps telling the others when one throws', () => {
    const second = vi.fn()

    subscribeRealtimeRuns(() => {
      throw new Error('listener')
    })
    subscribeRealtimeRuns(second)

    expect(() => firstRun(1004, ['a'])).not.toThrow()
    expect(second).toHaveBeenCalledTimes(1)
    expect(logged).toEqual([[new Error('listener')]])
  })
})

describe('input it cannot read', () => {
  it('skips what is not a frame, a payload or a target id, and takes the rest', () => {
    const url = builderUrl()

    expect(() => {
      noteRealtimeFrames([null, 'x', [null, 'noop', [1], [1, 'noop'], [2, []]]], DATABASE, url)
      noteRealtimeFrames(
        [
          frame(
            // A number that arrives as text is a number too (an int32 in proto3 JSON is a number, but the receiving
            // side does not mind).
            { targetChange: { targetChangeType: 'ADD', targetIds: ['1004', 'x', 1.5, null] } },
            { documentChange: { document: { name: 'not/a/document' }, targetIds: [1004] } },
            { documentChange: { document: null, targetIds: [1004] } },
            { documentChange: { document: { name: docName('a') }, targetIds: 'x' } },
            { documentDelete: { document: 7, removedTargetIds: [1004] } },
            { targetChange: { targetChangeType: 'UNKNOWN', targetIds: [1004] } },
            change('b', [1004]),
            current(1004),
            { targetChange: { readTime: '' } },
          ),
        ],
        DATABASE,
        url,
      )
    }).not.toThrow()

    // A snapshot with an empty time is not a snapshot.
    expect(realtimeRunOf(url)).toBeNull()

    receive(url, consistent())

    expect(namesOf(url)).toEqual(['b'])
    expect(realtimeRunOf(url)?.documents[0]?.fields).toEqual({ n: { integerValue: '1' } })
  })

  it('reads a document with no fields as one with empty fields', () => {
    const url = builderUrl()

    receive(url, add(1004), { documentChange: { document: { name: docName('empty') }, targetIds: [1004] } })
    receive(url, current(1004), consistent())

    expect(realtimeRunOf(url)?.documents).toEqual([
      { name: docName('empty'), fields: {}, createTime: null, updateTime: null },
    ])
  })

  it('ignores a stream whose database it cannot read', () => {
    const url = builderUrl()

    for (const database of [undefined, null, 7, '', 'projects/firexport-test', `${DATABASE}/documents`]) {
      noteRealtimeFrames([frame(add(1004), change('a', [1004]), current(1004), consistent())], database, url)
    }

    expect(realtimeRunOf(url)).toBeNull()
  })

  it('is null for a URL it cannot read', () => {
    const broken = new URL(`${CONSOLE}/%E0%A4%A/data/~2Ffx_bulk_1k?view=query-view&query=x`)

    expect(realtimeRunOf(broken)).toBeNull()
    expect(logged).toHaveLength(1)
  })
})

describe('through the Listen message the document cache gets', () => {
  it('is filled by saveFirestoreData from the stream of the page', async () => {
    const { saveFirestoreData } = await import('../entrypoints/app.content/firestore/saveData')
    const url = builderUrl()
    const happyDOM = (window as unknown as { happyDOM: { setURL: (href: string) => void } }).happyDOM

    happyDOM.setURL(url.href)

    const json = JSON.stringify(frame(add(1004), ...changes(['b', 'a'], [1004]), current(1004), consistent()))

    saveFirestoreData(
      {
        firestoreStreamId: 'stream-1',
        firestoreStreamDatabase: DATABASE,
        firestoreChunkedText: `${json.length}\n${json}`,
      },
      null as never,
    )

    expect(namesOf(url)).toEqual(['a', 'b'])
  })
})
