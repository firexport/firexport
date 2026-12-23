import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type {
  DragEvent as ReactDragEvent,
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  Ref,
} from 'react'

import { useMessages } from '../../../utils/i18n/current'
import type { Messages } from '../../../utils/i18n/messages/en'
import { AddIcon, ArrowDownIcon, ArrowUpIcon, CloseIcon, DragIndicatorIcon, ErrorIcon } from '../ui/icons'
import { handleDialogEscape, isComposing, leaveFocusedControl, showDialog, useScrimClose } from '../ui/dialog'
import { FirexportLogo } from '../ui/FirexportLogo'
import { allowInProject } from '../plan/projectPlan'
import { trackConsoleTool, trackUiView } from '../views'
import {
  detectEditorDialect,
  focusEditor,
  isConsoleDark,
  isMacPlatform,
  readExplorerCollections,
  readExplorerPath,
  writeEditorText,
} from './consoleEditor'
import {
  editorBuilderSession,
  mergeFields,
  rememberCollectionPath,
  rememberGroupId,
  sourceKeyOf,
} from './editorBuilderStore'
import type { EditorBuilderSession } from './editorBuilderStore'
import { queryCode } from './editorCode'
import {
  AGGREGATE_FNS,
  DOCUMENT_ID_FIELD,
  FILTER_OPS,
  MONGO_ID_FIELD,
  STAGE_KINDS,
  VALUE_TYPE_LABELS,
  checkStages,
  completeQuery,
  defaultQuery,
  filterIssue,
  insertStage,
  isFieldNameFor,
  joinList,
  moveStage,
  newAggregate,
  newFilter,
  newOrdering,
  newStage,
  normalizeSourcePath,
  opsFor,
  parseScalar,
  sampleUnitsFor,
  sourceIssue,
  sourceKindsFor,
  splitList,
  stageDescription,
  valueTypesFor,
} from './editorQuery'
import type {
  AggregateFn,
  BuilderAggregate,
  BuilderFilter,
  BuilderQuery,
  BuilderSort,
  BuilderSource,
  BuilderStage,
  BuilderStageOf,
  EditorDialect,
  FilterOp,
  SampleUnit,
  SortDirection,
  SourceKind,
  StageCheck,
  StageIssue,
  StageKind,
  ValueType,
} from './editorQuery'
import { latestPipelineRun } from './pipeline'
import type { PipelineRun } from './pipeline'
import { collectionsOfRun, fieldsBySource, fieldsOfRun } from './pipelineFields'
import type { FieldInfo } from './pipelineFields'
import { fieldFlow, insertedOutputOf, isInsertedOutputRun, isSourceShapedRun, sourceInput } from './pipelineShape'
import type { StageInput } from './pipelineShape'
import { currentFilterOfComplete, rememberEditorWrite } from './quickQuery/currentFilter'
import { readDatabasePrefix } from './util'

// The **builder** of the Enterprise query editor (2026-09-25): makes a query through a GUI. What was decided:
//
// 1. **The button that opens it, and the dialog** (fifth version, 2026-09-26). One `Query builder` button
//    (`EditorBuilderButton`) sits in the button row of the editor card, next to the console's `Save`. Clicking it opens
//    the form as a **dialog** (`showModal()` of `<dialog>`: it is in the top layer, so the console's stacking contexts
//    and `overflow: hidden` do not clip it, it covers the page, and Tab cycles inside it). Closing it leaves the
//    console exactly as it was. The `Code | Builder` toggle and the form in the editor's place (drawn there while
//    hiding CodeMirror), which lasted until the fourth version, were removed. **Nothing opens by itself**: it opens
//    only when the button is clicked (we do not change the console's default screen, a rule since the second version
//    that stays in force). Whether it is open is state of this component and is not kept anywhere.
// 2. **The builder is a code generator** (fourth version; running happens on the code side). The editor text is the
//    original, and the builder does not read it. The form holds its own state (the session in editorBuilderStore.ts),
//    so closing and reopening shows the form as it was left. The preview is always visible, and nothing goes into the
//    editor until `Insert into editor` is clicked (a single paste, so one undo step). Inserting closes the dialog and
//    moves focus to the editor. The builder runs nothing and has no run shortcut. The fourth version's review had added
//    'clicking the console's Run while in the builder goes back to Code'; the dialog now serves that purpose, because
//    the Run button cannot be clicked while the dialog is open, and closing it shows the editor text as is.
// 3. **A query is a source plus a list of stages** (fifth version). One card is one stage, and the order of the cards
//    is the order in the text (the shape of MongoDB Compass's aggregation builder). `+ Add stage` adds a card, and the
//    order is changed by dragging the handle or with the up and down buttons. The fields each card receives are the
//    ones the previous card puts out (pipelineShape.ts: after a summary only the group-by fields and aliases remain,
//    and so on). Stages that need expressions are not in the form; write them in Code (better to say it is not
//    supported than to support it halfway).
// 4. The same form serves both dialects (the Native pipeline syntax, and MongoDB-compatible `find` and `aggregate`).
//    Free users can use it too, but since 2026-12-13 only in the active project (`allowInProject` in
//    plan/projectPlan.ts).
//
// **The source (collection) and the fields are a control to pick from (select) when the list is known, and one to type
// in (input) when it is not** (`NameControl`, second and third versions: instead of asking the user to run something
// once, it accepts typing through an input, and becomes a select from the moment the list is known). For fields this is
// decided per card: if the fields that card receives are known, it is a select. The choices are gathered only from what
// has already been seen. Collections come from the explorer, run results, and sources picked in a select and inserted
// (`knownPaths`; collection group IDs are in `knownGroupIds`). Fields come from the results the user ran
// (pipelineFields.ts), passed down the card list (pipelineShape.ts). **We never make the user do something just to fill
// a list.** The builder does not run anything on its own either.
//
// While the button is attached, a loop that runs every 500ms (`BuilderForm.tick`) watches what the console does not
// announce: the runs the user makes (it learns fields from them, even with the dialog closed; since the fifth version
// most runs happen in Code with the dialog closed), the explorer's collections and the console theme, and the database
// in the URL (if it changes while the dialog is open, the dialog closes). It does not look at the editor text.
//
// Analytics (`editor_builder` of `ui_view` on every open, `editor_builder` of `console_tool` on every insert) carry
// only **what was done on which screen**. Field names, values, paths and editor text are not sent: all of that is user
// data.
//
// **The text follows the console's language** (`builder` in utils/i18n, 2026-09-27). The generated query text, the
// operator symbols and `Document ID` stay as they are.

const TICK_INTERVAL_MS = 500

type Screen = 'firestore_editor' | 'firestore_mongo'

/**
 * Keys that move the picked row in a closed select (Chrome, Firefox). A character key goes to the row that starts with
 * that character (type-ahead).
 */
const PICK_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])

/**
 * Whether this key moves the row of a closed select. Not when a modifier key (other than Shift) is held or an IME is
 * composing. Space is the key that opens the list.
 */
function isPickKey(event: ReactKeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey || isComposing(event)) {
    return false
  }

  return PICK_KEYS.has(event.key) || (event.key.length === 1 && event.key !== ' ')
}

function currentDatabaseKey(): string {
  return readDatabasePrefix(new URL(location.href)) ?? ''
}

/**
 * Turns where the explorer points into a source path. The explorer can also be inside a document (an even number of
 * segments); then it is that document's collection (the console rejects `.collection("fx_basic/b1")`). Mongo has single
 * collections only, so it is the first segment.
 */
function explorerSourcePath(dialect: EditorDialect): string | null {
  const path = readExplorerPath()

  if (path === null) {
    return null
  }

  const segments = path.split('/')

  if (dialect === 'mongo') {
    return segments[0] || null
  }

  return (segments.length % 2 === 1 ? segments : segments.slice(0, -1)).join('/') || null
}

function idFieldOf(dialect: EditorDialect): string {
  return dialect === 'mongo' ? MONGO_ID_FIELD : DOCUMENT_ID_FIELD
}

/**
 * A new form: the collection the explorer points at and one `Limit` 100 card (only a suggestion; the editor stays as it
 * is until an insert).
 */
function freshQuery(dialect: EditorDialect): BuilderQuery {
  return defaultQuery(explorerSourcePath(dialect) ?? '')
}

/**
 * The editor text the form's query becomes. The preview and `Insert into editor` use the same text. null when it cannot
 * become text (the source is unusable).
 */
function codeOf(query: BuilderQuery, dialect: EditorDialect): string | null {
  const complete = completeQuery(query, dialect)

  return complete === null ? null : queryCode(complete, dialect)
}

