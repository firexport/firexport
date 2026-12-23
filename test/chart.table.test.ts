import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  CELL_BOOLEAN,
  CELL_EMPTY,
  CELL_MAP,
  CELL_NUMBER,
  CELL_OTHER,
  CELL_REFERENCE,
  CELL_STRING,
  CELL_TIME,
  CREATE_TIME_COLUMN,
  ID_COLUMN,
  MAX_FIELD_COLUMNS,
  UPDATE_TIME_COLUMN,
  buildChartTable,
  columnOf,
  leafNameOf,
  parseWireTime,
  rowsOfPipelineRun,
  rowsOfQueryRun,
} from '../entrypoints/app.content/firestore/chart/table'
import {
  latestPipelineRun,
  pipelineRunStamp,
  resetPipelineRuns,
  saveFirestorePipelineRun,
  subscribePipelineRuns,
} from '../entrypoints/app.content/firestore/pipeline'
import { noteQueryRun, readLatestQueryRun, resetQueryRun } from '../entrypoints/app.content/firestore/queryRun'
import { at, chartRow, documentRows, ref, wire } from './helpers/chartRows'

// **This is a regression test.** Run record → table model (2026-12-15, firestore/chart/table.ts). What it protects:
//  - Values are read by their Firestore value type: integers and doubles are numbers, timestamps are times, references
//    are document paths, null and missing fields are empty values.
//  - Maps are flattened into subfields (`a.b`, up to `a.b.c`). Arrays, coordinates and bytes are not used.
//  - The original text of integers beyond 2^53 is held separately.
//  - Only `MAX_FIELD_COLUMNS` field columns are kept, by how filled they are. The rest are only counted.
//  - Column order: document ID → fields (the column order of the console table, or by name without it) → creation and
//    update time.
//  - BSON values (maps with a single reserved key) and `__id__` of MongoDB-compatible results.
//
// The fixtures are real captures: `run-query/bigcoll.json` (query builder), `stream-pipeline-rows/*` (query editor,
// values rebuilt from the display cells).

function fixture(path: string): string {
  return readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8')
}

const NATIVE_DB = 'projects/firexport-test/databases/enerprise-mode'
const MONGO_DB = 'projects/firexport-test/databases/enter-mongo'

function pipelineRun(database: string, response: string, request: string) {
  saveFirestorePipelineRun(
    {
      firestorePipelineDatabase: database,
      firestorePipelineStatus: 200,
      firestorePipelineRequest: JSON.parse(fixture(`stream-pipeline-rows/${request}.request.json`)).variables
        .structuredPipeline,
      firestorePipelineText: fixture(`stream-pipeline-rows/${response}.response.json`),
      firestorePipelineRows: true,
    },
    {} as never,
  )

  const run = latestPipelineRun(database)

  if (run === undefined) {
    throw new Error(`no run for ${response}`)
  }

  return run
}

afterEach(() => {
  resetPipelineRuns()
  resetQueryRun()
})

