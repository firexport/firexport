// The **MongoDB-compatible mode** text of the query editor builder (2026-09-25): `find` or `aggregate([…])`.
//
// `mongoCode` turns the form's query into editor text. It uses the same query shape as Native (editorNative.ts); only
// the text differs. The builder only generates text and never reads it (see the header comment of editorQuery.ts).
//
// In this mode the text is read not by the browser but **by the server**: the editor sends the text as is and a parser
// on the server side (the `iql` stage) interprets it (measured 2026-09-25, Chrome 153, Korean console, the Mongo
// database `enter-mongo` of `firexport-test`). So something that works in JavaScript may not work here, and the
// generated text is built from **fragments that were actually run**: `db.fx_bson.find({…}, {"s": 1})`, followed by
// `.sort({"s": 1, "_id": -1})`, `.skip(n)`, `.limit(n)` (splitting over lines is fine), `db["fx_bson"]`,
// `{ "s": { "$regex": "^st" } }`, `$or`·`$and`·`$in`·`$nin`·`$ne`·`$gt/$gte/$lt/$lte`·`$all`·`$exists: true|false`,
// `null`, `ISODate("…Z")`, `ObjectId("24hex")`, and
// `db.x.aggregate([{ "$match": … }, { "$group": { "_id": null | "$f" | {…}, "count": { "$sum": 1 }, "sum_x": { "$sum": "$x" }, "avg_x": { "$avg": "$x" }, … } }])`.
// **What it did not accept**: `new Date(…)` (400 "Argument at index 0 to find() is not a valid document"), which is why
// times are always `ISODate`, and `db.getCollection("x")` (400 "Command unsupported").
//
// **`find` or `aggregate`** (fifth version, 2026-09-26: the stage list). `find` runs filter → sort → skip → limit →
// projection in this order **regardless of the order they are chained in** (a MongoDB rule). So it is written as `find`
// (the same text as the fourth version) only when the cards are a subsequence of this order (`FIND_ORDER`: at most one
// of each kind, projection last). Otherwise each card is one element of `aggregate([…])`: writing a different order as
// `find` would change the meaning (a `skip` after a `limit` skips after the cut). The aggregate stages are the ones
// that Firestore's Mongo compatibility table (firebase.google.com/docs/firestore/enterprise/supported-features-80)
// lists as 'supported', written in the shape of the MongoDB docs, and **all of them were run in the console on
// 2026-09-26** (`enter-mongo`, collection `fx_bson`; the request is a single `iql` holding the text as is, all 200):
// `$match` → `$sort` → `$skip` → `$limit`, `$match` after `$limit`, `$match` and `$sort` on the aliases after `$group`,
// `$project` (`_id` stays in the result), `$unset` in array form and in string form, `$sample` with `{ "size": n }`,
// `$unwind` as `"$arr"` (the element replaces the array field) and in the options form with `includeArrayIndex` (adds
// the element index field; the options form is used only when the element index field is filled in), and a `$group`
// with only the group-by (Distinct: both a single field and an `_id` object; the result is `_id` only). Each stage has
// its own function, so if the console ever rejects one, only that function needs fixing.
//
// Mongo has no dedicated string operators (starts with, ends with, contains), so they are written as `$regex`: the
// value is escaped as regular expression text and `^` or `$` is added (`escapeRegex`).
//
// Conditions are merged into one object, one entry per field (`{ "qty": { "$gt": 1, "$lt": 5 } }`). When a field has
// both `==` and another condition, or the same operator twice, one object cannot hold them (the keys collide), so the
// whole is written as `{ "$and": [ … ] }`.

import { MONGO_ID_FIELD, aggregateAliases, jsString, mongoGroupKeys } from './editorQuery'
import type { CompleteFilter, CompleteQuery, CompleteStage, CompleteStageOf, Scalar, StageKind } from './editorQuery'

/**
 * Names that, written as `db.<name>`, would be read as a shell method instead of a collection. These are written as
 * `db["name"]`.
 */
const SHELL_METHOD_NAMES = [
  'find',
  'aggregate',
  'getCollection',
  'getName',
  'getSiblingDB',
  'runCommand',
  'stats',
  'version',
  'createCollection',
  'dropDatabase',
]

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/

/**
 * Characters that are not literal in a regular expression. A backslash in front makes them literal (PCRE always reads
 * an escaped non-alphanumeric character as that character). `/` is not a metacharacter, but it is escaped too so that
 * pasting the pattern into a shell `/…/` literal does not break it.
 */
