import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { aggregateChart } from '../entrypoints/app.content/firestore/chart/aggregate'
import type { ChartInput } from '../entrypoints/app.content/firestore/chart/aggregate'
import { chartResultsOf, cutUseOf, fillChartOriginals } from '../entrypoints/app.content/firestore/chart/originals'
import type { AskChartCut, CutUse } from '../entrypoints/app.content/firestore/chart/originals'
import type { ChartSpec } from '../entrypoints/app.content/firestore/chart/spec'
import { columnOf, rowsOfPipelineRun } from '../entrypoints/app.content/firestore/chart/table'
import type { CutAnswer } from '../entrypoints/app.content/firestore/CutValuesDialog'
import type { PipelineResult, PipelineRun } from '../entrypoints/app.content/firestore/pipeline'
import { readPipelineRows } from '../entrypoints/app.content/firestore/pipelineCells'
import type { ValueObj } from '../entrypoints/app.content/firestore/value'
import type { CutValueOptions } from '../utils/cutValueOptions'
import { chartInput, chartRow } from './helpers/chartRows'

// **This is a regression test.** Originals of the cut values a chart uses (2026-12-15, firestore/chart/originals.ts: in
// results of the Enterprise query editor, strings longer than 500 characters arrive truncated). What it protects:
//  - Originals are needed only for **columns whose text is used as it is** by the settings drawn: X as categories, the
//    split, and values counted by distinct count. Only columns of type string count, and their number is counted per
//    result row (2 for a row where both X and split are truncated). Only the documents of those rows are read; a
//    document where only other fields are truncated is not.
//    A string column that is read as time is left out only as X (it is grouped by date and the truncated text drops out
//    anyway, so reading it gives the same chart). As the split or for a distinct count its text is used as it is, so it
//    counts.
//  - **The setting is read from storage at the very moment of deciding. It is not an argument.** Right after mounting,
//    the screen state briefly has the default (`ask`), and the chart draws at that moment. When that value was passed
//    in, users who had chosen "Never" (`never`) got the dialog on every run (a bug observed in the real console the
//    same day).
//  - `never` neither asks nor reads, and does not count as handled (if the setting changes, the values are read then).
//    `always` reads without asking if there is permission. Everything else asks.
//  - Answers of the dialog: with originals → read. As is, or closed → not asked again for that run (running again is a
//    new run). "Don't show again" writes the choice to the settings, without waiting for it; the answer stands even if
//    the write fails. A dialog taken down without an answer (null) decided nothing.
//  - Results that cannot be restored, tabs with no way to receive them, and rows already tried count as handled: they
//    are not asked about or read again. Only rows not handled yet are passed on.
//  - The restored results **do not change the run record** and are held separately (`chartResultsOf`: a new array in
//    which only the restored positions differ).
//  - One at a time per run: a second call made while waiting returns false right away and does not open another dialog.
//    It does not throw.
//
// The parts that call Google (the three functions of pipelineOriginals.ts) and the settings storage
// (utils/cutValueOptions.ts) are fakes.
//
// **What this does not prove:** the dialog itself (test/cutValuesDialog.render.test.tsx), when the chart area calls
// this (ChartView.tsx), and really reading and merging documents (test/pipelineOriginals.test.ts).

type OriginalsModule = typeof import('../entrypoints/app.content/firestore/pipelineOriginals')
type OptionsModule = typeof import('../utils/cutValueOptions')

const mocks = vi.hoisted(() => ({
  cutDocumentCount: vi.fn<OriginalsModule['cutDocumentCount']>(),
  cutRestoreAccess: vi.fn<OriginalsModule['cutRestoreAccess']>(),
  restoreCutValues: vi.fn<OriginalsModule['restoreCutValues']>(),
  readCutValueOptions: vi.fn<OptionsModule['readCutValueOptions']>(),
  writeCutValueOptions: vi.fn<OptionsModule['writeCutValueOptions']>(),
}))

vi.mock('../entrypoints/app.content/firestore/pipelineOriginals', async (importOriginal) => ({
  ...(await importOriginal<OriginalsModule>()),
  cutDocumentCount: mocks.cutDocumentCount,
  cutRestoreAccess: mocks.cutRestoreAccess,
  restoreCutValues: mocks.restoreCutValues,
}))

vi.mock('../utils/cutValueOptions', async (importOriginal) => ({
  ...(await importOriginal<OptionsModule>()),
  readCutValueOptions: mocks.readCutValueOptions,
  writeCutValueOptions: mocks.writeCutValueOptions,
}))

const DB = 'projects/demo/databases/enterprise'

/**
 * The shape of a string truncated by the console: the first 500 characters + `...` (header comment of
 * pipelineCells.ts).
 */
