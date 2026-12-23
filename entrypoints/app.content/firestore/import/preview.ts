import type { ReportLine } from '../../import/report'
import type { ParsedFile } from '../../import/parse'
import { isRawNumber } from '../value'
import {
  documentPathAfterName,
  EXPORT_DOCUMENT_ID_COLUMN,
  EXPORT_METADATA_COLUMNS,
  inferFieldType,
  isFieldName,
} from './fields'
import type { FieldType, RestValue } from './fields'
import type { IdSource, RowProblem } from './plan'
import type { WriteFailure } from './run'

// The calculations behind what the import screen draws (2026-10-12): the suggestion and sample for each column, the
// initial choices, the preview of the first document, and the lines of the report file. They are pure functions, so
// they live outside FirestoreImport.tsx (test/import.preview.test.ts). The report CSV itself is import/report.ts,
// shared with the Auth import.

/** One column: the number of rows with a value (null included), the first value seen, and the suggested type. */
export type ColumnStat = { name: string; count: number; sample: unknown; inferred: FieldType }

export function columnStats(file: ParsedFile): ColumnStat[] {
  const values = new Map<string, unknown[]>()

  for (const column of file.columns) {
    values.set(column, [])
  }

  for (const row of file.rows) {
    for (const [name, value] of row.fields) {
      values.get(name)?.push(value)
    }
  }

  return file.columns.map((name) => {
    const list = values.get(name) ?? []

    return {
      name,
      count: list.length,
      sample: list.find((value) => value !== null && !(file.source === 'csv' && value === 'null')) ?? list[0],
      inferred: inferFieldType(list, file.source),
    }
  })
}

/**
 * The initial document ID choice: the key for a JSON object, the `Document ID` column of our export if there is one,
 * otherwise a new ID.
 */
export function defaultIdSource(file: ParsedFile): IdSource {
  if (file.format === 'json-map') {
    return { kind: 'key' }
  }

  return file.columns.includes(EXPORT_DOCUMENT_ID_COLUMN)
    ? { kind: 'column', column: EXPORT_DOCUMENT_ID_COLUMN }
    : { kind: 'auto' }
}

/**
 * The initial type for each column. The columns our export adds that are not part of the document (`Document ID`,
 * `Document Path`, `Create Time`, `Update Time`), the column used as the ID, and names Firestore does not accept get
 * "Don't import". The rest keep the suggestion.
 */
export function defaultFieldType(stat: ColumnStat, idSource: IdSource): FieldType {
  if (
    !isFieldName(stat.name) ||
    EXPORT_METADATA_COLUMNS.includes(stat.name) ||
    (idSource.kind === 'column' && idSource.column === stat.name)
  ) {
    return 'skip'
  }

  return stat.inferred
}

/** One value of the preview: its kind and a short text. */
export type ValueKind =
  | 'string'
  | 'integer'
  | 'double'
  | 'boolean'
  | 'null'
  | 'timestamp'
  | 'reference'
  | 'geopoint'
  | 'bytes'
  | 'map'
  | 'array'

export function describeRestValue(value: RestValue): { kind: ValueKind; text: string } {
  if ('stringValue' in value) {
    return { kind: 'string', text: JSON.stringify(value.stringValue) }
  }

  if ('integerValue' in value) {
    return { kind: 'integer', text: String(value.integerValue) }
  }

  if ('doubleValue' in value) {
    return { kind: 'double', text: String(value.doubleValue) }
  }

  if ('booleanValue' in value) {
    return { kind: 'boolean', text: String(value.booleanValue) }
  }

  if ('timestampValue' in value) {
    return { kind: 'timestamp', text: String(value.timestampValue) }
  }

  if ('referenceValue' in value) {
    // INFO: for a document name, only the path. It uses `documentPathAfterName`, not a regular expression (a `/` inside
    // a character class was a pitfall of the smoke test of the onboarding demo, see fields.ts).
    const name = String(value.referenceValue)

    return { kind: 'reference', text: documentPathAfterName(name) ?? name }
  }

  if ('geoPointValue' in value) {
    const point = value.geoPointValue as { latitude: number; longitude: number }
    return { kind: 'geopoint', text: `${point.latitude}, ${point.longitude}` }
  }

  if ('bytesValue' in value) {
    return { kind: 'bytes', text: String(value.bytesValue) }
  }

  if ('mapValue' in value) {
    const fields = (value.mapValue as { fields?: object }).fields ?? {}
    return { kind: 'map', text: `{${Object.keys(fields).length}}` }
  }

  if ('arrayValue' in value) {
    const values = (value.arrayValue as { values?: unknown[] }).values ?? []
    return { kind: 'array', text: `[${values.length}]` }
  }

  return { kind: 'null', text: 'null' }
}

/** One value of the file as the text of the sample cell: strings as is, the rest as JSON. Cut when long. */
export function sampleText(value: unknown, limit = 60): string {
  const text =
    value === undefined
      ? ''
      : typeof value === 'string'
        ? value
        : isRawNumber(value)
          ? value.rawJSON
          : JSON.stringify(value)

  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/** The number of values that could not be converted, per field. */
export function invalidCountsByField(problems: RowProblem[]): Map<string, number> {
  const counts = new Map<string, number>()

  for (const problem of problems) {
    if (problem.code === 'value_invalid' || problem.code === 'nested_array') {
      counts.set(problem.field, (counts.get(problem.field) ?? 0) + 1)
    }
  }

  return counts
}

/**
 * The lines of the report file: rows that were not sent and writes that Firestore rejected (`reportCsv` in
 * import/report.ts writes them as CSV). The column order and text are the same as in the old
 * `reportCsv(problems, failures)`: unsent rows first (`skipped`, with `expected <type>` for a type mismatch), rejected
 * writes after them (`failed`).
 */
export function reportLines(problems: RowProblem[], failures: WriteFailure[]): ReportLine[] {
  const lines: ReportLine[] = []

  for (const problem of problems) {
    lines.push({
      row: problem.row,
      id: problem.id ?? '',
      result: 'skipped',
      code: problem.code,
      field: 'field' in problem ? problem.field : '',
      message: 'type' in problem ? `expected ${problem.type}` : '',
    })
  }

  for (const failure of failures) {
    lines.push({
      row: failure.row,
      id: failure.id,
      result: 'failed',
      code: failure.code,
      field: '',
      message: failure.message,
    })
  }

  return lines
}
