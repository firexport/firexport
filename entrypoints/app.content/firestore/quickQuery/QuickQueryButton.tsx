import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'

import { requestGetLicense } from '../../../../utils'
import { useFeatureOn } from '../../../../utils/featureSwitchStore'
import { useMessages } from '../../../../utils/i18n/current'
import {
  FREE_QUICK_QUERY_LIMIT,
  quickCollectionOf,
  quickQueriesElsewhere,
  quickQueriesOf,
} from '../../../../utils/quickQuery'
import type { QuickQuery } from '../../../../utils/quickQuery'
import { consoleHref } from '../../consoleLocation'
import { CloudSaveLine } from '../../ui/CloudSaveLine'
import { Feature } from '../../ui/Feature'
import { NewsDot, useNewsSpot } from '../../ui/NewsMark'
import { BoltIcon } from '../../ui/icons'
import { useTopLayer } from '../../ui/useTopLayer'
import { trackUiView } from '../../views'
import { noteAskedBuilderQuery, noteAskedEditorQuery } from '../chart/asked'
import { editorBuilderSession, mergeFields, sourceKeyOf } from '../editorBuilderStore'
import { detectEditorDialect, focusEditor, readExplorerCollections, readExplorerPath } from '../consoleEditor'
import { sourceIssue } from '../editorQuery'
import type { EditorDialect } from '../editorQuery'
import { latestPipelineRun } from '../pipeline'
import type { PipelineRun } from '../pipeline'
import { fieldsOfRun } from '../pipelineFields'
import { isInsertedOutputRun, isSourceShapedRun } from '../pipelineShape'
import { readDatabasePrefix, readResultFieldNames } from '../util'
import { AskForm, failureText, useAskReturnFocus } from './AskForm'
import { geminiPanelInset, isGeminiPanelOpen, isInGeminiPanel, watchGeminiPanel } from './consoleGemini'
import { builderCurrentFilter, editorCurrentFilter } from './currentFilter'
import type { CurrentFilter } from './currentFilter'
import { startCreateQuickQuery, startEditQuickQuery } from './dialogHost'
import { isFreeFullOpener, isQuickQueryUpgradeOpen, useQuickQueryDialog } from './dialogStore'
import { questionPrompt } from './question'
import { askQuestion, useQuestion } from './questionStore'
import { QuickChips, QuickHead } from './QuickChips'
import { QuickQuestion } from './QuickQuestion'
import { executeQuickQuery, runQuickQuery } from './run'
import type { QuickRunFailure, QuickRunResult, QuickRunTarget } from './run'
import { askedFilters, blockOf, describeQuick, editorSurfaceOf, quickPlaceLabel, quickTitle } from './support'
import type { QuickSurface } from './support'
import { quickQueryDatabaseOf, useQuickQueries } from './useQuickQueries'
import type { QuickQueryDatabase } from './useQuickQueries'
import { allowInProject, hasAllFeatures } from '../../plan/projectPlan'