function cutText(head: string): string {
  return `${head.padEnd(500, 'x')}...`
}

function specOf(patch: Partial<ChartSpec> = {}): ChartSpec {
  return {
    version: 1,
    type: 'bar',
    y: [{ column: null, agg: 'count' }],
    sort: 'y_desc',
    stack: 'none',
    orientation: 'vertical',
    logScale: false,
    zeroBase: true,
    showValues: false,
    legend: 'top',
    axisNames: false,
    ...patch,
  }
}

/** The cut values used, in row order: [row, how many in that row]. */
function entriesOf(use: CutUse): [number, number][] {
  return [...use].sort(([a], [b]) => a - b)
}

/** The cut values used: a list of [row, how many in that row]. */
function useOf(...rows: [number, number][]): CutUse {
  return new Map(rows)
}

/** One document result whose `memo` is truncated. */
function cutResult(id: string): PipelineResult {
  return { name: `${DB}/documents/notes/${id}`, fields: { memo: { stringValue: cutText(id) } }, cut: 1 }
}

/** That result restored to the document's original: a new object without `cut`. */
function restoredOf(result: PipelineResult): PipelineResult {
  return { name: result.name, fields: { memo: { stringValue: `whole text of ${result.name}` } } }
}

function runOf(results: PipelineResult[] | null, over: Partial<PipelineRun> = {}): PipelineRun {
  return {
    database: DB,
    ok: true,
    isMongo: false,
    stages: ['collection'],
    results,
    chunkSizes: results === null ? [] : [results.length],
    isFromCells: true,
    cutValues: (results ?? []).reduce((sum, result) => sum + (result.cut ?? 0), 0),
    storedFields: 'all',
    ...over,
  }
}

type FourResults = [PipelineResult, PipelineResult, PipelineResult, PipelineResult]

/** A run with four documents, all with a truncated `memo`. `results` is the very result array of that run. */
function seed(): { run: PipelineRun; results: FourResults } {
  const results: FourResults = [cutResult('a'), cutResult('b'), cutResult('c'), cutResult('d')]

  return { run: runOf(results), results }
}

/** A read that restores everything it is given. */
function restoreAll(results: PipelineResult[]) {
  return {
    results: results.map(restoredOf),
    cutValues: 0,
    restored: results.length,
    reads: results.length,
    failed: false,
    outcome: 'restored' as const,
  }
}

const ORIGINALS: CutAnswer = { choice: 'originals', remember: false }
const AS_IS: CutAnswer = { choice: 'as_is', remember: false }
const CANCEL: CutAnswer = { choice: 'cancel', remember: false }

/** The dialog. It always gives this answer. */
function asker(answer: CutAnswer | null = ORIGINALS) {
  return vi.fn<AskChartCut>(async () => answer)
}

function fill(run: PipelineRun, use: CutUse, ask: AskChartCut): Promise<boolean> {
  return fillChartOriginals({ run, use, ask })
}

/** Flushes all pending microtasks. */
function tick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

/**
 * 15 rows of `zz_cut_more` in `firexport-test`, 2026-12-14: a run rebuilt from a real response (the same fixture as
 * test/pipelineOriginals.test.ts).
 */
function realRun(): { run: PipelineRun; results: PipelineResult[]; input: ChartInput } {
  const database = 'projects/firexport-test/databases/enerprise-mode'
  const read = readPipelineRows(
    readFileSync(new URL('./fixtures/stream-pipeline-rows/native-cut-more.response.json', import.meta.url), 'utf8'),
    database,
  )

  if (read === null || read === 'failed') {
    throw new Error('unreadable fixture')
  }

  const run = runOf(read.results, { database })

  return { run, results: read.results, input: chartInput(rowsOfPipelineRun(run) ?? []) }
}

/**
 * A value with its truncated strings (top-level fields and inside maps) replaced by longer text, standing in for the
 * original read from the document.
 */
function uncut(value: ValueObj): ValueObj {
  if (typeof value.stringValue === 'string' && value.stringValue.length === 503 && value.stringValue.endsWith('...')) {
    return { stringValue: `${value.stringValue.slice(0, 500)}${'y'.repeat(100)}` }
  }

  if (value.mapValue?.fields !== undefined) {
    return { mapValue: { fields: uncutFields(value.mapValue.fields) } }
  }

  return value
}

function uncutFields(fields: { [key: string]: ValueObj }): { [key: string]: ValueObj } {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, uncut(value)]))
}

