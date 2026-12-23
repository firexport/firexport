import { parseQuery } from '../../../../utils/consoleQuery'
import { NO_QUERY_SHAPE } from './aggregate'
import type { QueryShape } from './aggregate'

// What the query tells us (2026-12-15, result charts): the intent signal for the rule suggestions.
//
// - **Query builder**: reads the first ordering and the limit from the `query` text of the URL (the grammar in
//   utils/consoleQuery.ts). A descending order together with a limit means the query is after a ranking, and in a
//   result that reached the limit, the value at the cut-off end of the ordered field is only partly covered.
// - **Query editor**: reads only the stage names of the run record (`PipelineRun.stages` in pipeline.ts). If there is
//   an aggregation stage (`aggregate`, `distinct`), the result is already aggregated. The arguments of the sort and
//   limit stages are not read, because their shape was never measured. For a MongoDB compatibility run (`iql`) the
//   query is one block of text, so nothing is known.
//
// If it cannot be read, it is 'unknown' (`NO_QUERY_SHAPE`), never a guess. Does not throw.

/** The `query` text of the query builder's URL → the ordering and the limit. */
export function queryShapeOfBuilder(query: string | null): QueryShape {
  if (query === null || query === '') {
    return NO_QUERY_SHAPE
  }

  const clauses = parseQuery(query)

  if (clauses === null) {
    return NO_QUERY_SHAPE
  }

  let orderBy: QueryShape['orderBy'] = null
  let limit: number | null = null

  for (const clause of clauses) {
    if (clause.kind === 'orderBy' && orderBy === null) {
      const direction = clause.direction === 'DESC' ? 'desc' : clause.direction === 'ASC' ? 'asc' : null

      if (direction !== null) {
        orderBy = { field: clause.field, direction }
      }
    } else if (clause.kind === 'limit' && limit === null && /^\d+$/.test(clause.value)) {
      limit = Number(clause.value)
    }
  }

  return { orderBy, limit, isAggregated: false }
}

/** The names of the stages that give an already aggregated result (the names sent in the request). */
const AGGREGATING_STAGES = new Set(['aggregate', 'distinct'])

/** The stage names of an editor run record → whether the result is already aggregated. */
export function queryShapeOfStages(stages: readonly string[]): QueryShape {
  return stages.some((stage) => AGGREGATING_STAGES.has(stage))
    ? { ...NO_QUERY_SHAPE, isAggregated: true }
    : NO_QUERY_SHAPE
}
