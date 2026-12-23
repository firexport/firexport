import type { SaveData } from '../../type'
import type { JsQueryHttpRequest, JsQueryHttpResponse } from '../jsQuery/protocol'
import { answerOf, arrayOf, bodyOf, placeOfRequest } from '../jsQuery/wire'
import type { PipelineRun } from '../pipeline'
import { UNSENT_VALUE_KEY } from '../pipelineCells'
import { isSourceShapedRun } from '../pipelineShape'
import type { ValueObj } from '../value'
import { collectionShapeOf, isDatabaseName } from './shape'
import {
  SCHEMA_DOCUMENT_SAMPLE,
  forgetSchema,
  noteSchemaChildren,
  noteSchemaCollectionIds,
  noteSchemaDocuments,
  noteSchemaGroups,
} from './store'
import type { SchemaDocument } from './store'

// The **moments when the structure is collected** (2026-12-16, script stage 4). These are responses the console already
// receives, so Firexport makes no reads.
//
// | Moment                                                          | What it gives                                                            | Called from
// | Listen documents of the query builder and Panel view            | fields and types of the documents, paths                                 | saveData.tsx
// | Query builder run (`runQuery`)                                  | fields and types of the result documents, paths                          | runQuery.ts
// | The console's `listCollectionIds` (top level, under a document) | all top-level collections, names of the collections under that document  | bridge (`saveSchemaCollections`)
// | The console's `__kind__` query                                  | collection group IDs at every depth (parents unknown)                    | bridge (`saveSchemaCollections`)
// | Enterprise query editor run                                     | field names (values are in display form, so types at the top level only) | pipeline.ts
// | Script run (an export is its result)                            | fields and types of the received documents, paths, collection lists      | jsQuery/runner.ts
//
// None of them **throw**: the callers are paths that do other work, such as the cache and the read meter.

/**
 * The interceptor's collection ID messages (`postCollectionIds` and `postKindIds` in
 * entrypoints/interceptor/firestore.interceptor.ts). The bridge has no origin check, so messages from others reach this
 * point too. The shape is checked strictly, and anything else returns silently. The most a forged message can do is add
 * names that do not exist to the structure on this device (they may be included in a question, which the user reads in
 * the Gemini panel and sends).
 */
export const saveSchemaCollections: SaveData = (data, _ctx) => {
  try {
    const {
      firestoreCollectionIds,
      firestoreCollectionIdsDatabase,
      firestoreCollectionIdsParent,
      firestoreCollectionIdsComplete,
      firestoreKindIds,
      firestoreKindIdsDatabase,
    } = data ?? {}

    if (Array.isArray(firestoreCollectionIds) && isDatabaseName(firestoreCollectionIdsDatabase)) {
      const parent = typeof firestoreCollectionIdsParent === 'string' ? firestoreCollectionIdsParent : null

      if (parent !== null && (parent === '' || collectionShapeOf(parent) === parent)) {
        noteSchemaCollectionIds(firestoreCollectionIdsDatabase, parent, firestoreCollectionIds, {
          complete: firestoreCollectionIdsComplete === true,
        })
      }

      return
    }

    if (Array.isArray(firestoreKindIds) && isDatabaseName(firestoreKindIdsDatabase)) {
      noteSchemaGroups(firestoreKindIdsDatabase, firestoreKindIds)
    }
  } catch (e) {
    console.log(e)
  }
}

/**
 * The wire documents of Listen and runQuery (saveData.tsx, runQuery.ts). It looks at a sample from the start of
 * everything received, regardless of the decision to put them in the cache.
 */
export function noteWireDocuments(documents: readonly unknown[]): void {
  noteSchemaDocuments(documents as SchemaDocument[])
}

/**
 * A run of the Enterprise query editor (pipeline.ts). It looks only at the document results of a run that is Native and
 * whose results keep the shape of their source (only filtering, ordering and limiting: `isSourceShapedRun`). Results of
 * stages such as `select` or an aggregation are not fields of the collection. In a run rebuilt from the console's
 * display cells (`isFromCells`), values inside maps and arrays are text in display form, so only the top level is
 * looked at. The marker for a value the console did not send is skipped. For a run in MongoDB compatibility mode, that
 * database is not collected.
 */
export function notePipelineRunSchema(run: PipelineRun): void {
  try {
    if (run.isMongo === true) {
      forgetSchema(run.database)
      return
    }

    if (!run.ok || run.isMongo !== false || run.results === null || !isSourceShapedRun(run.stages)) {
      return
    }

    // A request whose stages could not be read (`[]`) passes `isSourceShapedRun` but may have been a `select`. Its
    // fields are added, but the reference point of the 30-day rule is not moved.
    noteSchemaDocuments(
      run.results.filter((result) => result.name !== null),
      {
        partial: run.stages.length === 0,
        ...(run.isFromCells === true ? { nested: false, skip: isUnsentValue } : {}),
      },
    )
  } catch (e) {
    console.log(e)
  }
}