function expectUntouched(ask: AskChartCut): void {
  expect(mocks.readCutValueOptions).not.toHaveBeenCalled()
  expect(mocks.cutRestoreAccess).not.toHaveBeenCalled()
  expect(ask).not.toHaveBeenCalled()
  expect(mocks.restoreCutValues).not.toHaveBeenCalled()
  expect(mocks.writeCutValueOptions).not.toHaveBeenCalled()
}

beforeEach(() => {
  // Defaults: the setting is `ask`, there is permission, one document per result, and reading restores everything.
  mocks.cutDocumentCount.mockReset().mockImplementation((_run, results) => results.length)
  mocks.cutRestoreAccess.mockReset().mockResolvedValue('ready')
  mocks.restoreCutValues.mockReset().mockImplementation(async (_run, results) => restoreAll(results))
  mocks.readCutValueOptions.mockReset().mockResolvedValue({ originals: 'ask' })
  mocks.writeCutValueOptions.mockReset().mockResolvedValue(undefined)
})

describe('cutUseOf', () => {
  // Where the cut values are: memo: 0 and 2, tag: 1 and 2, owner: 3.
  const input = chartInput([
    chartRow({ memo: cutText('a'), tag: 'red', owner: 'kim', amount: 1 }, { cut: 1 }),
    chartRow({ memo: 'short', tag: cutText('b'), owner: 'lee', amount: 2 }, { cut: 1 }),
    chartRow({ memo: cutText('c'), tag: cutText('d'), owner: 'kim', amount: 3 }, { cut: 2 }),
    chartRow({ memo: 'brief', tag: 'red', owner: cutText('e'), amount: 4 }, { cut: 1 }),
    chartRow({ memo: 'plain', tag: 'blue', owner: 'lee', amount: 5 }),
  ])

  it('counts the cut strings of the category X, the split and a value counted by its distinct text', () => {
    expect(entriesOf(cutUseOf(specOf({ x: { column: 'memo' } }), input))).toEqual([
      [0, 1],
      [2, 1],
    ])
    expect(entriesOf(cutUseOf(specOf({ series: { column: 'tag', topN: 8 } }), input))).toEqual([
      [1, 1],
      [2, 1],
    ])
    expect(entriesOf(cutUseOf(specOf({ y: [{ column: 'owner', agg: 'count_distinct' }] }), input))).toEqual([[3, 1]])
  })

  it('does not count a value column that is added up or just counted', () => {
    expect(cutUseOf(specOf({ y: [{ column: 'owner', agg: 'sum' }] }), input).size).toBe(0)
    expect(cutUseOf(specOf({ y: [{ column: 'owner', agg: 'count' }] }), input).size).toBe(0)
    // Of several values, only the one with a distinct count.
    expect(
      entriesOf(
        cutUseOf(
          specOf({
            y: [
              { column: 'memo', agg: 'count' },
              { column: 'owner', agg: 'count_distinct' },
              { column: null, agg: 'count' },
            ],
          }),
          input,
        ),
      ),
    ).toEqual([[3, 1]])
  })

  it('counts 2 for a row whose X and split are both cut', () => {
    const use = cutUseOf(specOf({ x: { column: 'memo' }, series: { column: 'tag', topN: 8 } }), input)

    expect(entriesOf(use)).toEqual([
      [0, 1],
      [1, 1],
      [2, 2],
    ])
  })

  it('counts a column once when the chart uses it in two places', () => {
    const use = cutUseOf(specOf({ x: { column: 'memo' }, y: [{ column: 'memo', agg: 'count_distinct' }] }), input)

    expect(entriesOf(use)).toEqual([
      [0, 1],
      [2, 1],
    ])
  })

  it('is empty when the drawn columns have no cut value, are not in the result, or the chart has no column', () => {
    expect(cutUseOf(specOf({ x: { column: 'amount' } }), input).size).toBe(0)
    expect(cutUseOf(specOf({ x: { column: 'gone' }, series: { column: 'lost', topN: 8 } }), input).size).toBe(0)
    expect(cutUseOf(specOf({ type: 'kpi', y: [{ column: 'amount', agg: 'sum' }] }), input).size).toBe(0)
  })

  it('leaves out a column whose kind is not string, even when some of its rows hold a cut string', () => {
    // One truncated string in a column that is mostly numbers, and a column the chart does not use because its types
    // are half and half.
    const mixed = chartInput([
      ...Array.from({ length: 19 }, (_, index) => chartRow({ code: index, note: index % 2 === 0 ? index : 'text' })),
      chartRow({ code: cutText('a'), note: cutText('b') }, { cut: 2 }),
    ])

    expect(columnOf(mixed.table, 'code')?.cutRows).toEqual([19])
    expect(columnOf(mixed.table, 'note')?.cutRows).toEqual([19])
    expect(mixed.profile.byKey.get('code')?.kind).toBe('number')
    expect(mixed.profile.byKey.get('note')?.kind).toBe('unused')
    expect(
      cutUseOf(specOf({ x: { column: 'code' }, y: [{ column: 'note', agg: 'count_distinct' }] }), mixed).size,
    ).toBe(0)
  })

  describe('a string column read as time', () => {
    // Twenty date strings and one long text: at least 90% are ISO dates, so it is a time column (profile.ts).
    const dates = Array.from({ length: 20 }, (_, index) =>
      chartRow({ when: `2026-12-${String(index + 1).padStart(2, '0')}`, amount: index }),
    )
    const note = '2026-12-21 and a long note'
    const dated = chartInput([...dates, chartRow({ when: cutText(note), amount: 99 }, { cut: 1 })])
    const line = specOf({ type: 'line', x: { column: 'when' }, y: [{ column: 'amount', agg: 'sum' }] })

    it('is still of kind string, and its cut text is left out of the chart whether cut or whole', () => {
      const whole = chartInput([...dates, chartRow({ when: note.padEnd(800, 'x'), amount: 99 })])

      expect(dated.profile.byKey.get('when')).toMatchObject({
        kind: 'string',
        semantic: 'time',
        count: 20,
        excluded: 1,
      })
      expect(columnOf(dated.table, 'when')?.cutRows).toEqual([20])
      // X is grouped by time. Text that is not a date drops out as a "value of another type", truncated or original.
      // Reading the original gives the same chart.
      expect(columnOf(whole.table, 'when')?.cutRows).toBeNull()
      expect(aggregateChart(line, whole)).toEqual(aggregateChart(line, dated))
    })

    // Fixed 2026-12-15. When only `kind` was checked, cut values in this column opened the dialog and read documents
    // (billed), although the chart stays the same (test above).
    // Even when read as time, `kind` is `'string'`. What differs is `times`.
    it('is left out as the X axis', () => {
      expect(cutUseOf(line, dated).size).toBe(0)
      expect(cutUseOf(specOf({ type: 'bar', x: { column: 'when' } }), dated).size).toBe(0)
    })

    it('still counts as the split or as a value counted by its distinct text — there the text is used as it is', () => {
      expect(
        entriesOf(cutUseOf(specOf({ x: { column: 'amount' }, series: { column: 'when', topN: 8 } }), dated)),
      ).toEqual([[20, 1]])
      expect(
        entriesOf(cutUseOf(specOf({ type: 'kpi', y: [{ column: 'when', agg: 'count_distinct' }] }), dated)),
      ).toEqual([[20, 1]])
      // It is left out as X and included for the distinct count, so it counts only once.
      expect(
        entriesOf(
          cutUseOf(
            specOf({ type: 'line', x: { column: 'when' }, y: [{ column: 'when', agg: 'count_distinct' }] }),
            dated,
          ),
        ),
      ).toEqual([[20, 1]])
    })
  })

  it('reads the cut rows of a real editor response', () => {
    const { run, input: real } = realRun()

    expect(entriesOf(cutUseOf(specOf({ x: { column: 'a' }, series: { column: 'v.long', topN: 8 } }), real))).toEqual([
      [6, 1],
      [12, 1],
    ])
    // Three fields with unusual names were truncated in one document.
    expect(
      entriesOf(
        cutUseOf(
          specOf({
            x: { column: 'sp ace' },
            series: { column: 'back`tick', topN: 8 },
            y: [{ column: '한글', agg: 'count_distinct' }],
          }),
          real,
        ),
      ),
    ).toEqual([[5, 3]])
    // `v` has a different type in each document, so the chart does not use the column. Its cut values are not counted.
    expect(columnOf(real.table, 'v')?.cutRows).toEqual([1, 8, 9, 11, 14])
    expect(cutUseOf(specOf({ x: { column: 'v' } }), real).size).toBe(0)
    // The rows counted are results that have cut values. Only those documents are read.
    expect([5, 6, 12].every((row) => (run.results?.[row]?.cut ?? 0) > 0)).toBe(true)
  })
})

