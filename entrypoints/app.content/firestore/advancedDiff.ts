// "How many cells of this file would have been different with advanced?": the `advanced_diff_*` of the export event
// (2026-09-17).
//
// It is counted to see whether the files of the two plans **really differ**. The basic file is the strings the console
// drew (`rows`), and the advanced file is those overwritten with the intercepted Firestore values (`overwrittenRows`).
// useApp builds both regardless of the plan and uses only one, so how the two files differ cell by cell within the same
// export can be known for free.
//
// **Only cells where the content of the file really changes are counted.** A map that differs only in key order is the
// same cell, because the data the user gets is not wrong. An integer above 2^53 is the same cell too: before 2026-10-09
// it was not counted because both paths garbled it **in the same way**, and since then both paths keep the original
// text in the same way (`exactInteger` in value.ts).
//
// **Only rows that have a cached document can be compared.** For a row without a cache, advanced uses the DOM value as
// well, so nothing can differ, and whether the row really was the same is unknown. So this number is a lower bound. The
// number of compared rows is `count_table - count_noCache`. The row of a COUNT aggregation result is not compared
// either (2026-10-22, `aggregate` in merge.ts). That number is not in the event and shows only through
// `integrity: 'aggregate'` or `query`.
//
// The kind (`AdvancedDiffKind`) is told by the shape of the cached value. The cache drops the wire type and holds JS
// values (valueObjToValue in value.ts), so no type name is left. Rare values with the same shape therefore get mixed: a
// map whose keys are exactly latitude and longitude counts as a geopoint, and a string field shaped like
// `projects/…/documents/…` counts as a reference.
//
// **Since 2026-09-21 the same cells are also shown to basic users** (`summarize`, ui/ExportNotice.tsx). The number in
// the event measures "does it happen", and the card lets the people it happens to **know**. The difference shows up
// outside the extension after the file is downloaded (when date parsing breaks), so people could not connect the cause
// with Firexport. That makes the counting rule the basis of what the card says. If it counted something that leaves the
// file unchanged after switching to advanced, such as key order, the card would lie.

import type { Value } from './store'
import { isRawNumber } from './value'

/**
 * The kind of a cell that differs. **Once sent, it is a contract**: Mixpanel filters by these names.
 *
 * - `blank`: the console drew an empty cell but the cache has a value. basic loses that value completely.
 * - `timestamp`: basic has the display string formatted in the console's locale and time zone, advanced has ISO UTC.
 * - `reference`: basic has the path shortened by the console, advanced has the full path.
 * - `geopoint`: basic has a display string such as `[37° N, …]`, advanced has `{ latitude, longitude }`.
 * - `map` / `array`: the console display could not be read as JSON, or the value read from it differs.
 * - `string`: a string that differs. The `innerText` of a console cell changes line breaks, tabs and repeated spaces.
 * - `other`: a number, boolean or null that differs. It should be rare. If there are many, suspect the comparison.
 */
export type AdvancedDiffKind = 'blank' | 'timestamp' | 'reference' | 'geopoint' | 'map' | 'array' | 'string' | 'other'

/**
 * The summary of one kind, drawn by the card that shows basic users "these cells of the file differ from the original"
 * (ui/ExportNotice.tsx). **It is not sent with the event.** `example` is a value straight from the user's document, so
 * it is used only on the screen.
 */
export type AdvancedDiffGroup = {
  kind: AdvancedDiffKind
  /** The number of cells that differ with this kind. */
  cells: number
  /** The columns where this kind occurred, in order of first appearance. */
  columns: string[]
  /**
   * The first cell that differs with this kind. `basic` is the value that went into the file, and `advanced` is the
   * value that would have gone in with advanced.
   */
  example: { column: string; basic: unknown; advanced: Value }
}

export type AdvancedDiffSummary = {
  cells: number
  /** Starting with the kind that has the most cells. With equal counts, in order of first appearance. */
  groups: AdvancedDiffGroup[]
}

export type AdvancedDiffTally = {
  /**
   * Adds one row that has a cached document. `scraped` is the row basic uses, and `merged` is the row advanced uses.
   */
  add(scraped: { [key: string]: unknown }, merged: { [key: string]: Value }): void
  /**
   * The shape that goes into the export event as is. It carries 0 and empty lists even when no cell differs, to tell
   * that apart from "not measured".
   */
  toProps(): {
    advanced_diff_cells: number
    advanced_diff_rows: number
    advanced_diff_columns: number
    advanced_diff_kinds: AdvancedDiffKind[]
  }
  /**
   * The summary to show on the screen. It counts the same cells, so `cells` equals `advanced_diff_cells` of
   * `toProps()`.
   */
  summarize(): AdvancedDiffSummary
}

