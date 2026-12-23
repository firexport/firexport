import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from 'react'

import { requestGetLicense } from '../../../../utils'
import type { GatedLicense } from '../../../../utils'
import {
  markGeminiAutoSendAsked,
  readGeminiAutoSendAsked,
  readGeminiOptions,
  writeGeminiOptions,
} from '../../../../utils/geminiOptions'
import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import {
  QUICK_OPS,
  QUICK_QUERY_NAME_MAX,
  QUICK_VALUE_TYPES,
  QuickQueryGoneError,
  addQuickQuery,
  canCreateQuickQuery,
  isLimit,
  normalizeDraft,
  readQuickQueries,
  removeQuickQuery,
  updateQuickQuery,
} from '../../../../utils/quickQuery'
import type { QuickFilter, QuickQueryDraft, QuickSort } from '../../../../utils/quickQuery'
import { UpgradeDialogs } from '../../ui/UpgradeDialogs'
import {
  handleDialogEscape,
  isComposing,
  leaveFocusedControl,
  showDialog,
  useConsoleDark,
  useScrimClose,
} from '../../ui/dialog'
import { AddIcon, CloseIcon, SparkIcon } from '../../ui/icons'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { useUpgrade } from '../../ui/useUpgrade'
import { trackConsoleTool, trackUiView } from '../../views'
import { DEFAULT_LIMIT } from '../editorQuery'
import {
  QUICK_QUERY_HOST_NAME,
  clearQuickQueryFreeFull,
  closeQuickQueryDialog,
  forgetQuickQueryOpener,
  markQuickQueryBesideGemini,
  peekQuickQueryReturnFocus,
  showQuickQueryUpgrade,
  takeQuickQueryReturnFocus,
  takeQuickQueryUpgrade,
  takeQuickQueryUpgradeOpener,
  useQuickQueryDialog,
} from './dialogStore'
import type { QuickQueryDialogRequest } from './dialogStore'
import { cleanAnswer, namingPrompt } from './autoName'
import { askConsoleGemini, closeGeminiPanel, geminiPanelInset, sendGeminiPrompt } from './consoleGemini'
import { FILTER_CARD, closeFilterCard } from './panelFilter'
import { OP_SYMBOLS, blockOf, checkDraft, isListOp } from './support'
import type { QuickSurface } from './support'
import { hasAllFeatures } from '../../plan/projectPlan'

// The quick query form (2026-10-23), for creating and editing. Opened by `+` and the pencil in the panel filter card,
// and by `+` and the pencil in the box of the query builder and the editor (dialogHost.tsx).
//
// - The fields are the name, conditions (field · operator · type · value or 'ask when run'), sorts (field · direction)
//   and the limit. Values are read by the same rules as the condition rows of the editor builder (`checkDraft` in
//   support.ts: `completeFilter` of editorQuery). The text of operators and types is close to code, so it is not
//   translated (same as the builder).
// - **Shows where it works before saving**: the panel filter, the query builder, the query editor, and the reason for a
//   place where it does not (`blockOf` in support.ts). It can be saved even when some place cannot run it, because it
//   is used in the others. **If no place can run it, it is not saved** (`runsNowhere`, since 2026-10-27. Before, it was
//   saved, took one of the free slots and was only ever shown dimmed. The save button is not disabled: clicking it says
//   so, while focus on a disabled button falls to `<body>`). The rows are the places passed by whatever opened the form
//   (`surfaces`: the box of the query builder or editor knows which places its database has. The panel passes nothing,
//   so it is the panel and the query builder: `DEFAULT_SURFACES`).
// - The shape that is saved is not the fields as they are (`draft`): sort rows with an empty field are left out (a new
//   quick query starts with an empty sort row), and a list operator with null keeps the single value `null`.
// - Editing has a delete (confirmed by a second click). If the quick query being edited was deleted in another tab, the
//   form says so and disables saving; clicking again changes nothing.
// - This host also puts up the pricing dialog, for the `+` of someone who has used up the free ones (`upgradePending`
//   in dialogStore.ts). The place it is opened from is `quick_query`. The count is taken again on saving: if another
//   tab created one or the pass ended while the form was open, the form closes and the pricing dialog opens. When both
//   the pricing and the license dialog are closed, focus goes back to the `+` that opened them: they are manual
//   popovers, so the browser does not return it.
// - **Never let focus fall to `<body>`.** Escape with focus fallen there does not go through the dialog. It reaches the
//   console's cdk overlay, detaches the panel filter card open behind, and leaves the filter icon dead until a reload
//   (measured 2026-10-27, with a disabled save button and with a press on the text of the pricing dialog). Focus on a
//   button about to be disabled or a row about to be removed is moved beforehand (`holdFocus`, the × of a row), and an
//   Escape that still falls through is caught first on `window` while the form is open (`useStrayEscapeGuard`).
// - **The name is typed by the user or asked from the console's Gemini** (decided 2026-12-11: autoName.ts,
//   consoleGemini.ts. Before that, 12-10 ~ 11, the on-device AI or our cloud function named it automatically). 'Ask
//   Gemini' releases the form from being modal and stands it to the left of the Gemini panel (`leaveModal`: the console
//   has to be clickable. It stays that way until the panel closes), then opens the panel and types the question in. The
//   user presses send (or we do, with automatic sending in the popup settings: utils/geminiOptions.ts). When the answer
//   is complete, it goes into the name field. If Gemini is not turned on yet, the panel draws the console's setup
//   screen: the form says so, and types the question in once it is turned on. Editing the query or the name stops the
//   waiting (that answer is for what was there before the edit). Saving does not wait.
// - Analytics: `ui_view` (`quick_query_dialog`, on every opening, `mode`) and `console_tool` (`quick_query_edit`:
//   `outcome` is `created`, `updated` or `removed`, and for a save `name_source`, whether the user typed the name or
//   Gemini made it). Names, fields and values are not sent.