describe('chartResultsOf', () => {
  it('is the results of the run itself until something is restored', () => {
    const { run, results } = seed()

    expect(chartResultsOf(run)).toBe(results)
    expect(chartResultsOf(runOf(null, { ok: false }))).toBeNull()
  })
})

describe('fillChartOriginals — nothing to decide', () => {
  it('does nothing for a failed run, an unread run, a chart that uses no cut value or a row that is not there', async () => {
    const ask = asker()

    expect(await fill(runOf(seed().results, { ok: false }), useOf([0, 1]), ask)).toBe(false)
    expect(await fill(runOf(null), useOf([0, 1]), ask)).toBe(false)
    expect(await fill(seed().run, useOf(), ask)).toBe(false)
    expect(await fill(seed().run, useOf([99, 1]), ask)).toBe(false)

    expect(mocks.cutDocumentCount).not.toHaveBeenCalled()
    expectUntouched(ask)
  })

  it('settles a result that cannot be restored without asking', async () => {
    // A run with computed fields, or MongoDB-compatible: there are 0 documents to read.
    mocks.cutDocumentCount.mockReturnValue(0)

    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1], [2, 1]), ask)).toBe(false)
    expect(await fill(run, useOf([0, 1], [2, 1]), ask)).toBe(false)

    // The second call does not even count: those rows are done.
    expect(mocks.cutDocumentCount).toHaveBeenCalledTimes(1)
    expectUntouched(ask)
    expect(chartResultsOf(run)).toBe(results)
  })

  it('settles the rows when the tab has no way to read, without asking', async () => {
    mocks.cutRestoreAccess.mockResolvedValue('unavailable')

    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)
    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)

    expect(mocks.cutRestoreAccess).toHaveBeenCalledTimes(1)
    expect(ask).not.toHaveBeenCalled()
    expect(mocks.restoreCutValues).not.toHaveBeenCalled()
    expect(chartResultsOf(run)).toBe(results)
  })
})

