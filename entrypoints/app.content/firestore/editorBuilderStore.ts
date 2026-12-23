import type { BuilderQuery, EditorDialect, SourceKind } from './editorQuery'
import { normalizeSourcePath } from './editorQuery'
import type { PipelineRun } from './pipeline'
import type { FieldInfo } from './pipelineFields'
import type { InsertedOutput } from './pipelineShape'

// The **per-database session** of the query editor builder (2026-09-25): the query the form holds, the field and
// collection choices, and the shape of the last inserted text.
//
// The builder does not read the editor text (fourth version: the editor text is the original of the query, and the
// builder only generates text), so the form keeps **its own state** here. Closing and reopening the builder shows the
// form as the user left it, not the editor text. When the database changes, the console redraws the whole editor
// (measured 2026-09-24) and the gate attaches the button anew at that point; if this were React state, redrawing the
// editor alone would lose the form. It is kept in the module and not in storage, because the query is user data.
// Closing the tab or refreshing discards it.
//
// The fifth version (2026-09-26) removed the **mode** that existed until the fourth (the per-editor Builder that the
// `Code | Builder` toggle switched on and off; this module held it because the toggle and the form in the editor's
// place were different React roots). The builder is now a dialog opened by a button, and whether it is open is state of
// that component. Nothing opens by itself (the console's default screen stays as it is, by design), and nothing keeps
// it open.

export type EditorBuilderSession = {
  /** The query the form holds. null if the builder has not been opened for this database yet. */
  query: BuilderQuery | null
  /**
   * The form's dialect. If the last run tells it, that; otherwise the one detected from the page's view switch
   * (`detectEditorDialect` of consoleEditor). It is detected again each time the builder opens. null means not detected
   * yet.
   */
  dialect: EditorDialect | null
  /**
   * The fields gathered per source: the fields the first card receives (`sourceKeyOf`, `sourceInput` of pipelineShape).
   * If a source has none besides the document ID, the field controls are inputs. Only the last run per database is kept
   * (pipeline.ts), so the fields are gathered here, also from runs made while the builder was closed (as long as the
   * button is attached; `BuilderForm.refreshFields` of EditorBuilder.tsx). Runs that changed the shape of the result
   * (stages such as `select` and `aggregate` in a Native request; for Mongo, the result of the last inserted text,
   * `insertedOutput`) are not gathered, because that result is not the source's field list.
   */
  fields: Map<string, FieldInfo[]>
  /**
   * If the query put in by the last `Insert into editor` changes the shape of the result (selected fields, removed
   * fields, summary, distinct values, array unnesting), the fields its result will have (`insertedOutputOf` of
   * pipelineShape: the names, and the names added on top of an unknown source). null if it does not. The request of a
   * Mongo run is a single `iql` holding the editor text as is, so the stages are not visible, and the inserted text is
   * the closest guess for that run. If all fields of the result (other than `_id`) are among these names, or an added
   * name is in the result, nothing is learned from that run (`isInsertedOutputRun` of pipelineShape). This extends the
   * fourth version's `insertedFields` (only the inserted Fields) to the card list. The form's **current** cards are not
   * considered: until an insert, the form has nothing to do with the editor. Native is decided by the stage names of
   * the request, so it does not use this.
   */
  insertedOutput: InsertedOutput | null
  /**
   * The last run scanned, and the sources whose fields were gathered from it (or for which it was decided not to
   * gather), so that the same run is not scanned again (a result can have thousands of rows). Only one run is held:
   * holding a run per source would keep the results of old runs that pipeline.ts discarded until the tab is closed.
   */
  scannedRun: PipelineRun | null
  scannedSources: Set<string>
  /**
   * The collection paths seen in this database: the choices of the source control (select). Gathered from the explorer
   * (the root's list, and where it points), the result documents of the last run (root collections only;
   * `collectionsOfRun` of pipelineFields.ts), and the sources inserted into the editor while the source control is a
   * select (`BuilderForm.insert` of EditorBuilder.tsx). When empty, the source control is an input. **Typing never adds
   * to it**: a half-typed name (`fx_b`) must not pile up as a choice (third version). So a source typed in the input is
   * not added even when inserted (`isPathTyped`). A collection group's ID is not a path, so it does not go here
   * (`knownGroupIds`).
   */
  knownPaths: Set<string>
  /**
   * Whether the current value of the source control was typed in an input. Noted **at the time of typing**: when it was
   * decided by the list at insert time, and the explorer had filled the list in between, a half-typed name (`fx_ty`)
   * stayed as a choice (2026-09-25, third review). false for a source picked in the select or suggested by the
   * explorer.
   */
  isPathTyped: boolean
  /**
   * The collection group IDs seen in this database: choices added to the last segments of `knownPaths` when the source
   * control is a collection group. Gathered from subcollection results of the last run. They are not paths, so they are
   * not mixed into `knownPaths`; if they were, a group ID would appear as if it were a root collection.
   */
  knownGroupIds: Set<string>
  /**
   * The collection list at the explorer's root, as last seen and in the explorer's order. It comes first in the
   * choices, in this order.
   */
  rootCollections: string[]
  /**
   * Keys of the condition rows whose type the user picked. Changing the field does not change the type of these rows by
   * a guess.
   */
  typedFilters: Set<string>
  /**
   * The value before the rewrite, for condition rows whose value control was rewritten while guessing the type on a
   * field change (boolean to `true`, timestamp to ISO). When the next field changes the guess again, it is fitted again
   * from this value; without it, merely passing through the field control with the keyboard left the typed value as
   * `true` (2026-09-25 review). Cleared when the user touches the row's value, type or operator.
   */
  inferredValues: Map<string, string>
}