const REGEX_SPECIALS = '\\^$.|?*+()[]{}/'

/**
 * The order in which `find` runs (see the header comment). When the cards are a subsequence of this order, it is
 * written as `find`.
 */
const FIND_ORDER: StageKind[] = ['where', 'sort', 'offset', 'limit', 'select']

const quote = jsString

/** A pattern that matches `text` literally in a regular expression. @internal Exported for tests only. */
export function escapeRegex(text: string): string {
  let escaped = ''

  for (const ch of text) {
    escaped += REGEX_SPECIALS.includes(ch) ? `\\${ch}` : ch
  }

  return escaped
}

/**
 * Whether the card list can be written as `find`: yes if it has at most one each of Where, Sort, Offset, Limit and
 * Select fields, in this order (any of them may be missing; see the header comment). Also yes with no cards
 * (`find({})`).
 *
 * @internal Exported for tests only (at run time `mongoCode` is the way in).
 */
export function isFindShape(stages: CompleteStage[]): boolean {
  let last = -1

  for (const stage of stages) {
    const at = FIND_ORDER.indexOf(stage.kind)

    if (at <= last) {
      return false
    }

    last = at
  }

  return true
}

/**
 * The form's query → editor text. When it can be written as `find`: `find(…)` followed by `.sort`, `.skip` and `.limit`
 * lines; otherwise `aggregate([…])`.
 */
export function mongoCode(query: CompleteQuery): string {
  const collection = collectionCode(query.source.path)

  return isFindShape(query.stages) ? findCode(collection, query.stages) : aggregateCode(collection, query.stages)
}

/**
 * The same text as the fourth version: `find(filter[, projection])`, then sort, skip and limit on one line each,
 * indented by two.
 */
function findCode(collection: string, stages: CompleteStage[]): string {
  const findArgs = ['{}']
  const lines: string[] = []

  for (const stage of stages) {
    switch (stage.kind) {
      case 'where':
        findArgs[0] = filterCode(stage)
        break
      case 'select':
        findArgs.push(projectionCode(stage))
        break
      case 'sort':
        lines.push(`  .sort(${sortObjectCode(stage)})`)
        break
      case 'offset':
        lines.push(`  .skip(${stage.count})`)
        break
      case 'limit':
        lines.push(`  .limit(${stage.count})`)
        break
    }
  }

  return [`${collection}.find(${findArgs.join(', ')})`, ...lines].join('\n')
}

/** One card is one element: one line per element, indented by two (the shape of the `$match`+`$group` that was run). */
function aggregateCode(collection: string, stages: CompleteStage[]): string {
  return `${collection}.aggregate([\n${stages.map((stage) => `  ${pipelineStageCode(stage)}`).join(',\n')}\n])`
}

function pipelineStageCode(stage: CompleteStage): string {
  switch (stage.kind) {
    case 'where':
      return objectCode([['$match', filterCode(stage)]])
    case 'sort':
      return objectCode([['$sort', sortObjectCode(stage)]])
    case 'offset':
      return objectCode([['$skip', String(stage.count)]])
    case 'limit':
      return objectCode([['$limit', String(stage.count)]])
    case 'select':
      return objectCode([['$project', projectionCode(stage)]])
    case 'remove':
      return unsetCode(stage)
    case 'summarize':
      return objectCode([['$group', groupCode(stage)]])
    case 'distinct':
      return distinctCode(stage)
    case 'sample':
      return sampleCode(stage)
    case 'unnest':
      return unwindCode(stage)
  }
}

/**
 * `db.<name>` or `db["name"]`. A name containing `/` (Mongo has no subcollections) is still written as is, `db["a/b"]`;
 * rejecting it is up to the server.
 */
function collectionCode(name: string): string {
  return IDENTIFIER.test(name) && !SHELL_METHOD_NAMES.includes(name) ? `db.${name}` : `db[${quote(name)}]`
}

/** `{ "a": 1, "b": 2 }`. The values are already text. `{}` when empty. */
function objectCode(entries: [key: string, value: string][]): string {
  return entries.length === 0 ? '{}' : `{ ${entries.map(([key, value]) => `${quote(key)}: ${value}`).join(', ')} }`
}

/**
 * The text of a field reference (`"$a.b"`). The name never starts with `$`, because `checkStage` drops such names
 * (`"$$x"` is a variable).
 */