describe('fillChartOriginals — the stored setting', () => {
  it('decides only after the stored setting is read', async () => {
    const read = Promise.withResolvers<CutValueOptions>()

    mocks.readCutValueOptions.mockReturnValueOnce(read.promise)

    const { run } = seed()
    const ask = asker()
    const filled = fill(run, useOf([0, 1]), ask)

    await tick()

    expect(mocks.readCutValueOptions).toHaveBeenCalledTimes(1)
    expect(mocks.cutRestoreAccess).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()

    read.resolve({ originals: 'never' })

    expect(await filled).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(mocks.restoreCutValues).not.toHaveBeenCalled()
  })

  it('does not take the setting from the caller — a screen state still at its default cannot open the dialog', async () => {
    // Right after mounting, the screen state (useCutOriginals.ts) briefly has the default `ask`, and the chart draws at
    // that moment. The stored setting is "Never".
    mocks.readCutValueOptions.mockResolvedValue({ originals: 'never' })

    const { run } = seed()
    const ask = asker()
    const filled = fillChartOriginals({
      run,
      use: useOf([0, 1]),
      ask,
      // @ts-expect-error The setting is not an argument: if a parameter for it comes back, compilation stops here.
      originals: 'ask',
    })

    expect(await filled).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(mocks.restoreCutValues).not.toHaveBeenCalled()
  })

  it('never: draws cut on every rerun — no dialog, no read', async () => {
    mocks.readCutValueOptions.mockResolvedValue({ originals: 'never' })

    const ask = asker()

    // Every time it is run again, it is a new run.
    for (let rerun = 0; rerun < 3; rerun += 1) {
      const { run, results } = seed()

      expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(false)
      expect(chartResultsOf(run)).toBe(results)
    }

    expect(mocks.readCutValueOptions).toHaveBeenCalledTimes(3)
    expect(ask).not.toHaveBeenCalled()
    expect(mocks.restoreCutValues).not.toHaveBeenCalled()
    expect(mocks.writeCutValueOptions).not.toHaveBeenCalled()
  })

  it('never does not settle the rows — once the setting says always, the next call reads them', async () => {
    mocks.readCutValueOptions.mockResolvedValue({ originals: 'never' })

    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)

    // Changed to "Always" in the popup's settings.
    mocks.readCutValueOptions.mockResolvedValue({ originals: 'always' })

    expect(await fill(run, useOf([0, 1]), ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(1)
    expect(mocks.restoreCutValues).toHaveBeenCalledWith(run, [results[0]])
  })

  it('always: reads without asking when the account is connected', async () => {
    mocks.readCutValueOptions.mockResolvedValue({ originals: 'always' })

    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([1, 1], [3, 1]), ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(mocks.restoreCutValues).toHaveBeenCalledWith(run, [results[1], results[3]])
    expect(mocks.writeCutValueOptions).not.toHaveBeenCalled()
  })

  it.each([
    ['ask', 'ready'],
    ['ask', 'permission'],
    ['always', 'permission'],
  ] as const)('%s with access %s: asks', async (originals, access) => {
    mocks.readCutValueOptions.mockResolvedValue({ originals })
    mocks.cutRestoreAccess.mockResolvedValue(access)

    const { run } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1]), ask)).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith({ values: 1, documents: 1, access })
  })

  it('asks with the cut values in use, the documents to read and the access', async () => {
    // The number of documents to read is what `cutDocumentCount` counted (a document that appears twice in the result
    // counts once), not the number of rows.
    mocks.cutDocumentCount.mockReturnValue(7)

    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 2], [2, 1]), ask)).toBe(true)
    expect(mocks.cutDocumentCount).toHaveBeenCalledWith(run, [results[0], results[2]])
    expect(ask).toHaveBeenCalledWith({ values: 3, documents: 7, access: 'ready' })
  })
})

