import type { ValueFormats } from '../../../../utils/exportOptions'
import type { JsQueryChartTable } from '../chart/source'
import { compareCodeUnits } from '../listFields/format'
import type { PipelineResult } from '../pipeline'
import { documentPathOfKey } from '../util'
import { valueObjToValue } from '../value'
import type { ValueObj } from '../value'
import {
  documentColumns,
  documentFields,
  entriesOf,
  freeName,
  functionText,
  isTagged,
  objectColumns,
  referenceText,
  tableSourceOf,
} from './present'
import type { DocumentValue } from './present'
import type { JsValue } from './protocol'
import { wireTimestamp } from './protocol'

// A script's table result → rows of a file and rows of a chart (2026-12-16, stage 3: the export outputs everything).
// The rows are the same as in the table on screen, but **all** of them (the table draws up to the first 1,000). A
// missing document keeps its row, marked by `false` in an `exists` column (`MISSING_COLUMN`). Pure functions only.
//
// Values are converted to Firestore's Value JSON (`ValueObj`), the shape read by the export of query editor results
// (value conversion in pipelineEntity.ts, type-preserving JSON in typedJson.ts) and by the chart (chart/table.ts).
// Values from user code have been through the SDK and are JS values, so not every wire type can be recovered:
//  - Numbers: `integerValue` for an integer, otherwise `doubleValue`. A `1.0` in a Firestore double field becomes an
//    integer (the SDK does not tell them apart). NaN and the infinities are strings (`"NaN"`) as on the wire; left as
//    numbers they would become null in a JSON file.
//  - References: the document name (`projects/…/documents/…`). The database is the one written in the value, or this
//    run's if there is none. A collection reference is its path as a string (Firestore has no such type).
//  - A JS Date is a timestamp. A vector is the map shape Firestore uses (`__type__: '__vector__'`).
//  - Functions, Symbols, labels (of things that are not data), cycles and truncations are the text shown on screen
//    (`cellText` in present.ts). A bigint is an integer. A class instance or a Map is a map of its fields.
//  - `undefined` is dropped from objects and becomes null in arrays (the same as `toJson` in present.ts).

export type JsResultRows = {
  /**
   * Whether these are document rows, in which case the first column of the file is `Document ID`. Otherwise they are
   * object rows (pipeline results that are not documents, or objects made by the code).
   */
  isDocuments: boolean
  /**
   * Per row: for a document its name (`projects/…/documents/…`), fields and two timestamps; for an object its keys,
   * without a name.
   */
  results: PipelineResult[]
  /**
   * The fields (keys for object rows). Documents are in alphabetical order, objects in order of first appearance. The
   * same order as the table on screen.
   */
  columns: string[]
  /**
   * When all documents are in one collection, its path (`users`, `users/u1/orders`). `Document ID` is then the ID (as
   * in the table on screen). null for several collections: `Document ID` is then the full path with a leading slash
   * (the same shape as collection group results and query editor results). null for object rows.
   */
  collection: string | null
  /**
   * Only when documents of several databases are mixed: this run's database. For a document of another database,
   * `Document ID` is the whole name (as in the table on screen).
   */
  database?: string
}

/**
 * If the returned value is a table result, all of its rows. Otherwise null. `database` is
 * `projects/{p}/databases/{db}`. Does not throw (header comment of present.ts); if the value cannot be converted,
 * export and chart are not offered.
 */
export function jsResultRows(value: JsValue | null, database: string): JsResultRows | null {
  try {
    return rowsOf(value, database)
  } catch (e) {
    console.log(e)

    return null
  }
}

