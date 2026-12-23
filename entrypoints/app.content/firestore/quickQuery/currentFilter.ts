import type { QuickFilter, QuickOp, QuickQuery, QuickSort } from '../../../../utils/quickQuery'
import { QUICK_OPS } from '../../../../utils/quickQuery'
import { readEditorText } from '../consoleEditor'
import { DEFAULT_LIMIT, normalizeSourcePath } from '../editorQuery'
import type { CompleteQuery, EditorDialect, Scalar } from '../editorQuery'
import { quickFilterOf, quickShapeOfBuilderText } from './encode'
import type { QuickScalar } from './encode'

// "Save current filter" (2026-12-11). Reads **the filter applied right now** in that place in the shape of a quick
// query. The form does the saving (it opens the new quick query form filled with those conditions;
// `startCreateQuickQuery` in dialogHost.tsx). If it cannot be read or nothing is applied, this is null and the button
// does not appear.
//
// - Panel view: the form of the filter card (`readPanelFilter` in panelFilter.ts).
// - Query builder: `query` in the URL, which is the last query that ran (the console writes to the URL only when it
//   runs, so this is not the fields that were edited but not run). The grammar is in the header comment of
//   utils/consoleQuery.ts, and the reading is `quickShapeOfBuilderText` in encode.ts.
// - Editor: only when the text of the editor is **exactly what we put there**, that is, text inserted by a quick query
//   or the natural language field (run.ts) or by the editor builder (EditorBuilder.tsx). Text written by the user is
//   not read, for the same reason that the editor builder dropped its reading side in the fourth version (the header
//   comment of editorQuery.ts). If even one character was changed after the insert, the button does not appear.

export type CurrentFilter = Pick<QuickQuery, 'filters' | 'sorts' | 'limit'>

/** The current filter of the query builder: `query` in the URL. Null if there is no scope (`scopeName`). */
export function builderCurrentFilter(url: URL): CurrentFilter | null {
  const raw = url.searchParams.get('query')

  if (!raw || !url.searchParams.get('scopeName')) {
    return null
  }

  // The console decodes `query` one more time when it reads it (`builderUrlWith` in encode.ts; measured 2026-10-27). If
  // it does not decode, the text is read as it is.
  return quickShapeOfBuilderText(unescapeOnce(raw)) ?? quickShapeOfBuilderText(raw)
}

function unescapeOnce(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * The text we put into the editor and its shape: only the last one for each database (`readDatabasePrefix`). A refresh
 * forgets it (the same lifetime as the session of the editor builder).
 */
type EditorWrite = { text: string; filter: CurrentFilter; collection: string; dialect: EditorDialect }

const editorWrites = new Map<string, EditorWrite>()

/**
 * Text was put into the editor: by a quick query or the natural language field (run.ts), or by the editor builder. For
 * a query that a quick query cannot hold (`filter` is null), the earlier record is deleted.
 */
export function rememberEditorWrite(
  databaseKey: string,
  write: { text: string; filter: CurrentFilter | null; collection: string; dialect: EditorDialect },
): void {
  if (write.filter === null || (write.filter.filters.length === 0 && write.filter.sorts.length === 0)) {
    editorWrites.delete(databaseKey)
    return
  }

  editorWrites.set(databaseKey, { ...write, filter: write.filter, collection: normalizeSourcePath(write.collection) })
}

/**
 * The current filter of the editor: only when the text of the editor is exactly the last text inserted in this database
 * and the collection and dialect are the same (see the header comment). Whitespace at the end of a line is ignored.
 */
export function editorCurrentFilter(
  databaseKey: string,
  collection: string,
  dialect: EditorDialect,
): CurrentFilter | null {
  const write = editorWrites.get(databaseKey)

  if (write === undefined || write.dialect !== dialect || write.collection !== normalizeSourcePath(collection)) {
    return null
  }

  const read = readEditorText()

  return read.ok && sameText(read.text, write.text) ? write.filter : null
}

function sameText(a: string, b: string): boolean {
  const flat = (text: string) =>
    text
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n')
      .trim()

  return flat(a) === flat(b)
}

/**
 * Turns the query of the editor builder into the shape of a quick query: when the source is one collection and the
 * cards are only conditions (all AND), sort and limit, with at most one of each. The operators must be those of quick
 * queries, and the values only string, number, boolean or null. Otherwise null ("Save current filter" does not appear
 * for that text).
 */
export function currentFilterOfComplete(query: CompleteQuery): CurrentFilter | null {
  if (query.source.kind !== 'collection') {
    return null
  }

  const filters: QuickFilter[] = []
  const sorts: QuickSort[] = []
  let limit: number | undefined
  const seen = new Set<string>()

  for (const stage of query.stages) {
    if (seen.has(stage.kind)) {
      return null
    }

    seen.add(stage.kind)

    if (stage.kind === 'where') {
      if (stage.match !== 'all' && stage.filters.length > 1) {
        return null
      }

      for (const filter of stage.filters) {
        const op = quickOpOf(filter.op)
        const values = op === null ? null : quickScalars(filter.values)
        const quick = op === null || values === null ? null : quickFilterOf(filter.field, op, values)

        if (quick === null) {
          return null
        }

        filters.push(quick)
      }
    } else if (stage.kind === 'sort') {
      sorts.push(...stage.orderings.map(({ field, direction }) => ({ field, direction })))
    } else if (stage.kind === 'limit') {
      limit = String(stage.count) === DEFAULT_LIMIT ? undefined : stage.count
    } else {
      return null
    }
  }

  return limit === undefined ? { filters, sorts } : { filters, sorts, limit }
}

function quickOpOf(op: string): QuickOp | null {
  return (QUICK_OPS as readonly string[]).includes(op) ? (op as QuickOp) : null
}

function quickScalars(values: Scalar[]): QuickScalar[] | null {
  const scalars: QuickScalar[] = []

  for (const value of values) {
    switch (value.type) {
      case 'string':
        scalars.push({ type: 'string', text: value.value })
        break
      case 'number':
        scalars.push({ type: 'number', text: value.raw })
        break
      case 'boolean':
        scalars.push({ type: 'boolean', text: String(value.value) })
        break
      case 'null':
        scalars.push({ type: 'null', text: '' })
        break
      default:
        return null
    }
  }

  return scalars
}

/**
 * The conditions with the asked values filled in: the shape of the text that the quick query ran with (for an asked
 * field, the value typed that time becomes the value of the condition). `asked` is in the order of the asked
 * conditions.
 */
export function filledFilters(filters: QuickFilter[], asked: string[]): QuickFilter[] {
  let askedIndex = 0

  return filters.map((filter) => {
    if (filter.ask !== true) {
      return filter
    }

    const value = asked[askedIndex] ?? ''

    askedIndex += 1

    return { field: filter.field, op: filter.op, type: filter.type, value }
  })
}