describe('fillChartOriginals — the answer', () => {
  it('originals: reads the documents of the rows in use and reports the change', async () => {
    const { run, results } = seed()
    const ask = asker(ORIGINALS)

    expect(await fill(run, useOf([0, 1], [2, 1]), ask)).toBe(true)
    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(1)
    expect(mocks.restoreCutValues).toHaveBeenCalledWith(run, [results[0], results[2]])
    expect(mocks.writeCutValueOptions).not.toHaveBeenCalled()
  })

  it.each([AS_IS, CANCEL])('$choice: draws cut for that run and never asks again', async (answer) => {
    const { run, results } = seed()
    const ask = asker(answer)

    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)
    // Even if changed settings use other rows, it does not ask again for that run.
    expect(await fill(run, useOf([1, 1], [3, 1]), ask)).toBe(false)
    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)

    expect(ask).toHaveBeenCalledTimes(1)
    expect(mocks.restoreCutValues).not.toHaveBeenCalled()
    expect(mocks.writeCutValueOptions).not.toHaveBeenCalled()
    expect(chartResultsOf(run)).toBe(results)

    // Running again is a new run, so it asks again.
    expect(await fill(seed().run, useOf([0, 1]), ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['originals', 'always'],
    ['as_is', 'never'],
  ] as const)('remember with %s writes %s to the setting', async (choice, originals) => {
    const ask = asker({ choice, remember: true })

    expect(await fill(seed().run, useOf([0, 1]), ask)).toBe(choice === 'originals')
    expect(mocks.writeCutValueOptions).toHaveBeenCalledTimes(1)
    expect(mocks.writeCutValueOptions).toHaveBeenCalledWith({ originals })
  })

  it('writes nothing without remember, and nothing when the dialog was closed', async () => {
    for (const answer of [ORIGINALS, AS_IS, CANCEL, { choice: 'cancel', remember: true } as const]) {
      await fill(seed().run, useOf([0, 1]), asker(answer))
    }

    expect(mocks.writeCutValueOptions).not.toHaveBeenCalled()
  })

  it('does not wait for the write, and a write that fails does not undo the answer', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const failure = new Error('QUOTA_BYTES')

    // A write that never finishes: the read goes ahead.
    mocks.writeCutValueOptions.mockReturnValueOnce(new Promise(() => {}))
    expect(await fill(seed().run, useOf([0, 1]), asker({ choice: 'originals', remember: true }))).toBe(true)

    // A rejected write: the originals are read.
    mocks.writeCutValueOptions.mockRejectedValueOnce(failure)
    expect(await fill(seed().run, useOf([0, 1]), asker({ choice: 'originals', remember: true }))).toBe(true)

    // A rejected write: the choice to draw as is stands too.
    mocks.writeCutValueOptions.mockRejectedValueOnce(failure)

    const declined = seed().run
    const ask = asker({ choice: 'as_is', remember: true })

    expect(await fill(declined, useOf([0, 1]), ask)).toBe(false)
    expect(await fill(declined, useOf([0, 1]), ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)

    await tick()

    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith(failure)
  })

  it('null (the dialog went away with the chart area) decides nothing — a later call asks again', async () => {
    const { run, results } = seed()
    const ask = vi.fn<AskChartCut>().mockResolvedValueOnce(null).mockResolvedValueOnce(ORIGINALS)

    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)
    expect(mocks.restoreCutValues).not.toHaveBeenCalled()
    expect(mocks.writeCutValueOptions).not.toHaveBeenCalled()
    expect(chartResultsOf(run)).toBe(results)

    expect(await fill(run, useOf([0, 1]), ask)).toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(1)
  })
})

