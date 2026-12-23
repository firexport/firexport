import { describe, expect, it } from 'vitest'

import { nativeCode } from '../entrypoints/app.content/firestore/editorNative'
import { completeQuery } from '../entrypoints/app.content/firestore/editorQuery'
import type {
  BuilderStage,
  BuilderStageOf,
  EditorDialect,
  StageKind,
} from '../entrypoints/app.content/firestore/editorQuery'
import type { FieldInfo } from '../entrypoints/app.content/firestore/pipelineFields'
import {
  fieldFlow,
  insertedOutputOf,
  isInsertedOutputRun,
  isSourceShapedRun,
  sourceInput,
} from '../entrypoints/app.content/firestore/pipelineShape'
import type { StageInput } from '../entrypoints/app.content/firestore/pipelineShape'

// **This is a regression test** (2026-09-26, the fifth version of the query editor builder: a stage list). It is not a
// characterization test: pipelineShape.ts (the fields each card receives) is new code and this file is its
// specification. It covers the input of the first card (`sourceInput`: the "known" rule of the fourth version), the
// fields that change with each card (`fieldFlow`), and the runs that may be learned from (`isSourceShapedRun`,
// `insertedOutputOf`).
//
// Basis of the expectations: for Native, what was measured in the console on 2026-09-26. The results have no document
// name when `select` does not pick `__name__`, nor after `distinct` and `aggregate`, and the results of `unnest` keep
// the name and the original array field. For Mongo, the rules of MongoDB (after `$group` there are `_id` and the
// summary columns, `$project` keeps `_id`, `$unwind` puts the element in place of the array field), confirmed in the
// console on 2026-09-26 (`enter-mongo`, `fx_bson`: the results of `$project` are the picked fields and `_id`, the
// results of a `$group` with only groupings are just `_id`, and `$unwind` turns `arr` into the element in place, with
// `includeArrayIndex` adding an element index field).
//
// What this does not prove: whether the form draws its fields from this input (select or text field, the Document ID
// option; that is up to test/editorBuilder.render.test.tsx), and how the result column of a Native grouping or distinct
// comes when its name is a dotted path (`a.b`; not measured, so the pill name is kept as is).

const SOURCE_FIELDS: FieldInfo[] = [
  { name: 'active', type: 'boolean' },
  { name: 'f_map', type: null },
  { name: 'f_map.k', type: 'string' },
  { name: 'price', type: 'number' },
  { name: 'qty', type: 'number' },
  { name: 'tags', type: null },
  { name: 'updated', type: 'timestamp' },
]

const KNOWN: StageInput = { known: SOURCE_FIELDS, extra: [], hasDocumentId: true }
const UNKNOWN: StageInput = { known: null, extra: [], hasDocumentId: true }

let nextId = 0

/**
 * A card without its key. `Omit` is applied to each kind separately (applied directly to the union type, it would keep
 * only the common fields).
 */
type Card = { [K in StageKind]: Omit<BuilderStageOf<K>, 'id'> }[StageKind]

/** One card (with a new key on each call). */
function stage(card: Card): BuilderStage {
  nextId += 1
  return { id: `c${nextId}`, ...card } as BuilderStage
}

const where = (field: string) =>
  stage({ kind: 'where', match: 'all', filters: [{ id: 'f', field, op: 'exists', type: 'string', value: '' }] })
const select = (...fields: string[]) => stage({ kind: 'select', fields })
const remove = (...fields: string[]) => stage({ kind: 'remove', fields })
const distinct = (...fields: string[]) => stage({ kind: 'distinct', fields })
const unnest = (field: string, alias: string, indexField = '') => stage({ kind: 'unnest', field, alias, indexField })
const summarize = (
  aggregates: [fn: 'count' | 'sum' | 'avg' | 'min' | 'max', field: string][],
  groupBy: string[] = [],
) =>
  stage({
    kind: 'summarize',
    aggregates: aggregates.map(([fn, field], index) => ({ id: `a${index}`, fn, field })),
    groupBy,
  })

/** The input at the end, after going through the cards. */
function output(stages: BuilderStage[], dialect: EditorDialect = 'native', start: StageInput = KNOWN): StageInput {
  const flow = fieldFlow(stages, dialect, start)
  const last = flow[flow.length - 1]

  if (last === undefined) {
    throw new Error('empty flow')
  }

  return last
}

const names = (input: StageInput) => ({
  known: input.known?.map((field) => field.name) ?? null,
  extra: input.extra.map((field) => field.name),
  hasDocumentId: input.hasDocumentId,
})

