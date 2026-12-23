import {
  DOCUMENT_ID_FIELD,
  MONGO_ID_FIELD,
  aggregateAliases,
  checkStage,
  isFieldNameFor,
  mongoGroupKeys,
} from './editorQuery'
import type {
  BuilderStage,
  CompleteQuery,
  CompleteStage,
  CompleteStageOf,
  EditorDialect,
  StageKind,
  ValueType,
} from './editorQuery'
import type { FieldInfo } from './pipelineFields'

// **The fields each card receives** in the query editor builder (fifth version, 2026-09-26: a stage list).
//
// Up to the fourth version, every field input of the form picked from the fields of the source (collected from the last
// run by pipelineFields.ts). Now that cards follow one another in order, each card receives **the fields the previous
// card outputs**: after a summary there are only the grouping fields and the summary columns (aliases) and no document
// ID, after selecting fields there are only those fields, and after unnesting an array there is also the alias of the
// element. That is worked out here, as pure functions. The form (EditorBuilder) draws the field inputs of each card
// from the input `fieldFlow` gives: a select when the input is known (`known` is present), a text field when it is not
// (the `NameControl` rule of the fourth version, per card). The document ID option appears only in cards with
// `hasDocumentId`.
//
// It is computed from **the cards that become text** (`complete` of `checkStage`). A card that cannot become text is
// left out of the inserted text, so a later card receives what the card before it output. Names of summary columns are
// made with the same `aggregateAliases` as the code that writes the text, and the grouping keys of Mongo with the same
// `mongoGroupKeys`, so that the options of later cards do not drift from the column names in the text.
//
// Measured in the console (2026-09-26, Native `enerprise-mode`): the results **have no document name** when `select`
// does not pick `__name__`, nor after `distinct` and `aggregate`. The results of `unnest` keep the name and the
// original array field. The fields after a Mongo stage were worked out from the rules of MongoDB and confirmed in the
// console on 2026-09-26 (`enter-mongo`, `fx_bson`; see the header comment of editorMongo): after `$group` there are
// only `_id` (the grouping value) and the summary columns, `$project` keeps `_id`, and `$unwind` puts the element in
// place of the array field.
//
// The type of a field is inherited from the input (used only to prefill the type field of a condition row; see the
// header comment of pipelineFields). The columns of Count, Sum and Average are number, those of Min and Max have the
// type of the field. null if unknown.

/**
 * The fields one card receives.
 *
 * - `known`: all the fields it receives. null means **unknown**: the field inputs of that card are text fields. The
 *   document ID (`__name__` in Native, `_id` in Mongo) is not in here (`hasDocumentId`).
 * - `extra`: when `known` is unknown, the fields known to have been added on top of it (the alias and element index of
 *   an Unnest on an unknown source). Always empty when `known` is present (what was added is in `known`).
 * - `hasDocumentId`: whether there is a document ID. The Document ID option (`_id` in Mongo) of conditions and ordering
 *   appears because of this. `_id` after a Mongo summary or distinct is not a document ID but a grouping value, but the
 *   field name is the same, so this is true.
 * - `idIsValue`: that `_id` is a grouping **value** (after a Mongo summary or distinct, and it carries on from there).
 *   Then `_id` is also offered in the options of summaries, Unnest array and pills (`cardFieldsOf` in EditorBuilder):
 *   after a Distinct on one field, `_id` is the only field, and those inputs became selects with nothing to pick
 *   (2026-09-26 review). false if absent.
 */
export type StageInput = {
  known: FieldInfo[] | null
  extra: FieldInfo[]
  hasDocumentId: boolean
  idIsValue?: boolean | undefined
}

/**
 * The cards that change the shape of the result: results that come after them are not the field list of the source
 * (`insertedOutputOf`).
 */
const SHAPE_KINDS = new Set<StageKind>(['select', 'remove', 'summarize', 'distinct', 'unnest'])

/**
 * The request stages of a Native run after which the fields of the result are **exactly the fields of the source**
 * (`isSourceShapedRun`). Only the sources (`collection`, `collection_group`, `database`, `documents`) and filters,
 * ordering, limits and sampling. `select`, `remove_fields`, `aggregate`, `distinct`, `unnest`, `add_fields` and unknown
 * names change the shape. The names are the stage names of request bodies measured on 2026-09-26.
 */
const SOURCE_SHAPED_STAGES = new Set([
  'collection',
  'collection_group',
  'database',
  'documents',
  'where',
  'sort',
  'offset',
  'limit',
  'sample',
])