function fieldPath(field: string): string {
  return quote(`$${field}`)
}

/**
 * `{ "a": 1, "b": 1 }`: the second argument of `find` and the value of `$project`. It is an inclusion projection, so
 * `_id` stays unless it is excluded explicitly.
 *
 * INFO: A projection and a sort are objects, so the same field twice means colliding keys. `checkStage` keeps the pills
 * free of duplicates, but sort rows can repeat, so only the first is used: when sorting twice by the same field, the
 * second has no meaning.
 */
function projectionCode(stage: CompleteStageOf<'select'>): string {
  return objectCode(stage.fields.map((field) => [field, '1']))
}

function sortObjectCode(stage: CompleteStageOf<'sort'>): string {
  const seen = new Set<string>()
  const entries: [string, string][] = []

  for (const item of stage.orderings) {
    if (!seen.has(item.field)) {
      seen.add(item.field)
      entries.push([item.field, item.direction === 'asc' ? '1' : '-1'])
    }
  }

  return objectCode(entries)
}

/**
 * `{ "$unset": ["a", "b"] }`: the array form even for a single field (the docs say a lone `"a"` is accepted too; we
 * keep a single shape).
 */
function unsetCode(stage: CompleteStageOf<'remove'>): string {
  return objectCode([['$unset', `[${stage.fields.map(quote).join(', ')}]`]])
}

/**
 * Distinct values: a `$group` with only the group-by and no summary. `{ "_id": "$a" }` for one field,
 * `{ "_id": { "a": "$a", "b": "$b" } }` for several (keys from `mongoGroupKeys`). The result is a single `_id`
 * (pipelineShape gives the following cards `_id` or `_id.a`).
 */
function distinctCode(stage: CompleteStageOf<'distinct'>): string {
  return objectCode([['$group', objectCode([['_id', groupIdCode(stage.fields)]])]])
}

/**
 * `{ "$sample": { "size": n } }`. Mongo has no sampling by ratio.
 *
 * INFO: A percent card never gets here, because Mongo's `checkStage` drops it. If one did, we would not silently turn
 * it into a count but write text the server rejects (a visible error is better than 50% becoming 50 documents; the same
 * reason as ObjectId in editorNative).
 */
function sampleCode(stage: CompleteStageOf<'sample'>): string {
  const option: [string, string] =
    stage.unit === 'percent' ? ['percentage', stage.fraction] : ['size', String(stage.count)]

  return objectCode([['$sample', objectCode([option])]])
}

/**
 * `{ "$unwind": "$arr" }`: the element replaces the array field (there is no alias). When the element index field is
 * filled in, `{ "$unwind": { "path": "$arr", "includeArrayIndex": "idx" } }` (measured 2026-09-26: `idx` is added).
 */
function unwindCode(stage: CompleteStageOf<'unnest'>): string {
  const value =
    stage.indexField === null
      ? fieldPath(stage.field)
      : objectCode([
          ['path', fieldPath(stage.field)],
          ['includeArrayIndex', quote(stage.indexField)],
        ])

  return objectCode([['$unwind', value]])
}

type Clause = { field: string; operator: string | null; value: string }

/**
 * One condition → a clause for one field. When `operator` is null it is `"f": v` (equals). The Mongo form has no
 * `array_contains` or `array_contains_any` (`opsFor`), but if they come they are written as text with the same meaning:
 * `{f: v}` on an array field means 'one of the elements is v', and so does `$in`.
 */
function clauseOf(filter: CompleteFilter): Clause {
  const [first] = filter.values
  const single = first === undefined ? 'null' : scalarCode(first)
  const list = `[${filter.values.map(scalarCode).join(', ')}]`
  const pattern = first !== undefined && first.type === 'string' ? first.value : ''

  switch (filter.op) {
    case 'eq':
    case 'array_contains':
      return { field: filter.field, operator: null, value: single }
    case 'ne':
      return { field: filter.field, operator: '$ne', value: single }
    case 'lt':
      return { field: filter.field, operator: '$lt', value: single }
    case 'lte':
      return { field: filter.field, operator: '$lte', value: single }
    case 'gt':
      return { field: filter.field, operator: '$gt', value: single }
    case 'gte':
      return { field: filter.field, operator: '$gte', value: single }
    case 'in':
    case 'array_contains_any':
      return { field: filter.field, operator: '$in', value: list }
    case 'not_in':
      return { field: filter.field, operator: '$nin', value: list }
    case 'array_contains_all':
      return { field: filter.field, operator: '$all', value: list }
    case 'exists':
      return { field: filter.field, operator: '$exists', value: 'true' }
    case 'not_exists':
      return { field: filter.field, operator: '$exists', value: 'false' }
    case 'starts_with':
      return { field: filter.field, operator: '$regex', value: quote(`^${escapeRegex(pattern)}`) }
    case 'ends_with':
      return { field: filter.field, operator: '$regex', value: quote(`${escapeRegex(pattern)}$`) }
    case 'contains':
      return { field: filter.field, operator: '$regex', value: quote(escapeRegex(pattern)) }
    case 'regex':
      return { field: filter.field, operator: '$regex', value: quote(pattern) }
  }
}