describe('sourceInput: the input of the first card', () => {
  it('known when a field other than the document ID was seen: the ID is not in known but in hasDocumentId', () => {
    expect(sourceInput(SOURCE_FIELDS, 'native')).toEqual(KNOWN)
    expect(
      sourceInput(
        [
          { name: '_id', type: 'object_id' },
          { name: 's', type: 'string' },
        ],
        'mongo',
      ),
    ).toEqual({ known: [{ name: 's', type: 'string' }], extra: [], hasDocumentId: true })
  })

  it('unknown when nothing was seen, or only the ID or `$` names of Mongo (in the fourth version this became a select with just `_id`)', () => {
    expect(sourceInput([], 'native')).toEqual(UNKNOWN)
    expect(sourceInput([{ name: '_id', type: 'object_id' }], 'mongo')).toEqual(UNKNOWN)
    expect(sourceInput([{ name: '$x', type: null }], 'mongo')).toEqual(UNKNOWN)
    expect(sourceInput([{ name: '$x', type: null }], 'native').known).toEqual([{ name: '$x', type: null }])
  })
})

describe('fieldFlow: the fields each card receives', () => {
  it('the list is one longer than the number of cards: flow[i] is the input of the i-th card and the last one is the result of the query', () => {
    const stages = [where('qty'), select('qty'), where('qty')]
    const flow = fieldFlow(stages, 'native', KNOWN)

    expect(flow).toHaveLength(4)
    expect(flow[0]).toBe(KNOWN)
    expect(flow[1]).toBe(KNOWN)
    expect(names(flow[2] as StageInput)).toEqual({ known: ['qty'], extra: [], hasDocumentId: true })
    expect(flow[3]).toBe(flow[2])
  })

  it('filters, ordering, limits and sampling do not change the shape', () => {
    const stages: BuilderStage[] = [
      where('qty'),
      stage({ kind: 'sort', orderings: [{ id: 'o', field: 'qty', direction: 'asc' }] }),
      stage({ kind: 'offset', value: '1' }),
      stage({ kind: 'limit', value: '1' }),
      stage({ kind: 'sample', value: '50', unit: 'percent' }),
    ]

    for (const dialect of ['native', 'mongo'] as const) {
      expect(fieldFlow(stages, dialect, KNOWN).every((input) => input === KNOWN)).toBe(true)
    }
  })

  it('Select fields: the pills as they are (types from the input), plus the paths inside a picked map, and the document ID as in the input', () => {
    expect(output([select('qty', 'f_map', 'nope')])).toEqual({
      known: [
        { name: 'qty', type: 'number' },
        { name: 'f_map', type: null },
        { name: 'f_map.k', type: 'string' },
        { name: 'nope', type: null },
      ],
      extra: [],
      hasDocumentId: true,
    })
    // `__name__` and `_id` among the pills do not go into known.
    expect(names(output([select('__name__', 'qty')]))).toEqual({ known: ['qty'], extra: [], hasDocumentId: true })
    expect(names(output([select('_id', 'qty')], 'mongo'))).toEqual({ known: ['qty'], extra: [], hasDocumentId: true })
    // A select after a summary cannot bring back the document name.
    expect(output([summarize([['count', '']], ['active']), select('active')]).hasDocumentId).toBe(false)
  })

  it('Select fields: known from the pills even on top of an unknown input (types unknown)', () => {
    expect(output([select('a', 'b')], 'native', UNKNOWN)).toEqual({
      known: [
        { name: 'a', type: null },
        { name: 'b', type: null },
      ],
      extra: [],
      hasDocumentId: true,
    })
  })

  it('Remove fields: removes the pills and the paths inside them from the input, an unknown input stays unknown, and removing the ID leaves no ID', () => {
    expect(names(output([remove('f_map', 'qty')]))).toEqual({
      known: ['active', 'price', 'tags', 'updated'],
      extra: [],
      hasDocumentId: true,
    })
    expect(output([remove('qty')], 'native', UNKNOWN)).toEqual(UNKNOWN)
    expect(output([remove('_id')], 'mongo').hasDocumentId).toBe(false)
    expect(output([remove('__name__')], 'native').hasDocumentId).toBe(false)
  })

  it('Summarize (Native): the grouping fields (types from the input) and the summary columns, number for Count, Sum and Average, the type of the field for Min and Max, and no document ID', () => {
    expect(
      output([
        summarize(
          [
            ['count', ''],
            ['sum', 'qty'],
            ['avg', 'price'],
            ['min', 'updated'],
            ['max', 'nope'],
          ],
          ['active'],
        ),
      ]),
    ).toEqual({
      known: [
        { name: 'active', type: 'boolean' },
        { name: 'count', type: 'number' },
        { name: 'sum_qty', type: 'number' },
        { name: 'avg_price', type: 'number' },
        { name: 'min_updated', type: 'timestamp' },
        { name: 'max_nope', type: null },
      ],
      extra: [],
      hasDocumentId: false,
    })
  })

  it('Where after Summarize receives only the groupings and aliases and has no Document ID, and is known even on top of an unknown source', () => {
    const stages = [summarize([['sum', 'qty']], ['active']), where('sum_qty')]

    for (const start of [KNOWN, UNKNOWN]) {
      const flow = fieldFlow(stages, 'native', start)

      expect(names(flow[1] as StageInput)).toEqual({ known: ['active', 'sum_qty'], extra: [], hasDocumentId: false })
    }
  })

  it('the names of the summary columns are the same as in the text: numbered when they collide with a grouping field (aggregateAliases)', () => {
    const stages = [summarize([['count', '']], ['count'])]
    const complete = completeQuery({ source: { kind: 'collection', path: 'fx' }, stages }, 'native')

    expect(names(output(stages)).known).toEqual(['count', 'count_2'])
    expect(complete === null ? null : nativeCode(complete)).toContain('countAll().as("count_2")')
  })

  it('Summarize (Mongo): `_id` (the grouping value: idIsValue) and the summary columns, and with two or more grouping fields `_id.<key>` picks inside it', () => {
    expect(output([summarize([['sum', 'qty']], ['active'])], 'mongo')).toEqual({
      known: [{ name: 'sum_qty', type: 'number' }],
      extra: [],
      hasDocumentId: true,
      idIsValue: true,
    })
    expect(output([summarize([['count', '']], ['active', 'f_map.k', 'f_map_k'])], 'mongo')).toEqual({
      known: [
        { name: '_id.active', type: 'boolean' },
        { name: '_id.f_map_k', type: 'string' },
        { name: '_id.f_map_k_2', type: null },
        { name: 'count', type: 'number' },
      ],
      extra: [],
      hasDocumentId: true,
      idIsValue: true,
    })
  })

  it('Distinct: only the picked fields and no document ID in Native, only `_id` in Mongo (`_id.<key>` with two or more)', () => {
    expect(output([distinct('active', 'qty')])).toEqual({
      known: [
        { name: 'active', type: 'boolean' },
        { name: 'qty', type: 'number' },
      ],
      extra: [],
      hasDocumentId: false,
    })
    // With one field, `_id` is that value and the only field. Because of idIsValue, the summaries, Unnest array and
    // pills of later cards can pick `_id` too.
    expect(output([distinct('active')], 'mongo')).toEqual({
      known: [],
      extra: [],
      hasDocumentId: true,
      idIsValue: true,
    })
    // It carries on through a later Select or Unnest. It is gone when `_id` is removed (Remove fields).
    expect(output([distinct('active'), select('x')], 'mongo').idIsValue).toBe(true)
    expect(output([distinct('active'), unnest('_id', '')], 'mongo').idIsValue).toBe(true)
    expect(output([distinct('active'), remove('_id')], 'mongo')).toMatchObject({ hasDocumentId: false })
    expect(output([distinct('active'), remove('_id')], 'mongo').idIsValue).toBeFalsy()
    // Not for a source, nor after a Native summary or distinct.
    expect(output([where('qty')], 'mongo').idIsValue).toBeFalsy()
    expect(output([distinct('active')]).idIsValue).toBeFalsy()
    expect(names(output([distinct('active', 'qty')], 'mongo'))).toEqual({
      known: ['_id.active', '_id.qty'],
      extra: [],
      hasDocumentId: true,
    })
  })

  it('Unnest (Native): the alias and the element index (number) are added to the input, and the original array field and the document ID stay', () => {
    expect(output([unnest('tags', 'tag', 'i')])).toEqual({
      known: [...SOURCE_FIELDS, { name: 'tag', type: null }, { name: 'i', type: 'number' }],
      extra: [],
      hasDocumentId: true,
    })
    // A field of the same name (and the paths inside it) is replaced by the new one.
    expect(names(output([unnest('tags', 'f_map')])).known).toEqual([
      'active',
      'price',
      'qty',
      'tags',
      'updated',
      'f_map',
    ])
  })

  it('Unnest (Mongo): the element in place of the array field (type unknown), plus the element index, and no alias', () => {
    expect(output([unnest('qty', 'ignored', 'i')], 'mongo')).toEqual({
      known: [
        ...SOURCE_FIELDS.map((field) => (field.name === 'qty' ? { name: 'qty', type: null } : field)),
        { name: 'i', type: 'number' },
      ],
      extra: [],
      hasDocumentId: true,
    })
  })

  it('Unnest on top of an unknown input stays unknown: what it adds is known through extra, and a later Remove takes it out of extra too', () => {
    expect(output([unnest('tags', 'tag', 'i')], 'native', UNKNOWN)).toEqual({
      known: null,
      extra: [
        { name: 'tag', type: null },
        { name: 'i', type: 'number' },
      ],
      hasDocumentId: true,
    })
    expect(names(output([unnest('tags', 'tag', 'i'), remove('i')], 'native', UNKNOWN))).toEqual({
      known: null,
      extra: ['tag'],
      hasDocumentId: true,
    })
    // A later Select inherits the type seen in extra.
    expect(output([unnest('tags', 'tag', 'i'), select('i')], 'native', UNKNOWN).known).toEqual([
      { name: 'i', type: 'number' },
    ])
  })

  it('a card that cannot become text changes nothing, because it is left out of the inserted text (a Select without pills, an Unnest without an alias, a Mongo Select with only `$` pills)', () => {
    expect(output([select()])).toBe(KNOWN)
    expect(output([unnest('tags', '')])).toBe(KNOWN)
    expect(output([select('$x')], 'mongo')).toBe(KNOWN)
    // A half-valid card counts only the pills that become text.
    expect(names(output([select('$x', 'qty')], 'mongo')).known).toEqual(['qty'])
  })

  it('does not repair a field picked by a later card when an earlier card takes it away: the card stays the same and the field is just missing from the input', () => {
    const later = where('price')
    const stages = [select('qty'), later]
    const flow = fieldFlow(stages, 'native', KNOWN)

    expect(names(flow[1] as StageInput).known).toEqual(['qty'])
    expect(later).toMatchObject({ kind: 'where', filters: [{ field: 'price' }] })
  })

  it('a long list narrows step by step through Select → Summarize → Where → Select', () => {
    const flow = fieldFlow(
      [select('qty', 'active'), summarize([['sum', 'qty']], ['active']), where('sum_qty'), select('sum_qty')],
      'native',
      KNOWN,
    )

    expect(flow.map(names)).toEqual([
      names(KNOWN),
      { known: ['qty', 'active'], extra: [], hasDocumentId: true },
      { known: ['active', 'sum_qty'], extra: [], hasDocumentId: false },
      { known: ['active', 'sum_qty'], extra: [], hasDocumentId: false },
      { known: ['sum_qty'], extra: [], hasDocumentId: false },
    ])
  })
})