function screenOf(dialect: EditorDialect): Screen {
  return dialect === 'mongo' ? 'firestore_mongo' : 'firestore_editor'
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

/** The first control of that card (`data-focus`). Adding a new card moves focus there. */
function firstFocusOf(stage: BuilderStage): string {
  switch (stage.kind) {
    case 'where':
      return stage.filters[0] === undefined ? `add-row:${stage.id}` : `filter-field:${stage.filters[0].id}`
    case 'sort':
      return stage.orderings[0] === undefined ? `add-row:${stage.id}` : `sort-field:${stage.orderings[0].id}`
    case 'summarize':
      return stage.aggregates[0] === undefined ? `add-row:${stage.id}` : `aggregate-fn:${stage.aggregates[0].id}`
    case 'offset':
    case 'limit':
    case 'sample':
      return `value:${stage.id}`
    case 'select':
    case 'remove':
    case 'distinct':
      return `fields:${stage.id}`
    case 'unnest':
      return `unnest-field:${stage.id}`
  }
}

/**
 * The control with the problem (`data-focus`). Used when Insert goes to the first problem instead of inserting, and to
 * turn that control red.
 */
function issueKeyOf(stageId: string, issue: StageIssue): string {
  switch (issue.control) {
    case 'filter_field':
      return `filter-field:${issue.rowId}`
    case 'filter_value':
      return `filter-value:${issue.rowId}`
    case 'sort_field':
      return `sort-field:${issue.rowId}`
    case 'aggregate_field':
      return `aggregate-field:${issue.rowId}`
    case 'add_row':
      return `add-row:${stageId}`
    case 'group_by':
      return `group-by:${stageId}`
    case 'fields':
      return `fields:${stageId}`
    case 'value':
      return `value:${stageId}`
    case 'sample_unit':
      return `sample-unit:${stageId}`
    case 'unnest_field':
      return `unnest-field:${stageId}`
    case 'unnest_alias':
      return `unnest-alias:${stageId}`
    case 'unnest_index':
      return `unnest-index:${stageId}`
  }
}

/**
 * The form's state and actions (the rules are in the header comment). All state lives in the session
 * (editorBuilderStore.ts); this class holds only what it picks up from the console (explorer, runs, theme) and the
 * insert into the editor. That way the session survives when the console redraws the editor and the button is attached
 * anew. On a change it redraws the screen through `onChange`. The screen (`EditorBuilderButton`, `BuilderDialog`) only
 * calls this and draws.
 */
class BuilderForm {
  databaseKey: string
  session: EditorBuilderSession
  /** Whether the console uses the dark theme; sets the dialog's `color-scheme`. */
  isDark: boolean
  /**
   * The last `Insert into editor` could not write to the editor (there is no editor, or the read-back did not match).
   * The dialog's footer says so in one line. Cleared by the next Insert and on reopening. Not set when the read-back
   * was only partial and we cannot tell whether the text went in (`unverified`): then the dialog closes and shows the
   * editor.
   */
  isInsertFailed = false

  private readonly host: Element
  private readonly onChange: () => void

  constructor(host: Element, onChange: () => void) {
    this.host = host
    this.onChange = onChange
    this.databaseKey = currentDatabaseKey()
    this.session = editorBuilderSession(this.databaseKey)
    this.isDark = isConsoleDark()
  }

  lastRun(): PipelineRun | undefined {
    return this.databaseKey === '' ? undefined : latestPipelineRun(this.databaseKey)
  }

  /**
   * The form's dialect. If the last run tells it, always that; otherwise the one detected once and kept
   * (`detectEditorDialect` of consoleEditor).
   */
  dialect(): EditorDialect {
    const isMongo = this.lastRun()?.isMongo

    if (typeof isMongo === 'boolean' || this.session.dialect === null) {
      this.session.dialect = detectEditorDialect(isMongo)
    }

    return this.session.dialect
  }

  screen(): Screen {
    return screenOf(this.dialect())
  }

  /**
   * Opens the dialog (the user clicked the button). It neither reads nor writes the editor; the form is whatever this
   * database's session holds.
   */
  open(): void {
    this.isInsertFailed = false

    // The URL changed to another database while the dialog was closed (the console reused the editor element; the loop
    // has probably moved already). This button the user clicked belongs to the current database, so move to that
    // session before starting.
    const key = currentDatabaseKey()

    if (key !== this.databaseKey) {
      this.moveToDatabase(key)
    }

    // Detect the dialect again on every open, so that for a database that has never been run we do not hold on to a
    // detection made while the page was only partly drawn.
    this.session.dialect = null

    if (this.session.query === null) {
      this.session.query = freshQuery(this.dialect())
      this.session.isPathTyped = false
    }

    this.refreshHints()
    this.refreshFields()
    this.onChange()
  }

  /**
   * Runs every 500ms (see the header comment), even with the dialog closed. If the database changed, it calls
   * `beforeMove` (there the caller puts the text being typed in a control of the open dialog into the **old** session,
   * with `leaveFocusedControl`), moves to the new session and returns `'database'` (the caller closes the dialog if it
   * is open). Otherwise it looks at the explorer, the runs and the theme.
   */
  tick(beforeMove?: () => void): 'database' | null {
    // INFO: If the console redrew the editor and our host was detached, this button is finished; the gate removes it
    // soon.
    if (!this.host.isConnected) {
      return null
    }

    const key = currentDatabaseKey()

    // INFO: Usually the console redraws the editor and the button is attached anew (by the gate). Even if the console
    // reuses the editor element (never observed), the dialog must not stay open over another database's editor, because
    // the form is not that database's session.
    if (key !== this.databaseKey) {
      beforeMove?.()
      this.moveToDatabase(key)
      this.onChange()
      return 'database'
    }

    // A run by the user told us the dialect (when nothing had been run, it was detected from the page).
    const dialect = this.session.dialect

    if (this.dialect() !== dialect) {
      this.onChange()
    }

    this.refreshHints()
    this.refreshFields()

    return null
  }

  private moveToDatabase(key: string): void {
    this.databaseKey = key
    this.session = editorBuilderSession(key)
  }

  /** Changes the form. The editor stays as it is; `insert` is the only thing that writes to it. */
  edit(change: (query: BuilderQuery) => BuilderQuery): void {
    const session = this.session

    session.query = change(session.query ?? freshQuery(this.dialect()))

    this.refreshFields()
    this.onChange()
  }

  /** The fields gathered from the current source. */
  sourceFields(): FieldInfo[] {
    const query = this.session.query

    return query === null ? [] : (this.session.fields.get(sourceKeyOf(query.source, this.dialect())) ?? [])
  }

  /** The fields the first card receives (`sourceInput` of pipelineShape). */
  sourceStart(): StageInput {
    return sourceInput(this.sourceFields(), this.dialect())
  }

  /**
   * Puts the form's text into the editor (`Insert into editor`): a single paste that replaces the whole editor text
   * (`writeEditorText` of consoleEditor, one undo step). Returns true when it was inserted; the caller closes the
   * dialog and moves focus to the editor. It also returns true when the read-back was only partial and we cannot tell
   * whether the text went in (`unverified`, a line over 4000 characters): if we said the write failed, the user would
   * click again and paste the same text once more. If the form cannot become text (the source is unusable), it does
   * nothing and returns false. If there is no editor or the read-back did not match (the console did not accept the
   * paste), it sets `isInsertFailed` and returns false.
   */
  insert(): boolean {
    const session = this.session
    const dialect = this.dialect()
    const complete = session.query === null ? null : completeQuery(session.query, dialect)

    if (complete === null) {
      return false
    }

    const code = queryCode(complete, dialect)

    if (writeEditorText(code) === 'failed') {
      this.isInsertFailed = true
      this.onChange()
      return false
    }

    // "Save current filter" in the quick query box recognizes this text, but only when the query can be stored as a
    // quick query (quickQuery/currentFilter.ts).
    rememberEditorWrite(this.databaseKey, {
      text: code,
      filter: currentFilterOfComplete(complete),
      collection: complete.source.path,
      dialect,
    })

    this.isInsertFailed = false
    // The next run is probably this text. If the query changes the shape, note the fields its result will have; when a
    // Mongo run has only those fields, nothing is learned from it (`refreshFields`). null when the shape does not
    // change.
    session.insertedOutput = insertedOutputOf(complete, dialect, this.sourceStart())

    // The inserted collection also becomes a choice of the source control, but only while that control is a select
    // (there are known paths). A source typed into an input is not added; whether it was typed is decided by what was
    // noted at the time of typing (`isPathTyped`, third review). A collection group is a single ID, not a path, so it
    // is not added (Mongo is always a collection).
    if (complete.source.kind === 'collection' && !session.isPathTyped && session.knownPaths.size > 0) {
      rememberCollectionPath(session, complete.source.path)
    }

    trackConsoleTool('editor_builder', { screen: screenOf(dialect), outcome: 'insert' })

    return true
  }

  /**
   * Learns fields from the result of the last run. This happens all the time the button is attached, even with the
   * dialog closed (fifth version: runs usually happen with the dialog closed. The fourth version looked only in builder
   * mode, so a run made while the builder was not open was overwritten by the next run and never learned). The same run
   * is not scanned again (a result can have thousands of rows): once per run, once per source.
   *
   * - For a new run, it adds the collections of the result documents to the choices of the source control and gathers
   *   fields for each source the run read (`fieldsBySource`: root collection, collection group, whole database, or the
   *   Mongo collection), because we do not know yet which source the form will pick.
   * - If the form's current source is outside those (a subcollection path), that source is scanned separately as well
   *   (as in the fourth version: only the source the form picked).
   *
   * **It does not learn from a run that changed the shape of the result**, because that result is not the source's
   * field list (third review: after learning from a run that returned only selected fields, every field control became
   * a select with just those few, and there was no way to type another field). Native is decided by the stage names of
   * the request (`isSourceShapedRun`: only requests made of source, filter, order, limit/offset and sample stages are
   * learned). For Mongo the request is a single `iql` holding the editor text as is, so the stages are not visible and
   * it is decided by **the last inserted text** (`isInsertedOutputRun`); a projection typed in Code cannot be told
   * apart. The result of a summary is not documents (there is no `name`), so it belongs to no source.
   */
  refreshFields(): void {
    const session = this.session
    const run = this.lastRun()

    if (run === undefined) {
      return
    }

    const dialect = this.dialect()
    let isChanged = false

    if (session.scannedRun !== run) {
      session.scannedRun = run
      session.scannedSources = new Set()

      const collections = collectionsOfRun(run, dialect)

      for (const path of collections.paths) {
        if (rememberCollectionPath(session, path)) {
          isChanged = true
        }
      }

      for (const id of collections.ids) {
        if (rememberGroupId(session, id)) {
          isChanged = true
        }
      }

      if (this.isLearnableRun(run, dialect)) {
        for (const { source, fields } of fieldsBySource(run, dialect)) {
          if (this.learn(source, fields, dialect)) {
            isChanged = true
          }
        }
      }
    }

    const query = session.query

    if (query !== null && !session.scannedSources.has(sourceKeyOf(query.source, dialect))) {
      if (
        this.learn(
          query.source,
          this.isLearnableRun(run, dialect) ? fieldsOfRun(run, query.source, dialect) : [],
          dialect,
        )
      ) {
        isChanged = true
      }
    }

    if (isChanged) {
      this.onChange()
    }
  }

  /**
   * Whether the request of a Native run leaves the shape of the result unchanged (`isSourceShapedRun`). Mongo cannot be
   * decided from the request, so this is always true and `learn` decides.
   */
  private isLearnableRun(run: PipelineRun, dialect: EditorDialect): boolean {
    return dialect === 'mongo' || isSourceShapedRun(run.stages)
  }

  /**
   * Gathers the fields seen in one source (`seen`). That source is not scanned again for this run. True when something
   * new was gathered.
   */
  private learn(source: BuilderSource, seen: FieldInfo[], dialect: EditorDialect): boolean {
    const session = this.session
    const key = sourceKeyOf(source, dialect)

    if (session.scannedSources.has(key)) {
      return false
    }

    session.scannedSources.add(key)

    if (seen.length === 0 || (dialect === 'mongo' && isInsertedOutputRun(seen, session.insertedOutput))) {
      return false
    }

    session.fields.set(key, mergeFields(session.fields.get(key) ?? [], seen))

    return true
  }

  // ── Form actions ─────────────────────────────────────────────────────────────────────────────────────────────────
  // Adding, removing and moving cards or rows returns the place focus should move to (`data-focus`); the screen goes to
  // that control.

  setSourceKind(kind: SourceKind): void {
    const knownPaths = this.session.knownPaths

    this.edit((query) => {
      const path = query.source.path

      // A collection group is a single collection ID, not a path. Leaving `a/b/c` as is would make text the console
      // rejects.
      if (kind === 'collection_group') {
        return { ...query, source: { kind, path: path.includes('/') ? lastSegment(path) : path } }
      }

      // When switching to a collection while the source control is a select (there are known paths), keep only a known
      // path. Leaving the group ID (`orders`) as is made `collection("orders")`, a root collection never seen, and it
      // even appeared in the choices (2026-09-25 review). If the path is unknown, clear it (placeholder; no text until
      // something is picked). With no known paths the control is an input, so the typed ID stays: clearing it would
      // lose what was typed (third review).
      if (kind === 'collection' && knownPaths.size > 0 && !knownPaths.has(normalizeSourcePath(path))) {
        return { ...query, source: { kind, path: '' } }
      }

      return { ...query, source: { kind, path } }
    })
  }

  /**
   * Changes the source path. `isTyped` says whether it was typed in an input (false when picked in a select); a typed
   * path does not become a choice even when inserted (`insert`).
   */
  setSourcePath(path: string, isTyped: boolean): void {
    this.session.isPathTyped = isTyped
    this.edit((query) => ({ ...query, source: { ...query.source, path } }))
  }

  /**
   * Adds a card: at the end, or before the last card if that is a Limit (`insertStage` of editorQuery). Focus goes to
   * the first control of the new card.
   */
  addStage(kind: StageKind): string {
    const stage = newStage(kind)

    this.edit((query) => ({ ...query, stages: insertStage(query.stages, stage) }))

    return firstFocusOf(stage)
  }

  /**
   * Removes a card. Focus goes to `Remove stage` of the card that moved up into its place (or of the previous card if
   * there is none), and to `+ Add stage` when no cards remain.
   */
  removeStage(id: string): string {
    const stages = this.session.query?.stages ?? []
    const index = stages.findIndex((stage) => stage.id === id)
    const removed = stages[index]
    const remaining = stages.filter((stage) => stage.id !== id)
    const neighbour = remaining[Math.min(index, remaining.length - 1)]

    if (removed?.kind === 'where') {
      for (const filter of removed.filters) {
        this.forgetFilter(filter.id)
      }
    }

    this.edit((query) => ({ ...query, stages: query.stages.filter((stage) => stage.id !== id) }))

    return neighbour === undefined ? 'add-stage' : `stage-remove:${neighbour.id}`
  }

  /**
   * The up and down buttons: move by one place and keep focus on the same button of the moved card (so it can be
   * pressed repeatedly from the keyboard).
   */
  moveStageBy(id: string, delta: -1 | 1): string {
    const stages = this.session.query?.stages ?? []
    const index = stages.findIndex((stage) => stage.id === id)

    this.edit((query) => ({ ...query, stages: moveStage(query.stages, id, index + delta) }))

    return `${delta < 0 ? 'stage-up' : 'stage-down'}:${id}`
  }

  /** Drag and drop. `to` is the position after the move (`moveStage` of editorQuery). */
  moveStageTo(id: string, to: number): void {
    this.edit((query) => ({ ...query, stages: moveStage(query.stages, id, to) }))
  }

  setMatch(stageId: string, match: 'all' | 'any'): void {
    this.editStage(stageId, 'where', (stage) => ({ ...stage, match }))
  }

  addFilter(stageId: string): string {
    const filter = newFilter()

    this.editStage(stageId, 'where', (stage) => ({ ...stage, filters: [...stage.filters, filter] }))

    return `filter-field:${filter.id}`
  }

  removeFilter(stageId: string, rowId: string): string {
    const filters = this.stageOf(stageId, 'where')?.filters ?? []
    const index = filters.findIndex((filter) => filter.id === rowId)
    const remaining = filters.filter((filter) => filter.id !== rowId)
    const neighbour = remaining[Math.min(index, remaining.length - 1)]

    this.forgetFilter(rowId)
    this.editStage(stageId, 'where', (stage) => ({ ...stage, filters: remaining }))

    return neighbour === undefined ? `add-row:${stageId}` : `filter-field:${neighbour.id}`
  }

  /**
   * Changes the field. If the user has not picked a type for this row yet, it follows that field's type (`type`: the
   * type of the values seen in the fields this card receives). When that guess rewrites the value control (`retype`:
   * boolean becomes `true`), the value before the rewrite is noted, and the next guess is fitted again from that value.
   * Without this, merely passing through the field control with the keyboard (a closed select fires change on every
   * key) left the typed value as `true` (2026-09-25 review).
   */
  setFilterField(stageId: string, rowId: string, field: string, type: ValueType | null): void {
    const dialect = this.dialect()
    const isTyped = this.session.typedFilters.has(rowId)
    const inferredValues = this.session.inferredValues

    this.editFilter(stageId, rowId, (filter) => {
      const next = { ...filter, field }

      if (
        isTyped ||
        FILTER_OPS[filter.op].stringOnly ||
        type === null ||
        type === 'null' ||
        type === filter.type ||
        !valueTypesFor(dialect).includes(type)
      ) {
        return next
      }

      const value = inferredValues.get(rowId) ?? filter.value
      const retyped = retype({ ...next, value }, type)

      if (retyped.value === value) {
        inferredValues.delete(rowId)
      } else {
        inferredValues.set(rowId, value)
      }

      return retyped
    })
  }

  setFilterOp(stageId: string, rowId: string, op: FilterOp): void {
    this.session.inferredValues.delete(rowId)
    this.editFilter(stageId, rowId, (filter) => reop(filter, op))
  }

  /** The type the user picked. From then on this row does not guess a type even when the field changes. */
  setFilterType(stageId: string, rowId: string, type: ValueType): void {
    this.session.typedFilters.add(rowId)
    this.session.inferredValues.delete(rowId)
    this.editFilter(stageId, rowId, (filter) => retype(filter, type))
  }

  setFilterValue(stageId: string, rowId: string, value: string): void {
    this.session.inferredValues.delete(rowId)
    this.editFilter(stageId, rowId, (filter) => ({ ...filter, value }))
  }

  addOrdering(stageId: string): string {
    const ordering = newOrdering()

    this.editStage(stageId, 'sort', (stage) => ({ ...stage, orderings: [...stage.orderings, ordering] }))

    return `sort-field:${ordering.id}`
  }

  editOrdering(stageId: string, rowId: string, change: Partial<Omit<BuilderSort, 'id'>>): void {
    this.editStage(stageId, 'sort', (stage) => ({
      ...stage,
      orderings: stage.orderings.map((item) => (item.id === rowId ? { ...item, ...change } : item)),
    }))
  }

  removeOrdering(stageId: string, rowId: string): string {
    const remaining = (this.stageOf(stageId, 'sort')?.orderings ?? []).filter((item) => item.id !== rowId)

    this.editStage(stageId, 'sort', (stage) => ({ ...stage, orderings: remaining }))

    const last = remaining[remaining.length - 1]

    return last === undefined ? `add-row:${stageId}` : `sort-field:${last.id}`
  }

  addAggregate(stageId: string): string {
    const aggregate = newAggregate()

    this.editStage(stageId, 'summarize', (stage) => ({ ...stage, aggregates: [...stage.aggregates, aggregate] }))

    return `aggregate-fn:${aggregate.id}`
  }

  editAggregate(stageId: string, rowId: string, change: Partial<Omit<BuilderAggregate, 'id'>>): void {
    this.editStage(stageId, 'summarize', (stage) => ({
      ...stage,
      aggregates: stage.aggregates.map((item) => (item.id === rowId ? { ...item, ...change } : item)),
    }))
  }

  removeAggregate(stageId: string, rowId: string): string {
    const remaining = (this.stageOf(stageId, 'summarize')?.aggregates ?? []).filter((item) => item.id !== rowId)

    this.editStage(stageId, 'summarize', (stage) => ({ ...stage, aggregates: remaining }))

    const last = remaining[remaining.length - 1]

    return last === undefined ? `add-row:${stageId}` : `aggregate-fn:${last.id}`
  }

  setGroupBy(stageId: string, groupBy: string[]): void {
    this.editStage(stageId, 'summarize', (stage) => ({ ...stage, groupBy }))
  }

  /** The pills of Select fields, Remove fields and Distinct. */
  setNames(stageId: string, fields: string[]): void {
    this.edit((query) => ({
      ...query,
      stages: query.stages.map((stage) =>
        stage.id === stageId && (stage.kind === 'select' || stage.kind === 'remove' || stage.kind === 'distinct')
          ? { ...stage, fields }
          : stage,
      ),
    }))
  }

  /** The number field of Offset, Limit and Sample. */
  setValue(stageId: string, value: string): void {
    this.edit((query) => ({
      ...query,
      stages: query.stages.map((stage) =>
        stage.id === stageId && (stage.kind === 'offset' || stage.kind === 'limit' || stage.kind === 'sample')
          ? { ...stage, value }
          : stage,
      ),
    }))
  }

  setSampleUnit(stageId: string, unit: SampleUnit): void {
    this.editStage(stageId, 'sample', (stage) => ({ ...stage, unit }))
  }

  editUnnest(stageId: string, change: Partial<Pick<BuilderStageOf<'unnest'>, 'field' | 'alias' | 'indexField'>>): void {
    this.editStage(stageId, 'unnest', (stage) => ({ ...stage, ...change }))
  }

  private stageOf<K extends StageKind>(stageId: string, kind: K): BuilderStageOf<K> | undefined {
    const stage = this.session.query?.stages.find((item) => item.id === stageId)

    return stage?.kind === kind ? (stage as BuilderStageOf<K>) : undefined
  }

  private editStage<K extends StageKind>(
    stageId: string,
    kind: K,
    change: (stage: BuilderStageOf<K>) => BuilderStageOf<K>,
  ): void {
    this.edit((query) => ({
      ...query,
      stages: query.stages.map((stage) =>
        stage.id === stageId && stage.kind === kind ? change(stage as BuilderStageOf<K>) : stage,
      ),
    }))
  }

  private editFilter(stageId: string, rowId: string, change: (filter: BuilderFilter) => BuilderFilter): void {
    this.editStage(stageId, 'where', (stage) => ({
      ...stage,
      filters: stage.filters.map((filter) => (filter.id === rowId ? change(filter) : filter)),
    }))
  }

  private forgetFilter(rowId: string): void {
    this.session.typedFilters.delete(rowId)
    this.session.inferredValues.delete(rowId)
  }

  /**
   * The explorer and the console theme. The console does not announce them, so they are checked on every tick (cheap: a
   * few `querySelector` calls). Collections seen in the explorer (the root's list, and where it points) are added to
   * the choices of the source control, and for the root's list (readable only while at the root) the order is noted as
   * well.
   */
  private refreshHints(): void {
    const session = this.session
    const collections = readExplorerCollections()
    const isDark = isConsoleDark()
    let isChanged = isDark !== this.isDark

    this.isDark = isDark

    if (collections.length > 0 && !sameList(collections, session.rootCollections)) {
      session.rootCollections = collections
      isChanged = true
    }

    for (const path of [...collections, explorerSourcePath(this.dialect())]) {
      if (path !== null && rememberCollectionPath(session, path)) {
        isChanged = true
      }
    }

    if (isChanged) {
      this.onChange()
    }
  }
}

/**
 * The button next to `Save` in the editor card, `[logo Query builder]`, and the dialog it opens. The host that the gate
 * (checkAndRender.tsx) attaches is this one button. The dialog is a `<dialog>` inside the same shadow root and enters
 * the top layer through `showModal()` (see the header comment of ui/useTopLayer.ts: the console's stacking contexts and
 * `overflow: hidden` clip anything that is not in the top layer). Because it is a native modal, the page becomes inert
 * and Tab cycles inside the dialog. Where `showModal` does not exist (happy-dom), only the `open` attribute is set:
 * there is no focus trap and no top layer, but opening, closing and focus work the same.
 *
 * Closing: `×`, `Cancel`, Esc (not while an IME is composing), or a press outside the dialog (the dark scrim). Closing
 * asks nothing and does not lose the form (session). Opening focuses the first control of the dialog (the source's
 * collection control, or the first control of the first card when the source is already set). Closing without inserting
 * returns focus to this button; closing after an insert moves it to the editor.
 *
 * `host` is the shadow host the gate passes in. When the console redraws the editor and the host is detached, the loop
 * stops (the gate removes it soon).
 */
export function EditorBuilderButton({ host }: { host: Element }) {
  const t = useMessages()
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  const [builder] = useState(() => new BuilderForm(host, rerender))
  const [isOpen, setIsOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const isOpenRef = useRef(false)
  const wasOpenRef = useRef(false)
  // Where focus goes after closing: this button when closed without inserting, the editor when closed after an insert
  // (so undo with ⌘Z works right away).
  const closeFocusRef = useRef<'button' | 'editor'>('button')
  const titleId = useId()

  const close = useCallback((focus: 'button' | 'editor') => {
    closeFocusRef.current = focus
    setIsOpen(false)
  }, [])

  // Close only when the press both starts and ends on the dark scrim, so that neither selecting preview text and
  // releasing over the scrim, nor pressing on the scrim and releasing inside the dialog, reads as 'pressed outside'
  // (ui/dialog.ts).
  const scrim = useScrimClose(() => {
    close('button')
  })

  // The loop that runs all the time the button is attached. Even with the dialog closed it learns fields from the
  // user's runs (see the header comment).
  useEffect(() => {
    builder.refreshFields()

    const timer = setInterval(() => {
      const moved = builder.tick(() => {
        if (isOpenRef.current) {
          leaveFocusedControl(dialogRef.current)
        }
      })

      if (moved === 'database' && isOpenRef.current) {
        close('button')
      }
    }, TICK_INTERVAL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [builder, close])

  // Puts the dialog into the top layer and takes it out. The form inside is drawn only while open. The form focuses its
  // first control in its own effect (this layout effect runs first, because a control inside a closed `<dialog>` cannot
  // take focus).
  useLayoutEffect(() => {
    isOpenRef.current = isOpen

    const dialog = dialogRef.current

    if (dialog === null) {
      return
    }

    if (isOpen) {
      wasOpenRef.current = true

      if (!dialog.open) {
        showDialog(dialog)
      }

      return
    }

    if (!wasOpenRef.current) {
      return
    }

    wasOpenRef.current = false

    if (dialog.open) {
      dialog.close()
    }

    if (closeFocusRef.current === 'editor') {
      focusEditor()
    } else {
      buttonRef.current?.focus()
    }

    closeFocusRef.current = 'button'
  }, [isOpen])

  const open = () => {
    // INFO: Active project (2026-12-13, plan/projectPlan.ts): when a free user clicks this in another project, the
    // pricing dialog opens instead of the builder.
    if (!allowInProject('editor_builder')) {
      return
    }

    builder.open()
    trackUiView('editor_builder', { screen: builder.screen() })
    setIsOpen(true)
  }

  return (
    <div className="editor-builder-root">
      <button
        ref={buttonRef}
        type="button"
        className="editor-builder-open"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title={t.builder.openTitle}
        onClick={open}
      >
        <FirexportLogo size={14} />
        <span className="text">{t.builder.open}</span>
      </button>
      <dialog
        ref={dialogRef}
        className={`editor-builder-dialog${builder.isDark ? ' dark' : ''}`}
        aria-labelledby={titleId}
        style={{ colorScheme: builder.isDark ? 'dark' : 'light' }}
        onKeyDown={(event) => {
          // Esc during composition (IME) and Esc that an inner control (such as the add menu) handled first do not
          // close the dialog. When closing, make the focused control lose focus first (so pill text being typed becomes
          // a pill; `leaveFocusedControl` of ui/dialog.ts).
          handleDialogEscape(event, dialogRef.current, () => {
            close('button')
          })
        }}
        onCancel={() => {
          // For other close requests (such as Android Back), let the browser close it and only bring the state in line.
          leaveFocusedControl(dialogRef.current)
          close('button')
        }}
        onClose={() => {
          if (isOpenRef.current) {
            close('button')
          }
        }}
        {...scrim}
      >
        {isOpen && builder.session.query !== null ? (
          <BuilderDialog
            builder={builder}
            query={builder.session.query}
            titleId={titleId}
            onCancel={() => {
              close('button')
            }}
            onInserted={() => {
              close('editor')
            }}
          />
        ) : null}
      </dialog>
    </div>
  )
}

/**
 * The short note next to the source control (`sourceIssue`). Text the console would reject is not generated; the reason
 * is given here. An empty control (`empty`) gets no note, because its placeholder already says it.
 */
function sourceHintOf(t: Messages, issue: Exclude<NonNullable<ReturnType<typeof sourceIssue>>, 'empty'>): string {
  switch (issue) {
    case 'empty_segment':
      return t.builder.hint.emptySegment
    case 'document_path':
      return t.builder.hint.documentPath
    case 'collection_id':
      return t.builder.hint.useCollectionId
  }
}

/**
 * The card's problem in a few words (shown in the card header), chosen by the reason of the first problem. For Where,
 * the fourth version's wording (`1 condition left out of the query`) was shortened to fit inside the card.
 */
function stageHint(t: Messages, stage: BuilderStage, check: StageCheck, dialect: EditorDialect): string | null {
  const [first] = check.issues
  const hint = t.builder.hint

  if (first === undefined) {
    return null
  }

  if (first.reason === 'dollar_name') {
    return hint.dollar
  }

  switch (stage.kind) {
    case 'where': {
      const rows = new Set(check.issues.map((issue) => ('rowId' in issue ? issue.rowId : '')))
      const typed = stage.filters.filter((filter) => rows.has(filter.id) && !isBlankFilter(filter)).length

      if (typed === 0) {
        return hint.addCondition
      }

      return hint.conditionsLeftOut(typed)
    }
    case 'sort':
      return hint.chooseSortField
    case 'offset':
      return first.reason === 'missing' ? hint.enterNumber : hint.wholeNumberFrom0
    case 'limit':
      return first.reason === 'missing' ? hint.enterNumber : hint.wholeNumberFrom1
    case 'sample':
      if (first.control === 'sample_unit') {
        return hint.mongoSamplesCount
      }

      if (first.reason === 'missing') {
        return hint.enterNumber
      }

      return stage.unit === 'percent' && dialect === 'native' ? hint.percentageRange : hint.wholeNumberFrom1
    case 'select':
    case 'remove':
    case 'distinct':
      return hint.addField
    case 'summarize':
      return first.control === 'add_row' ? hint.addSummary : hint.chooseSummaryField
    case 'unnest':
      return first.control === 'unnest_alias' ? hint.nameElementField : hint.chooseArrayField
  }
}

function isBlankFilter(filter: BuilderFilter): boolean {
  return filter.field.trim() === '' && filter.value.trim() === ''
}

/**
 * The footer's short note: cards left out of the text (`N stage(s) left out of the query`), or else cards that are
 * partly left out. null when there are neither. Insert does not insert while this note exists (the fourth version's
 * rule: if anything is left out of the text, do not insert).
 */
function problemNote(t: Messages, checks: StageCheck[]): string | null {
  const leftOut = checks.filter((check) => check.complete === null).length

  if (leftOut > 0) {
    return t.builder.hint.stagesLeftOut(leftOut)
  }

  const partial = checks.filter((check) => check.issues.length > 0).length

  if (partial > 0) {
    return t.builder.hint.partsLeftOut(partial)
  }

  return null
}

function lastSegment(path: string): string {
  const segments = path.split('/').filter((segment) => segment !== '')

  return segments[segments.length - 1] ?? ''
}

/**
 * The choices of the source control (select): the collections at the explorer's root in the explorer's order, then the
 * other paths seen in this session sorted by name (`knownPaths`). For a collection group, the last segments of those
 * paths (collection IDs) and the group IDs seen (`knownGroupIds`), by the same rule. The control adds the current value
 * itself even when it is not here. When this is empty (nothing has been seen), the source control is an input.
 */
function sourceChoices(kind: SourceKind, session: EditorBuilderSession): string[] {
  const paths = [...session.knownPaths]
  const rest = new Set(kind === 'collection_group' ? [...paths.map(lastSegment), ...session.knownGroupIds] : paths)
  const choices: string[] = []

  for (const root of session.rootCollections) {
    if (rest.delete(root)) {
      choices.push(root)
    }
  }

  return [...choices, ...[...rest].sort()]
}

/**
 * One row of a field control. `value` is the field name, `label` the text on screen (`qty · number` when a type has
 * been seen).
 */
type FieldChoice = { value: string; label: string }

/** The field controls of one card (`cardFieldsOf`). */
type CardFields = {
  /** Whether the fields this card receives are known. If so, the field control is a select; if not, an input. */
  isKnown: boolean
  /**
   * Choices with the document ID first, for Where and Sort. The same as `plain` when what this card receives has no
   * document ID (after a summary or distinct values).
   */
  withId: FieldChoice[]
  /**
   * Choices without the document ID, for summaries, pills (Select fields, Remove fields, Distinct, Group by) and array
   * fields. Native's `__name__` is included in Select automatically (`select` adds it) and has no meaning in a summary
   * or a group-by. Mongo's `_id` is left out as well (it is always in the projection); only the `_id` after a summary
   * or distinct values (the group-by value; `idIsValue` of pipelineShape) appears here too.
   */
  plain: FieldChoice[]
  /** Name → type seen (prefills the type control of a condition row). */
  types: Map<string, ValueType | null>
}

/**
 * The field choices of one card: the fields that card receives (`fieldFlow` of pipelineShape), plus, if the card
 * receives the source as is, the fields such cards already use (`used`, as in the fourth version: a field typed in an
 * input can be picked in another control even if it is not in the result). Sorted by name. Names that cannot be used in
 * the text (Mongo names that start with `$`; `isFieldNameFor`) are not included, because picking one would always be
 * red and left out (a control holding such a name adds its own value as a separate row; `FieldControl`). Names used by
 * the form are added with surrounding whitespace stripped (third review: the typed `price ` and the seen `price` became
 * two rows).
 */
function cardFieldsOf(input: StageInput, used: string[], dialect: EditorDialect): CardFields {
  const idField = idFieldOf(dialect)
  const types = new Map<string, ValueType | null>()

  for (const field of [...(input.known ?? []), ...input.extra]) {
    if (field.name !== idField && isFieldNameFor(field.name, dialect)) {
      types.set(field.name, field.type)
    }
  }

  for (const typed of used) {
    const name = typed.trim()

    if (name !== '' && name !== idField && isFieldNameFor(name, dialect) && !types.has(name)) {
      types.set(name, null)
    }
  }

  const plain: FieldChoice[] = []

  for (const name of [...types.keys()].sort()) {
    const type = types.get(name) ?? null

    plain.push({ value: name, label: type === null ? name : `${name} · ${VALUE_TYPE_LABELS[type]}` })
  }

  const id: FieldChoice = { value: idField, label: dialect === 'mongo' ? MONGO_ID_FIELD : 'Document ID' }
  const withId = input.hasDocumentId ? [id, ...plain] : plain

  // Mongo's `_id` after a summary or distinct values is the group-by value (`idIsValue`), so summaries, array unnesting
  // and pills can pick it too. After a Distinct on one field it is the only field.
  return {
    isKnown: input.known !== null,
    withId,
    plain: input.idIsValue && input.hasDocumentId ? withId : plain,
    types,
  }
}

/** The names a card uses as fields it **receives** (not the aliases or element names the card puts out). */
function namesUsedBy(stage: BuilderStage): string[] {
  switch (stage.kind) {
    case 'where':
      return stage.filters.map((filter) => filter.field)
    case 'sort':
      return stage.orderings.map((item) => item.field)
    case 'summarize':
      return [...stage.aggregates.map((aggregate) => aggregate.field), ...stage.groupBy]
    case 'select':
    case 'remove':
    case 'distinct':
      return stage.fields
    case 'unnest':
      return [stage.field]
    case 'offset':
    case 'limit':
    case 'sample':
      return []
  }
}

/**
 * Changes the type. If the value control holds something that cannot be read as that type, it is fitted to a usable
 * form: boolean is a control to pick from, so it becomes `true`; timestamp becomes ISO if it can be read. null does not
 * use the value but does not clear it either (it comes back when the type is changed again).
 */
function retype(filter: BuilderFilter, type: ValueType): BuilderFilter {
  if (FILTER_OPS[filter.op].arity !== 'single') {
    return { ...filter, type }
  }

  if (type === 'boolean' && filter.value.trim() !== 'true' && filter.value.trim() !== 'false') {
    return { ...filter, type, value: 'true' }
  }

  if (type === 'timestamp' && filter.value.trim() !== '') {
    const scalar = parseScalar('timestamp', filter.value)

    return { ...filter, type, value: scalar?.type === 'timestamp' ? scalar.iso : filter.value }
  }

  return { ...filter, type }
}

/**
 * Changes the operator. Between a single value and a list, the value is carried over: the first element of the list
 * becomes the value, and a value becomes a list of one element (a value that contains a comma is quoted so that it
 * stays one element). Switching to an operator without a value does not clear the value (switching back restores it).
 */
function reop(filter: BuilderFilter, op: FilterOp): BuilderFilter {
  const from = FILTER_OPS[filter.op].arity
  const to = FILTER_OPS[op].arity

  if (from === 'single' && to === 'list') {
    return { ...filter, op, value: filter.value === '' ? '' : joinList([filter.value]) }
  }

  if (to !== 'single') {
    return { ...filter, op }
  }

  const value = from === 'list' ? (splitList(filter.value)?.[0] ?? filter.value) : filter.value

  // We are now at a single-value control. For boolean, fit the value so that the control to pick from is not blank
  // (`retype`).
  return retype({ ...filter, op, value }, filter.type)
}

/**
 * The control to focus when the dialog first opens: the source's collection control, or the first control of the first
 * card when the source is already set (All collections in Native).
 */
function initialFocusOf(query: BuilderQuery, dialect: EditorDialect): string {
  if (dialect === 'mongo' || query.source.kind !== 'database') {
    return 'path'
  }

  const [first] = query.stages

  return first === undefined ? 'add-stage' : firstFocusOf(first)
}

/** The card being dragged and where it would be dropped (before or after that card). */
type DragState = { id: string; over: { id: string; isAfter: boolean } | null }

/**
 * The data type of the drag and drop. It is not text (`text/plain`), so dropping onto an input does not insert it as
 * text.
 */
const DRAG_TYPE = 'application/x-firexport-stage'

/**
 * The dialog's content: header (logo, title, syntax, ×), body (source and card list | preview), footer (short note,
 * `Cancel`, `Insert into editor`). Drawn only while open. Each card's check (`checkStages`) and the fields it receives
 * (`fieldFlow`) are computed on every render; the form is small, so this is cheap.
 */
function BuilderDialog({
  builder,
  query,
  titleId,
  onCancel,
  onInserted,
}: {
  builder: BuilderForm
  query: BuilderQuery
  titleId: string
  onCancel: () => void
  onInserted: () => void
}) {
  const t = useMessages()
  const dialect = builder.dialect()
  const session = builder.session
  const mountRef = useRef<HTMLDivElement>(null)
  // Controls that have been left (keys of `data-focus`). An empty control turns red only after it has been left (a row
  // just added). A card that has been left (`card:<id>`) shows its problems for the whole card.
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set())
  const [focusRequest, setFocusRequest] = useState<string | null>(() => initialFocusOf(query, dialect))
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [drag, setDrag] = useState<DragState | null>(null)
  const sourceLabelId = useId()
  const menuId = useId()

  // Where to move focus after adding or removing a row or a card, and right after opening. The control exists only
  // after the render.
  useEffect(() => {
    if (focusRequest === null) {
      return
    }

    mountRef.current?.querySelector<HTMLElement>(`[data-focus="${focusRequest}"]`)?.focus()
    setFocusRequest(null)
  }, [focusRequest])

  const sourceProblem = sourceIssue(query.source, dialect)
  const isSourceInvalid = sourceProblem !== null && sourceProblem !== 'empty'
  const pathChoices = sourceChoices(query.source.kind, session)
  const isPathKnown = pathChoices.length > 0
  // The select draws the name with surrounding whitespace stripped: the typed `fx_basic ` is the same row as `fx_basic`
  // in the list (it is stripped in the text as well).
  const shownPath = query.source.path.trim()
  // An empty control gets no note: the select's placeholder (`Choose a collection`) or the input's placeholder already
  // says it (observed 2026-09-25).
  const sourceHint = sourceProblem === null || sourceProblem === 'empty' ? null : sourceHintOf(t, sourceProblem)
  const checks = checkStages(query.stages, dialect)
  const start = builder.sourceStart()
  const flow = fieldFlow(query.stages, dialect, start)
  // The names used by the cards that receive the source as is (cards whose input is `start`), added to the choices of
  // those cards (`cardFieldsOf`). They are not added after a card that changed the shape. A name typed there (a field
  // now gone because of an earlier card) shows only as the current value of that control: we do not silently rewrite
  // it, but we do not pretend it exists either.
  const sourceNames = query.stages.flatMap((stage, index) => (flow[index] === start ? namesUsedBy(stage) : []))
  // The text for the preview and for Insert. It is built on the spot every time the form changes (the editor is not
  // touched, so there is no reason to wait).
  const code = codeOf(query, dialect)
  const undoHint = t.builder.undoHint(isMacPlatform() ? '⌘Z' : 'Ctrl+Z')
  const note = problemNote(t, checks)
  // The footer is red if any card is red, by the same rule as the cards (`isCardRed`). When it looked only at cards
  // that had been left, the footer was dim next to a card that was red because of a typed `abc` (2026-09-26 review).
  const isNoteShown = checks.some(isCardRed)

  function isCardShown(stageId: string): boolean {
    return touched.has(`card:${stageId}`)
  }

  /**
   * Whether the card is red: for any problem if the card has been left or Insert was blocked by it, and always for a
   * problem where something was typed but is wrong (anything other than `missing`).
   */
  function isCardRed(check: StageCheck & { id: string }): boolean {
    return (
      check.issues.length > 0 && (isCardShown(check.id) || check.issues.some((issue) => issue.reason !== 'missing'))
    )
  }

  // One focusout can leave both a control and a card (both are noted), so add to the current value instead of
  // overwriting the earlier one.
  const touch = (key: string) => {
    setTouched((current) => (current.has(key) ? current : new Set([...current, key])))
  }

  const insert = () => {
    // Do not insert if anything would be left out of the text: the inserted query would run without one of the cards or
    // conditions on screen (the fourth version's rule). Turn every card and control with a problem red, and go to the
    // first control in list order.
    const bad = checks.filter((check) => check.issues.length > 0)
    const [first] = bad

    if (first !== undefined) {
      const keys = bad.flatMap((check) => [
        `card:${check.id}`,
        ...check.issues.map((issue) => issueKeyOf(check.id, issue)),
      ])
      const [issue] = first.issues

      setTouched((current) => new Set([...current, ...keys]))

      if (issue !== undefined) {
        setFocusRequest(issueKeyOf(first.id, issue))
      }

      return
    }

    if (builder.insert()) {
      onInserted()
    }
  }

  const addStage = (kind: StageKind) => {
    setIsMenuOpen(false)
    setFocusRequest(builder.addStage(kind))
  }

  const dropAt = (target: { id: string; isAfter: boolean }, draggedId: string) => {
    const from = query.stages.findIndex((stage) => stage.id === draggedId)
    let to = query.stages.findIndex((stage) => stage.id === target.id) + (target.isAfter ? 1 : 0)

    if (from < 0 || to < 0) {
      return
    }

    if (from < to) {
      to -= 1
    }

    builder.moveStageTo(draggedId, to)
  }

  const dropLine = drag?.over ?? null

  // Clears the drop position when the dragging pointer has moved to something that is neither a card nor a gap between
  // cards (preview, header, footer, scrim). Dropping there does nothing, so there must be no line either (2026-09-26
  // review: the last card's line remained and it looked as if the card would be dropped). Cards and gaps cancel the
  // event in their own dragover (`preventDefault`: a drop is allowed). Listening on the root that holds the dialog (the
  // shadow root) runs **after** React has finished that handling, so a dragover that was not canceled is one outside
  // them. A dragover on the scrim (::backdrop) also gets here through the `<dialog>`.
  useEffect(() => {
    const root = mountRef.current?.getRootNode()

    if (dropLine === null || root === undefined) {
      return
    }

    const onDragOver = (event: Event) => {
      if (!event.defaultPrevented) {
        setDrag((current) => (current === null ? null : { id: current.id, over: null }))
      }
    }

    root.addEventListener('dragover', onDragOver)

    return () => {
      root.removeEventListener('dragover', onDragOver)
    }
  }, [dropLine])

  return (
    <div ref={mountRef} className="editor-builder">
      <div className="eb-header">
        <FirexportLogo size={18} />
        <h2 className="eb-title" id={titleId}>
          {t.builder.title}
        </h2>
        <span className="eb-dialect">{dialect === 'mongo' ? t.builder.mongoSyntax : t.builder.pipelineSyntax}</span>
        <button
          type="button"
          className="eb-close"
          aria-label={t.common.close}
          title={t.common.close}
          onClick={onCancel}
        >
          <span className="icon">
            <CloseIcon />
          </span>
        </button>
      </div>

      <div className="eb-main">
        <div className="eb-body">
          <div className="eb-block eb-source-block" role="group" aria-labelledby={sourceLabelId}>
            <div className="eb-block-label" id={sourceLabelId}>
              {dialect === 'mongo' ? t.builder.collection : t.builder.source}
            </div>
            <div className={`eb-line eb-source${dialect === 'mongo' ? ' mongo' : ''}`}>
              {dialect === 'mongo' ? null : (
                <Select
                  className="kind"
                  label={t.builder.source}
                  focusKey="source-kind"
                  value={query.source.kind}
                  onChange={(value) => {
                    builder.setSourceKind(value as SourceKind)
                  }}
                >
                  {sourceKindsFor(dialect).map((kind) => (
                    <option key={kind} value={kind}>
                      {t.builder.sourceKind[kind]}
                    </option>
                  ))}
                </Select>
              )}
              {query.source.kind === 'database' && dialect !== 'mongo' ? (
                <span className="eb-muted path">{t.builder.everyCollection}</span>
              ) : (
                <NameControl
                  className="path"
                  label={query.source.kind === 'collection_group' ? t.builder.collectionId : t.builder.collectionPath}
                  focusKey="path"
                  value={query.source.path}
                  invalid={isSourceInvalid}
                  isKnown={isPathKnown}
                  placeholder={
                    dialect === 'mongo'
                      ? t.builder.collectionPlaceholder
                      : query.source.kind === 'collection_group'
                        ? t.builder.collectionIdPlaceholder
                        : t.builder.pathPlaceholder
                  }
                  onChange={(value) => {
                    builder.setSourcePath(value, !isPathKnown)
                  }}
                >
                  {shownPath === '' ? <option value="">{t.builder.chooseCollection}</option> : null}
                  {shownPath === '' || pathChoices.includes(shownPath) ? null : (
                    <option value={shownPath}>{shownPath}</option>
                  )}
                  {pathChoices.map((path) => (
                    <option key={path} value={path}>
                      {path}
                    </option>
                  ))}
                </NameControl>
              )}
              {sourceHint === null ? null : (
                <span className="eb-hint" title={sourceHint}>
                  {sourceHint}
                </span>
              )}
            </div>
          </div>

          {query.stages.length > 0 ? (
            <ol
              className="eb-stages"
              aria-label={t.builder.stages}
              // The gap between cards. The line for the drop position is drawn in this gap (6px outside the card's
              // edge). A drag that no card accepted (the gap) is handled here, so that dropping where the line is
              // visible moves the card there. Before this, the line was there but dropping did nothing (2026-09-26
              // review).
              onDragOver={(event) => {
                if (drag?.over && !event.defaultPrevented) {
                  event.preventDefault()

                  if (event.dataTransfer) {
                    event.dataTransfer.dropEffect = 'move'
                  }
                }
              }}
              onDrop={(event) => {
                if (drag === null || event.defaultPrevented) {
                  return
                }

                event.preventDefault()

                if (drag.over !== null) {
                  dropAt(drag.over, drag.id)
                }

                setDrag(null)
              }}
            >
              {query.stages.map((stage, index) => {
                const check = checks[index] ?? { id: stage.id, complete: null, issues: [] }
                const input = flow[index] ?? start
                const fields = cardFieldsOf(input, input === start ? sourceNames : [], dialect)
                const isShown = isCardShown(stage.id)
                const hint = stageHint(t, stage, check, dialect)
                const isProblem = hint !== null && isCardRed(check)
                const over = drag?.over?.id === stage.id ? drag.over : null

                return (
                  <StageCard
                    key={stage.id}
                    stage={stage}
                    isFirst={index === 0}
                    isLast={index === query.stages.length - 1}
                    hint={isProblem ? hint : null}
                    dropSide={over === null || drag?.id === stage.id ? null : over.isAfter ? 'after' : 'before'}
                    isDragged={drag?.id === stage.id}
                    onLeave={() => {
                      touch(`card:${stage.id}`)
                    }}
                    onMove={(delta) => {
                      setFocusRequest(builder.moveStageBy(stage.id, delta))
                    }}
                    onRemove={() => {
                      setFocusRequest(builder.removeStage(stage.id))
                    }}
                    onDragStart={() => {
                      setDrag({ id: stage.id, over: null })
                    }}
                    onDragEnd={() => {
                      setDrag(null)
                    }}
                    onDragOver={(isAfter) => {
                      if (drag !== null && (drag.over?.id !== stage.id || drag.over.isAfter !== isAfter)) {
                        setDrag({ id: drag.id, over: { id: stage.id, isAfter } })
                      }
                    }}
                    onDrop={(isAfter) => {
                      if (drag !== null) {
                        dropAt({ id: stage.id, isAfter }, drag.id)
                      }

                      setDrag(null)
                    }}
                    isDragging={drag !== null}
                  >
                    <StageBody
                      stage={stage}
                      check={check}
                      builder={builder}
                      dialect={dialect}
                      fields={fields}
                      touched={touched}
                      isShown={isShown}
                      onTouch={touch}
                      onFocus={setFocusRequest}
                    />
                  </StageCard>
                )
              })}
            </ol>
          ) : null}

          <AddStageMenu
            dialect={dialect}
            menuId={menuId}
            isOpen={isMenuOpen}
            // This must always be the same function: the effect that runs while the menu is open depends on it, and if
            // it changed, the effect would run again and move focus to the first row.
            onOpen={setIsMenuOpen}
            onAdd={addStage}
          />
        </div>

        {/* The generated text, always visible. Editing the form changes it on the spot. It is read-only, but it can
            be selected (to copy). */}
        <div className="eb-preview">
          <pre
            className={`eb-code${code === null ? ' empty' : ''}`}
            role="region"
            aria-label={t.builder.generatedQuery}
          >
            <code>
              {code === null ? (
                sourceProblem === 'empty' || sourceHint === null ? (
                  t.builder.chooseToSee
                ) : (
                  t.builder.fixToSee(sourceHint)
                )
              ) : (
                <CodeLines code={code} />
              )}
            </code>
          </pre>
        </div>
      </div>

      {/* The footer. On the left, one of: the insert failure, what is left out of the text, or the undo hint. On the
          right, close and insert. */}
      <div className="eb-footer">
        <div className="eb-status">
          {builder.isInsertFailed ? (
            <span className="eb-insert-error" role="alert">
              <span className="icon">
                <ErrorIcon />
              </span>
              <span className="message">{t.builder.insertError}</span>
            </span>
          ) : note !== null ? (
            <span className={`eb-problem${isNoteShown ? ' shown' : ''}`} role="status" title={note}>
              {note}
            </span>
          ) : (
            <span className="eb-undo" title={undoHint}>
              {undoHint}
            </span>
          )}
        </div>
        <button type="button" className="eb-cancel" onClick={onCancel}>
          {t.common.cancel}
        </button>
        <button
          type="button"
          className="eb-insert"
          data-focus="insert"
          disabled={code === null}
          title={code !== null ? undoHint : sourceProblem === 'empty' ? t.builder.chooseCollection : (sourceHint ?? '')}
          onClick={insert}
        >
          {t.builder.insert}
        </button>
      </div>
    </div>
  )
}

/**
 * One card: a header (drag handle, name, short note about the problem, up, down and remove buttons) and a body. The
 * handle does not take focus; from the keyboard, the up and down buttons move the card. At either end the up or down
 * button is off (`aria-disabled`) but still takes focus: when the button moves the card all the way to the end, focus
 * must stay on that button (with `disabled`, focus would fall to the document).
 *
 * Drag and drop is HTML5 dragging. The drop position is decided by the upper or lower half of the card, and a line is
 * drawn at that edge.
 */
function StageCard({
  stage,
  isFirst,
  isLast,
  hint,
  dropSide,
  isDragged,
  isDragging,
  onLeave,
  onMove,
  onRemove,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  children,
}: {
  stage: BuilderStage
  isFirst: boolean
  isLast: boolean
  /** The short note about the problem to show. When null, the card is not red. */
  hint: string | null
  dropSide: 'before' | 'after' | null
  isDragged: boolean
  isDragging: boolean
  onLeave: () => void
  onMove: (delta: -1 | 1) => void
  onRemove: () => void
  onDragStart: () => void
  onDragEnd: () => void
  onDragOver: (isAfter: boolean) => void
  onDrop: (isAfter: boolean) => void
  children: ReactNode
}) {
  const t = useMessages()
  const titleId = useId()
  const hintId = useId()
  const cardRef = useRef<HTMLDivElement>(null)

  const isAfterPointer = (event: ReactDragEvent) => {
    const rect = event.currentTarget.getBoundingClientRect()

    return event.clientY > rect.top + rect.height / 2
  }

  const onDragEvent = (event: ReactDragEvent, then: (isAfter: boolean) => void) => {
    if (!isDragging) {
      return
    }

    event.preventDefault()

    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move'
    }

    then(isAfterPointer(event))
  }

  const className = [
    'eb-card',
    hint === null ? '' : 'invalid',
    dropSide === null ? '' : `drop-${dropSide}`,
    isDragged ? 'dragged' : '',
  ]
    .filter((name) => name !== '')
    .join(' ')

  return (
    <li className="eb-stage" data-stage={stage.id}>
      <div
        ref={cardRef}
        className={className}
        role="group"
        aria-labelledby={titleId}
        aria-describedby={hint === null ? undefined : hintId}
        onBlur={(event: ReactFocusEvent) => {
          const next = event.relatedTarget

          if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
            onLeave()
          }
        }}
        onDragOver={(event) => {
          onDragEvent(event, onDragOver)
        }}
        onDrop={(event) => {
          onDragEvent(event, onDrop)
        }}
      >
        <div className="eb-card-head">
          <span
            className="eb-handle"
            draggable
            title={t.builder.dragToReorder}
            aria-hidden="true"
            onDragStart={(event) => {
              if (event.dataTransfer) {
                event.dataTransfer.effectAllowed = 'move'
                // INFO: Firefox does not start a drag unless something is set with `setData`. The value is not used;
                // the state holds the card being dragged.
                event.dataTransfer.setData(DRAG_TYPE, stage.id)

                // Make the whole card look dragged, not just the handle. If that is not possible (happy-dom throws 'Not
                // implemented'), the drag shows the handle.
                if (cardRef.current !== null) {
                  try {
                    event.dataTransfer.setDragImage(cardRef.current, 16, 16)
                  } catch {
                    // As described above.
                  }
                }
              }

              onDragStart()
            }}
            onDragEnd={onDragEnd}
          >
            <DragIndicatorIcon />
          </span>
          <span className="eb-card-title" id={titleId}>
            {t.builder.stage[stage.kind]}
          </span>
          <span className="eb-card-hint" id={hintId} title={hint ?? undefined}>
            {hint}
          </span>
          <IconButton
            label={t.builder.moveUp}
            focusKey={`stage-up:${stage.id}`}
            isDisabled={isFirst}
            onClick={() => {
              onMove(-1)
            }}
          >
            <ArrowUpIcon />
          </IconButton>
          <IconButton
            label={t.builder.moveDown}
            focusKey={`stage-down:${stage.id}`}
            isDisabled={isLast}
            onClick={() => {
              onMove(1)
            }}
          >
            <ArrowDownIcon />
          </IconButton>
          <IconButton label={t.builder.removeStage} focusKey={`stage-remove:${stage.id}`} onClick={onRemove}>
            <CloseIcon />
          </IconButton>
        </div>
        {/* The body is the container that measures a narrow card, and the rows sit in `eb-card-rows` inside it. A
            container query applies only to what is inside the container, not to the container itself (the rule that
            widens the space between rows when narrow was on the body itself and had no effect, 2026-09-26 review). */}
        <div className="eb-card-body">
          <div className="eb-card-rows">{children}</div>
        </div>
      </div>
    </li>
  )
}

function IconButton({
  label,
  focusKey,
  isDisabled = false,
  onClick,
  children,
}: {
  label: string
  focusKey: string
  isDisabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="eb-icon-button"
      aria-label={label}
      aria-disabled={isDisabled}
      title={label}
      data-focus={focusKey}
      onClick={() => {
        if (!isDisabled) {
          onClick()
        }
      }}
    >
      <span className="icon">{children}</span>
    </button>
  )
}

/** The space between the menu and the button, and between the menu and the edge of the dialog (px). */
const MENU_GAP = 4
const MENU_MARGIN = 8

/**
 * Places the menu next to the button: inside the dialog (`.editor-builder`, a container and therefore the reference for
 * absolute positioning), on the side where it fits entirely (below first), or on the roomier side if it fits on
 * neither. Its height is limited to the room left on that side, and beyond that the menu scrolls inside.
 */
function placeMenu(menu: HTMLElement, button: HTMLElement): void {
  const frame = button.closest('.editor-builder')

  if (frame === null) {
    return
  }

  const anchor = button.getBoundingClientRect()
  const bounds = frame.getBoundingClientRect()
  const below = bounds.bottom - anchor.bottom - MENU_GAP - MENU_MARGIN
  const above = anchor.top - bounds.top - MENU_GAP - MENU_MARGIN
  const height = menu.scrollHeight
  const isAbove = below < height && (above >= height || above > below)

  menu.style.left = `${anchor.left - bounds.left}px`
  menu.style.top = isAbove ? '' : `${anchor.bottom - bounds.top + MENU_GAP}px`
  menu.style.bottom = isAbove ? `${bounds.bottom - anchor.top + MENU_GAP}px` : ''
  menu.style.maxHeight = `${Math.max(isAbove ? above : below, 0)}px`
}

/**
 * `+ Add stage` and its menu: the card kinds of the dialect, each with a one-line description. The menu is attached to
 * the button and **floats above** the list (`placeMenu`; it is inside the dialog, so it is not clipped). The first
 * version opened it within the flow of the list: the menu was longer than the list, so the list scrolled and pushed the
 * button up, and every time it closed the list jumped under the pointer (2026-09-26 review). It closes when the list
 * scrolls or the window is resized (the button it is attached to has moved).
 *
 * Keyboard: opening focuses the first row (without scrolling the list), ↑↓, Home and End move, and Enter or Space adds.
 * Esc closes only the menu (the dialog stays; this keydown is kept from reaching the dialog's Esc handling). Tab or a
 * press outside closes it, and so does clicking the button while it is open.
 */
function AddStageMenu({
  dialect,
  menuId,
  isOpen,
  onOpen,
  onAdd,
}: {
  dialect: EditorDialect
  menuId: string
  isOpen: boolean
  /** Always the same function (a state setter): the effect that runs while open depends on it. */
  onOpen: (isOpen: boolean) => void
  onAdd: (kind: StageKind) => void
}) {
  const t = useMessages()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const menu = menuRef.current
    const button = buttonRef.current

    if (!isOpen || menu === null || button === null) {
      return
    }

    placeMenu(menu, button)
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })

    const scroller = button.closest('.eb-body')
    const close = () => {
      onOpen(false)
    }

    scroller?.addEventListener('scroll', close)
    window.addEventListener('resize', close)

    return () => {
      scroller?.removeEventListener('scroll', close)
      window.removeEventListener('resize', close)
    }
  }, [isOpen, onOpen])

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])

  const moveFocus = (to: (index: number, count: number) => number) => {
    const list = items()
    const index = list.findIndex((item) => hasFocus(item))
    const next = list[to(index, list.length)]

    next?.focus()
  }

  return (
    <div className="eb-add-stage">
      <button
        ref={buttonRef}
        type="button"
        className="eb-add-stage-button"
        data-focus="add-stage"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onMouseDown={(event) => {
          // When pressed while open, keep focus in the menu. If the press made focus leave the menu (blur), the menu
          // would close first and this click would open it again.
          if (isOpen) {
            event.preventDefault()
          }
        }}
        onClick={() => {
          if (isOpen) {
            onOpen(false)
            buttonRef.current?.focus()
          } else {
            onOpen(true)
          }
        }}
      >
        <span className="icon">
          <AddIcon />
        </span>
        {t.builder.addStage}
      </button>
      {isOpen ? (
        <div
          ref={menuRef}
          className="eb-menu"
          id={menuId}
          role="menu"
          aria-label={t.builder.addStage}
          onBlur={(event) => {
            const next = event.relatedTarget

            if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
              onOpen(false)
            }
          }}
          onKeyDown={(event) => {
            switch (event.key) {
              case 'ArrowDown':
                event.preventDefault()
                moveFocus((index, count) => (index + 1) % count)
                break
              case 'ArrowUp':
                event.preventDefault()
                moveFocus((index, count) => (index <= 0 ? count - 1 : index - 1))
                break
              case 'Home':
                event.preventDefault()
                moveFocus(() => 0)
                break
              case 'End':
                event.preventDefault()
                moveFocus((_index, count) => count - 1)
                break
              case 'Escape':
                // Close only the menu. With the event stopped here, neither the dialog's Esc (`EditorBuilderButton`)
                // nor the browser's own close gets this key.
                event.preventDefault()
                event.stopPropagation()
                onOpen(false)
                buttonRef.current?.focus()
                break
              case 'Tab':
                onOpen(false)
                break
            }
          }}
        >
          {STAGE_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="eb-menu-item"
              // INFO: Keep the press from moving focus. Browsers that do not focus a button when it is clicked (Firefox
              // and Safari on macOS) send focus to the body at the moment of the press; if that blur closed the menu,
              // the click would land on a row that is gone (not measured here; it is known behavior).
              onMouseDown={(event) => {
                event.preventDefault()
              }}
              onClick={() => {
                onAdd(kind)
              }}
            >
              <span className="title">{t.builder.stage[kind]}</span>
              <span className="description">{stageDescription(kind, dialect, t)}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The body of a card: the controls of each kind. Problem marks on the controls come from the card's check (`check`).
 */
function StageBody({
  stage,
  check,
  builder,
  dialect,
  fields,
  touched,
  isShown,
  onTouch,
  onFocus,
}: {
  stage: BuilderStage
  check: StageCheck
  builder: BuilderForm
  dialect: EditorDialect
  fields: CardFields
  touched: ReadonlySet<string>
  /** The card has been left or Insert was blocked: empty controls show red too. */
  isShown: boolean
  onTouch: (key: string) => void
  onFocus: (key: string) => void
}) {
  const t = useMessages()
  const issues = new Map(check.issues.map((issue) => [issueKeyOf(stage.id, issue), issue.reason]))

  // An empty control is red only after it has been left (a control just added). A control where something was typed but
  // is wrong (anything other than `missing`) is always red.
  const isInvalid = (key: string) => {
    const reason = issues.get(key)

    return reason !== undefined && (reason !== 'missing' || isShown || touched.has(key))
  }

  const isBadName = (name: string) => !isFieldNameFor(name.trim(), dialect)

  switch (stage.kind) {
    case 'where':
      return (
        <>
          {stage.filters.length >= 2 ? (
            <div className="eb-line eb-match">
              <Select
                className="match"
                label={t.builder.match}
                value={stage.match}
                onChange={(value) => {
                  builder.setMatch(stage.id, value === 'any' ? 'any' : 'all')
                }}
              >
                <option value="all">{t.builder.matchAll}</option>
                <option value="any">{t.builder.matchAny}</option>
              </Select>
            </div>
          ) : null}
          {stage.filters.map((filter) => (
            <FilterRow
              key={filter.id}
              filter={filter}
              dialect={dialect}
              fields={fields}
              hasIssue={issues.has(`filter-field:${filter.id}`) || issues.has(`filter-value:${filter.id}`)}
              isForced={isShown}
              touched={touched}
              onTouch={onTouch}
              onField={(field) => {
                builder.setFilterField(stage.id, filter.id, field, typeOfField(field, fields, dialect))
              }}
              onOp={(op) => {
                builder.setFilterOp(stage.id, filter.id, op)
              }}
              onType={(type) => {
                builder.setFilterType(stage.id, filter.id, type)
              }}
              onValue={(value) => {
                builder.setFilterValue(stage.id, filter.id, value)
              }}
              onRemove={() => {
                onFocus(builder.removeFilter(stage.id, filter.id))
              }}
            />
          ))}
          <AddRowButton
            label={t.builder.addCondition}
            focusKey={`add-row:${stage.id}`}
            invalid={isInvalid(`add-row:${stage.id}`)}
            onClick={() => {
              onFocus(builder.addFilter(stage.id))
            }}
          />
        </>
      )
    case 'sort':
      return (
        <>
          {stage.orderings.map((item) => (
            <div key={item.id} className="eb-line eb-sort">
              <FieldControl
                className="sfield"
                label={t.builder.sortField}
                focusKey={`sort-field:${item.id}`}
                value={item.field}
                invalid={isInvalid(`sort-field:${item.id}`)}
                choices={fields.withId}
                isKnown={fields.isKnown}
                onBlur={() => {
                  onTouch(`sort-field:${item.id}`)
                }}
                onChange={(field) => {
                  builder.editOrdering(stage.id, item.id, { field })
                }}
              />
              <Select
                className="direction"
                label={t.builder.direction}
                value={item.direction}
                onChange={(value) => {
                  builder.editOrdering(stage.id, item.id, { direction: value as SortDirection })
                }}
              >
                <option value="asc">{t.builder.ascending}</option>
                <option value="desc">{t.builder.descending}</option>
              </Select>
              <RemoveButton
                label={t.builder.removeSortField}
                onClick={() => {
                  onFocus(builder.removeOrdering(stage.id, item.id))
                }}
              />
            </div>
          ))}
          <AddRowButton
            label={t.builder.addSortField}
            focusKey={`add-row:${stage.id}`}
            invalid={isInvalid(`add-row:${stage.id}`)}
            onClick={() => {
              onFocus(builder.addOrdering(stage.id))
            }}
          />
        </>
      )
    case 'offset':
    case 'limit':
      return (
        <div className="eb-line eb-count">
          <CountInput
            focusKey={`value:${stage.id}`}
            value={stage.value}
            label={stage.kind === 'offset' ? t.builder.documentsToSkip : t.builder.maximumDocuments}
            invalid={isInvalid(`value:${stage.id}`)}
            onBlur={() => {
              onTouch(`value:${stage.id}`)
            }}
            onChange={(value) => {
              builder.setValue(stage.id, value)
            }}
          />
          <span className="eb-muted unit">
            {stage.kind === 'offset' ? t.builder.documentsSkipped : t.builder.documentsAtMost}
          </span>
        </div>
      )
    case 'sample': {
      const units = sampleUnitsFor(dialect)
      const isUnitSupported = units.includes(stage.unit)

      return (
        <div className="eb-line eb-count">
          <CountInput
            focusKey={`value:${stage.id}`}
            value={stage.value}
            label={stage.unit === 'percent' ? t.builder.percentageOfDocuments : t.builder.numberOfDocuments}
            invalid={isInvalid(`value:${stage.id}`)}
            decimal={stage.unit === 'percent'}
            onBlur={() => {
              onTouch(`value:${stage.id}`)
            }}
            onChange={(value) => {
              builder.setValue(stage.id, value)
            }}
          />
          {units.length > 1 || !isUnitSupported ? (
            <Select
              className="unit"
              label={t.builder.sampleUnit}
              focusKey={`sample-unit:${stage.id}`}
              value={stage.unit}
              invalid={!isUnitSupported}
              onChange={(value) => {
                builder.setSampleUnit(stage.id, value === 'percent' ? 'percent' : 'documents')
              }}
            >
              {isUnitSupported ? null : <option value={stage.unit}>{t.builder.unit[stage.unit]}</option>}
              {units.map((unit) => (
                <option key={unit} value={unit}>
                  {t.builder.unit[unit]}
                </option>
              ))}
            </Select>
          ) : (
            <span className="eb-muted unit">{t.builder.unit.documents}</span>
          )}
        </div>
      )
    }
    case 'select':
    case 'remove':
    case 'distinct':
      return (
        <div className="eb-line eb-chip-line">
          <ChipList
            values={stage.fields}
            label={
              stage.kind === 'select'
                ? t.builder.fieldsToKeep
                : stage.kind === 'remove'
                  ? t.builder.fieldsToRemove
                  : t.builder.fields
            }
            choices={fields.plain}
            isKnown={fields.isKnown}
            focusKey={`fields:${stage.id}`}
            invalid={isInvalid(`fields:${stage.id}`)}
            isBad={isBadName}
            onBlur={() => {
              onTouch(`fields:${stage.id}`)
            }}
            onChange={(next) => {
              builder.setNames(stage.id, next)
            }}
          />
        </div>
      )
    case 'summarize':
      return (
        <>
          {stage.aggregates.map((aggregate) => (
            <div key={aggregate.id} className="eb-line eb-aggregate">
              <Select
                className="fn"
                label={t.builder.summary}
                focusKey={`aggregate-fn:${aggregate.id}`}
                value={aggregate.fn}
                onChange={(value) => {
                  builder.editAggregate(stage.id, aggregate.id, { fn: value as AggregateFn })
                }}
              >
                {AGGREGATE_FNS.map((fn) => (
                  <option key={fn} value={fn}>
                    {t.builder.aggregate[fn]}
                  </option>
                ))}
              </Select>
              {aggregate.fn === 'count' ? (
                <span className="eb-muted afield">{t.builder.allMatchingDocuments}</span>
              ) : (
                <FieldControl
                  className="afield"
                  label={t.builder.ofField(t.builder.aggregate[aggregate.fn])}
                  focusKey={`aggregate-field:${aggregate.id}`}
                  value={aggregate.field}
                  invalid={isInvalid(`aggregate-field:${aggregate.id}`)}
                  choices={fields.plain}
                  isKnown={fields.isKnown}
                  onBlur={() => {
                    onTouch(`aggregate-field:${aggregate.id}`)
                  }}
                  onChange={(field) => {
                    builder.editAggregate(stage.id, aggregate.id, { field })
                  }}
                />
              )}
              <RemoveButton
                label={t.builder.removeSummary}
                onClick={() => {
                  onFocus(builder.removeAggregate(stage.id, aggregate.id))
                }}
              />
            </div>
          ))}
          <AddRowButton
            label={t.builder.addSummary}
            focusKey={`add-row:${stage.id}`}
            invalid={isInvalid(`add-row:${stage.id}`)}
            onClick={() => {
              onFocus(builder.addAggregate(stage.id))
            }}
          />
          <div className="eb-line eb-group-by">
            <span className="eb-sub-label">{t.builder.groupBy}</span>
            <ChipList
              values={stage.groupBy}
              label={t.builder.groupByFields}
              choices={fields.plain}
              isKnown={fields.isKnown}
              focusKey={`group-by:${stage.id}`}
              invalid={isInvalid(`group-by:${stage.id}`)}
              isBad={isBadName}
              onChange={(groupBy) => {
                builder.setGroupBy(stage.id, groupBy)
              }}
            />
          </div>
        </>
      )
    case 'unnest':
      return (
        <div className={`eb-line eb-unnest${dialect === 'mongo' ? ' mongo' : ''}`}>
          <FieldControl
            className="ufield"
            label={t.builder.arrayField}
            focusKey={`unnest-field:${stage.id}`}
            value={stage.field}
            invalid={isInvalid(`unnest-field:${stage.id}`)}
            choices={fields.plain}
            isKnown={fields.isKnown}
            onBlur={() => {
              onTouch(`unnest-field:${stage.id}`)
            }}
            onChange={(field) => {
              builder.editUnnest(stage.id, { field })
            }}
          />
          {dialect === 'mongo' ? (
            <span className="eb-muted as">{t.builder.eachElementInPlace}</span>
          ) : (
            <>
              <span className="eb-muted as">{t.builder.as}</span>
              <NameInput
                className="alias"
                label={t.builder.elementField}
                focusKey={`unnest-alias:${stage.id}`}
                value={stage.alias}
                placeholder={t.builder.elementFieldPlaceholder}
                invalid={isInvalid(`unnest-alias:${stage.id}`)}
                onBlur={() => {
                  onTouch(`unnest-alias:${stage.id}`)
                }}
                onChange={(alias) => {
                  builder.editUnnest(stage.id, { alias })
                }}
              />
            </>
          )}
          {/* The label of the element index field. A placeholder disappears once the field is filled, so it was not
              clear what `idx` was (2026-09-26 review). `items as item, index as idx`. The label and the field wrap
              as one unit: when they were separate, the label ended up at the end of one line and the field on the
              next (seen in the real console the same day, on a Mongo card). */}
          <span className="index-group">
            <span className="eb-muted as">{t.builder.indexAs}</span>
            <NameInput
              className="index"
              label={t.builder.indexField}
              focusKey={`unnest-index:${stage.id}`}
              value={stage.indexField}
              placeholder={t.builder.optionalPlaceholder}
              invalid={isInvalid(`unnest-index:${stage.id}`)}
              onChange={(indexField) => {
                builder.editUnnest(stage.id, { indexField })
              }}
            />
          </span>
        </div>
      )
  }
}

/**
 * The preview text: one block per line, and a long line wraps **with a hanging indent four columns deeper than its own
 * indentation** (`padding-left` plus a negative `text-indent`). This way the end of a line is no longer hidden until
 * you scroll sideways (seen in the real console on 2026-09-26: in the wide dialog the `pre` pushed the end of a single
 * `.aggregate({ … })` line out of the box). Leading whitespace is kept as text (so a selection equals the text that
 * goes into the editor) and put in a `white-space: pre` span. Left as is, the point after the whitespace is a place
 * where the line can break, so when the first token was longer than the box, an empty line holding only whitespace came
 * first (measured in Chrome). The `\n` at the end of a line is at the end of a block, so it makes no empty line, and it
 * keeps the selected text and `textContent` equal to the generated text.
 */
function CodeLines({ code }: { code: string }) {
  const lines = code.split('\n')
  // The key is the line's text plus how many times that text has occurred (the same line `])` can appear twice).
  const seen = new Map<string, number>()
  const keyed = lines.map((line) => {
    const count = (seen.get(line) ?? 0) + 1

    seen.set(line, count)

    return { line, key: `${count}:${line}` }
  })

  return (
    <>
      {keyed.map(({ line, key }, index) => {
        const indent = line.length - line.trimStart().length
        // Four columns. With two, the wrapped rest of a line with indentation 0 (Mongo's `db.x.find({ … })`) lined up
        // with the lines after it (`  .sort(…)`) and read like the next stage (2026-09-26 review). The generated text
        // is indented only by 0 or 2, so +4 is always deeper than the next indentation.
        const hang = `${indent + 4}ch`

        return (
          <span key={key} className="eb-code-line" style={{ paddingLeft: hang, textIndent: `-${hang}` }}>
            {indent > 0 ? <span className="eb-code-indent">{line.slice(0, indent)}</span> : null}
            {line.slice(indent)}
            {index < lines.length - 1 ? '\n' : null}
          </span>
        )
      })}
    </>
  )
}

/**
 * The type a condition row follows when its field is picked. Native's document ID is a string
 * (`documentId(field("__name__"))`).
 */
function typeOfField(name: string, fields: CardFields, dialect: EditorDialect): ValueType | null {
  const trimmed = name.trim()

  if (dialect === 'native' && trimmed === DOCUMENT_ID_FIELD) {
    return 'string'
  }

  return fields.types.get(trimmed) ?? null
}

/**
 * Adds a row inside a card (`+ Add condition` and so on). The problem of a card with no rows (`add_row`) points to this
 * button.
 */
function AddRowButton({
  label,
  focusKey,
  invalid,
  onClick,
}: {
  label: string
  focusKey: string
  invalid: boolean
  onClick: () => void
}) {
  return (
    <div className="eb-add-row">
      <button
        type="button"
        className={`eb-add-row-button${invalid ? ' invalid' : ''}`}
        data-focus={focusKey}
        onClick={onClick}
      >
        <span className="icon">
          <AddIcon />
        </span>
        {label}
      </button>
    </div>
  )
}

/**
 * The number field (Offset, Limit, Sample). The typed text goes into the form as is, and the card does the checking.
 */
function CountInput({
  focusKey,
  value,
  label,
  invalid,
  decimal = false,
  onBlur,
  onChange,
}: {
  focusKey: string
  value: string
  label: string
  invalid: boolean
  decimal?: boolean
  onBlur: () => void
  onChange: (value: string) => void
}) {
  const t = useMessages()

  return (
    <input
      type="text"
      inputMode={decimal ? 'decimal' : 'numeric'}
      className={`eb-input count${invalid ? ' invalid' : ''}`}
      data-focus={focusKey}
      value={value}
      placeholder={t.builder.numberPlaceholder}
      aria-label={label}
      aria-invalid={invalid}
      autoComplete="off"
      onBlur={onBlur}
      onChange={(event) => {
        onChange(event.target.value)
      }}
    />
  )
}

/**
 * The field for typing a name (the element name and element index of array unnesting). It is a new name that appears in
 * the result, so there is no list to pick from.
 */
function NameInput({
  className,
  label,
  focusKey,
  value,
  placeholder,
  invalid,
  onBlur,
  onChange,
}: {
  className: string
  label: string
  focusKey: string
  value: string
  placeholder: string
  invalid: boolean
  onBlur?: () => void
  onChange: (value: string) => void
}) {
  return (
    <input
      type="text"
      className={`eb-input mono ${className}${invalid ? ' invalid' : ''}`}
      data-focus={focusKey}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      aria-invalid={invalid}
      spellCheck={false}
      autoComplete="off"
      onBlur={onBlur}
      onChange={(event) => {
        onChange(event.target.value)
      }}
    />
  )
}

/**
 * Adds a console-style chevron to a select with `appearance: none`. The browser draws the list itself, so the dialog
 * does not clip it. `mono` is for name controls (collection, field): the same monospace font as the editor text and the
 * explorer, with the title showing the full name when a narrow control cuts it off. A control with an empty value
 * (placeholder: `Field`, `Choose a collection`) is drawn dim through `placeholder` (style.scss), so that it is not
 * confused with a name of the same text.
 */
function Select({
  className,
  label,
  value,
  focusKey,
  invalid = false,
  mono = false,
  selectRef,
  onBlur,
  onKeyDown,
  onMouseDown,
  onChange,
  children,
}: {
  className: string
  label: string
  value: string
  focusKey?: string
  invalid?: boolean
  mono?: boolean
  selectRef?: Ref<HTMLSelectElement>
  onBlur?: () => void
  onKeyDown?: (event: ReactKeyboardEvent) => void
  onMouseDown?: () => void
  onChange: (value: string) => void
  children: ReactNode
}) {
  return (
    <span className={`eb-select ${className}`}>
      <select
        ref={selectRef}
        className={`eb-input${mono ? ' mono' : ''}${value === '' ? ' placeholder' : ''}${invalid ? ' invalid' : ''}`}
        aria-label={label}
        aria-invalid={invalid}
        title={mono && value !== '' ? value : undefined}
        data-focus={focusKey}
        value={value}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        onMouseDown={onMouseDown}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      >
        {children}
      </select>
    </span>
  )
}

/** Whether the element holds focus in its document (or shadow root; the dialog is inside a shadow root). */
function hasFocus(element: Element): boolean {
  return (element.getRootNode() as unknown as DocumentOrShadowRoot).activeElement === element
}

/**
 * Whether this key enters one character (Space included). Not when a modifier key (other than Shift) is held or an IME
 * is composing.
 */
function isPrintableKey(event: ReactKeyboardEvent): boolean {
  return event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !isComposing(event)
}

/**
 * Carries focus over when an input and a select replace each other (`NameControl`, `ChipList`). When the control that
 * holds focus is detached (a result of a run in the console arrived while typing and a list came into being, or the
 * last field was picked in the add select and it became an input), focus goes to the control newly drawn in its place.
 * Without this, focus disappears together with the control. In every other case focus is not moved.
 *
 * **A select that was handed focus swallows character keys** (`guardKey`) until the user presses it (`release`), leaves
 * it, or presses a key that moves the row (arrows and so on). When the control turned into a select while typing, the
 * characters that followed became type-ahead in the closed select, moved to a different field or collection with each
 * character, and that was written into the query (third review; happy-dom has no type-ahead, so the tests cover only
 * the swallowing of the keys).
 *
 * INFO: Focus is checked when React detaches the control's ref. That happens **before** the element is removed from the
 * document (`commitDeletionEffectsOnFiber` of react-dom 19 detaches the ref and then calls `removeChild`), so at that
 * point the element still holds focus. It is not noted in `onBlur`: whether blur fires when a focused element is
 * removed is known to differ between browsers (not measured here).
 */
function useFocusHandoff(isInput: boolean): {
  inputRef: (node: HTMLInputElement | null) => void
  selectRef: (node: HTMLSelectElement | null) => void
  focus: () => void
  /**
   * The keydown of a select that was handed focus. True when the key was swallowed; the caller then does nothing with
   * that key.
   */
  guardKey: (event: ReactKeyboardEvent) => boolean
  /** The user touched the select directly (a press) or left it. From then on it is an ordinary select. */
  release: () => void
} {
  const inputNodeRef = useRef<HTMLInputElement | null>(null)
  const selectNodeRef = useRef<HTMLSelectElement | null>(null)
  const hadFocusRef = useRef(false)
  const isGuardedRef = useRef(false)

  const inputRef = useCallback((node: HTMLInputElement | null) => {
    if (node === null && inputNodeRef.current !== null) {
      hadFocusRef.current = hasFocus(inputNodeRef.current)
    }

    inputNodeRef.current = node
  }, [])

  const selectRef = useCallback((node: HTMLSelectElement | null) => {
    if (node === null && selectNodeRef.current !== null) {
      hadFocusRef.current = hasFocus(selectNodeRef.current)
      isGuardedRef.current = false
    }

    selectNodeRef.current = node
  }, [])

  useLayoutEffect(() => {
    if (!hadFocusRef.current) {
      return
    }

    hadFocusRef.current = false

    if (isInput) {
      inputNodeRef.current?.focus()
    } else if (selectNodeRef.current !== null) {
      isGuardedRef.current = true
      selectNodeRef.current.focus()
    }
  }, [isInput])

  return {
    inputRef,
    selectRef,
    focus: () => {
      ;(selectNodeRef.current ?? inputNodeRef.current)?.focus()
    },
    guardKey: (event) => {
      if (!isGuardedRef.current) {
        return false
      }

      if (PICK_KEYS.has(event.key) && !isComposing(event)) {
        isGuardedRef.current = false
        return false
      }

      if (!isPrintableKey(event)) {
        return false
      }

      event.preventDefault()
      return true
    },
    release: () => {
      isGuardedRef.current = false
    },
  }
}

/**
 * A name control (collection, field): a control to pick from when the list is known (`isKnown`; a select, with
 * `children` as its choices), an input when it is not. Instead of asking the user to run something once, it accepts
 * typing through an input, and becomes a select from the moment a run makes the fields known (third review). We never
 * make the user do something to fill a list. The input has the same place, size, name (`aria-label`) and `data-focus`
 * as the select, so when `Insert into editor` sends the user to an incomplete control, it goes to that control either
 * way. Typed text goes into the form as it is typed (the same as the select's change). When the input being typed in
 * turns into a select, focus follows and the characters typed after that are swallowed (`useFocusHandoff`).
 */
function NameControl({
  className,
  label,
  value,
  focusKey,
  invalid,
  isKnown,
  placeholder,
  onBlur,
  onChange,
  children,
}: {
  className: string
  label: string
  value: string
  focusKey?: string
  invalid: boolean
  isKnown: boolean
  placeholder: string
  onBlur?: () => void
  onChange: (value: string) => void
  children: ReactNode
}) {
  const handoff = useFocusHandoff(!isKnown)

  if (!isKnown) {
    return (
      <input
        ref={handoff.inputRef}
        type="text"
        className={`eb-input mono ${className}${invalid ? ' invalid' : ''}`}
        data-focus={focusKey}
        value={value}
        placeholder={placeholder}
        aria-label={label}
        aria-invalid={invalid}
        spellCheck={false}
        autoComplete="off"
        onBlur={onBlur}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
    )
  }

  // The select is drawn with the value stripped of surrounding whitespace, and the caller adds its choice with that
  // value too (it is stripped in the text as well).
  return (
    <Select
      className={className}
      label={label}
      value={value.trim()}
      focusKey={focusKey}
      invalid={invalid}
      mono
      selectRef={handoff.selectRef}
      onBlur={() => {
        handoff.release()
        onBlur?.()
      }}
      onKeyDown={handoff.guardKey}
      onMouseDown={handoff.release}
      onChange={onChange}
    >
      {children}
    </Select>
  )
}

/**
 * The field control (`NameControl`): a select when the fields this card receives are known, an input when they are not.
 * The select shows a placeholder (`Field`) at the top when the value is empty. The current value (a field typed while
 * the list was unknown, or a field now gone because of an earlier card, with surrounding whitespace stripped) always
 * has a row even if it is not among the choices (or cannot be one, like Mongo's `$…`): it is never rewritten silently.
 *
 * Even when the fields are known, if there is nothing to pick (an earlier Remove fields removed every known field) it
 * is an input: a select with only a placeholder cannot take anything (the same rule as `isPicking` of the pill list,
 * 2026-09-26 review). This is decided by the choices alone. If the current value counted, the control would turn into a
 * select after a single character and swallow the rest.
 */
function FieldControl({
  className,
  label,
  value,
  focusKey,
  invalid,
  choices,
  isKnown,
  onBlur,
  onChange,
}: {
  className: string
  label: string
  value: string
  focusKey?: string
  invalid: boolean
  choices: FieldChoice[]
  isKnown: boolean
  onBlur: () => void
  onChange: (field: string) => void
}) {
  const t = useMessages()
  const name = value.trim()
  const isListed = choices.some((choice) => choice.value === name)

  return (
    <NameControl
      className={className}
      label={label}
      value={value}
      focusKey={focusKey}
      invalid={invalid}
      isKnown={isKnown && choices.length > 0}
      placeholder={t.builder.fieldPlaceholder}
      onBlur={onBlur}
      onChange={onChange}
    >
      {name === '' ? <option value="">{t.builder.field}</option> : null}
      {name === '' || isListed ? null : <option value={name}>{name}</option>}
      {/* The picked row shows only the name, because ` · type` takes up space in the closed control (the type
          control is right next to it). The other rows of the open list show the type. */}
      {choices.map((choice) => (
        <option key={choice.value} value={choice.value}>
          {choice.value === name ? choice.value : choice.label}
        </option>
      ))}
    </NameControl>
  )
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="eb-remove" aria-label={label} title={label} onClick={onClick}>
      <span className="icon">
        <CloseIcon />
      </span>
    </button>
  )
}

function FilterRow({
  filter,
  dialect,
  fields,
  hasIssue,
  isForced,
  touched,
  onTouch,
  onField,
  onOp,
  onType,
  onValue,
  onRemove,
}: {
  filter: BuilderFilter
  dialect: EditorDialect
  fields: CardFields
  /**
   * This row is the card's problem (`checkStage`). An empty row in a card whose other rows become text is not a
   * problem.
   */
  hasIssue: boolean
  /** The card has been left or Insert was blocked: empty controls are red too. */
  isForced: boolean
  touched: ReadonlySet<string>
  onTouch: (key: string) => void
  onField: (field: string) => void
  onOp: (op: FilterOp) => void
  onType: (type: ValueType) => void
  onValue: (value: string) => void
  onRemove: () => void
}) {
  const t = useMessages()
  const info = FILTER_OPS[filter.op]
  const ops = opsFor(dialect)
  const types = valueTypesFor(dialect)
  const isOpSupported = ops.includes(filter.op)
  const hasValue = info.arity !== 'none'
  const hasType = hasValue && !info.stringOnly
  const isTypeSupported = !hasType || types.includes(filter.type)
  const issue = hasIssue ? filterIssue(filter, dialect) : null
  const fieldKey = `filter-field:${filter.id}`
  const valueKey = `filter-value:${filter.id}`
  // The red border is only for what is **wrong**: an empty row just added is not painted red from the start. An empty
  // field control turns red only after it has been left or a value has been typed. A field that is not empty but wrong
  // (a Mongo name that starts with `$`, which can be typed in the input when the fields are unknown) is always red, the
  // same as in the sort and summary controls.
  const isFieldInvalid =
    issue === 'field' &&
    (filter.field.trim() !== '' || isForced || touched.has(fieldKey) || (hasValue && filter.value.trim() !== ''))
  const isValueInvalid =
    issue === 'value' &&
    isOpSupported &&
    isTypeSupported &&
    (filter.value.trim() !== '' || isForced || touched.has(valueKey))

  return (
    <div className="eb-line eb-filter">
      <FieldControl
        className="ffield"
        label={t.builder.field}
        focusKey={fieldKey}
        value={filter.field}
        invalid={isFieldInvalid}
        choices={fields.withId}
        isKnown={fields.isKnown}
        onBlur={() => {
          onTouch(fieldKey)
        }}
        onChange={onField}
      />
      <Select
        className="op"
        label={t.builder.operator}
        value={filter.op}
        invalid={!isOpSupported}
        onChange={(value) => {
          onOp(value as FilterOp)
        }}
      >
        {isOpSupported ? null : <option value={filter.op}>{t.builder.op[filter.op]}</option>}
        {ops.map((op) => (
          <option key={op} value={op}>
            {t.builder.op[op]}
          </option>
        ))}
      </Select>
      {hasValue ? (
        <ValueInput
          filter={filter}
          focusKey={valueKey}
          invalid={isValueInvalid}
          onTouch={() => {
            onTouch(valueKey)
          }}
          onValue={onValue}
        />
      ) : (
        <span className="value" />
      )}
      {hasType ? (
        <Select
          className="type"
          label={t.builder.valueType}
          value={filter.type}
          invalid={!isTypeSupported}
          onChange={(value) => {
            onType(value as ValueType)
          }}
        >
          {isTypeSupported ? null : <option value={filter.type}>{VALUE_TYPE_LABELS[filter.type]}</option>}
          {types.map((type) => (
            <option key={type} value={type}>
              {VALUE_TYPE_LABELS[type]}
            </option>
          ))}
        </Select>
      ) : (
        <span className="type" />
      )}
      <RemoveButton label={t.builder.removeCondition} onClick={onRemove} />
    </div>
  )
}

function ValueInput({
  filter,
  focusKey,
  invalid,
  onTouch,
  onValue,
}: {
  filter: BuilderFilter
  focusKey: string
  invalid: boolean
  onTouch: () => void
  onValue: (value: string) => void
}) {
  const t = useMessages()
  const info = FILTER_OPS[filter.op]
  const type: ValueType = info.stringOnly ? 'string' : filter.type
  const className = `eb-input value${invalid ? ' invalid' : ''}`

  if (info.arity === 'list') {
    return (
      <input
        type="text"
        className={`${className} mono`}
        data-focus={focusKey}
        value={filter.value}
        placeholder={type === 'number' ? '1, 2, 3' : 'a, b, c'}
        // The rule of the list field (`splitList`). Shown in the field's title, because it does not all fit in the
        // placeholder.
        title={t.builder.listRule}
        aria-label={t.builder.values}
        aria-invalid={invalid}
        spellCheck={false}
        autoComplete="off"
        onBlur={onTouch}
        onChange={(event) => {
          onValue(event.target.value)
        }}
      />
    )
  }

  switch (type) {
    case 'null':
      return <span className="eb-muted value mono">null</span>
    case 'boolean':
      return (
        <Select
          className="value"
          label={t.builder.value}
          focusKey={focusKey}
          value={filter.value.trim() === 'false' ? 'false' : 'true'}
          onChange={(value) => {
            onValue(value)
          }}
        >
          <option value="true">true</option>
          <option value="false">false</option>
        </Select>
      )
    case 'timestamp':
      return (
        <input
          type="datetime-local"
          // INFO: Shown to the minute. With seconds, the long date text of a Korean console (`2026. 01. 01.`, the AM/PM
          // marker, then `09:00:00`) was cut off in the value field (measured 2026-09-25, with the editor area at
          // 700px). If the value has seconds (a time typed in a string field was turned into a timestamp), the seconds
          // are shown too, and that ISO value stays as it is until the field is edited.
          step={60}
          className={className}
          data-focus={focusKey}
          value={isoToLocalInput(filter.value)}
          title={t.builder.localTime(timeZoneLabel(filter.value))}
          aria-label={t.builder.value}
          aria-invalid={invalid}
          onBlur={onTouch}
          onChange={(event) => {
            onValue(localInputToIso(event.target.value))
          }}
        />
      )
    default:
      return (
        <input
          type="text"
          inputMode={type === 'number' ? 'decimal' : undefined}
          className={`${className} mono`}
          data-focus={focusKey}
          value={filter.value}
          // INFO: An empty string field does not mean 'not filled in'; it means **equals the empty string**
          // (`equal("")`). If the placeholder did not say so, an empty field would read as an unfinished row.
          placeholder={
            type === 'number'
              ? t.builder.numberPlaceholder
              : type === 'object_id'
                ? t.builder.hexPlaceholder
                : t.builder.emptyStringPlaceholder
          }
          aria-label={t.builder.value}
          aria-invalid={invalid}
          spellCheck={false}
          autoComplete="off"
          onBlur={onTouch}
          onChange={(event) => {
            onValue(event.target.value)
          }}
        />
      )
  }
}

/**
 * ISO (UTC) → the local time of a `datetime-local` field (`YYYY-MM-DDTHH:mm:ss`). Empty when it cannot be read. The
 * field does not show milliseconds, but the stored ISO value stays as it is until the user edits the field
 * (milliseconds do not vanish silently).
 */
function isoToLocalInput(iso: string): string {
  const time = Date.parse(iso)

  if (!Number.isFinite(time)) {
    return ''
  }

  const date = new Date(time)
  const year = date.getFullYear()

  if (year < 0 || year > 9999) {
    return ''
  }

  const pad = (value: number, width = 2) => String(value).padStart(width, '0')

  return `${pad(year, 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}:${pad(date.getSeconds())}`
}

/** The local time of `datetime-local` → ISO (UTC). An empty or partly typed field (the browser gives `''`) is `''`. */
function localInputToIso(local: string): string {
  if (local === '') {
    return ''
  }

  const time = new Date(local).getTime()

  return Number.isFinite(time) ? new Date(time).toISOString() : ''
}

/**
 * The local time zone at that time (`UTC+09:00`). Where daylight saving time exists it differs by date, so it goes by
 * the date of the value, not today's. Without a value, it goes by now.
 */
function timeZoneLabel(iso: string): string {
  const time = Date.parse(iso)
  const minutes = -(Number.isFinite(time) ? new Date(time) : new Date()).getTimezoneOffset()
  const sign = minutes >= 0 ? '+' : '-'
  const absolute = Math.abs(minutes)

  return `UTC${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`
}

/**
 * The pill list control (Select fields, Remove fields, Distinct, Group by). Picked fields appear as pills, and the add
 * control at the end adds them one at a time. If the fields this card receives are known and some are left to add, the
 * add control is a select (`Add field`): picking one makes a pill, and the select goes back to its placeholder. Fields
 * already present are left out of the choices. If the fields are unknown, or there is nothing left to add (every known
 * field is a pill; a select with only a placeholder cannot add anything, third review), it is an input (`ChipInput`,
 * the same rule as `NameControl`). A pill is removed with ×. A pill for which `isBad` holds does not go into the text,
 * so it is red (Mongo's `$` names, which can be typed in the input).
 *
 * The input's text (`draft`) is kept here. **A typed name is never dropped silently**: leaving the input makes it a
 * pill (even without Enter), and so does the input turning into a select (the fields became known). Third review: a
 * typed `price` was visible only in the input and missing from the text, and when a result arrived and the control
 * changed, it was erased. This matches how name controls put text into the form as it is typed. `Insert into editor`
 * makes the input lose focus at the moment of the press (mousedown), so the pill is made first and the inserted text
 * includes it.
 *
 * INFO: The box is not a `<label>`. A pill's × button is also an element a label can point to, so a label without `for`
 * pointed to **the × of the first pill**. Clicking the text of a pill or an empty area made the browser click that ×
 * instead, and a different field dropped out of the query (2026-09-25 review, Chrome 152).
 */
function ChipList({
  values,
  label,
  choices,
  isKnown,
  focusKey,
  invalid = false,
  isBad = () => false,
  onBlur,
  onChange,
}: {
  values: string[]
  label: string
  choices: FieldChoice[]
  isKnown: boolean
  focusKey?: string
  /** There is not a single pill, so the card cannot become text (after it has been left): the box is red. */
  invalid?: boolean
  isBad?: (value: string) => boolean
  onBlur?: () => void
  onChange: (values: string[]) => void
}) {
  const t = useMessages()
  const addable = choices.filter((choice) => !values.includes(choice.value))
  const isPicking = isKnown && addable.length > 0
  const handoff = useFocusHandoff(!isPicking)
  const [draft, setDraft] = useState('')
  const wasPickingRef = useRef(isPicking)

  /**
   * Turns the typed text into pills: one per comma-separated piece (surrounding whitespace stripped, empty pieces and
   * those already present left out). A pasted `name, qty` and a comma entered by an IME are split too; without the
   * split they became a single nonexistent field `name, qty` (third review).
   */
  const addTyped = (text: string) => {
    const next = [...values]

    for (const piece of text.split(',')) {
      const name = piece.trim()

      if (name !== '' && !next.includes(name)) {
        next.push(name)
      }
    }

    if (next.length > values.length) {
      onChange(next)
    }
  }

  // The input turned into a select: make a pill of the text left in the input (the rule above). Focus has gone to the
  // new select (`useFocusHandoff`), and that select swallows the characters typed after that.
  useLayoutEffect(() => {
    const wasPicking = wasPickingRef.current

    wasPickingRef.current = isPicking

    if (!isPicking || wasPicking || draft === '') {
      return
    }

    addTyped(draft)
    setDraft('')
  }, [isPicking, draft, addTyped])

  return (
    <div
      className={`eb-input eb-chips${invalid ? ' invalid' : ''}`}
      role="group"
      aria-label={label}
      onBlur={(event) => {
        const next = event.relatedTarget

        if (onBlur !== undefined && (!(next instanceof Node) || !event.currentTarget.contains(next))) {
          onBlur()
        }
      }}
    >
      {values.map((value) => (
        <span
          key={value}
          className={`eb-chip${isBad(value) ? ' invalid' : ''}`}
          title={isBad(value) ? t.builder.leftOutDollar : undefined}
        >
          <span className="text mono" title={isBad(value) ? undefined : value}>
            {value}
          </span>
          <button
            type="button"
            className="drop"
            aria-label={t.builder.removeValue(value)}
            onClick={() => {
              onChange(values.filter((item) => item !== value))
              // The clicked × disappears together with its pill, so move focus to the add control instead of letting it
              // fall to the document.
              handoff.focus()
            }}
          >
            <span className="icon">
              <CloseIcon />
            </span>
          </button>
        </span>
      ))}
      {isPicking ? (
        <span className="eb-select add">
          <select
            ref={handoff.selectRef}
            className="eb-input mono placeholder"
            aria-label={t.builder.addField}
            data-focus={focusKey}
            value=""
            onKeyDown={(event) => {
              // INFO: In this control a pick becomes a pill at once. A closed select changes its value and fires change
              // on every key that moves the row (Chrome: type-ahead everywhere; the up, down, left and right arrows,
              // Home, End, PageUp and PageDown everywhere but Mac). Left alone, each key added a pill and was written
              // into the query (2026-09-25 review). So swallow the key and open the list: one pick in the list is one
              // change. The key is swallowed even in browsers that cannot open the list (`showPicker` is missing or
              // refuses); there Space or Alt+↓ opens it. While the select has just been handed focus from an input
              // being typed in, character keys are swallowed without opening the list (`useFocusHandoff`).
              if (handoff.guardKey(event) || !isPickKey(event)) {
                return
              }

              event.preventDefault()

              try {
                event.currentTarget.showPicker()
              } catch {
                // Could not open the list; see the INFO above.
              }
            }}
            onMouseDown={handoff.release}
            onBlur={handoff.release}
            onChange={(event) => {
              const name = event.target.value

              if (name !== '' && !values.includes(name)) {
                onChange([...values, name])
              }
            }}
          >
            <option value="">{t.builder.addField}</option>
            {addable.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </span>
      ) : (
        <ChipInput
          inputRef={handoff.inputRef}
          draft={draft}
          focusKey={focusKey}
          onDraft={(text, isComposingText) => {
            // When the typed text contains a comma (it was pasted), what comes before the last comma becomes pills and
            // what comes after stays as the text being typed. Do not split while an IME is composing: changing the text
            // under composition breaks it. A comma that went in then is split when the pill is made (Enter, or leaving
            // the input).
            const at = text.lastIndexOf(',')

            if (isComposingText || at < 0) {
              setDraft(text)
              return
            }

            addTyped(text.slice(0, at))
            setDraft(text.slice(at + 1).trimStart())
          }}
          onCommit={() => {
            addTyped(draft)
            setDraft('')
          }}
          onRemoveLast={() => {
            if (values.length > 0) {
              onChange(values.slice(0, -1))
            }
          }}
        />
      )}
    </div>
  )
}

/**
 * The add control of the pill list when it is an input (`ChipList` holds the typed text). Enter, a comma, or leaving
 * the input turns the typed name into a pill, and Backspace in an empty input removes the last pill. Enter neither
 * closes the dialog nor inserts anything.
 *
 * INFO: Enter and comma during IME composition are ignored (`isComposing`). In the first version of the typed pill
 * input, the Enter that ends a Korean word made two pills: the whole word, and its leftover last syllable (2026-09-25
 * review). The Enter that comes after composition has ended makes the one pill.
 */
function ChipInput({
  inputRef,
  draft,
  focusKey,
  onDraft,
  onCommit,
  onRemoveLast,
}: {
  inputRef: (node: HTMLInputElement | null) => void
  draft: string
  focusKey?: string
  onDraft: (text: string, isComposingText: boolean) => void
  onCommit: () => void
  onRemoveLast: () => void
}) {
  const t = useMessages()

  return (
    <input
      ref={inputRef}
      type="text"
      className="eb-input mono"
      aria-label={t.builder.addField}
      data-focus={focusKey}
      value={draft}
      placeholder={t.builder.fieldPlaceholder}
      spellCheck={false}
      autoComplete="off"
      onKeyDown={(event) => {
        if (isComposing(event)) {
          return
        }

        if (event.key === 'Enter' || event.key === ',') {
          event.preventDefault()
          onCommit()
        } else if (event.key === 'Backspace' && event.currentTarget.value === '') {
          onRemoveLast()
        }
      }}
      onBlur={onCommit}
      onChange={(event) => {
        onDraft(event.target.value, (event.nativeEvent as InputEvent).isComposing === true)
      }}
    />
  )
}