/** A condition row of the form: the shape to save plus a key that tells the rows apart. */
type FilterRow = QuickFilter & { key: number }
type SortRow = QuickSort & { key: number }

let nextRowKey = 0

function rowKey(): number {
  nextRowKey += 1
  return nextRowKey
}

/** A new condition row asks for its value when run (since 2026-11-02). Turning that off shows the value field. */
function newFilterRow(field = ''): FilterRow {
  return { key: rowKey(), field, op: 'eq', type: 'string', value: '', ask: true }
}

function newSortRow(field = ''): SortRow {
  return { key: rowKey(), field, direction: 'desc' }
}

/**
 * The "Works in" rows drawn when whatever opened the form passes no places (the panel). The filter card exists only in
 * Panel view on Standard (measured 2026-10-27: Panel view on Enterprise Native has no filter icon in the collection
 * header, and MongoDB compatibility has no Panel view). Before, the editor row was drawn too, on the grounds that
 * Native could not be told apart.
 */
const DEFAULT_SURFACES: QuickSurface[] = ['panel', 'builder']

/** Names in the "Works in" row (`quickQuery.surfaces`). The editor has one name whatever the dialect. */
const SURFACE_LABEL: { [surface in QuickSurface]: keyof Messages['quickQuery']['surfaces'] } = {
  panel: 'panel',
  builder: 'builder',
  editor_native: 'editor',
  editor_mongo: 'editor',
}

export function QuickQueryDialogRoot() {
  const { request, upgradePending } = useQuickQueryDialog()
  const upgrade = useUpgrade({
    // This host does not hold the license state: the next `+` asks background again (dialogHost.tsx). The message that
    // the free ones are used up is cleared, and the box asks for the free count again (`clearQuickQueryFreeFull` in
    // dialogStore.ts).
    onActivated: useCallback((_license: GatedLicense) => {
      clearQuickQueryFreeFull()
    }, []),
  })
  const { open: openUpgrade, isPricingModalOpened, isLicenseModalOpened } = upgrade
  const isUpgradeOpen = isPricingModalOpened || isLicenseModalOpened
  const wasUpgradeOpenRef = useRef(false)

  useStrayEscapeGuard(request !== null || isUpgradeOpen)

  useEffect(() => {
    if (upgradePending && takeQuickQueryUpgrade()) {
      openUpgrade('quick_query')
    }
  }, [upgradePending, openUpgrade])

  // When both the pricing and the license dialog are closed, focus goes back to the `+` that opened them: if the focus
  // that was on the close button falls to `<body>`, the next Escape of the panel card goes to the cdk overlay and kills
  // the filter icon (`closeFilterCard` in panelFilter.ts). Only when focus is still in this host (inside the dialog) or
  // on `<body>`: focus that moved elsewhere in the meantime is not taken away.
  useLayoutEffect(() => {
    if (isUpgradeOpen) {
      wasUpgradeOpenRef.current = true
      return
    }

    if (!wasUpgradeOpenRef.current) {
      return
    }

    wasUpgradeOpenRef.current = false

    const opener = takeQuickQueryUpgradeOpener()
    const active = document.activeElement

    if (
      opener !== null &&
      (active === null || active === document.body || active.tagName.toLowerCase() === QUICK_QUERY_HOST_NAME)
    ) {
      opener.focus({ preventScroll: true })
    }
  }, [isUpgradeOpen])

  return (
    <>
      <QuickQueryDialog />
      <UpgradeDialogs {...upgrade} />
    </>
  )
}

/**
 * While the dialog is open, an Escape after focus has fallen to `<body>` is ours: it is caught first in the capture
 * phase on `window` and not passed to the console. If the pricing or license dialog is up, focus goes back to that
 * dialog (it does not close by Escape); otherwise the form closes (same as Escape in the form: focus goes to the button
 * that opened it). This is the safety net for the paths that moving focus beforehand (`holdFocus` and the like) does
 * not cover: a review on the same day found the × of a row, naming, switching between the pricing and license dialogs,
 * and buttons disabled during activation. It runs before the document capture listener of the query builder box, so
 * that Escape does not close the box as well.
 */
function useStrayEscapeGuard(isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen) {
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target

      if (
        event.key !== 'Escape' ||
        !(target === document.body || target === document.documentElement || target === document)
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()

      const scope: ParentNode = document.querySelector(QUICK_QUERY_HOST_NAME)?.shadowRoot ?? document
      const upgrade = scope.querySelector<HTMLElement>('.dimmed.active, .overlay.active')

      if (upgrade !== null) {
        // To the dialog that scrolls, so that the arrow keys and PageDown scroll the dialog (UpgradeDialogs.tsx).
        ;(upgrade.querySelector<HTMLElement>('.modal') ?? upgrade).focus({ preventScroll: true })
        return
      }

      closeQuickQueryDialog()
    }

    window.addEventListener('keydown', onKeyDown, true)

    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [isOpen])
}

/**
 * How often a form standing beside Gemini measures the panel's width again. It follows the opening animation of the
 * panel (about 0.3 seconds), the wide view and the window size.
 */
const GEMINI_INSET_POLL_MS = 200