describe('isSourceShapedRun: whether the fields of the source may be learned from a Native run (allow list)', () => {
  it('learns when there are only a source, filters, ordering, limits and sampling, and also when the stage names of the request could not be read ([])', () => {
    expect(isSourceShapedRun(['collection', 'where', 'sort', 'offset', 'limit', 'sample'])).toBe(true)
    expect(isSourceShapedRun(['collection_group', 'where'])).toBe(true)
    expect(isSourceShapedRun(['database', 'limit'])).toBe(true)
    expect(isSourceShapedRun(['documents'])).toBe(true)
    expect(isSourceShapedRun([])).toBe(true)
  })

  it('does not learn when even one stage changes the shape or has an unknown name', () => {
    for (const shaping of [
      'select',
      'remove_fields',
      'aggregate',
      'distinct',
      'unnest',
      'add_fields',
      'union',
      '',
      'iql',
    ]) {
      expect({ shaping, learn: isSourceShapedRun(['collection', 'where', shaping, 'limit']) }).toEqual({
        shaping,
        learn: false,
      })
    }
  })
})

describe('insertedOutputOf: the fields to appear in the results of the inserted query (Mongo runs not to learn from)', () => {
  const complete = (stages: BuilderStage[], dialect: EditorDialect = 'mongo') => {
    const q = completeQuery({ source: { kind: 'collection', path: 'fx' }, stages }, dialect)

    if (q === null) {
      throw new Error('source')
    }

    return q
  }

  it('null when it does not change the shape: those results have the fields of the source', () => {
    expect(insertedOutputOf(complete([where('qty'), stage({ kind: 'limit', value: '5' })]), 'mongo', KNOWN)).toBeNull()
    expect(insertedOutputOf(complete([]), 'mongo', KNOWN)).toBeNull()
    // A card that cannot become text is not in the inserted text.
    expect(insertedOutputOf(complete([select()]), 'mongo', KNOWN)).toBeNull()
  })

  it('Select fields: the picked fields and their ancestor paths (a Mongo projection carries the map), without `_id`', () => {
    expect(insertedOutputOf(complete([select('f_map.k', 'qty', '_id')]), 'mongo', KNOWN)).toEqual({
      names: ['f_map', 'f_map.k', 'qty'],
      added: [],
    })
  })

  it('Summarize and Distinct: the summary columns and `_id.<key>`', () => {
    expect(insertedOutputOf(complete([summarize([['count', '']], ['a', 'b'])]), 'mongo', UNKNOWN)).toEqual({
      names: ['_id.a', '_id.b', 'count'],
      added: [],
    })
    expect(insertedOutputOf(complete([distinct('a')]), 'mongo', UNKNOWN)).toEqual({ names: [], added: [] })
  })

  it('Remove fields on top of an unknown source is an empty list: learns from any result (the list is almost complete)', () => {
    expect(insertedOutputOf(complete([remove('qty')]), 'mongo', UNKNOWN)).toEqual({ names: [], added: [] })
    expect(insertedOutputOf(complete([remove('qty')]), 'mongo', KNOWN)).toEqual({
      names: ['active', 'f_map', 'f_map.k', 'price', 'tags', 'updated'],
      added: [],
    })
  })

  it('the element index that Unnest adds on top of an unknown source is in added: tells the results of the inserted query even when they carry all fields of the source (2026-09-26 review)', () => {
    expect(insertedOutputOf(complete([unnest('arr', '', 'idx')]), 'mongo', UNKNOWN)).toEqual({
      names: ['idx'],
      added: ['idx'],
    })
    // When the source is known, names tells everything apart, so added is empty.
    expect(insertedOutputOf(complete([unnest('tags', '', 'idx')]), 'mongo', KNOWN)?.added).toEqual([])
    // Without an element index there is no name to tell by, so that run is learned from (no nonexistent field appears).
    expect(insertedOutputOf(complete([unnest('arr', '')]), 'mongo', UNKNOWN)).toEqual({ names: [], added: [] })
  })
})