describe('buildChartTable — values', () => {
  it('reads each Firestore value type as it is', () => {
    const table = buildChartTable([
      chartRow({
        int: 3,
        double: 1.5,
        text: 'hello',
        flag: true,
        when: at('2026-12-15T01:02:03.456789Z'),
        user: ref('users/u1'),
        nothing: null,
        list: [1, 2],
        place: wire({ geoPointValue: { latitude: 1, longitude: 2 } }),
        bytes: wire({ bytesValue: 'AQID' }),
      }),
    ])
    const cell = (key: string) => {
      const column = columnOf(table, key)

      return column === null ? null : [column.types[0], column.values[0]]
    }

    expect(cell('int')).toEqual([CELL_NUMBER, 3])
    expect(cell('double')).toEqual([CELL_NUMBER, 1.5])
    expect(cell('text')).toEqual([CELL_STRING, 'hello'])
    expect(cell('flag')).toEqual([CELL_BOOLEAN, true])
    expect(cell('when')).toEqual([CELL_TIME, Date.UTC(2026, 11, 15, 1, 2, 3, 456)])
    expect(cell('user')).toEqual([CELL_REFERENCE, 'users/u1'])
    expect(cell('list')).toEqual([CELL_OTHER, null])
    expect(cell('place')).toEqual([CELL_OTHER, null])
    expect(cell('bytes')).toEqual([CELL_OTHER, null])
    // A field that is only ever null was never filled, so it does not become a column.
    expect(cell('nothing')).toBeNull()
  })

  it('treats null and a missing field as the same empty value', () => {
    const table = buildChartTable([chartRow({ n: 1 }), chartRow({ n: null }), chartRow({})])
    const column = columnOf(table, 'n')

    expect([...(column?.types ?? [])]).toEqual([CELL_NUMBER, CELL_EMPTY, CELL_EMPTY])
    expect(column?.values).toEqual([1, null, null])
  })

  it('keeps the original text of an integer beyond 2^53', () => {
    const table = buildChartTable([
      chartRow({ big: wire({ integerValue: '9007199254740993' }) }),
      chartRow({ big: wire({ integerValue: '7' }) }),
    ])
    const column = columnOf(table, 'big')

    expect(column?.values[0]).toBe(9007199254740992)
    expect(column?.exact).toEqual(new Map([[0, '9007199254740993']]))
  })

  it('does not draw NaN, Infinity or a malformed number', () => {
    const table = buildChartTable([
      chartRow({ n: wire({ doubleValue: 'NaN' as unknown as number }) }),
      chartRow({ n: wire({ doubleValue: 'Infinity' as unknown as number }) }),
      chartRow({ n: wire({ integerValue: '1e3' }) }),
      chartRow({ n: 2 }),
    ])

    expect([...(columnOf(table, 'n')?.types ?? [])]).toEqual([CELL_OTHER, CELL_OTHER, CELL_OTHER, CELL_NUMBER])
  })

  it('never throws on a malformed row', () => {
    const rows = [
      { name: null, fields: null, createTime: 'nope', updateTime: null, cut: 0 },
      { name: null, fields: { a: null, b: 3, c: { stringValue: 4 } }, createTime: null, updateTime: null, cut: 0 },
    ] as never

    expect(() => buildChartTable(rows)).not.toThrow()

    const table = buildChartTable(rows)

    expect(columnOf(table, CREATE_TIME_COLUMN)?.types[0]).toBe(CELL_OTHER)
    expect(columnOf(table, 'c')?.types[1]).toBe(CELL_OTHER)
  })
})

describe('buildChartTable — maps', () => {
  it('expands maps into sub-field columns, three segments deep', () => {
    const table = buildChartTable([chartRow({ a: { b: { c: 1, d: { e: 2 } }, n: 5 } })])

    expect(table.columns.map((column) => column.key)).toEqual(['a.b.c', 'a.b.d', 'a.n'])
    expect(columnOf(table, 'a.b.c')?.values[0]).toBe(1)
    // A map beyond the depth limit is not flattened. That cell is an unused value.
    expect(columnOf(table, 'a.b.d')?.types[0]).toBe(CELL_OTHER)
  })

  it('counts a map cell as another type when the same field is a value elsewhere', () => {
    const table = buildChartTable([chartRow({ v: 1 }), chartRow({ v: { x: 2 } })])

    expect([...(columnOf(table, 'v')?.types ?? [])]).toEqual([CELL_NUMBER, CELL_MAP])
    expect(columnOf(table, 'v.x')?.values).toEqual([null, 2])
  })

  it('skips keys with a dot and empty keys', () => {
    const table = buildChartTable([chartRow({ 'a.b': 1, '': 2, ok: 3 })])

    expect(table.columns.map((column) => column.key)).toEqual(['ok'])
  })
})

