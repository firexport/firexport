import { DEFAULT_VALUE_FORMATS, isDefaultValueFormats } from '../../../utils/exportOptions'
import type { ValueFormats } from '../../../utils/exportOptions'
import { createAdvancedDiffTally } from './advancedDiff'
import { restDocument } from './typedJson'
import type { RestDocument } from './typedJson'
import { documentKeyFor, withDocumentTimes } from './util'
import type { CachedDocument, CachedValue, Value } from './store'
import { cachedFields, formatRow } from './value'

// Overwrites one scraped row with the advanced cache, and counts what is counted along the way.
//
// **This was lifted whole out of useApp.tsx.** The rules are not new, and the comments were moved as they were: the
// classification below (cache miss / partial / absentField) has been corrected one measurement at a time, so the
// reasons are longer than the code. There is one reason for the move: **the path that streams into a file has to do
// this work for every page.** "Overwrite after everything is scraped" does not work if we are not to hold all 220,000
// rows in an array.
//
// That is why this object **counts the row numbers itself.** The integrity sample (sampleIntegrity) carries which row
// it was, and with one call per page the caller would have to keep that number going, which is easy to get wrong.
//
// **The value formats (2026-10-10) are applied here too.** The cache holds the Value JSON of the wire (`CachedDocument`
// in store.ts), and when it is read here, timestamp and reference become values that carry their type (`cachedFields`
// in value.ts). This is the only place that knows the type: once the overwritten row has left, nobody knows whether
// that cell was a timestamp. So the rows `merge` returns are **the rows of the file**, with `formats` applied. The
// counters and advanced_diff count with the same values as before, whatever the format: if the format the user picked
// changed the number of "cells that would have differed with advanced", what that number measures (the difference
// between the console's text and the original) would become unsteady.
//
// **The document time columns (same day) are added here too.** This is the only place that knows which document the row
// is (the cache key). They are added only to the rows of the file; the comparison rows and the counters do not see
// them. The console does not have these columns, so adding them earlier would count as partial (the same reason as for
// the path column, useApp.tsx).
//
// **Fields the console did not draw are filled in here too** (same day). The result table draws only the first 49 of
// the union of the fields on that page (console bundle, measured with `fx_wide`), and it also leaves fields hidden with
// the column selector out of the DOM. The scraped row does not have those columns, so fields that exist only in the
// cached document are inserted into the row of the file **in the console's order (alphabetical by field name)**
// (`withHiddenFields`). The comparison rows and the counters look only at the scraped columns, as before: a hidden
// field has no console text, so it cannot be counted as a "cell that would have differed with advanced". basic does not
// use these rows (`planEntities` in useApp.tsx).
//
// **Type-preserving JSON (2026-10-14) is `mergeTyped`.** Pairing, counters and advanced_diff go through the same body
// (`visit`) as `merge`, and only the row of the file differs: it is that row's cached document as a REST Document,
// unchanged (typedJson.ts). A row without a cached document is **left out of the file** (we do not make up values whose
// type we do not know). Its path stays in `noCacheIds`, and useApp.tsx reports it. The key is built only once, here:
// building cache keys in two places is where this repository has broken before (`documentKeyOf` in util.ts).

export type RowMerger = ReturnType<typeof createRowMerger>

const NO_FIELDS: ReadonlySet<string> = new Set()