function rowsOf(value: JsValue | null, database: string): JsResultRows | null {
  const source = tableSourceOf(value)

  if (source === null) {
    return null
  }

  if (source.kind === 'objects') {
    return {
      isDocuments: false,
      results: source.objects.map((object) => ({
        name: null,
        fields: fieldsOf(entriesOf(object ?? undefined) ?? [], database),
      })),
      columns: objectColumns(source.objects),
      collection: null,
    }
  }

  const { documents, names } = source
  const columns = documentColumns(documents)
  // A missing document would become the same row as a document without fields, so if there is even one, a column is
  // added to tell them apart. The screen uses its own mark.
  const missing = documents.some((document) => document?.exists === false)
    ? freeName(MISSING_COLUMN, new Set(columns))
    : null

  return {
    isDocuments: true,
    results: documents.map((document) => {
      const result = document === null ? { name: null, fields: {} } : documentResult(document, database)

      return missing !== null && document?.exists === false
        ? { ...result, fields: { [missing]: { booleanValue: false } } }
        : result
    }),
    columns: missing === null ? columns : [...columns, missing],
    collection: names.collection,
    ...(names.isMixed ? { database } : {}),
  }
}

/** The column that holds `false` in the row of a missing document. Named after `snapshot.exists` in the Admin SDK. */
const MISSING_COLUMN = 'exists'

/** The `Document ID` column of the file. The same name as in files of query builder and query editor results. */
export const DOCUMENT_ID_COLUMN = 'Document ID'

/**
 * The column name of a field. A field that is itself named `Document ID` becomes `Document ID (2)`, so that it does not
 * overwrite the document's ID.
 */
function columnOf(field: string, rows: Pick<JsResultRows, 'columns'>): string {
  return field === DOCUMENT_ID_COLUMN ? freeName(field, new Set(rows.columns)) : field
}

/**
 * One row of the file. For a document, `Document ID` comes first (the ID within a single collection, otherwise the full
 * path with a leading slash, the same shape as the query builder's collection group results), followed by the fields in
 * alphabetical order. An object row keeps its keys as they are, in the order of that row. Values are converted with the
 * value formats (utils/exportOptions.ts) applied. If a conversion throws, **only that cell** keeps its raw Value JSON
 * (the same rule as pipelineEntity.ts for query editor results: dropping the row would make the row count of the file
 * differ from the screen).
 */
export function jsEntity(
  result: PipelineResult,
  rows: Pick<JsResultRows, 'collection' | 'columns' | 'database'>,
  formats?: ValueFormats,
): { [key: string]: unknown } {
  const entity: { [key: string]: unknown } = {}
  const path = result.name === null ? null : documentPathOfKey(result.name)

  if (path !== null) {
    entity[DOCUMENT_ID_COLUMN] =
      rows.collection !== null
        ? path.slice(path.lastIndexOf('/') + 1)
        : rows.database === undefined || result.name?.startsWith(`${rows.database}/documents/`)
          ? `/${path}`
          : result.name
  }

  const keys = result.name === null ? Object.keys(result.fields) : Object.keys(result.fields).sort(compareCodeUnits)

  for (const key of keys) {
    const value = result.fields[key] as ValueObj
    const column = path === null ? key : columnOf(key, rows)

    try {
      entity[column] = valueObjToValue(value, formats)
    } catch (e) {
      console.log(e)
      entity[column] = value
    }
  }

  return entity
}

/**
 * The CSV columns: `Document ID` and the fields for documents, the keys for object rows. The same order as the table on
 * screen (`withAllColumns` in pipelineEntity.ts lines them up).
 */
export function jsColumns(rows: Pick<JsResultRows, 'isDocuments' | 'columns'>): string[] {
  return rows.isDocuments ? [DOCUMENT_ID_COLUMN, ...rows.columns.map((column) => columnOf(column, rows))] : rows.columns
}

/**
 * The table the chart draws (`jsQueryChartSource` in chart/source.ts), including the document names and the two
 * timestamps. No value is truncated (these are all the values the code received).
 */
export function chartTableOf(rows: JsResultRows | null): JsQueryChartTable {
  if (rows === null) {
    return { rows: [], columns: [], isDocuments: false, collection: null }
  }

  return {
    rows: rows.results.map((result) => ({
      name: result.name,
      fields: result.fields,
      createTime: result.times?.createTime ?? null,
      updateTime: result.times?.updateTime ?? null,
      cut: 0,
    })),
    columns: rows.columns,
    isDocuments: rows.isDocuments,
    collection: rows.collection,
  }
}