function QuickQueryDialog() {
  const t = useMessages()
  const { request, serial } = useQuickQueryDialog()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const wasOpenRef = useRef(false)
  const trackedSerialRef = useRef(0)
  // Standing beside Gemini (`leaveModal`): the width (px) the panel takes on the right of the screen. null means still
  // modal. Goes back to null when the form closes.
  const [geminiInset, setGeminiInset] = useState<number | null>(null)
  // The same thing, for event handlers to read right away, so that the `close` caused by releasing the modal does not
  // close the form.
  const isBesideGeminiRef = useRef(false)
  // Stands beside as a popover (the Popover API exists), so it can go back to being modal (`backToModal`).
  const isPopoverRef = useRef(false)
  const isOpen = request !== null
  const isBesideGemini = geminiInset !== null
  const isDark = useConsoleDark(isOpen)
  const titleId = useId()

  const close = () => {
    closeQuickQueryDialog()
  }

  const scrim = useScrimClose(close)

  useLayoutEffect(() => {
    const dialog = dialogRef.current

    if (dialog === null) {
      return
    }

    if (isOpen) {
      wasOpenRef.current = true

      if (!dialog.open && !isPopoverOpen(dialog)) {
        showDialog(dialog)
      }

      return
    }

    if (!wasOpenRef.current) {
      return
    }

    wasOpenRef.current = false

    // The form beside Gemini is a popover: hide it and remove the attribute (the next `showModal()` throws on a
    // `<dialog>` that is a popover).
    if (isPopoverOpen(dialog)) {
      dialog.hidePopover()
    }

    dialog.removeAttribute('popover')

    if (dialog.open) {
      dialog.close()
    }

    isBesideGeminiRef.current = false
    isPopoverRef.current = false
    setGeminiInset(null)
    takeQuickQueryReturnFocus()?.focus({ preventScroll: true })
  }, [isOpen])

  // 'Ask Gemini' (2026-12-11): releases the modal so that the console's Gemini panel can be clicked. When the panel
  // closes, the form becomes modal again (`backToModal`).
  // - It stays in the top layer (manual popover), so that it does not go below the query builder box (a popover in the
  //   top layer) or the console's overlays. The backdrop (::backdrop) is not drawn (`.beside-gemini` in style.scss).
  //   Without the Popover API (happy-dom) it is `show()`.
  // - An open panel filter card is closed the console's own way: if Escape in the Gemini field or an outside press
  //   reaches the cdk overlay while the card is open, the filter icon is dead until a reload (`closeFilterCard` in
  //   panelFilter.ts). The query builder box closes by itself (`besideGemini` in dialogStore.ts).
  // - Focus stays on the button that was clicked: closing (`close()`) moves it to the button that opened the form, and
  //   showing the popover and closing the card move it to the console.
  const leaveModal = useCallback(() => {
    const dialog = dialogRef.current

    if (dialog === null) {
      return
    }

    if (!isBesideGeminiRef.current) {
      isBesideGeminiRef.current = true

      const focused = (dialog.getRootNode() as Document | ShadowRoot).activeElement

      if (dialog.open) {
        dialog.close()

        if (typeof dialog.showPopover === 'function') {
          dialog.setAttribute('popover', 'manual')
          dialog.showPopover()
          isPopoverRef.current = true
        } else {
          dialog.show()
        }
      }

      const card = document.querySelector(FILTER_CARD)

      if (card !== null) {
        closeFilterCard(card)
      }

      if (focused instanceof HTMLElement && dialog.contains(focused)) {
        focused.focus({ preventScroll: true })
      }

      markQuickQueryBesideGemini()
    }

    setGeminiInset(geminiPanelInset())
  }, [])

  // Becomes modal again: the form got the name and closed the panel (2026-12-11), the user closed the panel, or the
  // panel did not open. It hides the popover and calls `showModal()` again, so the backdrop is back and the console
  // cannot be clicked. If it stands there through `show()` (no Popover API), it is left beside: closing and showing it
  // again would let the late `close` close the form. Focus stays where it was in the form.
  const backToModal = useCallback(() => {
    const dialog = dialogRef.current

    if (dialog === null || !isBesideGeminiRef.current || !isPopoverRef.current) {
      return
    }

    const focused = (dialog.getRootNode() as Document | ShadowRoot).activeElement

    try {
      dialog.hidePopover()
    } catch (e) {
      console.log(e)
    }

    dialog.removeAttribute('popover')
    showDialog(dialog)
    isPopoverRef.current = false
    isBesideGeminiRef.current = false
    setGeminiInset(null)

    if (focused instanceof HTMLElement && dialog.contains(focused)) {
      focused.focus({ preventScroll: true })
    }
  }, [])

  // Follows the panel's width while standing beside it. Even with the panel closed, it keeps clear of the rail (56px).
  useEffect(() => {
    if (!isBesideGemini) {
      return
    }

    const timer = setInterval(() => {
      setGeminiInset(geminiPanelInset())
    }, GEMINI_INSET_POLL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [isBesideGemini])

  useEffect(() => {
    if (request !== null && trackedSerialRef.current !== serial) {
      trackedSerialRef.current = serial
      trackUiView('quick_query_dialog', {
        mode: request.mode,
        ...(request.mode === 'create' ? { from: request.draft === undefined ? 'new' : 'current_filter' } : {}),
      })
    }
  }, [request, serial])

  return (
    <dialog
      ref={dialogRef}
      // Can hold focus: when the clicked button is disabled, the form holds it (`holdFocus` of `QuickQueryForm`). A
      // press on something other than a field also lands here instead of on `<body>`.
      tabIndex={-1}
      className={`doc-edit quick-query-form${isDark ? ' dark' : ''}${isBesideGemini ? ' beside-gemini' : ''}`}
      aria-labelledby={titleId}
      style={
        {
          colorScheme: isDark ? 'dark' : 'light',
          ...(isBesideGemini ? { '--quick-query-gemini-inset': `${geminiInset}px` } : {}),
        } as CSSProperties
      }
      onKeyDown={(event) => {
        handleDialogEscape(event, dialogRef.current, close)
        // Does not let keys go up to `<body>`: an Escape that reaches the cdk overlay without passing through the
        // console's form detaches the panel filter card and kills the filter icon (measured 2026-10-27,
        // `closeFilterCard` in panelFilter.ts). Whether Escape in the dialog gets that far with the card open behind it
        // was not measured (only seen in happy-dom to reach a listener on `<body>`). The host blocks it too
        // (dialogHost.tsx). The document capture listener of the box (QuickQueryButton) sees it before that.
        event.stopPropagation()
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) {
          return
        }

        leaveFocusedControl(dialogRef.current)
        close()
      }}
      onClose={() => {
        // The `close` caused by moving beside Gemini does not close the form (`leaveModal`). After that, it closes only
        // when the form closes.
        if (request !== null && !isBesideGeminiRef.current) {
          close()
        }
      }}
      {...scrim}
    >
      {request !== null ? (
        <div className="doc-edit-shell">
          <header className="doc-edit-head">
            <h2 id={titleId} className="doc-edit-title">
              {request.mode === 'create' ? t.quickQuery.newTitle : t.quickQuery.editTitle}
            </h2>
            {/* Says who put up this dialog, because it opens from inside the console's filter card (same reasoning
                as the edit dialog). */}
            <FirexportBrand size={14} className="doc-edit-brand" />
            <button
              type="button"
              className="doc-edit-close"
              aria-label={t.common.close}
              title={t.common.close}
              onClick={close}
            >
              <span className="icon">
                <CloseIcon />
              </span>
            </button>
          </header>
          <QuickQueryForm
            key={serial}
            request={request}
            onClose={close}
            onAskGemini={leaveModal}
            onBackFromGemini={backToModal}
          />
        </div>
      ) : null}
    </dialog>
  )
}

/**
 * Whether it is shown as a popover: the form beside Gemini (`leaveModal`). Where `:popover-open` is unknown
 * (happy-dom), it is not.
 */
function isPopoverOpen(dialog: HTMLDialogElement): boolean {
  try {
    return dialog.matches(':popover-open')
  } catch {
    return false
  }
}

function initialDraft(request: QuickQueryDialogRequest): {
  name: string
  filters: FilterRow[]
  sorts: SortRow[]
  limit: string
} {
  if (request.mode === 'edit') {
    const { query } = request

    return {
      name: query.name,
      filters: query.filters.map((filter) => ({ ...filter, key: rowKey() })),
      sorts: query.sorts.map((sort) => ({ ...sort, key: rowKey() })),
      limit: query.limit === undefined ? '' : String(query.limit),
    }
  }

  // "Save current filter": filled with the conditions, sorts and limit applied at that place now (currentFilter.ts).
  // The user names it (or asks Gemini).
  if (request.draft !== undefined) {
    const { draft } = request

    return {
      name: '',
      filters: draft.filters.map((filter) => ({ ...filter, key: rowKey() })),
      sorts: draft.sorts.map((sort) => ({ ...sort, key: rowKey() })),
      limit: draft.limit === undefined ? '' : String(draft.limit),
    }
  }

  // A new quick query starts with no conditions and no sorts (since 2026-11-02; before that it had one empty sort row).
  return { name: '', filters: [], sorts: [], limit: '' }
}

/**
 * The state of asking Gemini, shown as the line below the name field (`nameHintOf`). `waiting`: waiting for the answer
 * (also while the panel is opening). `setup`: Gemini has to be turned on (the panel draws the console's setup screen;
 * once it is turned on, the asking continues). `no_permission`: no permission to use or turn on Gemini in this project.
 * `unavailable`: the panel could not be opened (the console changed, or an error). `failed`: the answer is not a name
 * (it is empty). `named`: the field holds the name Gemini made. Otherwise `idle`.
 */
type Naming = 'idle' | 'waiting' | 'setup' | 'no_permission' | 'unavailable' | 'failed' | 'named'

/**
 * The offer to turn on automatic sending (2026-12-11): asked while the user is using Ask Gemini, and if declined, it
 * says where to turn it on. `asking`: automatic sending is off, the user has not been asked yet, and the question has
 * been typed in (it is the user's turn to press send). Cleared when the user sends from the panel (it asks again next
 * time). `declined`: 'No'; says where to turn it on (until the form closes). 'Yes' turns it on, sends this question
 * too, and clears the offer. Once answered, it is not asked again.
 */
type AutoSendOffer = 'none' | 'asking' | 'declined'

function QuickQueryForm({
  request,
  onClose,
  onAskGemini,
  onBackFromGemini,
}: {
  request: QuickQueryDialogRequest
  onClose: () => void
  /**
   * Releases the form from being modal and stands it beside Gemini (`leaveModal` of QuickQueryDialog). Called right
   * where the click happens.
   */
  onAskGemini: () => void
  /** The panel closed: makes the form modal again (`backToModal` of QuickQueryDialog). */
  onBackFromGemini: () => void
}) {
  const t = useMessages()
  const texts = t.quickQuery
  const [initial] = useState(() => initialDraft(request))
  const [name, setName] = useState(initial.name)
  const [naming, setNaming] = useState<Naming>('idle')
  const [offer, setOffer] = useState<AutoSendOffer>('none')
  const nameInputRef = useRef<HTMLInputElement>(null)
  const askButtonRef = useRef<HTMLButtonElement>(null)
  // The question being waited for. Aborting it stops watching the panel (`askConsoleGemini` in consoleGemini.ts).
  const askRef = useRef<AbortController | null>(null)
  // The shape of the last query asked about (`shapeKey`). Editing the query after that stops the asking.
  const askedShapeRef = useRef<string | null>(null)
  const [filters, setFilters] = useState<FilterRow[]>(initial.filters)
  const [sorts, setSorts] = useState<SortRow[]>(initial.sorts)
  const [limitText, setLimitText] = useState(initial.limit)
  const [showProblems, setShowProblems] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isGone, setIsGone] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const footRef = useRef<HTMLElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  // The button that `holdFocus` moved focus away from before it was disabled. If saving or deleting fails and it is
  // enabled again, focus goes back to it.
  const heldRef = useRef<HTMLElement | null>(null)
  const hintsId = useId()
  const nameId = useId()
  const nameHintId = useId()
  const problemId = useId()

  // The name is at the very bottom (it is made last), so focus goes to the first field. Without any rows (a new quick
  // query) that is 'Add condition'.
  useEffect(() => {
    const body = bodyRef.current
    // INFO: Not combined into one selector: in document order 'Add condition' comes before the sort rows, so editing a
    // quick query that has only sorts would skip their field.
    const first = body?.querySelector<HTMLElement>('input.field') ?? body?.querySelector<HTMLElement>('.doc-edit-add')

    first?.focus()
  }, [])

  // Also reads the full-width digits of a Japanese IME (`２０`). Digit grouping and decimal marks are not stripped,
  // because `,` and `.` mean different things in different languages (2026-10-27 QA).
  const limitTrimmed = limitText.normalize('NFKC').trim()
  const limitNumber = limitTrimmed === '' ? undefined : Number(limitTrimmed)
  const isLimitBad = limitNumber !== undefined && (!/^\d+$/.test(limitTrimmed) || !isLimit(limitNumber))
  const draft: QuickQueryDraft = {
    name,
    // With null, the value field is only the text `null`, whatever the operator. A list operator takes a list as its
    // value, so the empty field could not be read and saving stopped at a field with no mark (2026-10-27 QA). The row's
    // text is left as it is (it comes back when the type is changed back).
    filters: filters.map(({ key: _key, ...filter }) =>
      filter.type === 'null' && isListOp(filter.op) ? { ...filter, value: 'null' } : filter,
    ),
    // Leaves out sort rows with an empty field: before, the empty sort row of a new quick query had to be deleted
    // before a filter-only quick query could be saved (2026-10-27 QA).
    sorts: sorts.filter((row) => row.field.trim() !== '').map(({ key: _key, ...sort }) => sort),
    ...(limitNumber === undefined || isLimitBad ? {} : { limit: limitNumber }),
  }
  const check = checkDraft(draft)
  const surfaces = request.surfaces ?? DEFAULT_SURFACES
  // The collection this quick query appears in; it cannot be changed. An old entry without a collection has no such row
  // (see the header comment of utils/quickQuery.ts).
  const ownCollection = request.mode === 'create' ? request.place.collection : request.query.collection
  // It cannot run anywhere in this database, so it is not saved (see the header comment). Judged on the same shape to
  // save as "Works in".
  const runsNowhere = check.shapeOk && surfaces.every((surface) => blockOf(normalizeDraft(draft), surface) !== null)
  const shapeOk = check.shapeOk
  const nameMissing = check.name
  const nameHint = nameHintOf(texts, naming)
  // INFO: Only the fields used for making the name; the name itself is left out (this tells whether the query was
  // edited after asking).
  const shapeKey = JSON.stringify([draft.filters, draft.sorts, draft.limit ?? null])

  // The delete confirmation is reset by any edit, so that a single click after a lot of editing does not delete
  // (2026-10-27 QA). Leaving the button resets it too.
  useEffect(() => {
    setConfirmRemove(false)
  }, [name, shapeKey])

  // Editing the query after asking stops the asking: the answer on its way names the query from before the edit. The
  // status line is cleared too. A name Gemini already made stays (the user can ask again).
  useEffect(() => {
    if (askedShapeRef.current === null || askedShapeRef.current === shapeKey) {
      return
    }

    askedShapeRef.current = null
    askRef.current?.abort()
    askRef.current = null
    setNaming((current) => (current === 'named' ? current : 'idle'))
    setOffer((current) => (current === 'asking' ? 'none' : current))
  }, [shapeKey])

  // Stops watching the panel when the form closes.
  useEffect(() => {
    const asks = askRef

    return () => {
      asks.current?.abort()
    }
  }, [])

  /** Stops asking: the user typed a name. */
  const stopAsking = () => {
    askedShapeRef.current = null
    askRef.current?.abort()
    askRef.current = null
    setOffer((current) => (current === 'asking' ? 'none' : current))
  }

  // The user answered the offer to turn on automatic sending. Focus moves to 'Ask Gemini' before the buttons disappear
  // (focus on a button that disappears falls to `<body>`, see `holdFocus`). 'Yes' turns it on and sends the question
  // that was typed in (if the user edited it, the edited one is sent; its answer is not ours, so we only wait).
  const answerOffer = (yes: boolean) => {
    askButtonRef.current?.focus({ preventScroll: true })
    setOffer(yes ? 'none' : 'declined')
    markGeminiAutoSendAsked().catch((e) => console.log(e))

    if (yes) {
      readGeminiOptions()
        .then((options) => writeGeminiOptions({ ...options, autoSend: true }))
        .catch((e) => console.log(e))
      sendGeminiPrompt()
    }
  }

  // 'Ask Gemini': asks only when the query is complete (otherwise it marks what is missing). It releases the form from
  // being modal right where the click happens, reads the setting (automatic sending) and asks the panel. Clicking again
  // asks from the start, for when the panel was closed or something else was asked. The first line of the answer is
  // cleaned up and put into the name field (`cleanAnswer` in autoName.ts), as soon as the text stays the same for a
  // moment (`answering`: the console takes 20~40 seconds to finish even after the whole answer is written). Once it is
  // in, this stops watching, closes the panel, makes the form modal again and puts focus in the name field (since
  // 2026-12-11). The form also becomes modal again if the panel was closed or did not open.
  const askGemini = () => {
    const prompt = shapeOk && !isLimitBad ? namingPrompt(draft, texts, ownCollection) : null

    if (prompt === null) {
      setShowProblems(true)
      return
    }

    askRef.current?.abort()

    const controller = new AbortController()

    askRef.current = controller
    askedShapeRef.current = shapeKey
    onAskGemini()
    setNaming('waiting')
    setOffer((current) => (current === 'asking' ? 'none' : current))

    Promise.all([readGeminiOptions(), readGeminiAutoSendAsked()])
      .then(([{ autoSend }, wasAsked]) => {
        askConsoleGemini(prompt, {
          autoSend,
          signal: controller.signal,
          onPhase: (phase) => {
            if (controller.signal.aborted) {
              return
            }

            const isLast = phase.phase === 'answered' || phase.phase === 'closed' || phase.phase === 'unavailable'

            if (isLast && askRef.current === controller) {
              askRef.current = null
            }

            if (phase.phase === 'answering' || phase.phase === 'answered') {
              const answer = cleanAnswer(phase.text)

              if (answer === null) {
                if (phase.phase === 'answered') {
                  setNaming('failed')
                }

                return
              }

              controller.abort()

              if (askRef.current === controller) {
                askRef.current = null
              }

              setName(answer)
              setNaming('named')
              setOffer((current) => (current === 'asking' ? 'none' : current))
              closeGeminiPanel()
              onBackFromGemini()
              nameInputRef.current?.focus({ preventScroll: true })
              return
            }

            if (phase.phase === 'typed' || phase.phase === 'waiting') {
              setNaming('waiting')
              // The question is typed in and it is the user's turn to send it, so make the offer now. Cleared if the
              // user has sent it.
              setOffer((current) =>
                phase.phase === 'typed' && !autoSend && !wasAsked && current === 'none'
                  ? 'asking'
                  : phase.phase === 'waiting' && current === 'asking'
                    ? 'none'
                    : current,
              )
              return
            }

            if (phase.phase === 'closed' || phase.phase === 'unavailable') {
              setOffer((current) => (current === 'asking' ? 'none' : current))
              onBackFromGemini()
            }

            setNaming(
              phase.phase === 'opening'
                ? 'waiting'
                : phase.phase === 'closed'
                  ? 'idle'
                  : phase.phase === 'error'
                    ? 'unavailable'
                    : phase.phase,
            )
          },
        })
      })
      .catch((e) => console.log(e))
  }

  // When the clicked button is disabled (while saving or deleting, or for a quick query deleted in another tab), Chrome
  // drops focus to `<body>`. The next Escape then did not go through the dialog but reached the console's cdk overlay,
  // detached the panel filter card behind and left the filter icon dead until a reload. The form did not close either
  // (measured 2026-10-27, two tabs; in the query builder box, that Escape closed the form and the box together). So the
  // dialog takes focus before the button is disabled.
  const holdFocus = () => {
    const foot = footRef.current
    const active = (foot?.getRootNode() as DocumentOrShadowRoot | undefined)?.activeElement ?? null

    if (foot !== null && active !== null && foot.contains(active)) {
      heldRef.current = active as HTMLElement
      foot.closest('dialog')?.focus({ preventScroll: true })
    }
  }

  // When saving or deleting is done and the buttons are enabled again, gives back the focus that `holdFocus` took: to
  // Cancel, the only way left, for a deleted quick query, and to that button for a plain failure (so it can be clicked
  // again). Only when the dialog holds the focus: if the user saved with Enter in a field, it stays in that field
  // (moving it to Cancel made the next Enter throw away the edits and close the form, found in a review the same day).
  useEffect(() => {
    if (isSaving) {
      return
    }

    const held = heldRef.current
    heldRef.current = null

    const dialog = footRef.current?.closest('dialog')
    const active = (dialog?.getRootNode() as DocumentOrShadowRoot | undefined)?.activeElement ?? null

    if (dialog == null || active !== dialog) {
      return
    }

    if (isGone) {
      cancelRef.current?.focus({ preventScroll: true })
    } else if (held?.isConnected) {
      held.focus({ preventScroll: true })
    }
  }, [isSaving, isGone])

  const save = async () => {
    if (isGone) {
      return
    }

    if (!shapeOk || isLimitBad || isSaving || runsNowhere || nameMissing) {
      setShowProblems(true)
      return
    }

    holdFocus()
    setIsSaving(true)
    setError(null)

    try {
      if (request.mode === 'create') {
        // The count taken when `+` was clicked may be stale: another tab may have created one or the pass may have
        // ended since (the same check as dialogHost.tsx). The pricing dialog opens after the form is closed, because it
        // cannot be clicked under a `showModal()`.
        const [license, all] = await Promise.all([requestGetLicense().catch(() => null), readQuickQueries()])

        if (!canCreateQuickQuery(all.length, license !== null || hasAllFeatures())) {
          // When the pricing dialog closes, focus goes back to the button that opened the form. It goes there when the
          // form closes, too.
          showQuickQueryUpgrade(peekQuickQueryReturnFocus())
          onClose()
          return
        }

        await addQuickQuery(request.place, draft)
      } else {
        await updateQuickQuery(request.query.id, draft)
      }

      trackConsoleTool('quick_query_edit', {
        outcome: request.mode === 'create' ? 'created' : 'updated',
        name_source: naming === 'named' ? 'ai' : 'typed',
        ...(request.mode === 'create' ? { from: request.draft === undefined ? 'new' : 'current_filter' } : {}),
      })
      onClose()
    } catch (e) {
      console.log(e)

      if (e instanceof QuickQueryGoneError) {
        setIsGone(true)
        setError(texts.goneError)
      } else {
        setError(texts.saveError)
      }

      setIsSaving(false)
    }
  }

  const remove = async () => {
    if (request.mode !== 'edit') {
      return
    }

    if (!confirmRemove) {
      setConfirmRemove(true)
      return
    }

    holdFocus()
    setIsSaving(true)
    setError(null)

    try {
      await removeQuickQuery(request.query.id)
      trackConsoleTool('quick_query_edit', { outcome: 'removed' })
      // The pencil disappears together with its quick query, so focus goes to the `+` of that row.
      forgetQuickQueryOpener()
      onClose()
    } catch (e) {
      console.log(e)
      setError(texts.saveError)
      setIsSaving(false)
    }
  }

  const updateFilter = (key: number, patch: Partial<QuickFilter>) => {
    setFilters((rows) =>
      rows.map((row) => {
        if (row.key !== key) {
          return row
        }

        const next = { ...row, ...patch }

        // null has no value, so there is nothing to ask for either.
        if (next.type === 'null' && next.ask === true) {
          const { ask: _ask, ...rest } = next
          return rest
        }

        return next
      }),
    )
  }

  const onEnter = (event: ReactKeyboardEvent) => {
    if (event.key === 'Enter' && !isComposing(event)) {
      event.preventDefault()
      save().catch((e) => console.log(e))
    }
  }

  return (
    <>
      {/* Focus stays on the scrolling body even when something other than a field is clicked, so the arrow keys and
          PageDown scroll this body (if the dialog held focus, there would be nothing to scroll). */}
      <div ref={bodyRef} className="doc-edit-body" tabIndex={-1}>
        <datalist id={hintsId}>
          {request.fieldHints.map((field) => (
            <option key={field} value={field} />
          ))}
        </datalist>

        {ownCollection !== undefined ? (
          <p className="quick-query-collection">
            <span className="doc-edit-label">{texts.collection}</span>
            <code>{ownCollection}</code>
          </p>
        ) : null}

        <section className="quick-query-section">
          <h3 className="doc-edit-label">{texts.filters}</h3>
          {filters.map((row, index) => {
            const issue = showProblems ? check.filters[index] : null
            const isList = isListOp(row.op)

            return (
              <div key={row.key} className="quick-query-row filter">
                <input
                  type="text"
                  value={row.field}
                  list={hintsId}
                  placeholder={texts.field}
                  aria-label={texts.field}
                  className={issue === 'field' ? 'invalid field' : 'field'}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => updateFilter(row.key, { field: event.target.value })}
                  onKeyDown={onEnter}
                />
                <select
                  value={row.op}
                  aria-label={texts.operator}
                  className="op"
                  onChange={(event) => updateFilter(row.key, { op: event.target.value as QuickFilter['op'] })}
                >
                  {QUICK_OPS.map((op) => (
                    <option key={op} value={op}>
                      {OP_SYMBOLS[op]}
                    </option>
                  ))}
                </select>
                <select
                  value={row.type}
                  aria-label={texts.type}
                  className="type"
                  onChange={(event) => updateFilter(row.key, { type: event.target.value as QuickFilter['type'] })}
                >
                  {QUICK_VALUE_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
                {row.type === 'null' ? (
                  <span className="value null">null</span>
                ) : row.ask === true ? (
                  <span className="value asked">{texts.askedValue}</span>
                ) : (
                  <input
                    type="text"
                    value={row.value}
                    placeholder={isList ? texts.listPlaceholder : row.type === 'boolean' ? 'true' : texts.value}
                    aria-label={texts.value}
                    className={issue === 'value' ? 'invalid value' : 'value'}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => updateFilter(row.key, { value: event.target.value })}
                    onKeyDown={onEnter}
                  />
                )}
                <label className="ask" title={texts.askHint}>
                  <input
                    type="checkbox"
                    checked={row.ask === true}
                    disabled={row.type === 'null'}
                    onChange={(event) => {
                      if (event.target.checked) {
                        updateFilter(row.key, { ask: true })
                      } else {
                        setFilters((rows) =>
                          rows.map((candidate) => {
                            if (candidate.key !== row.key) {
                              return candidate
                            }

                            const { ask: _ask, ...rest } = candidate
                            return rest
                          }),
                        )
                      }
                    }}
                  />
                  <span>{texts.ask}</span>
                </label>
                <button
                  type="button"
                  className="doc-edit-icon-button remove"
                  aria-label={texts.removeFilter}
                  title={texts.removeFilter}
                  onClick={(event) => {
                    focusSectionAdd(event.currentTarget)
                    setFilters((rows) => rows.filter((candidate) => candidate.key !== row.key))
                  }}
                >
                  <span className="icon">
                    <CloseIcon />
                  </span>
                </button>
              </div>
            )
          })}
          <button
            type="button"
            className="doc-edit-add"
            onClick={() => setFilters((rows) => [...rows, newFilterRow()])}
          >
            <span className="icon">
              <AddIcon />
            </span>
            {texts.addFilter}
          </button>
        </section>

        <section className="quick-query-section">
          <h3 className="doc-edit-label">{texts.sorts}</h3>
          {sorts.map((row) => (
            <div key={row.key} className="quick-query-row sort">
              <input
                type="text"
                value={row.field}
                list={hintsId}
                placeholder={texts.field}
                aria-label={texts.field}
                className="field"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) =>
                  setSorts((rows) =>
                    rows.map((candidate) =>
                      candidate.key === row.key ? { ...candidate, field: event.target.value } : candidate,
                    ),
                  )
                }
                onKeyDown={onEnter}
              />
              <select
                value={row.direction}
                aria-label={texts.direction}
                className="direction"
                onChange={(event) =>
                  setSorts((rows) =>
                    rows.map((candidate) =>
                      candidate.key === row.key
                        ? { ...candidate, direction: event.target.value as QuickSort['direction'] }
                        : candidate,
                    ),
                  )
                }
              >
                <option value="asc">{texts.asc}</option>
                <option value="desc">{texts.desc}</option>
              </select>
              <button
                type="button"
                className="doc-edit-icon-button remove"
                aria-label={texts.removeSort}
                title={texts.removeSort}
                onClick={(event) => {
                  focusSectionAdd(event.currentTarget)
                  setSorts((rows) => rows.filter((candidate) => candidate.key !== row.key))
                }}
              >
                <span className="icon">
                  <CloseIcon />
                </span>
              </button>
            </div>
          ))}
          <button type="button" className="doc-edit-add" onClick={() => setSorts((rows) => [...rows, newSortRow()])}>
            <span className="icon">
              <AddIcon />
            </span>
            {texts.addSort}
          </button>
        </section>

        <label className="quick-query-limit">
          <span className="doc-edit-label">{texts.limit}</span>
          <input
            type="text"
            inputMode="numeric"
            value={limitText}
            placeholder={texts.limitPlaceholder(Number(DEFAULT_LIMIT))}
            className={isLimitBad ? 'invalid' : undefined}
            aria-invalid={isLimitBad}
            aria-describedby={showProblems && isLimitBad ? problemId : undefined}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setLimitText(event.target.value)}
            onKeyDown={onEnter}
          />
        </label>

        <div className="quick-query-name">
          <label className="doc-edit-label" htmlFor={nameId}>
            {texts.name}
          </label>
          <div className="quick-query-name-line">
            <input
              ref={nameInputRef}
              id={nameId}
              type="text"
              value={name}
              maxLength={QUICK_QUERY_NAME_MAX}
              placeholder={texts.namePlaceholder}
              className={showProblems && nameMissing ? 'invalid' : undefined}
              aria-invalid={showProblems && nameMissing}
              aria-describedby={nameHint !== null ? nameHintId : undefined}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value)
                stopAsking()
                setNaming('idle')
              }}
              onKeyDown={onEnter}
            />
            {/* Not disabled: if the query is not complete, clicking marks what is missing (focus on a disabled
                button falls to `<body>`, see the header comment). */}
            <button ref={askButtonRef} type="button" className="doc-edit-add quick-query-ask" onClick={askGemini}>
              <span className="icon">
                <SparkIcon />
              </span>
              {texts.askGemini}
            </button>
          </div>
          {nameHint !== null ? (
            <p id={nameHintId} className="doc-edit-note">
              {nameHint}
            </p>
          ) : null}
          {offer === 'asking' ? (
            <p className="doc-edit-note quick-query-offer">
              {texts.geminiAutoSendOffer}
              <button type="button" className="doc-edit-add" onClick={() => answerOffer(true)}>
                {texts.geminiAutoSendYes}
              </button>
              <button type="button" className="doc-edit-add" onClick={() => answerOffer(false)}>
                {texts.geminiAutoSendNo}
              </button>
            </p>
          ) : offer === 'declined' ? (
            <p className="doc-edit-note">{texts.geminiAutoSendWhere}</p>
          ) : null}
        </div>

        {showProblems && check.empty ? <p className="doc-edit-problem">{texts.emptyDraft}</p> : null}
        {showProblems && (nameMissing || check.filters.some((issue) => issue !== null) || isLimitBad) ? (
          <p id={problemId} className="doc-edit-problem">
            {texts.fixMarked}
          </p>
        ) : null}

        <SurfaceSupport t={t} draft={draft} surfaces={surfaces} />
        {runsNowhere ? <p className="doc-edit-problem">{texts.runsNowhere}</p> : null}
      </div>
      {error !== null ? (
        <div className="doc-edit-stopped" role="alert">
          <p>{error}</p>
        </div>
      ) : null}
      <footer ref={footRef} className="doc-edit-foot">
        {request.mode === 'edit' ? (
          <button
            type="button"
            className={`text-button quick-query-remove${confirmRemove ? ' confirm' : ''}`}
            disabled={isSaving}
            onClick={() => {
              remove().catch((e) => console.log(e))
            }}
            onBlur={() => setConfirmRemove(false)}
          >
            {confirmRemove ? texts.removeConfirm : texts.remove}
          </button>
        ) : null}
        <button ref={cancelRef} type="button" className="secondary" disabled={isSaving} onClick={onClose}>
          {t.common.cancel}
        </button>
        <button
          type="button"
          className="primary"
          disabled={isSaving || isGone}
          onClick={() => {
            save().catch((e) => console.log(e))
          }}
        >
          {isSaving ? t.common.saving : t.common.save}
        </button>
      </footer>
    </>
  )
}