// **The quick query button and its box** in the query builder box and the Enterprise query editor (2026-10-23). They
// take the place of recent queries. In the query builder the button is where `Recent queries` used to be (next to Run
// and Clear: a text button with the same weight as Clear, attached by quickQuery/gate.tsx). In the editor it is next to
// our `Query builder` button (the same outlined shape as that button; the editor never had recent queries. The host of
// that button draws both: `mountEditorBuilder` in checkAndRender.tsx).
//
// - Clicking it opens the box below the button (top layer, closed by an outside click or Escape: the same rules as the
//   old recent queries box and 'Go to document'). When there is not enough room below, it opens upward (`placementOf`).
//   When it closes by Escape or after a run, focus goes back to the button: a manual popover does not return it, so it
//   used to fall to `<body>`.
// - Inside the box (design chosen 2026-12-11, see the header comment of QuickChips.tsx): a header row (lightning bolt ·
//   Quick queries · one slot for the scope … Firexport), the natural language field (QuickQuestion.tsx: it asks the
//   console's Gemini and runs the query in the answer right there. If it cannot, the reason is below the field), the
//   pills, and the footer (sign-in row · free count).
// - **The box stays open while asking** (2026-12-11. Before that, the box closed and then asked). It closes when the
//   query in the answer runs. When the Gemini panel opens alongside, the console gets narrower by that much: the box
//   follows the button and stays to the left of the panel (being in the top layer, it could cover the panel). Clicking
//   inside the panel or pressing Escape there does not close the box, because the user presses send and reads the
//   answer there. If the box was closed in the meantime, it opens again when the question fails.
// - The quick queries of **this collection** appear as pills (since 2026-11-02, utils/quickQuery.ts). That collection
//   is the scope in the URL for the query builder, and the collection field for the editor: the pills follow the field
//   as it is edited. When the collection is unknown (there is no scope, or the field is empty or holds a document
//   path), `+`, "Save current filter" and the natural language field neither open the form nor ask, and say so instead:
//   there is no telling where to save or where to run. Clicking a pill runs it right away. If the quick query asks for
//   values, input fields appear in place of the pill and Enter runs it (AskForm.tsx: Escape in those fields only stops
//   the asking and goes back to that pill). A quick query that cannot run here is dimmed, and clicking it gives the
//   reason below the pills. Hovering a pill shows ✎ at its corner (edit and delete; after a delete, focus goes to `+`).
//   The full name, if cut off, and what it does are in the pill's title.
// - **The editor has a collection field** (in the scope slot of the header row): the editor text has no separate scope,
//   so the collection to apply the quick query to is chosen here. Its initial value is the collection that holds the
//   results of the last run; if that does not tell, the collection where a quick query was last run in this tab; if
//   there is none, the place the explorer points to (it is a suggestion and can be edited, `initialEditorCollection`).
//   The whole editor text is replaced, so after a run focus goes to the editor (same as Insert in the editor builder:
//   ⌘Z works right away).
// - **The query builder has one slot for the scope**: the scope in the URL, that is, the scope of the last run (the
//   console writes it to the URL only on a run, so it is not a scope field that was edited but not run). A collection
//   is `/users`, a collection group is its ID (`scopeName` of the URL as is). Until 2026-12-11 this was a sentence,
//   'Runs on …'.
// - "Save current filter" (the dashed pill) appears only when a filter is applied now (currentFilter.ts): for the query
//   builder, the last run in the URL; for the editor, when the text is exactly what we put in (quick query, natural
//   language field, editor builder). Clicking it opens a new quick query form filled with those conditions.
// - Field suggestions in the form: the columns of the result table for the query builder, and the fields seen in that
//   collection for the editor (`editorFieldHints`). "Works in" in the form lists only the places this database has
//   (`formSurfaces`).
// - Without a license, the footer says how many of the free ones are used. When the free ones are used up, `+` (and
//   "Save current filter") opens the pricing dialog (dialogHost.tsx), and the box behind it says so (only while they
//   are still used up: the message goes away after deleting one or activating a license. Activating asks for the free
//   count again). Without a license, **quick queries from elsewhere** appear below the pills with their name and
//   `project · database · collection`, because the free count includes them (2026-10-27). They can be neither run nor
//   edited here; that is done in their own collection.
// - Analytics: `ui_view` (`quick_queries`, `screen`) each time the box opens (it opens by a click; reopening because
//   the natural language field failed counts too). Runs are sent by run.ts, and the natural language field by
//   questionStore.ts.

/** However tall the screen is, the box does not grow past this. */
const MAX_POP_PX = 560
/** The margin kept above, below and to the right of the box. */
const VIEWPORT_MARGIN_PX = 16
/** Between the button and the box. */
const POP_GAP_PX = 6
/**
 * When the room below the button is less than this and there is more above, the box opens upward. The brand,
 * collection, notice and footer rows take about 122px in the query builder and 148px in the editor (2026-10-27 QA,
 * measured in headless Chrome with style.scss. With the scope row and undo notice added the same day it is that much
 * larger; that was not measured), so below that the list collapsed to 0px and the footer spilled out of the box. The
 * notice row was removed on 2026-11-02, so it is smaller now; the value is left as it was.
 */
const FLIP_BELOW_PX = 240
/** Box width. It must equal `.quick-pop` in style.scss for the placement to come out right. */
const POP_WIDTH_PX = 380

/** Reasons that mean the collection field is wrong: the field is marked and gets focus. */
const COLLECTION_FAILURES: QuickRunFailure[] = ['no_collection', 'document_path', 'empty_segment']

/**
 * For each database, the editor collection where a quick query was last run in this tab, and the last run from
 * **before** that quick query (`initialEditorCollection` uses it to tell whether that quick query's response has
 * arrived). Forgotten on reload: the same lifetime as the editor builder's session (editorBuilderStore.ts).
 */
const editorCollections = new Map<string, { collection: string; runBefore: PipelineRun | undefined }>()

type Placement = { left: number; top?: number; bottom?: number; maxPx: number }