function documentResult(document: DocumentValue, database: string): PipelineResult {
  const result: PipelineResult = {
    name: `${document.database ?? database}/documents/${document.path}`,
    fields: fieldsOf(documentFields(document), database),
  }

  if (document.createTime != null || document.updateTime != null) {
    result.times = { createTime: document.createTime ?? null, updateTime: document.updateTime ?? null }
  }

  return result
}

function fieldsOf(entries: [string, JsValue][], database: string): { [key: string]: ValueObj } {
  return Object.fromEntries(
    entries
      .filter(([, value]) => !(isTagged(value) && value.$fx === 'undefined'))
      .map(([key, value]) => [key, valueObjOf(value, database)]),
  )
}

function doubleObjOf(value: number): ValueObj {
  // INFO: This is the string that proto3 JSON uses on the wire. The type of `ValueObj` states only the common case (a
  // number).
  return { doubleValue: Number.isFinite(value) ? value : (String(value) as unknown as number) }
}

/** One JS value → Value JSON (the rules in the header comment). */
export function valueObjOf(value: JsValue, database: string): ValueObj {
  if (value === null) {
    return { nullValue: null }
  }

  if (typeof value === 'boolean') {
    return { booleanValue: value }
  }

  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? { integerValue: String(value) } : doubleObjOf(value)
  }

  if (typeof value === 'string') {
    return { stringValue: value }
  }

  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) =>
          isTagged(item) && item.$fx === 'undefined' ? { nullValue: null } : valueObjOf(item, database),
        ),
      },
    }
  }

  if (!isTagged(value)) {
    return { mapValue: { fields: fieldsOf(Object.entries(value), database) } }
  }

  switch (value.$fx) {
    case 'undefined':
      return { nullValue: null }
    case 'bigint':
      return { integerValue: value.value }
    case 'function':
      return { stringValue: functionText(value.name) }
    case 'symbol':
      return { stringValue: `Symbol(${value.description})` }
    case 'date':
      return value.iso === null ? { nullValue: null } : { timestampValue: value.iso }
    case 'error':
      return { mapValue: { fields: { name: { stringValue: value.name }, message: { stringValue: value.message } } } }
    case 'timestamp':
      return { timestampValue: wireTimestamp(value.seconds, value.nanoseconds) }
    case 'geoPoint':
      return { geoPointValue: { latitude: value.latitude, longitude: value.longitude } }
    case 'documentReference':
      return { referenceValue: `${value.database ?? database}/documents/${value.path}` }
    case 'collectionReference':
      return { stringValue: referenceText(value) }
    case 'bytes':
      return { bytesValue: value.base64 }
    case 'vector':
      return {
        mapValue: {
          fields: {
            __type__: { stringValue: '__vector__' },
            value: { arrayValue: { values: value.values.map(doubleObjOf) } },
          },
        },
      }
    case 'document': {
      const names = { id: { stringValue: value.id }, path: { stringValue: referenceText(value) } }

      return {
        mapValue: {
          fields: value.exists
            ? { ...names, data: valueObjOf(value.data, database) }
            : { ...names, exists: { booleanValue: false } },
        },
      }
    }
    case 'querySnapshot':
      return { arrayValue: { values: value.docs.map((item) => valueObjOf(item, database)) } }
    case 'aggregate':
      return valueObjOf(value.data, database)
    case 'writeResult':
      return { mapValue: { fields: { writeTime: valueObjOf(value.writeTime, database) } } }
    case 'pipelineSnapshot':
      return { arrayValue: { values: value.results.map((item) => valueObjOf(item, database)) } }
    case 'object':
    case 'map':
      return { mapValue: { fields: fieldsOf(entriesOf(value) ?? [], database) } }
    case 'label':
      return { stringValue: value.text }
    case 'circular':
      return { stringValue: '[Circular]' }
    case 'truncated':
      return { stringValue: '…' }
  }
}