describe('isInsertedOutputRun: whether a Mongo run is the result of the last inserted query (if so, it is not learned from)', () => {
  const seen = (...names: string[]): FieldInfo[] => names.map((name) => ({ name, type: null }))
  const out = (names: string[], added: string[] = []) => ({ names, added })

  it('always false when the inserted query did not change the shape (null): learns', () => {
    expect(isInsertedOutputRun(seen('_id', 'qty'), null)).toBe(false)
    expect(isInsertedOutputRun(seen(), null)).toBe(false)
  })

  it('true when all fields of the result (other than `_id`) are inserted names or paths inside them, including inside a map that a projection carries', () => {
    const output = out(['f_map', 'f_map.k', 'qty'])

    expect(isInsertedOutputRun(seen('_id', 'qty'), output)).toBe(true)
    expect(isInsertedOutputRun(seen('_id', 'f_map', 'f_map.k', 'f_map.k.deep', 'qty'), output)).toBe(true)
    // A result with only `_id` tells nothing anyway (`sourceInput`).
    expect(isInsertedOutputRun(seen('_id'), output)).toBe(true)
  })

  it('false when even one field is not from the inserted query: it was edited in Code, or another text was run', () => {
    expect(isInsertedOutputRun(seen('_id', 'qty', 'price'), out(['qty']))).toBe(false)
    // A name that merely starts the same is not inside (inside `qty` must start with `qty.`).
    expect(isInsertedOutputRun(seen('qty_2'), out(['qty']))).toBe(false)
    // Remove fields on top of an unknown source (an empty list): learns from any result.
    expect(isInsertedOutputRun(seen('_id', 'a'), out([]))).toBe(false)
  })

  it('true when a name in added is in the result: the result of Unnest on top of an unknown source carries all fields of the source (the element index is not learned)', () => {
    const output = out(['idx'], ['idx'])

    expect(isInsertedOutputRun(seen('_id', 'arr', 'idx', 's'), output)).toBe(true)
    // A result without the element index is not from the inserted query, so it is learned from.
    expect(isInsertedOutputRun(seen('_id', 'arr', 's'), output)).toBe(false)
    expect(isInsertedOutputRun(seen('idx_2', 's'), output)).toBe(false)
  })
})
