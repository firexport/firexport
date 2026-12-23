// The shape of one CSV file: which columns it has, in which order, and how a row is written.
//
// **The columns are the union of all rows** (2026-09-23). Before that, the keys of the first row were the header, and
// each row wrote its `Object.values()` **by position**. When the keys differed between rows, the columns shifted
// silently. That really happened, because scrapTable skips subcollection cells row by row and the console can have a
// different set of columns on every page. Now each cell finds its column **by name**, and a missing cell is an empty
// cell (`""`). This is the same shape as the console drawing an empty cell for a field the document does not have.
//
// **A file whose rows all have the same keys in the same order does not differ from before by a single byte**, because
// the header is still the keys of the first row. Only files whose columns used to shift change.
//
// **Maps and arrays can be flattened into columns** (the same day), only for users who turned it on in the settings
// (utils/exportOptions.ts: `Settings` in the console and the settings view of the toolbar popup). A map becomes
// `address.city`, an array `tags.0` and `tags.1`, and a geopoint of advanced `loc.latitude` and `loc.longitude`. basic
// reads a structure only from cells the console drew as JSON (parse in util.ts), so in basic a map with a timestamp or
// reference inside, or a geopoint, stays as text in one cell: there is no original to flatten. When a field exceeds
// `FLATTEN_COLUMN_LIMIT` columns, only that field goes back to one JSON cell. That number and its reason are in the
// settings file, because the settings screen tells them to the user.
//
// **The cell delimiter is a setting** (2026-10-10, `csvDelimiter` in utils/exportOptions.ts). The comma is the default,
// as before. Cells are always wrapped in double quotes (escapeCsvField), so a delimiter inside a value does not break
// anything. Only the one character between cells changes.
//
// **Both paths use the same functions.** The file built at once (entitiesToCsv in util.ts) and the file streamed page
// by page (createEntityFileWriter in util.ts) have to be equal down to the byte, but the union is settled only **after
// seeing the last row**. So both go through the same steps: turn rows into cells (toCsvRecord) → put all of them into
// the layout (add) → settle the columns (columns) → write (csvRowLine). The streaming side keeps the cells in a Blob in
// between.

import { FLATTEN_COLUMN_LIMIT } from '../../../utils/exportOptions'
import type { CsvDelimiterChar } from '../../../utils/exportOptions'
import { isRawNumber } from './value'

export type CsvOptions = {
  /** Flattens maps and arrays into columns. Off by default: one JSON cell, as before. */
  flatten: boolean
  /** The character between cells (`CSV_DELIMITER_CHARS` in utils/exportOptions.ts). Without it, a comma, as before. */
  delimiter?: CsvDelimiterChar
}

export const DEFAULT_CSV_OPTIONS: CsvOptions = { flatten: false }

/**
 * One row turned into cells. Per field it is `[field name, text without flattening, flattened parts | null]`.
 *
 * It is a tuple because the streaming path keeps it in a Blob as JSON: with 220,000 rows, the repeated key names alone
 * would double the size. A part is `[column id, text]`, and the column id is the JSON of the array of path parts
 * (`["address","city"]`). Columns are found by id and not by name (`address.city`), because names can collide: a field
 * name with a dot (`a.b`) and the key `b` of the map `a` have the same name but are different columns.
 *
 * The text without flattening is always carried along because of FLATTEN_COLUMN_LIMIT. That decision comes only after
 * seeing the last row, so the cells have to be made without knowing which field will go back to one JSON cell.
 */
export type CsvRecord = Array<[field: string, whole: string, parts: Array<[id: string, text: string]> | null]>

/**
 * One column of the file. There are three values of `kind`: `whole` is a field not flattened because of
 * FLATTEN_COLUMN_LIMIT (always one JSON cell), `own` is the field's own cell (it holds the value of rows that had
 * nothing to flatten), and `part` is one flattened part.
 */
export type CsvColumn = { field: string; kind: 'whole' | 'own' | 'part'; id: string; name: string }

