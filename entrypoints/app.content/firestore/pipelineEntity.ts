import type { ValueFormats } from '../../../utils/exportOptions'
import { mongoValue } from './mongo'
import type { MongoValueMode } from './mongo'
import type { PipelineResult } from './pipeline'
import { MONGO_ID_COLUMN, documentPathOfKey } from './util'
import { valueObjToValue } from './value'
import type { ValueObj } from './value'

// One editor result → a row of the file (2026-09-24). advanced export uses it, and basic export uses it to count "the
// cells that would have been different with advanced" (advancedDiff).
//
// The columns match the query builder: if the result is a document, `Document ID` comes first (the full path with a
// leading slash, as the console draws it, in the same shape as collection group results), for Mongo it is `_id`, and
// then come the fields. The fields are in name order, as the console table draws them (measured: `f_array … f_ts, v`
// for `fx_types`, `__id, arr, b, bin, …` for Mongo). `createTime` and `updateTime` are not included here: they are not
// in the table, and Mongo results do not have them at all. For advanced files with the document time columns turned on
// (2026-10-10), useApp.tsx adds them with `withDocumentTimes` (`PipelineResult.times`).

export type PipelineEntityOptions = {
  /** Whether the results are from MongoDB-compatible mode. */
  isMongo: boolean
  /**
   * The shape of Mongo values. JSON files use Extended JSON (`ejson`), CSV uses readable values (`plain`). Means
   * nothing for Native.
   */
  mongoMode: MongoValueMode
  /**
   * The value formats to apply to Native values (`appliedValueFormats` in utils/exportOptions.ts). Without them the
   * values are as they were before. Means nothing for Mongo: its file is Extended JSON.
   */
  formats?: ValueFormats
}

export function pipelineEntity(result: PipelineResult, { isMongo, mongoMode, formats }: PipelineEntityOptions) {
  const entity: { [key: string]: unknown } = {}
  const { fields } = result

  if (isMongo) {
    if (Object.hasOwn(fields, '__id__')) {
      entity[MONGO_ID_COLUMN] = convertField(fields.__id__ as ValueObj, isMongo, mongoMode, formats)
    }
  } else if (result.name !== null) {
    const path = documentPathOfKey(result.name)

    if (path !== null) {
      entity['Document ID'] = `/${path}`
    }
  }

  for (const key of Object.keys(fields).sort()) {
    if (isMongo && key === '__id__') {
      continue
    }

    entity[key] = convertField(fields[key] as ValueObj, isMongo, mongoMode, formats)
  }

  return entity
}

/**
 * One cell. If converting it throws (an unknown Value shape), **only that cell** stays in its wire shape and the row is
 * not dropped. Dropping the row would silently put the row count of the file out of step with the number of results the
 * console showed (the Listen cache does drop whole documents, but it can because there is a separate table).
 */
function convertField(
  valueObj: ValueObj,
  isMongo: boolean,
  mongoMode: MongoValueMode,
  formats: ValueFormats | undefined,
): unknown {
  try {
    return isMongo ? mongoValue(valueObj, mongoMode) : valueObjToValue(valueObj, formats)
  } catch (e) {
    console.log(e)
    return valueObj
  }
}

/**
 * The columns of all results: the identifying column (`Document ID` or `_id`) first if there is one, then the union of
 * the field names in name order. The same column order as the console table draws (see the header comment).
 */
export function pipelineColumns(results: PipelineResult[], isMongo: boolean): string[] {
  const fields = new Set<string>()
  let hasIdentity = false

  for (const result of results) {
    if (isMongo ? Object.hasOwn(result.fields, '__id__') : result.name !== null) {
      hasIdentity = true
    }

    for (const key of Object.keys(result.fields)) {
      if (!(isMongo && key === '__id__')) {
        fields.add(key)
      }
    }
  }

  const identity = hasIdentity ? [isMongo ? MONGO_ID_COLUMN : 'Document ID'] : []

  return [...identity, ...[...fields].sort()]
}

/**
 * For CSV: a row in which the columns this result does not have are filled with an empty string. **Used only for CSV.**
 * The column union (csv.ts) takes the column order from the order in which rows insert them, so when the fields differ
 * per result, a column can slip into an odd place depending on the data (measured: `v` of `fx_types` went right after
 * `Document ID`). Rows of the query builder come from a table in which the console drew empty cells, so they always had
 * this shape: in CSV an empty cell and a missing field are the same cell. JSON is not filled, because there "missing"
 * and "empty string" are different values.
 */
export function withAllColumns(entity: { [key: string]: unknown }, columns: string[]): { [key: string]: unknown } {
  const complete: { [key: string]: unknown } = {}

  for (const column of columns) {
    complete[column] = Object.hasOwn(entity, column) ? entity[column] : ''
  }

  return complete
}