describe('fillChartOriginals — the restored results', () => {
  it('keeps them beside the run: a new array with only the restored rows replaced', async () => {
    const { run, results } = seed()
    const before = [...results]

    expect(await fill(run, useOf([0, 1], [2, 1]), asker())).toBe(true)

    const drawn = chartResultsOf(run)

    expect(drawn).not.toBe(results)
    expect(drawn).toHaveLength(4)
    expect(drawn?.[0]).toEqual(restoredOf(before[0] as PipelineResult))
    expect(drawn?.[1]).toBe(before[1])
    expect(drawn?.[2]).toEqual(restoredOf(before[2] as PipelineResult))
    expect(drawn?.[3]).toBe(before[3])

    // The run record is unchanged. The export reads again when its turn comes, by its own rules.
    expect(run.results).toBe(results)
    expect(results.every((result, index) => result === before[index])).toBe(true)
    expect(results).toEqual([cutResult('a'), cutResult('b'), cutResult('c'), cutResult('d')])
  })

  it('puts each restored result back on its own row, whatever the order of the rows in use', async () => {
    const { run, results } = seed()

    // The truncated rows of the split come after those of X: the map of `cutUseOf` is not in row order.
    expect(await fill(run, useOf([3, 1], [0, 1], [2, 1]), asker())).toBe(true)

    const passed = mocks.restoreCutValues.mock.calls[0]?.[1] ?? []

    expect(passed).toHaveLength(3)
    expect(new Set(passed)).toEqual(new Set([results[0], results[2], results[3]]))
    expect(mocks.cutDocumentCount).toHaveBeenCalledWith(run, passed)
    expect(chartResultsOf(run)).toEqual([
      restoredOf(results[0]),
      results[1],
      restoredOf(results[2]),
      restoredOf(results[3]),
    ])
  })

  it('reads only the documents whose drawn value is cut — a real editor response', async () => {
    const { run, results, input } = realRun()
    const spec = specOf({ x: { column: 'a' }, series: { column: 'v.long', topN: 8 } })
    const ask = asker()

    mocks.restoreCutValues.mockImplementation(async (_run, given) => ({
      ...restoreAll(given),
      results: given.map((result) => ({ name: result.name, fields: uncutFields(result.fields) })),
    }))

    // Thirteen documents have values that did not arrive in full (the export reads all of them), but this chart uses
    // the text of only two as it is.
    expect(results.filter((result) => (result.cut ?? 0) > 0)).toHaveLength(13)
    expect(await fill(run, cutUseOf(spec, input), ask)).toBe(true)
    expect(ask).toHaveBeenCalledWith({ values: 2, documents: 2, access: 'ready' })

    const passed = mocks.restoreCutValues.mock.calls[0]?.[1] ?? []

    expect(new Set(passed)).toEqual(new Set([results[6], results[12]]))

    const drawn = chartResultsOf(run) ?? []

    expect(drawn).toHaveLength(15)
    expect(drawn.filter((result, row) => result !== results[row])).toHaveLength(2)
    expect(drawn[6]?.name).toBe(results[6]?.name)
    expect(drawn[12]?.name).toBe(results[12]?.name)
    expect(drawn[12]?.fields.a?.stringValue).toHaveLength(600)
    expect(run.results).toBe(results)

    // When the table model is rebuilt from the restored results (`renewChartModel` in source.ts), the chart no longer
    // uses any cut value, so it does not ask again.
    const renewed = chartInput(rowsOfPipelineRun(run, drawn) ?? [])

    expect(cutUseOf(spec, renewed).size).toBe(0)
    expect(await fill(run, cutUseOf(spec, input), ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('passes only the rows that are not handled yet, and adds to what was restored before', async () => {
    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1]), ask)).toBe(true)
    // Adding a split increased the values used. Row 0 has already been read.
    expect(await fill(run, useOf([0, 2], [1, 1], [3, 2]), ask)).toBe(true)

    expect(mocks.cutDocumentCount).toHaveBeenLastCalledWith(run, [results[1], results[3]])
    expect(ask).toHaveBeenLastCalledWith({ values: 3, documents: 2, access: 'ready' })
    expect(mocks.restoreCutValues).toHaveBeenLastCalledWith(run, [results[1], results[3]])
    expect(chartResultsOf(run)).toEqual([
      restoredOf(results[0]),
      restoredOf(results[1]),
      results[2],
      restoredOf(results[3]),
    ])
    expect(run.results).toBe(results)
  })

  it('does not ask or read again for rows it has read', async () => {
    const { run } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(true)

    const drawn = chartResultsOf(run)

    expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(false)
    expect(await fill(run, useOf([1, 1]), ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(1)
    expect(chartResultsOf(run)).toBe(drawn)
  })

  it('leaves a row the read could not restore cut, and does not try it again', async () => {
    // Documents changed or deleted after the run: only the first result was restored.
    mocks.restoreCutValues.mockImplementation(async (_run, results) => ({
      results: results.map((result, index) => (index === 0 ? restoredOf(result) : result)),
      cutValues: results.length - 1,
      restored: 1,
      reads: results.length,
      failed: false,
      outcome: 'partial',
    }))

    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(true)
    expect(chartResultsOf(run)?.[0]).toEqual(restoredOf(results[0]))
    expect(chartResultsOf(run)?.[1]).toBe(results[1])

    expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(1)
  })

  it('settles the rows when the read restored nothing', async () => {
    // A refused read (permission, active project) is not repeated on every draw.
    mocks.restoreCutValues.mockImplementation(async (_run, results) => ({
      results,
      cutValues: results.length,
      restored: 0,
      reads: 1,
      failed: true,
      outcome: 'failed',
    }))

    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(false)
    expect(chartResultsOf(run)).toBe(results)

    expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(1)
  })

  it('settles the rows when the read throws, and still lets other rows of the run through', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const failure = new Error('boom')

    mocks.restoreCutValues.mockRejectedValueOnce(failure)

    const { run, results } = seed()
    const ask = asker()

    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)
    expect(log).toHaveBeenCalledWith(failure)
    expect(chartResultsOf(run)).toBe(results)

    // That row is done.
    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)

    // It is not locked: other rows of the same run go through.
    expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(true)
    expect(mocks.restoreCutValues).toHaveBeenLastCalledWith(run, [results[1]])
    expect(chartResultsOf(run)).toEqual([results[0], restoredOf(results[1]), results[2], results[3]])
  })
})