/** One row as cells. The rules for the text of a value are the same as before (cellText). */
export function toCsvRecord(entity: { [key: string]: any }, options: CsvOptions): CsvRecord {
  const record: CsvRecord = []

  for (const [field, value] of Object.entries(entity)) {
    const whole = cellText(value)

    if (!options.flatten || !isNonEmptyContainer(value)) {
      record.push([field, whole, null])
      continue
    }

    const parts: Array<[string, string]> = []
    flattenInto(parts, [field], value)
    record.push([field, whole, parts])
  }

  return record
}

/**
 * Collects the columns. The order in which rows are added is the basis of the column order: however many pages they are
 * split into, the same rows added in the same order give the same columns (the property that streaming relies on).
 */
export function createCsvLayout() {
  const fields: string[] = []
  const knownFields = new Set<string>()
  /** For each field, the ids of the columns it made (for a cell that is not flattened, just the field's own id). */
  const idsByField = new Map<string, { order: string[]; known: Set<string> }>()
  const names = new Map<string, string>()
  const ownIds = new Map<string, string>()
  /**
   * Fields that had a non-empty text in their own cell at least once. Used by the check for an empty own cell in
   * columns() below.
   */
  const fieldsWithOwnText = new Set<string>()

  /** The field's own column id. Made only once per field, to avoid a JSON.stringify for every row. */
  const ownIdOf = (field: string) => {
    let id = ownIds.get(field)

    if (id === undefined) {
      id = JSON.stringify([field])
      ownIds.set(field, id)
    }

    return id
  }

  return {
    add(record: CsvRecord) {
      const rowFields: string[] = []

      for (const [field] of record) {
        rowFields.push(field)
      }

      mergeOrder(fields, knownFields, rowFields)

      for (const [field, whole, parts] of record) {
        let ids = idsByField.get(field)

        if (!ids) {
          ids = { order: [], known: new Set() }
          idsByField.set(field, ids)
        }

        const rowIds: string[] = []

        if (parts === null) {
          rowIds.push(ownIdOf(field))

          if (whole !== '') {
            fieldsWithOwnText.add(field)
          }
        } else {
          for (const [id] of parts) {
            rowIds.push(id)
          }
        }

        for (const id of rowIds) {
          if (!names.has(id)) {
            names.set(id, (JSON.parse(id) as string[]).join('.'))
          }
        }

        mergeOrder(ids.order, ids.known, rowIds)
      }
    },

    /** The columns settled from the rows added so far. Called after adding the last row. */
    columns(): CsvColumn[] {
      const columns: CsvColumn[] = []

      for (const field of fields) {
        const ownId = ownIdOf(field)
        const allIds = idsByField.get(field)?.order ?? []

        // INFO: If the own cell of a flattened field is empty in every row, that column is left out. The console draws
        // an empty cell for a field the document does not have, and that cell becomes `''` in the row. So in the common
        // collection where only some documents have the map, an always empty `address` column followed along next to
        // `address.city` (measured 2026-09-23: f_array, f_geo and f_map of fx_types). Nothing is lost by leaving it
        // out: every cell of that column already looked the same as "missing". For a field that was never flattened,
        // the own cell is its only column, so it stays even when empty (the same as in a file with flattening off).
        const ids = allIds.length > 1 && !fieldsWithOwnText.has(field) ? allIds.filter((id) => id !== ownId) : allIds

        if (ids.length > FLATTEN_COLUMN_LIMIT) {
          columns.push({ field, kind: 'whole', id: ownId, name: field })
          continue
        }

        for (const id of ids) {
          columns.push({ field, kind: id === ownId ? 'own' : 'part', id, name: names.get(id) ?? field })
        }
      }

      return columns
    },
  }
}

export function csvHeaderLine(columns: CsvColumn[], delimiter: CsvDelimiterChar = ',') {
  const cells: string[] = []

  for (const column of columns) {
    cells.push(escapeCsvField(column.name))
  }

  return cells.join(delimiter)
}

/**
 * One line for a row. Every cell finds its column **by name (id)**, and a missing cell is an empty cell.
 *
 * The id of a flattened part always has two or more path parts (`["tags","0"]`), so it never collides with the field's
 * own id (`["tags"]`). That is why an `own` column does not search the parts and only checks whether the field was not
 * flattened in this row.
 */