function idFieldOf(dialect: EditorDialect): string {
  return dialect === 'mongo' ? MONGO_ID_FIELD : DOCUMENT_ID_FIELD
}

/**
 * Makes the input of the first card from the fields of the source (collected from the last run by pipelineFields.ts).
 * It is known if at least one field was seen other than the document ID and the names the dialect cannot use (`$…` in
 * Mongo). This is the rule of the fourth version (Mongo results always carry `_id`; calling it "known" from `_id` alone
 * gave a select with nothing to pick). If unknown, `known` is null. Documents of the source always have an ID.
 */
export function sourceInput(fields: FieldInfo[], dialect: EditorDialect): StageInput {
  const idField = idFieldOf(dialect)
  const named = fields.filter((field) => field.name !== idField)
  const isKnown = named.some((field) => isFieldNameFor(field.name, dialect))

  return { known: isKnown ? named : null, extra: [], hasDocumentId: true }
}

/**
 * The input of each card. The returned list is one longer than the number of cards: `flow[i]` is what `stages[i]`
 * receives, and the last one is the result of the whole query. `start` is the input of the first card (`sourceInput`).
 * A card that cannot become text (`checkStage`) changes nothing, because it is left out of the inserted text.
 *
 * Even if a field picked by a later card disappears because of an earlier card (it was taken out of an earlier Select),
 * nothing is repaired here. The form shows that value as it is (the current value is always drawn as a row). It is not
 * silently changed.
 */
export function fieldFlow(stages: BuilderStage[], dialect: EditorDialect, start: StageInput): StageInput[] {
  const flow = [start]
  let current = start

  for (const stage of stages) {
    const { complete } = checkStage(stage, dialect)

    if (complete !== null) {
      current = applyStage(current, complete, dialect)
    }

    flow.push(current)
  }

  return flow
}

/**
 * Whether **the fields of the source may be learned** from one Native run: yes, if all stages of the request are in
 * `SOURCE_SHAPED_STAGES`. If even one stage changes the shape (only picked fields, summary rows, unnested elements …),
 * the fields of the result are not those of the source, and learning them narrowed the field inputs to those few (third
 * review of the fourth version). A request whose stage names could not be read (`[]`) is learned from, as in the fourth
 * version.
 *
 * Not used for Mongo runs: their request is a single `iql` holding the editor text as is, so the stages are not visible
 * (`insertedOutputOf`).
 */
export function isSourceShapedRun(stages: string[]): boolean {
  return stages.every((stage) => SOURCE_SHAPED_STAGES.has(stage))
}

/**
 * The fields to appear in the results of the inserted query (`insertedOutputOf`).
 *
 * - `names`: all names known to appear in the results (including ancestor paths).
 * - `added`: of those, the names the query added **on top of an unknown source** (the element index field that Unnest
 *   adds in Mongo). If the output ends with the source still unknown (`known` is null), `names` cannot recognize the
 *   results of the inserted query, because the results carry all the fields of the unknown source. A result with one of
 *   these names is from the inserted query (the element index is a field the source does not have; learning it put a
 *   nonexistent field in the options, 2026-09-26 review). Always empty when the output is known (`names` tells
 *   everything apart).
 */
export type InsertedOutput = { names: string[]; added: string[] }

/**
 * If the inserted query (`Insert into editor`) changes the shape of the result, the fields to appear in that result
 * (`InsertedOutput`); otherwise null. For Mongo the shape cannot be told from the request of the run
 * (`isSourceShapedRun`), so it is told by the last inserted text: if all fields of a result (other than `_id`) are
 * within `names`, or at least one of `added` is there, it is taken as the result of the inserted query and not learned
 * from (a generalization of `insertedFields` of the fourth version).
 *
 * The names include ancestor paths (`a` if `a.b` was picked): the Mongo projection `{ "a.b": 1 }` carries the map `a`
 * in the result, and the fields of a result are collected by expanding maps (pipelineFields). The document ID (`_id`)
 * is not included even when it would be there as an ancestor path; the comparing side removes it from the result.
 *
 * If `start` is unknown (the fields of the source are unknown), the unknown part is not in the names. Remove fields on
 * top of an unknown source is an empty list, so any result is learned from (the list is almost complete). An Unnest
 * **without an element index** on top of an unknown source has no name to tell by either, so it is learned from: no
 * nonexistent field appears, and the only effect is that the array field gets the type of the element (the next
 * ordinary run sets the type back to unknown through `mergeFields`).
 */