export function createRowMerger({
  cache,
  databasePrefix,
  scopeType,
  collectionPath,
  formats = DEFAULT_VALUE_FORMATS,
  hasDocumentTimes = false,
  excludedFields = NO_FIELDS,
  aggregate = false,
}: {
  cache: { [name: string]: CachedDocument }
  databasePrefix: string | null
  scopeType: string
  collectionPath: string
  /**
   * The value formats to apply to the rows of the file (`appliedValueFormats` in utils/exportOptions.ts). With the
   * defaults, the rows are the same as before.
   */
  formats?: ValueFormats
  /**
   * Whether to add the document time columns to the rows of the file. The times are in the row's cached document
   * (`CachedDocument` in store.ts). `appliedDocumentTimes` in utils/exportOptions.ts decides whether to add them. The
   * form of the times is `formats.timestamp`.
   */
  hasDocumentTimes?: boolean
  /**
   * Fields the user turned off with the console's column selector (columnSelection.ts, 2026-10-10). They are not filled
   * in from the cache and not counted as "fields the console did not draw", and advanced_diff does not look at the
   * cells of those columns either: the file does not have them. Removing those columns from the rows of the file is up
   * to the caller (basic does not use these rows).
   */
  excludedFields?: ReadonlySet<string>
  /**
   * The query is a COUNT aggregation (`isCountQuery` in useApp.tsx, 2026-10-22). In that case a row without a
   * `Document ID` column is an aggregation result, so it is not paired with the cache: it is not counted as a miss
   * either (it is counted in `aggregateCount`), and the row is returned as received. A row that has the column is
   * paired as before. If the query is not an aggregation and the column is missing, it is a miss as before (a known
   * bug, kept as a signal that the console's template has changed).
   */
  aggregate?: boolean
}) {
  // INFO: With the default formats, the row of the file is the comparison row, so it is built only once.
  const isDefaultFormats = isDefaultValueFormats(formats)

  const noCacheIds: string[] = []
  const partialIds: string[] = []
  const absentFieldIds: string[] = []

  // INFO: Only the integrity sample (sampleIntegrity) uses the three below: cache miss rows, partially merged rows with
  // the columns that caused it, and the cache keys that were hit by any row (when looking for a match, documents that
  // already have an owner are excluded).
  const misses: Array<{ index: number; row: { [key: string]: any } }> = []
  const partials: Array<{
    index: number
    row: { [key: string]: any }
    document: CachedDocument
    keys: string[]
  }> = []
  const matchedKeys = new Set<string>()

  // INFO: How many cells of the file would have differed with advanced (advancedDiff.ts). Counted on every plan: in
  // basic it is "what you did not get", in advanced it is "what was corrected". Only rows with a cached document are
  // counted.
  const advancedDiff = createAdvancedDiffTally()

  // INFO: The names of the fields the console did not draw (see the header comment). Counted on every plan: in advanced
  // they are what was filled in from the cache, in basic what is missing from the file (the basic card says so,
  // ui/ExportNotice.tsx). Only rows with a cached document are counted.
  const hiddenFields = new Set<string>()

  let nextIndex = 0
  let aggregateCount = 0

  /**
   * Pairs one row with its cached document and counts it. `merge` and `mergeTyped` go through the same decisions, the
   * same counters and the same advanced_diff. Returns null when there is no cached document (after counting the miss).
   * In the result, `overwritten` is the row with the cached value (timestamp and reference values that carry their type
   * are mixed in) or the console value chosen cell by cell, `plain` is that row converted to the same values as before,
   * and `hidden` is the fields the console did not draw (without the fields the user turned off).
   */
  const visit = (row: { [key: string]: any }) => {
    const index = nextIndex
    nextIndex += 1

    // INFO: A row of an aggregation result (`aggregate` above): there is no document to compare with. When it was
    // counted as a miss, this row went into the error txt with the path `.../undefined` and the integrity result became
    // cache_miss.
    if (aggregate && !Object.hasOwn(row, 'Document ID')) {
      aggregateCount += 1
      return null
    }

    const { path, key } = documentKeyFor({
      databasePrefix,
      scopeType,
      collectionPath,
      documentId: row['Document ID'],
    })

    // INFO: The key always starts with 'projects/', so a Document ID such as 'constructor' can no longer pick up a
    // function of Object.prototype as a "cached document". The cache is still a plain object, so hasOwn stays, for the
    // same reason as the hasOwn of the merge below.
    const document = key !== null && Object.hasOwn(cache, key) ? cache[key] : undefined

    if (!document || key === null) {
      noCacheIds.push(path)
      misses.push({ index, row })
      return null
    }

    matchedKeys.add(key)

    // INFO: The cache holds the wire fields as they are (store.ts), so they are converted here to the values that are
    // read. timestamp and reference still carry their type.
    const fields = cachedFields(document)

    let isPartial = false
    let hasAbsentField = false
    const partialKeys: string[] = []

    // INFO: The row with the cached value (timestamp and reference values that carry their type are mixed in) or the
    // console value chosen cell by cell. It is converted twice below: to the same values as before (counters,
    // advanced_diff) and to the values of the file (formats).
    const overwritten: { [key: string]: CachedValue } = {}

    for (const [key, value] of Object.entries(row)) {
      // INFO: This is hasOwn, not `document[key] === undefined`. The cached document is a plain object, so a Firestore
      // field named `toString` or `constructor` was found on the prototype chain and judged to be there, and a function
      // of Object.prototype was written over the cell and went out in the file. valueObjToValue never produces
      // undefined, so in every other case the two give the same answer.
      //
      // `Document ID` is the ID column of the console, never the document field of the same name.
      const cached = key !== 'Document ID' && Object.hasOwn(fields, key) ? fields[key] : undefined

      if (cached === undefined) {
        if (key !== 'Document ID') {
          // INFO: The console draws its columns from the union of the fields that appear in the result, and leaves an
          // empty td for a field the document does not have. So even when the cache is 100% correct, a sparse
          // collection gives every row some "columns that are not in the document". That is not a hole in the cache,
          // the field simply is not there, and it must not be counted as partial. Counting it that way marks perfectly
          // good exports as partial.
          //
          // The real partial that remains is "the screen shows a value but the cached document does not have that key".
          // It happens when the per-document catch in saveData left an old entry in place, or when the column name
          // differs from the wire field name. That is still counted.
          //
          // The test that separates them looks at the parsed value, so there is one place where it is not exact. The
          // console draws a field that really is an empty string as `""`, so in the DOM it can be told from an empty
          // cell, but after parse both are `''`. So "a field that is not in the cache and whose real value is an empty
          // string" leaks into absentField instead of partial. The metric is blind to that narrow case. To separate
          // them exactly, scrapTable would have to report separately which cells were empty.
          if (value === '') {
            hasAbsentField = true
          } else {
            isPartial = true
            partialKeys.push(key)
          }
        }

        overwritten[key] = value
        continue
      }

      overwritten[key] = cached
    }

    if (isPartial) {
      partialIds.push(path)
      partials.push({ index, row, document, keys: partialKeys })
    }

    // INFO: A row can be both: one column with a value is not in the cache (partial) and the row also has an empty cell
    // (absentField). The two counters are not exclusive, and their sum can exceed count_table. Each one is still "the
    // number of rows with that property".
    if (hasAbsentField) {
      absentFieldIds.push(path)
    }

    const plain: { [key: string]: Value } = formatRow(overwritten, DEFAULT_VALUE_FORMATS)

    advancedDiff.add(withoutFields(row, excludedFields), withoutFields(plain, excludedFields))

    // INFO: Fields the console did not draw (see the header comment), not the fields the user turned off.
    const hidden = hiddenFieldNames(overwritten, fields).filter((field) => !excludedFields.has(field))

    for (const field of hidden) {
      hiddenFields.add(field)
    }

    return { key, document, fields, overwritten, plain, hidden }
  }

  return {
    /**
     * Turns scraped rows into overwritten rows: the rows of the file, with the value formats applied (see the header
     * comment). It can be called several times, and the row numbers continue in call order. A row without a cached
     * document keeps the console's text: there is no typed value to format.
     */
    merge(rows: Array<{ [key: string]: any }>) {
      return rows.map((row) => {
        const matched = visit(row)

        if (matched === null) {
          return row
        }

        const { document, fields, overwritten, plain, hidden } = matched

        // INFO: Fields the console did not draw are filled in only in the row of the file (see the header comment). If
        // there are none, this is the received object itself, so the row is the same as before.
        const complete = hidden.length > 0 ? insertFields(overwritten, fields, hidden) : overwritten
        const fileRow = isDefaultFormats && complete === overwritten ? plain : formatRow(complete, formats)

        return hasDocumentTimes ? withDocumentTimes(fileRow, document, formats.timestamp) : fileRow
      })
    },

    /**
     * The rows of type-preserving JSON: each cached document as a REST Document, unchanged (`restDocument` in
     * typedJson.ts, without the fields the user turned off). **Rows without a cached document are not returned**, so
     * fewer rows can come back than were passed in (the missing ones are in `noCacheIds`). The counters and row numbers
     * are the same as in `merge`. `formats` and `hasDocumentTimes` are ignored: the document already has the wire text
     * and both times.
     */
    mergeTyped(rows: Array<{ [key: string]: any }>): RestDocument[] {
      const documents: RestDocument[] = []

      for (const row of rows) {
        const matched = visit(row)

        if (matched !== null) {
          documents.push(restDocument(matched.key, matched.document, excludedFields))
        }
      }

      return documents
    },

    /** The number of rows passed in so far. */
    get count() {
      return nextIndex
    },

    /**
     * How many of them were aggregation results and so were not paired with the cache (`aggregate`). They are in
     * neither the misses nor the partials.
     */
    get aggregateCount() {
      return aggregateCount
    },

    noCacheIds,
    partialIds,
    absentFieldIds,
    misses,
    partials,
    matchedKeys,
    advancedDiff,

    /**
     * The names of the fields the console did not draw in the rows passed in so far, in the console's order (default
     * `sort()`).
     */
    get hiddenFields() {
      return [...hiddenFields].sort()
    },
  }
}