export function csvRowLine(record: CsvRecord, columns: CsvColumn[], delimiter: CsvDelimiterChar = ',') {
  const fieldsByName = new Map<string, CsvRecord[number]>()
  let textById: Map<string, string> | null = null

  for (const field of record) {
    fieldsByName.set(field[0], field)

    const parts = field[2]

    if (parts !== null) {
      textById ??= new Map()

      for (const [id, text] of parts) {
        textById.set(id, text)
      }
    }
  }

  const cells: string[] = []

  for (const column of columns) {
    const field = fieldsByName.get(column.field)
    let text = ''

    if (field !== undefined) {
      if (column.kind === 'whole') {
        text = field[1]
      } else if (column.kind === 'own') {
        text = field[2] === null ? field[1] : ''
      } else {
        text = textById?.get(column.id) ?? ''
      }
    }

    cells.push(escapeCsvField(text))
  }

  return cells.join(delimiter)
}

/** The text of one cell. Cells that are not flattened and flattened parts use the same rules. */
function cellText(value: unknown) {
  return value === null
    ? 'null'
    : Array.isArray(value) || typeof value === 'object'
      ? JSON.stringify(value)
      : `${value}`
}

function escapeCsvField(value: string) {
  return `"${value.replace(/"/g, '""')}"`
}

/**
 * Whether the value has something to flatten. An empty map or array is not flattened: it would give no parts, so "an
 * empty map" and "no such field" would look the same in the file. Those two stay in the own cell as `{}` and `[]`.
 */
function isNonEmptyContainer(value: unknown): value is object {
  if (Array.isArray(value)) {
    return value.length > 0
  }

  // INFO: An integer above 2^53 (`JSON.rawJSON`) looks like a map with the single key `rawJSON`. Without this filter a
  // `big.rawJSON` column would appear. The `JSON.stringify` in cellText writes the original number as the text of the
  // cell.
  return typeof value === 'object' && value !== null && !isRawNumber(value) && Object.keys(value).length > 0
}

function flattenInto(parts: Array<[string, string]>, path: string[], value: unknown) {
  if (!isNonEmptyContainer(value)) {
    parts.push([JSON.stringify(path), cellText(value)])
    return
  }

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      flattenInto(parts, [...path, String(index)], value[index])
    }

    return
  }

  for (const [key, child] of Object.entries(value)) {
    flattenInto(parts, [...path, key], child)
  }
}

/**
 * Merges while keeping the order. `keys` is the order within one row. A key that is not there yet is inserted **after
 * the known key that came right before it in that row**. Without a known key before it, it goes before the known key
 * that follows, and without that either, at the very end.
 *
 * Why it is not simply appended: if the first row had a subcollection cell and so lacked `name`, the `name` of the
 * second row has to go between `Document ID` and `age` to match the console's column order. Appended at the end, the
 * data would be right but the column order would differ from the console. The same rule puts `tags.2` of a flattened
 * array right after `tags.1`.
 *
 * Most rows have no new key. That is checked first, so they finish in O(number of keys). Running indexOf for each of
 * 220,000 rows would be slow by itself.
 */
function mergeOrder(order: string[], known: Set<string>, keys: string[]) {
  let hasNew = false

  for (const key of keys) {
    if (!known.has(key)) {
      hasNew = true
      break
    }
  }

  if (!hasNew) {
    return
  }

  let insertAt = -1
  const pending: string[] = []

  for (const key of keys) {
    if (known.has(key)) {
      let at = order.indexOf(key)

      if (pending.length > 0) {
        order.splice(at, 0, ...pending)
        at += pending.length
        pending.length = 0
      }

      insertAt = at + 1
      continue
    }

    known.add(key)

    if (insertAt >= 0) {
      order.splice(insertAt, 0, key)
      insertAt += 1
    } else {
      pending.push(key)
    }
  }

  if (pending.length > 0) {
    order.push(...pending)
  }
}