/**
 * Moves focus from the × of a row about to be removed to the 'Add' button of that section: focus on a button that is
 * removed falls to `<body>` (see the header comment).
 */
function focusSectionAdd(button: HTMLElement): void {
  const root = button.getRootNode() as Document | ShadowRoot

  if (root.activeElement === button) {
    button.closest('section')?.querySelector<HTMLButtonElement>('.doc-edit-add')?.focus({ preventScroll: true })
  }
}

/** The status below the name field. It appears only after Gemini has been asked (`Naming`). */
function nameHintOf(texts: Messages['quickQuery'], naming: Naming): string | null {
  switch (naming) {
    case 'waiting':
      return texts.geminiWaiting
    case 'setup':
      return texts.geminiSetup
    case 'no_permission':
      return texts.geminiNoPermission
    case 'unavailable':
      return texts.geminiFailed
    case 'failed':
      return texts.nameFailed
    case 'named':
      return texts.nameByAi
    default:
      return null
  }
}

/**
 * "Works in": for each place, whether the query works there and, if not, why. Not drawn until the query is complete
 * (the reasons for an empty quick query mean nothing). The name is not considered: it is the bottom field and typed
 * last (or asked from Gemini). Judged on the shape to save: trailing spaces in a field name were counted as a different
 * field for the panel, so a query that works once saved was shown as '—' (2026-10-27 QA).
 */
function SurfaceSupport({ t, draft, surfaces }: { t: Messages; draft: QuickQueryDraft; surfaces: QuickSurface[] }) {
  if (!checkDraft(draft).shapeOk) {
    return null
  }

  const saved = normalizeDraft(draft)

  return (
    <section className="quick-query-section quick-query-support" aria-label={t.quickQuery.worksIn}>
      <h3 className="doc-edit-label">{t.quickQuery.worksIn}</h3>
      <ul>
        {surfaces.map((surface) => {
          const block = blockOf(saved, surface)

          return (
            <li key={surface} className={block === null ? 'yes' : 'no'}>
              <span className="mark" aria-hidden="true">
                {block === null ? '✓' : '—'}
              </span>
              <span className="where">{t.quickQuery.surfaces[SURFACE_LABEL[surface]]}</span>
              {block !== null ? <span className="why">{t.quickQuery.block[block]}</span> : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
