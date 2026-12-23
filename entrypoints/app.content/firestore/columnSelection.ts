// The fields that the user turned off in the console's column picker (2026-10-10).
//
// **The export leaves the fields turned off in the column picker of the console's result table (its "show or hide
// columns" control) out of the whole file** (by design: followed by default and announced with a menu tag). There is no
// dialog of our own; the choice the user has already made in the console is used.
//
// **The choice is computed and not read from the screen.** The picker's list is in the DOM only while the overlay is
// open, and the console resets the choice when the page changes or the query runs again. But the console's default
// state is fixed: it lists the union of the fields of that page's rows with the default `sort()` and **turns the first
// 49 on** (console bundle, measured on `fx_wide`). The fields of those documents are in the cache (in basic too: it is
// the same cache the checks and advanced_diff use):
//
//   fields turned off = (fields that would be on by default) − (columns drawn in the table now)
//
// And it is **computed once at the moment of the click and applied to every page**, so it does not matter that the
// console resets the choice while paging (useApp.tsx).
//
// - **It is "leave out what is turned off", not "only what is turned on".** Fields that were not on that page (they
//   exist only on later pages) and fields beyond the 49th were not turned off by the user, so they are not left out.
//   advanced fills them from the cache (merge.ts), and in basic the card says that they are missing
//   (ui/ExportNotice.tsx).
// - **When it is unknown, it is not followed.** If even one row of that page has no cache, the union is unknown and the
//   limit of 49 becomes uncertain. The result is then `null` and everything is exported as before. Exporting too much
//   is better than leaving out the wrong thing.
// - **A column with a mismatched name** (`"suspended"` from a table whose header could not be read in its original
//   form, and `"suspended "` in the cache) does not count as turned off, the same rule as hiddenFieldNames in merge.ts.

import { collapseSpaces } from './merge'
import type { CachedDocument } from './store'
import { documentKeyFor, normalizeCollectionPath, readDatabasePrefix, scrapTable } from './util'

/**
 * The number of fields the console's result table turns on by default (`selected: e<49` in the console bundle,
 * 2026-10-10). If the console changes it, this number is wrong.
 */
export const CONSOLE_DEFAULT_FIELD_COUNT = 49

/**
 * Computes the fields the user turned off from the scraped rows of one page and the cache (see the header comment), in
 * the order of the console (the default `sort()`). `null` when there are no rows or a row has no cache.
 */
export function userHiddenFields({
  rows,
  cache,
  databasePrefix,
  scopeType,
  collectionPath,
}: {
  rows: Array<{ [key: string]: unknown }>
  cache: { [name: string]: CachedDocument }
  databasePrefix: string | null
  scopeType: string
  collectionPath: string
}): string[] | null {
  if (rows.length === 0) {
    return null
  }

  const visible = new Set<string>()
  const fields = new Set<string>()

  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (key !== 'Document ID') {
        visible.add(key)
      }
    }

    const { key } = documentKeyFor({ databasePrefix, scopeType, collectionPath, documentId: row['Document ID'] })
    const document = key !== null && Object.hasOwn(cache, key) ? cache[key] : undefined

    if (!document) {
      return null
    }

    for (const field of Object.keys(document.fields)) {
      fields.add(field)
    }
  }

  const unmatched = new Set<string>()

  for (const key of visible) {
    if (!fields.has(key)) {
      unmatched.add(collapseSpaces(key))
    }
  }

  // A document field named `Document ID` is never turned off: leaving it out would leave out the ID column. It still
  // counts among the first 49, as it does for the console.
  return [...fields]
    .sort()
    .slice(0, CONSOLE_DEFAULT_FIELD_COUNT)
    .filter((field) => field !== 'Document ID' && !visible.has(field) && !unmatched.has(collapseSpaces(field)))
}

/**
 * The fields the user turned off on the current screen (one page of the query builder's result table). `null` when the
 * table cannot be read or the answer is unknown. **It is synchronous**: it is called before the first await of the
 * handler of the export click (the save dialog of a streamed write has to be the first await).
 */
export function readUserHiddenFields(cache: { [name: string]: CachedDocument }): string[] | null {
  try {
    const url = new URL(location.href)

    return userHiddenFields({
      rows: scrapTable(),
      cache,
      databasePrefix: readDatabasePrefix(url),
      scopeType: url.searchParams.get('scopeType') ?? 'collection',
      collectionPath: normalizeCollectionPath(url.searchParams.get('scopeName') ?? '/'),
    })
  } catch {
    return null
  }
}