function clauseCode(clause: Clause): string {
  return objectCode([
    [clause.field, clause.operator === null ? clause.value : objectCode([[clause.operator, clause.value]])],
  ])
}

/** The condition object of a Where card: the first argument of `find` and the value of `$match`. */
function filterCode(stage: CompleteStageOf<'where'>): string {
  const clauses = stage.filters.map(clauseOf)

  if (clauses.length === 0) {
    return '{}'
  }

  if (stage.match === 'any' && clauses.length >= 2) {
    return objectCode([['$or', `[${clauses.map(clauseCode).join(', ')}]`]])
  }

  // Merge into one entry per field, in order of first appearance. On a collision (see the header comment), use `$and`.
  const byField = new Map<string, Clause[]>()

  for (const clause of clauses) {
    const group = byField.get(clause.field)

    if (group === undefined) {
      byField.set(clause.field, [clause])
    } else {
      group.push(clause)
    }
  }

  const entries: [string, string][] = []

  for (const [field, group] of byField) {
    const [only] = group
    const operators = group.map((clause) => clause.operator)
    const clash = (group.length > 1 && operators.includes(null)) || new Set(operators).size !== operators.length

    if (clash) {
      return objectCode([['$and', `[${clauses.map(clauseCode).join(', ')}]`]])
    }

    entries.push([
      field,
      group.length === 1 && only !== undefined && only.operator === null
        ? only.value
        : objectCode(group.map((clause) => [clause.operator ?? '$eq', clause.value])),
    ])
  }

  return objectCode(entries)
}

function scalarCode(scalar: Scalar): string {
  switch (scalar.type) {
    case 'string':
      return quote(scalar.value)
    case 'number':
      return scalar.raw
    case 'boolean':
      return scalar.value ? 'true' : 'false'
    case 'null':
      return 'null'
    case 'timestamp':
      return `ISODate(${quote(isoText(scalar.iso))})`
    case 'object_id':
      return `ObjectId(${quote(scalar.hex)})`
  }
}

/** `2026-08-25T00:00:00.000Z` → `2026-08-25T00:00:00Z` (the shape that was run). */
function isoText(iso: string): string {
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso
}

/**
 * The `_id` of `$group`: `null` with no fields, `"$f"` for one, `{ "a": "$a", … }` for two or more (`mongoGroupKeys`).
 */
function groupIdCode(fields: string[]): string {
  const [only] = fields

  if (fields.length === 0 || only === undefined) {
    return 'null'
  }

  if (fields.length === 1) {
    return fieldPath(only)
  }

  const keys = mongoGroupKeys(fields)

  return objectCode(fields.map((field, index) => [keys[index] ?? field, fieldPath(field)]))
}

/**
 * The `$group` value of a summary card: `_id` (`groupIdCode`) and one entry per summary (`$sum: 1`, `$sum`, `$avg`,
 * `$min` and `$max`, all of which were run).
 */
function groupCode(stage: CompleteStageOf<'summarize'>): string {
  const aliases = aggregateAliases(stage.aggregates, [MONGO_ID_FIELD])
  const accumulators = stage.aggregates.map((aggregate, index): [string, string] => {
    const alias = aliases[index] ?? aggregate.fn
    const value = aggregate.fn === 'count' ? '1' : fieldPath(aggregate.field)
    const operator = aggregate.fn === 'count' || aggregate.fn === 'sum' ? '$sum' : `$${aggregate.fn}`

    return [alias, objectCode([[operator, value]])]
  })

  return objectCode([['_id', groupIdCode(stage.groupBy)], ...accumulators])
}