/**
 * Inserts into the row the fields that are in the cached document but not in the scraped row, that is, the fields the
 * console did not draw (the limit of 49, the column selector). If there are none, returns the received object itself.
 *
 * **They go where the console would put them.** The console lists field names with the default `sort()` (UTF-16 code
 * unit order) and draws only the first part (console bundle), so the fields to insert are sorted the same way and each
 * goes before the first row field that is greater than it. Every row therefore keeps this order, and a CSV, whose
 * columns are the union (csv.ts), also gets the order it would have if the console had drawn everything. `Document ID`
 * always comes first, and a field with the same name is not inserted.
 *
 * **Columns whose console name and cache name disagree are skipped.** In a table whose headers could not be read as the
 * original text (readHeaderNames in util.ts falls back to `innerText.trim()`), a field with whitespace is scraped as
 * `"suspended"` while the cache has it as `"suspended "`. That field is not hidden: its column is already drawn. So if
 * the name with its whitespace collapsed equals a column of the row that is not in the cache, it is not inserted
 * (otherwise there would be two columns with the same values and different names).
 */
export function withHiddenFields<T>(row: { [key: string]: T }, document: { [key: string]: T }): { [key: string]: T } {
  const hidden = hiddenFieldNames(row, document)

  return hidden.length > 0 ? insertFields(row, document, hidden) : row
}