const sessions = new Map<string, EditorBuilderSession>()

/**
 * The session of this database (the value of `readDatabasePrefix`, or `''` if it cannot be read). Created if there is
 * none.
 */
export function editorBuilderSession(databaseKey: string): EditorBuilderSession {
  const existing = sessions.get(databaseKey)

  if (existing) {
    return existing
  }

  const session: EditorBuilderSession = {
    query: null,
    dialect: null,
    fields: new Map(),
    insertedOutput: null,
    scannedRun: null,
    scannedSources: new Set(),
    knownPaths: new Set(),
    isPathTyped: false,
    knownGroupIds: new Set(),
    rootCollections: [],
    typedFilters: new Set(),
    inferredValues: new Map(),
  }

  sessions.set(databaseKey, session)

  return session
}

/**
 * The key under which field suggestions are gathered. A collection and a collection group read different documents even
 * with the same path.
 */
export function sourceKeyOf(source: { kind: SourceKind; path: string }, dialect: EditorDialect): string {
  return `${dialect}:${source.kind}:${source.kind === 'database' ? '' : normalizeSourcePath(source.path)}`
}

/**
 * Merges the gathered fields with the newly seen ones (sorted by name). If the type of a field differs between runs, no
 * guess is made (null); this is the rule `fieldsOfRun` applies within one result.
 */
export function mergeFields(known: FieldInfo[], seen: FieldInfo[]): FieldInfo[] {
  const types = new Map<string, FieldInfo['type']>()

  for (const field of known) {
    types.set(field.name, field.type)
  }

  for (const field of seen) {
    if (!types.has(field.name)) {
      types.set(field.name, field.type)
    } else if (types.get(field.name) !== field.type) {
      types.set(field.name, null)
    }
  }

  const merged: FieldInfo[] = []

  for (const [name, type] of types) {
    merged.push({ name, type })
  }

  return merged.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** Adds one collection path to the choices of the source control (`knownPaths`). True if the path is new. */
export function rememberCollectionPath(session: EditorBuilderSession, path: string): boolean {
  const trimmed = normalizeSourcePath(path)

  if (trimmed === '' || session.knownPaths.has(trimmed)) {
    return false
  }

  session.knownPaths.add(trimmed)

  return true
}

/**
 * Adds one collection group ID to the choices of the source control for a collection group (`knownGroupIds`). Anything
 * containing `/` is not an ID and is not added.
 */
export function rememberGroupId(session: EditorBuilderSession, id: string): boolean {
  const trimmed = id.trim()

  if (trimmed === '' || trimmed.includes('/') || session.knownGroupIds.has(trimmed)) {
    return false
  }

  session.knownGroupIds.add(trimmed)

  return true
}

/** @internal For tests only. Not called at runtime. */
export function resetEditorBuilderStore(): void {
  sessions.clear()
}