export function insertedOutputOf(
  query: CompleteQuery,
  dialect: EditorDialect,
  start: StageInput,
): InsertedOutput | null {
  if (!query.stages.some((stage) => SHAPE_KINDS.has(stage.kind))) {
    return null
  }

  let current = start

  for (const stage of query.stages) {
    current = applyStage(current, stage, dialect)
  }

  const idField = idFieldOf(dialect)
  const names = new Set<string>()

  for (const field of [...(current.known ?? []), ...current.extra]) {
    const segments = field.name.split('.')

    for (let length = 1; length <= segments.length; length++) {
      names.add(segments.slice(0, length).join('.'))
    }
  }

  names.delete(idField)

  // If `known` is unknown, `extra` is what was added on top of the unknown source (`StageInput`).
  const added =
    current.known === null ? current.extra.map((field) => field.name).filter((name) => name !== idField) : []

  return { names: [...names], added }
}

/**
 * Whether one Mongo run looks like **the result of the last inserted query**. It does if the inserted query changed the
 * shape (`output` is present; `insertedOutputOf`) and either all fields of the result (`seen` without `_id`) are in
 * `names` or are paths inside them, or at least one name in `added` (or a path inside it) is there. The fields of the
 * source are not learned from such a run. If there is even one field outside the inserted ones and nothing from
 * `added`, it is not the result of the inserted query (it was edited in Code, or another text was run), so it is
 * learned from.
 *
 * If there is no field other than `_id` (empty, or only `_id`), it is true: such a result tells nothing anyway
 * (`sourceInput`).
 */
export function isInsertedOutputRun(seen: FieldInfo[], output: InsertedOutput | null): boolean {
  if (output === null) {
    return false
  }

  const isIn = (name: string, list: string[]) => list.some((item) => name === item || isInside(name, item))

  if (seen.some((field) => isIn(field.name, output.added))) {
    return true
  }

  return seen.every((field) => field.name === MONGO_ID_FIELD || isIn(field.name, output.names))
}

/** The fields after going through one card. Filters, ordering, limits and sampling do not change the shape. */
function applyStage(input: StageInput, stage: CompleteStage, dialect: EditorDialect): StageInput {
  switch (stage.kind) {
    case 'where':
    case 'sort':
    case 'offset':
    case 'limit':
    case 'sample':
      return input
    case 'select':
      return {
        known: pickFields(input, stage.fields, dialect),
        extra: [],
        hasDocumentId: input.hasDocumentId,
        idIsValue: input.idIsValue,
      }
    case 'remove':
      return removeFields(input, stage.fields, dialect)
    case 'summarize':
      return summarizeOutput(input, stage, dialect)
    case 'distinct':
      return distinctOutput(input, stage.fields, dialect)
    case 'unnest':
      return unnestOutput(input, stage, dialect)
  }
}

/** All fields known from the input (`known` and `extra`). */
function poolOf(input: StageInput): FieldInfo[] {
  return [...(input.known ?? []), ...input.extra]
}

function typeIn(pool: FieldInfo[], name: string): ValueType | null {
  return pool.find((field) => field.name === name)?.type ?? null
}

/** Whether `child` is a path inside the map `parent` (`a.b` is inside `a`). */
function isInside(child: string, parent: string): boolean {
  return child.startsWith(`${parent}.`)
}

/**
 * The picked fields: the pills as they are (types from the input), plus the paths inside those fields that the input
 * knows (picking a map brings the whole map). The document ID does not go into `known`: `select` in Native always
 * includes `__name__` (editorNative) and `$project` in Mongo keeps `_id`. Neither creates an ID the input did not have
 * (`hasDocumentId` stays as in the input).
 */
function pickFields(input: StageInput, names: string[], dialect: EditorDialect): FieldInfo[] {
  const idField = idFieldOf(dialect)
  const pool = poolOf(input)
  const picked = new Map<string, ValueType | null>()

  for (const name of names) {
    if (name === idField) {
      continue
    }

    if (!picked.has(name)) {
      picked.set(name, typeIn(pool, name))
    }

    for (const field of pool) {
      if (isInside(field.name, name) && !picked.has(field.name)) {
        picked.set(field.name, field.type)
      }
    }
  }

  return fieldsOf(picked)
}

/**
 * The input without the removed fields and the paths inside them. An unknown input stays unknown. Removing the document
 * ID leaves no ID.
 */
function removeFields(input: StageInput, names: string[], dialect: EditorDialect): StageInput {
  const isRemoved = (field: FieldInfo) => names.some((name) => field.name === name || isInside(field.name, name))
  const hasDocumentId = input.hasDocumentId && !names.includes(idFieldOf(dialect))

  return {
    known: input.known === null ? null : input.known.filter((field) => !isRemoved(field)),
    extra: input.extra.filter((field) => !isRemoved(field)),
    hasDocumentId,
    idIsValue: hasDocumentId ? input.idIsValue : undefined,
  }
}