describe('buildChartTable — columns', () => {
  it('orders the columns: document ID, fields, create time, update time', () => {
    const table = buildChartTable([
      chartRow(
        { zeta: 1, alpha: 2 },
        {
          name: 'projects/p/databases/(default)/documents/orders/o1',
          createTime: '2026-12-01T00:00:00Z',
          updateTime: '2026-12-02T00:00:00.5Z',
        },
      ),
    ])

    expect(table.columns.map((column) => [column.key, column.role])).toEqual([
      [ID_COLUMN, 'id'],
      ['alpha', 'field'],
      ['zeta', 'field'],
      [CREATE_TIME_COLUMN, 'createTime'],
      [UPDATE_TIME_COLUMN, 'updateTime'],
    ])
    expect(columnOf(table, ID_COLUMN)?.values[0]).toBe('o1')
    expect(columnOf(table, UPDATE_TIME_COLUMN)?.values[0]).toBe(Date.UTC(2026, 11, 2, 0, 0, 0, 500))
  })

  it("follows the console table's column order — sub-fields sit at their top field", () => {
    const table = buildChartTable([chartRow({ a: 1, b: { y: 1, x: 2 }, c: 3, extra: 4 })], {
      columnOrder: ['c', 'b', 'a'],
    })

    expect(table.columns.map((column) => column.key)).toEqual(['c', 'b.x', 'b.y', 'a', 'extra'])
  })

  it('has no ID or time columns when the rows are not documents', () => {
    const table = buildChartTable([chartRow({ total: 9 })])

    expect(table.columns.map((column) => column.key)).toEqual(['total'])
  })

  it('keeps the most filled fields and counts the rest', () => {
    const rows = Array.from({ length: 3 }, (_, row) => {
      const fields: { [key: string]: unknown } = { always: row }

      for (let index = 0; index < MAX_FIELD_COLUMNS + 9; index += 1) {
        // A rare field: only in the first row.
        if (row === 0) {
          fields[`rare${String(index).padStart(3, '0')}`] = index
        }
      }

      return chartRow(fields)
    })
    const table = buildChartTable(rows)
    const keys = table.columns.map((column) => column.key)

    expect(keys).toHaveLength(MAX_FIELD_COLUMNS)
    expect(keys).toContain('always')
    expect(table.droppedColumns).toBe(10)
    // With the same ratio, fields are kept in name order, so every run has the same columns.
    expect(keys).toContain('rare000')
    expect(keys).not.toContain(`rare${MAX_FIELD_COLUMNS + 8}`.padStart(3, '0'))
  })

  it('marks the rows whose string the console cut', () => {
    const cut = `${'x'.repeat(500)}...`
    const table = buildChartTable([
      chartRow({ text: cut }, { cut: 1 }),
      chartRow({ text: 'short' }, { cut: 1 }),
      // In a result without cut values, text of the same shape is just text.
      chartRow({ text: cut }),
    ])

    expect(columnOf(table, 'text')?.cutRows).toEqual([0])
  })
})

describe('buildChartTable — MongoDB compatibility', () => {
  it('reads the BSON values and uses __id__ as the document ID', () => {
    const bson = (key: string, inner: unknown) => wire({ mapValue: { fields: { [key]: inner as never } } })
    const table = buildChartTable(
      [
        chartRow(
          {
            __id__: bson('__oid__', { stringValue: '65f0aa' }),
            i32: bson('__int__', { integerValue: '7' }),
            dec: bson('__decimal128__', { stringValue: '12.3450' }),
            bin: bson('__binary__', { stringValue: 'AQID' }),
            doc: { inner: 1 },
          },
          { name: 'projects/p/databases/m/documents/c/wrapped' },
        ),
      ],
      { isMongo: true },
    )

    expect(table.columns.map((column) => [column.key, column.role])).toEqual([
      ['__id__', 'id'],
      ['bin', 'field'],
      ['dec', 'field'],
      ['doc.inner', 'field'],
      ['i32', 'field'],
    ])
    expect(columnOf(table, '__id__')?.values[0]).toBe('65f0aa')
    expect(columnOf(table, 'i32')?.values[0]).toBe(7)
    expect(columnOf(table, 'dec')?.values[0]).toBe(12.345)
    expect(columnOf(table, 'dec')?.exact).toEqual(new Map([[0, '12.3450']]))
    expect(columnOf(table, 'bin')?.types[0]).toBe(CELL_OTHER)
  })

  it('reads the real response', () => {
    const run = pipelineRun(MONGO_DB, 'mongo-fx-bson', 'mongo-fx-bson')
    const table = buildChartTable(rowsOfPipelineRun(run) ?? [], { isMongo: run.isMongo })

    expect(table.rowCount).toBe(1)
    expect(columnOf(table, '__id__')?.role).toBe('id')
    expect(columnOf(table, ID_COLUMN)).toBeNull()
    expect(columnOf(table, 'i32')?.values[0]).toBe(7)
    expect(columnOf(table, 'dec')?.values[0]).toBe(12.345)
    expect(columnOf(table, 'm.x.y')?.values[0]).toBe(1)
  })
})