function isUnsentValue(value: ValueObj): boolean {
  const fields = value.mapValue?.fields

  return fields !== undefined && Object.keys(fields).length === 1 && UNSENT_VALUE_KEY in fields
}

/**
 * The size limit of a script response body. A larger one is not looked at (so that reading the body once more does not
 * hold up the console). It is one chunk (8 MiB).
 */
export const SCRIPT_BODY_LIMIT = 8 * 1024 * 1024

/**
 * One request of a script and its response (jsQuery/runner.ts): looks at the documents and collection lists the user's
 * code received. Only for a 2xx, and only when the body is at most `SCRIPT_BODY_LIMIT`.
 *
 * - `runQuery` (a query, `get()`) · `batchGet` (`getAll`) · document GET · collection GET (`listDocuments`): documents.
 *   With a field mask (`select`) they hold only some of the fields, so the reference point of the 30-day rule is not
 *   moved. A collection GET is always like this (it receives only IDs).
 * - `listCollectionIds` (`listCollections()`): IDs of the collections under that document (or at the top level). If the
 *   top level arrived complete in one page, it counts as fully received.
 * - `executePipeline`: document results of a pipeline that keeps the shape of its source.
 */
export function noteScriptResponse(request: JsQueryHttpRequest, response: JsQueryHttpResponse): void {
  try {
    if (response.status < 200 || response.status >= 300 || response.body.length > SCRIPT_BODY_LIMIT) {
      return
    }

    const place = placeOfRequest(request)

    if (place === null) {
      return
    }

    const { rpc, segments } = place
    const path = segments.join('/')
    const method = request.method.toUpperCase()
    const body = answerOf(response)
    const requestBody = bodyOf(request)

    if (rpc === null) {
      if (method !== 'GET') {
        return
      }

      const isMasked = new URL(request.url).searchParams.has('mask.fieldPaths')

      if (segments.length % 2 === 0 && segments.length > 0) {
        noteSchemaDocuments([body as SchemaDocument], { partial: isMasked })
      } else {
        // A collection GET is the SDK's `listDocuments()`: it receives only IDs through an empty mask (an empty mask is
        // not in the URL). It always counts as holding only some of the fields.
        noteSchemaDocuments(arrayOf(body?.documents) as SchemaDocument[], { partial: true })
      }

      return
    }

    switch (rpc) {
      case 'runQuery': {
        const documents = arrayOf(body)
          .slice(0, SCHEMA_DOCUMENT_SAMPLE)
          .flatMap((element) => {
            const document = (element as { document?: unknown } | null)?.document

            return document !== null && typeof document === 'object' ? [document as SchemaDocument] : []
          })

        noteSchemaDocuments(documents, { partial: requestBody?.structuredQuery?.select !== undefined })
        return
      }

      case 'batchGet': {
        const documents = arrayOf(body)
          .slice(0, SCHEMA_DOCUMENT_SAMPLE)
          .flatMap((element) => {
            const found = (element as { found?: unknown } | null)?.found

            return found !== null && typeof found === 'object' ? [found as SchemaDocument] : []
          })

        noteSchemaDocuments(documents, { partial: requestBody?.mask !== undefined })
        return
      }

      case 'listCollectionIds': {
        const ids = arrayOf(body?.collectionIds)
        const isComplete =
          path === '' && typeof requestBody?.pageToken !== 'string' && typeof body?.nextPageToken !== 'string'

        noteSchemaChildren(`projects/${place.projectId}/databases/${place.databaseId}`, path, ids, {
          complete: isComplete,
        })
        return
      }

      case 'executePipeline': {
        const stages = arrayOf(requestBody?.structuredPipeline?.pipeline?.stages).map((stage) =>
          String((stage as { name?: unknown } | null)?.name ?? ''),
        )

        if (stages.length === 0 || !isSourceShapedRun(stages)) {
          return
        }

        const documents = arrayOf(body)
          .flatMap((element) => arrayOf((element as { results?: unknown } | null)?.results))
          .slice(0, SCHEMA_DOCUMENT_SAMPLE)
          .filter((result) => typeof (result as { name?: unknown } | null)?.name === 'string')

        noteSchemaDocuments(documents as SchemaDocument[])
        return
      }

      default:
        return
    }
  } catch (e) {
    console.log(e)
  }
}