describe('fillChartOriginals — one at a time, and it never throws', () => {
  const STAGES = ['the setting read', 'the access check', 'the dialog', 'the document read'] as const

  it.each(STAGES)('a second call while the first waits on %s returns false at once', async (stage) => {
    const gate = Promise.withResolvers<void>()
    const held = async <T>(value: T): Promise<T> => {
      await gate.promise

      return value
    }
    const { run } = seed()
    const ask = asker()

    if (stage === 'the setting read') {
      mocks.readCutValueOptions.mockImplementationOnce(() => held({ originals: 'ask' }))
    } else if (stage === 'the access check') {
      mocks.cutRestoreAccess.mockImplementationOnce(() => held('ready'))
    } else if (stage === 'the dialog') {
      ask.mockImplementationOnce(() => held(ORIGINALS))
    } else {
      mocks.restoreCutValues.mockImplementationOnce((_run, results) => held(restoreAll(results)))
    }

    const first = fill(run, useOf([0, 1]), ask)

    await tick()

    // Whether for the same row or another one, calls made in between do nothing.
    expect(await fill(run, useOf([0, 1]), ask)).toBe(false)
    expect(await fill(run, useOf([1, 1]), ask)).toBe(false)
    expect(mocks.cutDocumentCount).toHaveBeenCalledTimes(1)
    expect(mocks.readCutValueOptions).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls.length).toBeLessThanOrEqual(1)

    gate.resolve()

    expect(await first).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(1)

    // The lock is released at the end, and the next call sees the rows missed in between.
    expect(await fill(run, useOf([0, 1], [1, 1]), ask)).toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('two calls in the same task open one dialog', async () => {
    const { run } = seed()
    const ask = asker()

    expect(await Promise.all([fill(run, useOf([0, 1]), ask), fill(run, useOf([0, 1]), ask)])).toEqual([true, false])
    expect(ask).toHaveBeenCalledTimes(1)
    expect(mocks.restoreCutValues).toHaveBeenCalledTimes(1)
  })

  it('does not hold up another run', async () => {
    const answer = Promise.withResolvers<CutAnswer | null>()
    const waiting = seed().run
    const other = seed().run
    const first = fill(
      waiting,
      useOf([0, 1]),
      vi.fn<AskChartCut>(() => answer.promise),
    )

    await tick()

    expect(await fill(other, useOf([0, 1]), asker())).toBe(true)

    answer.resolve(null)

    expect(await first).toBe(false)
  })

  it.each(STAGES)('resolves false when %s fails', async (stage) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const failure = new Error(stage)
    const { run, results } = seed()
    const ask = asker()

    if (stage === 'the setting read') {
      mocks.readCutValueOptions.mockRejectedValueOnce(failure)
    } else if (stage === 'the access check') {
      mocks.cutRestoreAccess.mockRejectedValueOnce(failure)
    } else if (stage === 'the dialog') {
      ask.mockRejectedValueOnce(failure)
    } else {
      mocks.restoreCutValues.mockRejectedValueOnce(failure)
    }

    await expect(fill(run, useOf([0, 1]), ask)).resolves.toBe(false)
    expect(log).toHaveBeenCalledWith(failure)
    expect(chartResultsOf(run)).toBe(results)

    // It does not stay locked.
    expect(await fill(run, useOf([1, 1]), ask)).toBe(true)
  })
})