export function QuickQueryButton({ surface }: { surface: 'builder' | 'editor' }) {
  const t = useMessages()
  const texts = t.quickQuery
  const { queries, isLoaded } = useQuickQueries()
  const [isOpen, setIsOpen] = useState(false)
  // INFO: Computed from the URL at the moment of opening. This button stays mounted when the URL changes, so the
  // location from render time is stale (same as the old recent queries).
  const [database, setDatabase] = useState<QuickQueryDatabase | null>(null)
  const [databaseKey, setDatabaseKey] = useState('')
  const [scope, setScope] = useState<BuilderScope | null>(null)
  const [dialect, setDialect] = useState<EditorDialect>('native')
  const [collection, setCollection] = useState('')
  const [isCollectionInvalid, setIsCollectionInvalid] = useState(false)
  const [collectionHints, setCollectionHints] = useState<string[]>([])
  const [asking, setAsking] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [isRunning, setIsRunning] = useState(false)
  const [freeUsed, setFreeUsed] = useState<number | null>(null)
  // The query builder's current filter: the last run in the URL ("Save current filter", currentFilter.ts). Read on
  // opening.
  const [builderCurrent, setBuilderCurrent] = useState<CurrentFilter | null>(null)
  const question = useQuestion()

  const wrapperRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const collectionRef = useRef<HTMLInputElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  const popRef = useTopLayer(isOpen)
  const askReturn = useAskReturnFocus(asking, addRef)
  const [placement, setPlacement] = useState<Placement | null>(null)

  // ID of the collection being viewed: the scope in the URL for the query builder, the collection field for the editor.
  // null when unknown (see the header comment).
  const collectionId =
    surface === 'builder'
      ? scope === null
        ? null
        : quickCollectionOf(scope.name)
      : editorCollectionIssue(collection, dialect) === null
        ? quickCollectionOf(collection)
        : null
  const where = database === null ? null : { ...database, collection: collectionId }
  const here = quickQueriesOf(queries, where)
  // The ones elsewhere that the free count includes. Shown only without a license (`freeUsed`).
  const elsewhere = freeUsed === null ? [] : quickQueriesElsewhere(queries, where)
  const { freeFull, besideGemini } = useQuickQueryDialog()
  // The `+` of this box asked for the pricing dialog because the free ones are used up. The message is drawn only while
  // they are still used up.
  const [isFreeFull, setIsFreeFull] = useState(false)
  const quickSurface: QuickSurface = surface === 'builder' ? 'builder' : editorSurfaceOf(dialect)
  // The places this database has, for the "Works in" row of the form and the text of the empty state. The edition
  // decides them: Standard has the panel and the query builder, Enterprise only the editor (2026-10-27 QA: the form
  // always drew all three, so it showed array-contains on MongoDB compatibility as ✓✓✓). Panel view on Enterprise
  // Native has no filter card (measured the same day: there is no filter icon in the collection header), so there is no
  // place for our row, yet it showed 'Panel view filter ✓'.
  const formSurfaces: QuickSurface[] = surface === 'builder' ? ['panel', 'builder'] : [quickSurface]

  // The dot on a button that holds a new feature (2026-12-13, ui/NewsMark.tsx; `quick-question` in utils/news.ts).
  // Nothing appears when there is no unseen news.
  const newsSpot = useNewsSpot('quick-question')
  const isQuestionOn = useFeatureOn('firestore/collection/query-in-words')

  const open = useCallback(() => {
    const url = new URL(consoleHref())
    const nextDatabaseKey = readDatabasePrefix(url) ?? ''

    setDatabase(quickQueryDatabaseOf(url))
    setDatabaseKey(nextDatabaseKey)
    setAsking(null)
    setFailure(null)
    setIsFreeFull(false)
    setIsCollectionInvalid(false)

    if (surface === 'editor') {
      const nextDialect = detectEditorDialect(latestPipelineRun(nextDatabaseKey)?.isMongo)

      setDialect(nextDialect)
      setCollection(initialEditorCollection(nextDatabaseKey, nextDialect))
      setCollectionHints(readExplorerCollections())
      trackUiView('quick_queries', { screen: nextDialect === 'mongo' ? 'firestore_mongo' : 'firestore_editor' })
    } else {
      setScope(builderScopeOf(url))
      setBuilderCurrent(builderCurrentFilter(url))
      trackUiView('quick_queries', { screen: 'firestore' })
    }

    setIsOpen(true)
  }, [surface])

  // The natural language field failed. If the box is still open, the reason appears below the field
  // (QuickQuestion.tsx). If it was closed in the meantime, it opens again to show the reason (`reopen` in
  // questionStore.ts). A request that already exists at mount is a past one.
  const reopenSeenRef = useRef(question.reopen.serial)

  useEffect(() => {
    if (question.reopen.serial === reopenSeenRef.current) {
      return
    }

    reopenSeenRef.current = question.reopen.serial

    if (
      !isOpen &&
      question.reopen.place === surface &&
      buttonRef.current !== null &&
      placementOf(buttonRef.current) !== null
    ) {
      open()
    }
  }, [question.reopen, surface, open, isOpen])

  // Without a license, the footer says how many of the free ones are used. It is asked on every opening (background
  // decides; no network involved). It is asked again each time a "free ones used up" request arrives and each time a
  // license is activated (`freeFull`): after activation, the free count and the group from elsewhere are removed.
  useEffect(() => {
    if (!isOpen) {
      return
    }

    let isCurrent = true

    requestGetLicense()
      .catch(() => null)
      .then((license) => {
        if (isCurrent) {
          // INFO: Free also has no limit in the active project (2026-12-13, plan/projectPlan.ts), so that line does not
          // appear.
          setFreeUsed(license === null && !hasAllFeatures() ? queries.length : null)
        }
      })

    return () => {
      isCurrent = false
    }
  }, [isOpen, queries.length, freeFull.serial])

  // The `+` of this box opened the pricing dialog because the free ones are used up (likewise for the request from the
  // recount on saving), so say so. The group below the list shows where they are. Cleared when the request came from
  // another button or a license was activated.
  useEffect(() => {
    if (freeFull.serial === 0) {
      return
    }

    const isMine = isFreeFullOpener(freeFull, addRef.current) || isFreeFullOpener(freeFull, saveRef.current)

    setIsFreeFull(isMine)

    if (isMine) {
      setFailure(null)
    }
  }, [freeFull])

  const freeFullLine =
    isFreeFull && freeUsed !== null && freeUsed >= FREE_QUICK_QUERY_LIMIT
      ? texts.freeFull(FREE_QUICK_QUERY_LIMIT)
      : null

  useLayoutEffect(() => {
    const button = buttonRef.current

    if (!isOpen || !button) {
      return
    }

    setPlacement(placementOf(button))
  }, [isOpen])

  // **Stays attached to the button while scrolling** (2026-10-23). The box is `position: fixed` in the top layer, so it
  // stays at the coordinates from the moment it opened: when the console's scroll container (the body of the query
  // builder or editor) moves, only the button moves. So on a scroll of any container (capture, because scroll does not
  // bubble) or a window resize, it is placed again from the button's position in the next frame. If the button goes off
  // screen or under the console's fixed header, the box closes: a box whose button cannot be seen is just floating
  // (`isButtonShown`). It is also placed again when the Gemini panel opens or closes and changes the console's width
  // (see the header comment; the window size does not change then).
  useEffect(() => {
    if (!isOpen) {
      return
    }

    let frame = 0

    const follow = () => {
      if (frame !== 0) {
        return
      }

      frame = requestAnimationFrame(() => {
        frame = 0

        const button = buttonRef.current
        const next = button === null ? null : placementOf(button)

        if (next === null) {
          setIsOpen(false)
          return
        }

        setPlacement(next)
      })
    }

    document.addEventListener('scroll', follow, true)
    window.addEventListener('resize', follow)

    const stopWatching = watchGeminiPanel(follow)

    return () => {
      document.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', follow)
      stopWatching()

      if (frame !== 0) {
        cancelAnimationFrame(frame)
      }
    }
  }, [isOpen])

  // Closes when the form stands beside Gemini (2026-12-11, `besideGemini` in dialogStore.ts): this box is in the top
  // layer too, so it could cover the console's Gemini panel. Focus is in the form, so there is nothing to give back.
  useEffect(() => {
    if (besideGemini) {
      setIsOpen(false)
    }
  }, [besideGemini])

  // Closes on an outside press or Escape: the same check as PanelGoTo.tsx (composedPath, pointerdown capture) for the
  // same reason. Inside means only the box (and the button), not the host: in the editor the host is shared with the
  // builder button, so pressing that button left the box open under the builder dialog (2026-10-27 QA). Both hosts have
  // an open shadow root, so the box shows up in the path as is. While one of our dialogs (the form, the pricing dialog)
  // is up, the press or Escape belongs to that dialog and the box does not close (after closing the dialog, the user
  // comes back to the updated list). Being capture, this sees the event before anything in the box, so it steps aside
  // here for the Escapes that something in the box takes first: Escape during IME composition (canceling a Japanese
  // conversion) and Escape in the ask fields (AskForm only stops the asking). Both used to close the box and lose what
  // was typed (same QA: the ask fields were observed in the real console, the composition one with a fake event).
  useEffect(() => {
    if (!isOpen) {
      return
    }

    const wrapper = wrapperRef.current

    const onPointerDown = (event: Event) => {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : []

      // Inside the Gemini panel is not outside: while asking, the user presses send and reads the answer there (see the
      // header comment).
      if ((wrapper && path.includes(wrapper)) || isOurDialog(path) || (isGeminiPanelOpen() && isInGeminiPanel(path))) {
        return
      }

      setIsOpen(false)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) {
        return
      }

      const path = event.composedPath()

      if (
        path.some((node) => node instanceof Element && node.classList.contains('quick-ask')) ||
        isOurDialog(path) ||
        isInGeminiPanel(path)
      ) {
        return
      }

      if (isFocusIn(popRef.current)) {
        buttonRef.current?.focus({ preventScroll: true })
      }

      setIsOpen(false)
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [isOpen, popRef])

  const target = (): QuickRunTarget =>
    surface === 'builder' ? { surface: 'builder' } : { surface: 'editor', dialect, collection }

  const fieldHints = (): string[] =>
    surface === 'builder' ? readResultFieldNames() : editorFieldHints(databaseKey, collection, dialect)

  const run = async (query: QuickQuery, values: string[]): Promise<QuickRunResult> => {
    const pop = popRef.current
    const hadFocus = isFocusIn(pop)
    const runBefore = surface === 'editor' ? latestPipelineRun(databaseKey) : undefined

    setIsRunning(true)
    setFailure(null)
    setIsCollectionInvalid(false)

    const result = await runQuickQuery(query, values, target())

    setIsRunning(false)

    if (result.ok) {
      if (surface === 'editor') {
        editorCollections.set(databaseKey, { collection: collection.trim(), runBefore })
        // Replacing the editor text is a single undo step, and ⌘Z only reaches it when the editor has focus (measured
        // 2026-10-27: after clicking the editor once, one ⌘Z undid it all). The box is a manual popover, so it does not
        // return focus to the editor.
        focusEditor()
      }

      // If focus is in a field that the box hides, it falls to `<body>`, so give it back to the button. Focus that
      // moved elsewhere in the meantime (the editor, wherever the user clicked) is left alone.
      if (hadFocus && (isFocusIn(pop) || isFocusOnBody())) {
        buttonRef.current?.focus({ preventScroll: true })
      }

      setAsking(null)
      setIsOpen(false)
    } else if (result.reason !== 'value') {
      showFailure(result.reason)
    }

    return result
  }

  const showFailure = (reason: Exclude<QuickRunResult, { ok: true }>['reason']) => {
    setFailure(failureText(t, reason))

    if (surface === 'editor' && reason !== 'value' && COLLECTION_FAILURES.includes(reason)) {
      setIsCollectionInvalid(true)
      collectionRef.current?.focus()
    }
  }

  // The editor's current filter: only when the editor text is exactly what we put in ("Save current filter",
  // currentFilter.ts). The editor cannot be edited while the box is open.
  const editorCurrent = useMemo(
    () => (isOpen && surface === 'editor' ? editorCurrentFilter(databaseKey, collection, dialect) : null),
    [isOpen, surface, databaseKey, collection, dialect],
  )
  const current = surface === 'builder' ? builderCurrent : editorCurrent

  // The natural language field asks with the box left open (see the header comment). The query in the answer runs in
  // the place that asked (same button and database); if the user left the screen in the meantime, it gives up. When it
  // runs, the box closes. When it cannot, the reason is given below the field, and if the box was closed in the
  // meantime it opens again (questionStore.ts).
  const ask = (text: string) => {
    if (database === null) {
      return
    }

    // When the collection is unknown, do not ask: there is nowhere to run it (same message as `+`).
    if (collectionId === null) {
      showFailure(collectionFailure(surface, collection, dialect))
      return
    }

    const prompt = questionPrompt(
      { question: text, collection: collectionId, fields: fieldHints(), surface: quickSurface },
      texts,
    )

    if (prompt === null) {
      return
    }

    const runTarget = target()
    const runDatabaseKey = databaseKey
    const runCollection = collection.trim()
    const button = buttonRef.current

    setFailure(null)
    askQuestion({
      place: surface,
      surface: quickSurface,
      screen: surface === 'builder' ? 'firestore' : dialect === 'mongo' ? 'firestore_mongo' : 'firestore_editor',
      prompt,
      run: async (shape) => {
        if (
          button === null ||
          !button.isConnected ||
          (readDatabasePrefix(new URL(consoleHref())) ?? '') !== runDatabaseKey
        ) {
          return 'gone'
        }

        const runBefore = surface === 'editor' ? latestPipelineRun(runDatabaseKey) : undefined
        const result = await executeQuickQuery(shape, runTarget)

        if (result.ok) {
          // This query came from this request: when the chart of its result asks for a Gemini suggestion, the request
          // is sent along (chart/asked.ts).
          if (surface === 'editor') {
            noteAskedEditorQuery(runDatabaseKey, text)
          } else {
            noteAskedBuilderQuery(text)
          }

          if (surface === 'editor') {
            editorCollections.set(runDatabaseKey, { collection: runCollection, runBefore })
            focusEditor()
          } else if (isFocusIn(popRef.current) || isFocusOnBody()) {
            // Focus that was in a field the box hides, or in the Gemini panel just closed, falls to `<body>`, so give
            // it back to the button (same as when running a pill).
            button.focus({ preventScroll: true })
          }

          setIsOpen(false)
        }

        return result
      },
    })
  }

  // "Save current filter": a new quick query form filled with that filter. When it is unknown which collection it
  // belongs to, it gives the same message as `+`.
  const saveCurrent = () => {
    if (database === null || current === null) {
      return
    }

    if (collectionId === null) {
      showFailure(collectionFailure(surface, collection, dialect))
      return
    }

    startCreateQuickQuery(
      { ...database, collection: collectionId },
      fieldHints(),
      saveRef.current,
      formSurfaces,
      current,
    ).catch((e) => console.log(e))
  }

  // `+ New quick query`: when it is unknown which collection it belongs to, nothing is created. The message is the same
  // as for a run (see the header comment).
  const add = () => {
    if (database === null) {
      return
    }

    if (collectionId === null) {
      showFailure(collectionFailure(surface, collection, dialect))
      return
    }

    startCreateQuickQuery({ ...database, collection: collectionId }, fieldHints(), addRef.current, formSurfaces).catch(
      (e) => console.log(e),
    )
  }

  const pick = (query: QuickQuery) => {
    if (isRunning || blockOf(query, quickSurface) !== null) {
      return
    }

    if (askedFilters(query).length > 0) {
      setFailure(null)
      setAsking(query.id)
      return
    }

    run(query, []).catch((e) => console.log(e))
  }

  const popStyle: CSSProperties | undefined = placement
    ? { left: placement.left, top: placement.top, bottom: placement.bottom, maxHeight: placement.maxPx }
    : undefined

  return (
    <div ref={wrapperRef} className={`quick-query ${surface}`}>
      <button
        ref={buttonRef}
        type="button"
        className={`quick-query-button ${surface}${isOpen ? ' on' : ''}`}
        aria-haspopup="true"
        aria-expanded={isOpen}
        onClick={(event) => {
          event.stopPropagation()

          if (isOpen) {
            setIsOpen(false)
          } else if (allowInProject('quick_query')) {
            // The news dot (2026-12-13, ui/NewsMark.tsx): opening counts as seen. The natural language field in the box
            // shows `New` (QuickQuestion.tsx).
            if (isQuestionOn) {
              newsSpot.open()
            }

            // INFO: Active project (2026-12-13, plan/projectPlan.ts): when a free user clicks in another project, the
            // pricing dialog opens instead of the box.
            open()
          }
        }}
      >
        <span className="icon">
          <BoltIcon />
        </span>
        <span className="text">{texts.title}</span>
        {newsSpot.hasDot && isQuestionOn ? <NewsDot /> : null}
      </button>

      <div
        ref={popRef}
        popover="manual"
        className={`quick-pop${isOpen ? ' open' : ''}`}
        style={popStyle}
        aria-hidden={!isOpen}
        onClick={(event) => {
          event.stopPropagation()
        }}
        onKeyDown={(event) => {
          // Keeps keys pressed in the box from reaching the console (the editor's shortcuts, Enter in the query builder
          // form).
          event.stopPropagation()
        }}
      >
        {/* Says who put up this box, because it appears where the console's own menus do (same reasoning as
            PanelGoTo.tsx). One slot for the scope: the query builder shows its scope, and the editor has the
            collection field there. */}
        <QuickHead>
          {surface === 'editor' ? (
            <span className="quick-collection">
              <input
                ref={collectionRef}
                type="text"
                value={collection}
                list="firexport-quick-query-collections"
                placeholder={texts.collection}
                aria-label={texts.collection}
                className={isCollectionInvalid ? 'invalid' : undefined}
                aria-invalid={isCollectionInvalid}
                spellCheck={false}
                autoComplete="off"
                tabIndex={isOpen ? 0 : -1}
                onChange={(event) => {
                  setCollection(event.target.value)
                  setFailure(null)
                  setIsCollectionInvalid(false)
                }}
              />
              <datalist id="firexport-quick-query-collections">
                {collectionHints.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </span>
          ) : scope !== null ? (
            <span className="quick-scope" title={scope.name}>
              {scope.name}
            </span>
          ) : null}
        </QuickHead>

        {/* "Query in plain words" has a single switch: the popup lists it only at the place of the collection filter
            card, but it is the same field, so it is removed here too (2026-12-20). */}
        <Feature id="firestore/collection/query-in-words">
          <QuickQuestion place={surface} onAsk={ask} tabIndex={isOpen ? 0 : -1} />
        </Feature>

        <div className="body">
          {!isLoaded || database === null ? null : asking !== null ? (
            here
              .filter((query) => query.id === asking)
              .map((query) => (
                <AskForm
                  key={query.id}
                  query={query}
                  onRun={(values) => run(query, values)}
                  onCancel={() => {
                    askReturn.cancel(query.id)
                    setAsking(null)
                  }}
                />
              ))
          ) : (
            <QuickChips
              queries={here}
              surface={quickSurface}
              tabIndex={isOpen ? 0 : -1}
              openerRef={askReturn.openerRef}
              onPick={pick}
              onEdit={(query, pencil) => {
                startEditQuickQuery(query, fieldHints(), pencil, addRef.current, formSurfaces).catch((e) =>
                  console.log(e),
                )
              }}
              addRef={addRef}
              onAdd={add}
              saveRef={saveRef}
              onSaveCurrent={current === null ? null : saveCurrent}
            />
          )}
          {elsewhere.length > 0 ? (
            <section className="elsewhere" aria-label={texts.elsewhereTitle}>
              <h3 className="elsewhere-title">{texts.elsewhereTitle}</h3>
              <ul className="list">
                {elsewhere.map((query) => (
                  <li
                    key={query.id}
                    className="entry elsewhere-entry"
                    title={quickTitle(query.name, describeQuick(query), quickPlaceLabel(query))}
                  >
                    <span className="name">{query.name}</span>
                    <span className="place">{quickPlaceLabel(query)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        {(failure ?? freeFullLine) !== null ? <p className="quick-problem">{failure ?? freeFullLine}</p> : null}

        <div className="quick-foot">
          <CloudSaveLine from="quick_queries" />
          {freeUsed !== null ? (
            <span className="free">
              {texts.freeUsed(Math.min(freeUsed, FREE_QUICK_QUERY_LIMIT), FREE_QUICK_QUERY_LIMIT)}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/**
 * Where the box goes: aligned to the left of the button, and pulled into the viewport when there is not enough room on
 * the right (the same rule as the old recent queries box). Below the button is the default, with the height that is
 * left there. When the room below is less than `FLIP_BELOW_PX` and there is more above, it opens above the button
 * (`bottom`: the box grows upward. The other menus in this codebase flip the same way). The query builder's button
 * moves down with every WHERE row added, and in a short window, such as with DevTools docked at the bottom, the list
 * collapsed to 0px (2026-10-27 QA). null when the button is not visible: the caller closes the box.
 */
function placementOf(button: HTMLElement): Placement | null {
  const anchor = button.getBoundingClientRect()

  if (!isButtonShown(button, anchor)) {
    return null
  }

  // Stays to the left of the open Gemini panel: being in the top layer, the box would cover it (see the header
  // comment).
  const right = window.innerWidth - (isGeminiPanelOpen() ? geminiPanelInset() : 0)
  const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(anchor.left, right - POP_WIDTH_PX - VIEWPORT_MARGIN_PX))
  const below = window.innerHeight - anchor.bottom - POP_GAP_PX - VIEWPORT_MARGIN_PX
  const above = anchor.top - POP_GAP_PX - VIEWPORT_MARGIN_PX

  if (below < FLIP_BELOW_PX && above > below) {
    return {
      left,
      bottom: window.innerHeight - anchor.top + POP_GAP_PX,
      maxPx: Math.min(MAX_POP_PX, Math.max(0, above)),
    }
  }

  return { left, top: anchor.bottom + POP_GAP_PX, maxPx: Math.min(MAX_POP_PX, Math.max(0, below)) }
}

/**
 * Whether the button is visible: not when it is outside the viewport, and not when something else covers its center.
 * **The console's header is fixed, so scrolling the body moves the button under it** (measured 2026-10-23: after
 * scrolling the query builder's body `main.content` by 250px, the button was at y 14~54, but the element at its center
 * was a link in the header; only the box was left floating below the header). It is visible if the element found at
 * that point is the button or our host (from outside the shadow root it shows up as the host). If nothing can be found
 * (where that API does not exist), it counts as visible.
 */
function isButtonShown(button: HTMLElement, anchor: DOMRect): boolean {
  if (anchor.bottom < 0 || anchor.top > window.innerHeight) {
    return false
  }

  const hit =
    typeof document.elementFromPoint === 'function'
      ? document.elementFromPoint(anchor.left + anchor.width / 2, anchor.top + anchor.height / 2)
      : null

  if (hit === null) {
    return true
  }

  const root = button.getRootNode()
  const host = root instanceof ShadowRoot ? root.host : null

  return button.contains(hit) || (host !== null && (hit === host || host.contains(hit)))
}

/**
 * Whether the press or Escape belongs to one of our dialogs: it went through the form (`<dialog>`), or the pricing or
 * license dialog of the same host is up (opened by the `+` of someone who has used up the free ones). That dialog is a
 * popover and does not take focus, so the Escape comes from the box's `+`. That is why this checks whether the dialog
 * is up instead of the path (`isQuickQueryUpgradeOpen` in dialogStore.ts; before, that Escape or press closed the box
 * under the dialog, 2026-10-27 QA).
 */
function isOurDialog(path: EventTarget[]): boolean {
  return (
    path.some((node) => node instanceof Element && node.classList.contains('quick-query-form')) ||
    isQuickQueryUpgradeOpen()
  )
}

/** Whether focus is inside the element, judged by `activeElement` of the document or shadow root it lives in. */
function isFocusIn(element: HTMLElement | null): boolean {
  const active = (element?.getRootNode() as DocumentOrShadowRoot | undefined)?.activeElement ?? null

  return element !== null && active !== null && element.contains(active)
}

function isFocusOnBody(): boolean {
  return document.activeElement === null || document.activeElement === document.body
}

/**
 * What is wrong with the editor's collection field: empty, a document path, or an empty segment. null when nothing is.
 * The same rule that run.ts applies when running.
 */
function editorCollectionIssue(collection: string, dialect: EditorDialect): ReturnType<typeof sourceIssue> {
  return sourceIssue({ kind: 'collection', path: collection.trim() }, dialect)
}

/** The reason given when the collection is unknown: the same value as the failure on a run (run.ts). */
function collectionFailure(surface: 'builder' | 'editor', collection: string, dialect: EditorDialect): QuickRunFailure {
  if (surface === 'builder') {
    return 'no_scope'
  }

  const issue = editorCollectionIssue(collection, dialect)

  return issue === 'document_path' || issue === 'empty_segment' ? issue : 'no_collection'
}

/**
 * The scope in the query builder URL, which the console writes only on a run. A collection is `/users`, a collection
 * group is its ID. null when there is none (quick queries do not run: `no_scope`).
 */
type BuilderScope = { isGroup: boolean; name: string }

function builderScopeOf(url: URL): BuilderScope | null {
  const name = url.searchParams.get('scopeName')

  return name ? { isGroup: url.searchParams.get('scopeType') === 'collection_group', name } : null
}

/**
 * Initial value of the editor's collection field, in this order:
 *
 * 1. If a quick query was run in this tab and there is no new run since (its response has not arrived yet), that quick
 *    query's collection.
 * 2. The collection that holds the results of this database's last run (`collectionOfRun`): if another collection was
 *    run by hand after the quick query, it is that one. Before, the remembered one was checked first, so the field was
 *    stuck on the quick query's collection until a reload, and one click rewrote the editor and read the wrong
 *    collection (2026-10-27 QA, measured).
 * 3. If the results do not tell (0 results, a failure, a run over the whole database or a collection group), the
 *    collection where the quick query was run.
 * 4. The place the explorer points to. If there is none either, empty: the user types it.
 */
function initialEditorCollection(databaseKey: string, dialect: EditorDialect): string {
  const latest = latestPipelineRun(databaseKey)
  const remembered = editorCollections.get(databaseKey)

  if (remembered !== undefined && latest === remembered.runBefore) {
    return remembered.collection
  }

  return (
    (latest === undefined ? null : collectionOfRun(latest, dialect)) ??
    remembered?.collection ??
    explorerCollection(dialect)
  )
}

/**
 * The collection that the run read: the path of the first result document without the document ID. For Mongo it is the
 * name of a single collection. null for a run that starts with `database()` or `collection_group()`, because its first
 * result is not the scope of the run (it is a document of any collection).
 */
function collectionOfRun(run: PipelineRun, dialect: EditorDialect): string | null {
  if (run.stages[0] === 'database' || run.stages[0] === 'collection_group') {
    return null
  }

  const name = run.results?.find((result) => result.name !== null)?.name ?? null
  const path = name === null ? null : collectionOfDocumentName(name)

  if (path === null) {
    return null
  }

  return dialect === 'mongo' ? (path.split('/')[0] ?? null) : path
}

/** The collection the explorer points to (inside a document, that document's collection). Empty when there is none. */
function explorerCollection(dialect: EditorDialect): string {
  const path = readExplorerPath()

  if (path === null) {
    return ''
  }

  const segments = path.split('/')

  if (dialect === 'mongo') {
    return segments[0] ?? ''
  }

  return (segments.length % 2 === 1 ? segments : segments.slice(0, -1)).join('/')
}

/**
 * Field suggestions for the form opened from the editor: the fields seen in the collection of the collection field. To
 * what the editor builder has gathered for that source (editorBuilderStore.ts), this adds the fields of the documents
 * in the last run's results that belong to that collection (`fieldsOfRun` in pipelineFields.ts; `__id__` of Mongo
 * becomes `_id`). A run that changed the shape of the results (a summary, selected fields) adds nothing: the same rule
 * as `refreshFields` in the editor builder. Using the result keys as they are would mix in fields of other collections
 * or the aliases of a summary.
 */
function editorFieldHints(databaseKey: string, collection: string, dialect: EditorDialect): string[] {
  const path = collection.trim()

  if (path === '') {
    return []
  }

  const source = { kind: 'collection', path } as const
  const session = editorBuilderSession(databaseKey)
  const run = latestPipelineRun(databaseKey)
  const isLearnable = run !== undefined && (dialect === 'mongo' || isSourceShapedRun(run.stages))
  const fromRun = isLearnable ? fieldsOfRun(run, source, dialect) : []
  const seen = dialect === 'mongo' && isInsertedOutputRun(fromRun, session.insertedOutput) ? [] : fromRun

  return mergeFields(session.fields.get(sourceKeyOf(source, dialect)) ?? [], seen).map((field) => field.name)
}

/** @internal For tests only. */
export function resetEditorCollections(): void {
  editorCollections.clear()
}

/**
 * `projects/{p}/databases/{db}/documents/{collection path}/{ID}` → the collection path. null when it does not have that
 * shape.
 */
function collectionOfDocumentName(name: string): string | null {
  const at = name.indexOf('/documents/')

  if (at < 0) {
    return null
  }

  const segments = name.slice(at + '/documents/'.length).split('/')

  return segments.length >= 2 && segments.length % 2 === 0 ? segments.slice(0, -1).join('/') : null
}