export function createAdvancedDiffTally(): AdvancedDiffTally {
  let cells = 0
  let rows = 0
  const columns = new Set<string>()
  const kinds = new Set<AdvancedDiffKind>()
  // INFO: A Map keeps insertion order, so kinds with the same number of cells stay in order of first appearance (the
  // sort below is stable).
  const groups = new Map<
    AdvancedDiffKind,
    { cells: number; columns: Set<string>; example: AdvancedDiffGroup['example'] }
  >()

  return {
    add(scraped, merged) {
      let rowDiffers = false

      for (const [key, value] of Object.entries(scraped)) {
        const mergedValue = Object.hasOwn(merged, key) ? merged[key] : undefined

        if (mergedValue === undefined || isSameValue(value, mergedValue)) {
          continue
        }

        const kind = classifyAdvancedDiff(value, mergedValue)

        cells += 1
        rowDiffers = true
        columns.add(key)
        kinds.add(kind)

        const group = groups.get(kind)

        if (group) {
          group.cells += 1
          group.columns.add(key)
        } else {
          groups.set(kind, {
            cells: 1,
            columns: new Set([key]),
            example: { column: key, basic: value, advanced: mergedValue },
          })
        }
      }

      if (rowDiffers) {
        rows += 1
      }
    },
    summarize() {
      const list: AdvancedDiffGroup[] = []

      for (const [kind, group] of groups) {
        list.push({ kind, cells: group.cells, columns: [...group.columns], example: group.example })
      }

      list.sort((a, b) => b.cells - a.cells)

      return { cells, groups: list }
    },
    toProps() {
      return {
        advanced_diff_cells: cells,
        advanced_diff_rows: rows,
        advanced_diff_columns: columns.size,
        // Sent sorted, so that the same combination in another order does not become a different value in Mixpanel.
        advanced_diff_kinds: [...kinds].sort(),
      }
    },
  }
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
const DOCUMENT_REFERENCE = /^projects\/[^/]+\/databases\/[^/]+\/documents\//

/** @internal Exported only for tests. The kind of a cell whose two values have already been found to differ. */
export function classifyAdvancedDiff(scraped: unknown, merged: Value): AdvancedDiffKind {
  if (scraped === '') {
    return 'blank'
  }

  if (typeof merged === 'string') {
    if (ISO_TIMESTAMP.test(merged)) {
      return 'timestamp'
    }

    if (DOCUMENT_REFERENCE.test(merged)) {
      return 'reference'
    }

    return 'string'
  }

  if (Array.isArray(merged)) {
    return 'array'
  }

  // INFO: An integer above 2^53 (`JSON.rawJSON`) looks like a map with one key. It is a number, so it is `other`.
  if (merged !== null && typeof merged === 'object' && !isRawNumber(merged)) {
    return isGeoPoint(merged) ? 'geopoint' : 'map'
  }

  return 'other'
}

function isGeoPoint(value: object): boolean {
  const keys = Object.keys(value)
  const { latitude, longitude } = value as { latitude?: unknown; longitude?: unknown }

  return keys.length === 2 && typeof latitude === 'number' && typeof longitude === 'number'
}

/**
 * @internal Exported only for tests. Whether two values reach the file as the same data. The key order of a map is
 * ignored, and the order of an array counts (the order is the data).
 */
export function isSameValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }

  // INFO: Integers above 2^53 are compared by the text that goes into the file. basic cannot tell int64 from double, so
  // the double `1e20`, which the console draws as `100000000000000000000`, becomes a number kept as text in basic and a
  // JS number in advanced. The file is the same.
  if (isRawNumber(a) || isRawNumber(b)) {
    return JSON.stringify(a) === JSON.stringify(b)
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false
    }

    for (let index = 0; index < a.length; index += 1) {
      if (!isSameValue(a[index], b[index])) {
        return false
      }
    }

    return true
  }

  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }

  const aKeys = Object.keys(a)

  if (aKeys.length !== Object.keys(b).length) {
    return false
  }

  for (const key of aKeys) {
    if (
      !Object.hasOwn(b, key) ||
      !isSameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
    ) {
      return false
    }
  }

  return true
}