describe('rows of the two run records', () => {
  it('reads every document of a query builder run', () => {
    const elements = JSON.parse(
      (JSON.parse(fixture('run-query/bigcoll.json')) as { runQuery: { text: string }[] }).runQuery[0]?.text ?? '[]',
    )

    noteQueryRun(
      elements,
      new URL(
        'https://console.firebase.google.com/project/p/firestore/databases/-default-/data?query=1%7CLIM%7C3%2F100',
      ),
    )

    const run = readLatestQueryRun()
    const table = buildChartTable(run === null ? [] : rowsOfQueryRun(run))

    expect(table.rowCount).toBe(run?.documents.length)
    expect(table.rowCount).toBeGreaterThan(50)
    expect(table.columns.map((column) => column.key)).toEqual([
      ID_COLUMN,
      'abc',
      'label',
      'n',
      CREATE_TIME_COLUMN,
      UPDATE_TIME_COLUMN,
    ])
    // One document has no `n`. Only that cell is an empty value.
    expect([...(columnOf(table, 'n')?.types ?? [])].filter((type) => type === CELL_NUMBER)).toHaveLength(
      table.rowCount - 1,
    )
  })

  it('reads the results of an editor run, and nothing from a failed one', () => {
    const run = pipelineRun(NATIVE_DB, 'native-aggregate', 'native-aggregate')
    const rows = rowsOfPipelineRun(run)

    expect(rows).toHaveLength(1)
    expect(rows?.[0]?.name).toBeNull()

    const table = buildChartTable(rows ?? [])

    expect(table.columns.map((column) => column.key)).toEqual(['n'])
    expect(columnOf(table, 'n')?.values[0]).toBe(6)

    expect(rowsOfPipelineRun({ ...run, ok: false })).toBeNull()
    expect(rowsOfPipelineRun({ ...run, results: null })).toBeNull()
  })

  it('does not expand the marker of a value the console did not send', () => {
    const run = pipelineRun(NATIVE_DB, 'native-cut-more', 'native-cut-more')
    const table = buildChartTable(rowsOfPipelineRun(run) ?? [])

    expect(table.columns.some((column) => column.key.includes('__unknown__'))).toBe(false)
  })
})

describe('editor run stamps', () => {
  it('stamps each run with its turn and arrival time, and tells listeners', () => {
    const listener = vi.fn()
    const stop = subscribePipelineRuns(listener)

    expect(pipelineRunStamp(NATIVE_DB)).toBeUndefined()

    vi.spyOn(Date, 'now').mockReturnValue(5000)
    pipelineRun(NATIVE_DB, 'native-aggregate', 'native-aggregate')

    expect(pipelineRunStamp(NATIVE_DB)).toEqual({ id: 1, arrivedAt: 5000 })
    expect(listener).toHaveBeenCalledTimes(1)

    // Running the same query again increases the order number. A run of another database changes only its own.
    pipelineRun(NATIVE_DB, 'native-aggregate', 'native-aggregate')
    pipelineRun(MONGO_DB, 'mongo-aggregate', 'mongo-fx-bson')

    expect(pipelineRunStamp(NATIVE_DB)?.id).toBe(2)
    expect(pipelineRunStamp(MONGO_DB)?.id).toBe(3)
    expect(listener).toHaveBeenCalledTimes(3)

    stop()
    pipelineRun(NATIVE_DB, 'native-aggregate', 'native-aggregate')

    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('keeps receiving runs when a listener throws', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    subscribePipelineRuns(() => {
      throw new Error('boom')
    })

    expect(() => pipelineRun(NATIVE_DB, 'native-aggregate', 'native-aggregate')).not.toThrow()
    expect(latestPipelineRun(NATIVE_DB)?.ok).toBe(true)
    expect(log).toHaveBeenCalled()
  })
})

describe('small readers', () => {
  it('reads wire times, including the first century', () => {
    expect(parseWireTime('2026-12-15T00:00:00Z')).toBe(Date.UTC(2026, 11, 15))
    expect(parseWireTime('2026-12-15T00:00:00.123456789Z')).toBe(Date.UTC(2026, 11, 15, 0, 0, 0, 123))
    expect(new Date(parseWireTime('0050-01-01T00:00:00Z') ?? 0).getUTCFullYear()).toBe(50)
    expect(parseWireTime('2026-12-15')).toBeNull()
    expect(parseWireTime('2026-12-15T00:00:00+09:00')).toBeNull()
  })

  it('names a column by the last segment of its path', () => {
    expect(leafNameOf('a.b.userId')).toBe('userId')
    expect(leafNameOf('amount')).toBe('amount')
  })

  it('makes document rows with names', () => {
    const table = buildChartTable(documentRows([{ n: 1 }, { n: 2 }]))

    expect(columnOf(table, ID_COLUMN)?.values).toEqual(['d0', 'd1'])
  })
})