/**
 * The names of the fields the console did not draw: the fields that are in the document but not in the scraped row, in
 * the console's order (default `sort()`). The rules are in the header comment of `withHiddenFields` (`Document ID` and
 * columns whose names disagree are left out). `document` is a cached document (query builder) or a result row
 * (Enterprise editor); only its keys are read.
 */
export function hiddenFieldNames(row: { [key: string]: unknown }, document: { [key: string]: unknown }): string[] {
  const unmatched = new Set<string>()

  for (const key of Object.keys(row)) {
    if (key !== 'Document ID' && !Object.hasOwn(document, key)) {
      unmatched.add(collapseSpaces(key))
    }
  }

  return Object.keys(document)
    .filter((key) => key !== 'Document ID' && !Object.hasOwn(row, key) && !unmatched.has(collapseSpaces(key)))
    .sort()
}

/**
 * Inserts `hidden` (sorted names) between the fields of the row, where the console's order puts them. `Document ID`
 * stays first.
 */
function insertFields<T>(
  row: { [key: string]: T },
  document: { [key: string]: T },
  hidden: string[],
): { [key: string]: T } {
  const complete: { [key: string]: T } = {}
  let next = 0

  for (const [key, value] of Object.entries(row)) {
    if (key !== 'Document ID') {
      for (; next < hidden.length && (hidden[next] as string) < key; next += 1) {
        const field = hidden[next] as string
        complete[field] = document[field] as T
      }
    }

    complete[key] = value
  }

  for (; next < hidden.length; next += 1) {
    const field = hidden[next] as string
    complete[field] = document[field] as T
  }

  return complete
}

export function collapseSpaces(name: string) {
  return name.replace(/\s+/g, ' ').trim()
}

/** Removes `fields` from the row. If there is nothing to remove, returns the received object itself. */
export function withoutFields<T extends { [key: string]: unknown }>(row: T, fields: ReadonlySet<string>): T {
  if (fields.size === 0 || !Object.keys(row).some((key) => fields.has(key))) {
    return row
  }

  const kept: { [key: string]: unknown } = {}

  for (const [key, value] of Object.entries(row)) {
    if (!fields.has(key)) {
      kept[key] = value
    }
  }

  return kept as T
}