/**
 * After a summary. Native: the grouping fields (they become fields of the result under the same names: `groups`) and
 * the summary columns, without a document name (measured). Mongo: `_id` (the grouping value; with two or more grouping
 * fields, `_id.<key>` picks inside it) and the summary columns.
 */
function summarizeOutput(input: StageInput, stage: CompleteStageOf<'summarize'>, dialect: EditorDialect): StageInput {
  const pool = poolOf(input)
  const aliases = aggregateAliases(stage.aggregates, dialect === 'mongo' ? [MONGO_ID_FIELD] : stage.groupBy)
  const summaries = stage.aggregates.map(
    (aggregate, index): FieldInfo => ({
      name: aliases[index] ?? aggregate.fn,
      type: aggregate.fn === 'min' || aggregate.fn === 'max' ? typeIn(pool, aggregate.field) : 'number',
    }),
  )

  if (dialect === 'mongo') {
    return {
      known: [...groupPaths(pool, stage.groupBy), ...summaries],
      extra: [],
      hasDocumentId: true,
      idIsValue: true,
    }
  }

  return { known: [...namedFields(pool, stage.groupBy), ...summaries], extra: [], hasDocumentId: false }
}

/**
 * After a distinct. Native: only the picked fields, without a document name (measured). Mongo: only `_id` (`_id.<key>`
 * with two or more fields).
 */
function distinctOutput(input: StageInput, fields: string[], dialect: EditorDialect): StageInput {
  const pool = poolOf(input)

  if (dialect === 'mongo') {
    return { known: groupPaths(pool, fields), extra: [], hasDocumentId: true, idIsValue: true }
  }

  return { known: namedFields(pool, fields), extra: [], hasDocumentId: false }
}

/**
 * After unnesting an array. Native: the alias of the element (type unknown) and the element index (number) are added to
 * the input, and the original array field and the document name stay (measured). Mongo: the element takes the place of
 * the array field (its type is unknown) and the element index is added. A field of the same name is replaced by the new
 * one.
 */
function unnestOutput(input: StageInput, stage: CompleteStageOf<'unnest'>, dialect: EditorDialect): StageInput {
  const added: FieldInfo[] = []

  if (dialect === 'native') {
    added.push({ name: stage.alias, type: null })
  }

  if (stage.indexField !== null) {
    added.push({ name: stage.indexField, type: 'number' })
  }

  const idField = idFieldOf(dialect)
  const next = (list: FieldInfo[]) => {
    const replaced = dialect === 'mongo' ? list.map((field) => retyped(field, stage.field)) : list
    const kept = replaced.filter(
      (field) => !added.some((item) => field.name === item.name || isInside(field.name, item.name)),
    )

    return [...kept, ...added.filter((field) => field.name !== idField)]
  }

  return input.known === null
    ? { known: null, extra: next(input.extra), hasDocumentId: input.hasDocumentId, idIsValue: input.idIsValue }
    : { known: next(input.known), extra: [], hasDocumentId: input.hasDocumentId, idIsValue: input.idIsValue }
}

/** The array field that `$unwind` of Mongo turned into an element has an unknown type. */
function retyped(field: FieldInfo, arrayField: string): FieldInfo {
  return field.name === arrayField ? { name: field.name, type: null } : field
}

/** Turns names into fields (types from the input). The document ID is left out: `known` does not hold the ID. */
function namedFields(pool: FieldInfo[], names: string[]): FieldInfo[] {
  return names.filter((name) => name !== DOCUMENT_ID_FIELD).map((name) => ({ name, type: typeIn(pool, name) }))
}

/**
 * The inside of `_id` of a Mongo `$group`: `_id.<key>` only with two or more grouping fields (the same `mongoGroupKeys`
 * as editorMongo). With one, it is `_id` itself.
 */
function groupPaths(pool: FieldInfo[], fields: string[]): FieldInfo[] {
  if (fields.length < 2) {
    return []
  }

  const keys = mongoGroupKeys(fields)

  return fields.map((field, index) => ({
    name: `${MONGO_ID_FIELD}.${keys[index] ?? field}`,
    type: typeIn(pool, field),
  }))
}

function fieldsOf(types: Map<string, ValueType | null>): FieldInfo[] {
  const fields: FieldInfo[] = []

  for (const [name, type] of types) {
    fields.push({ name, type })
  }

  return fields
}
