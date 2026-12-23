import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import { MAX_LIST_FIELDS, listFieldsScopeOf } from '../../../../utils/listFields'
import { consoleHref } from '../../consoleLocation'
import { readConsoleLang } from '../../i18n'
import { CloudSaveLine } from '../../ui/CloudSaveLine'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { VisibilityIcon } from '../../ui/icons'
import { useTopLayer } from '../../ui/useTopLayer'
import { allowInProject, isProjectBlocked, useProjectPlan } from '../../plan/projectPlan'
import { trackConsoleTool, trackUiView } from '../../views'
import { closestListPanel } from '../panelList'
import { subscribeToDocuments } from '../store'
import { collectionKeyOf, readDatabasePrefix } from '../util'
import { isRealtimeOff, subscribeRealtime } from './realtime'
import { compareCodeUnits } from './format'
import { loadedFieldNames, watchListValues } from './rows'
import type { ListValuesTarget, ListValuesWatch } from './rows'
import { readListFields, subscribeListFields, toggleListField, writeListFields } from './selection'

// "Fields in list", which sits in the **collection header** of Panel view (2026-12-10).
//
// It is not shown when real-time is off; only when it is on are the values of the chosen fields shown in the list, just
// as the console shows them when a filter is set. Its place is a collection header icon, at most 3 fields can be
// chosen, and it is free.
//
// ## Where the values come from: it adds no reads at all
//
// With real-time on, Panel view receives the documents of the list **with all their fields** through Listen (measured
// 2026-12-10: the REST list brings only IDs, and right after it that range is opened with Listen). saveData puts them
// in the cache (store.ts), so it is enough to read the cache for each row; Firestore is not called. With real-time off,
// the console draws the list with a GraphQL call that brings only IDs, so the cache has no values. That is why in a
// database with it off **not even the icon appears** (realtime.ts).
//
// It is the same with the console's filter or sort set (measured 2026-12-15, `firexport-test` `(default)`, Chrome 159):
// a sort opens Listen after the REST list (`orderBy=<f>&pageSize=300`, which is not put in the cache; isDocumentListReq
// of the interceptor), and conditions come only through Listen (the runQuery with a mask only counts). Values appeared
// in every row, even for documents that were not in the first list: `fx_bulk_10k` with `n` descending (d10000…), and
// `n < 5000` descending (d04999…, all 65 rows drawn).
//
// ## It looks like the console's filter value
//
// For the text and the place in the row, see the header comments of rows.ts and format.ts. In rows where the console
// draws its own value because of a filter or sort, the chosen fields follow that value (since 2026-12-15).
//
// ## The box for choosing
//
// It is the same place and the same box as the go-to control (PanelGoTo.tsx): at the right of the header, opening
// downward, and closed by a press outside or Esc. The choices are the top-level fields in the cached documents of this
// collection and the fields already chosen. The order of choosing is the order in the row, so that order is written in
// the box of each field. When it is full, the rest cannot be pressed. What was chosen is kept per database and
// collection ID (selection.ts).

/** However tall the screen is, the box does not grow past this: the same as 'Go to document'. */
const MAX_POP_PX = 560
/** The margin left below and to the left of the box. */
const VIEWPORT_MARGIN_PX = 16
/** Box width. It must equal `.goto-pop` in style.scss for the placement to come out right. */
const POP_WIDTH_PX = 268

export function PanelListFields({ collectionPath, collectionId }: { collectionPath: string; collectionId: string }) {
  const t = useMessages()
  const [isOpen, setIsOpen] = useState(false)
  const [term, setTerm] = useState('')
  const [placement, setPlacement] = useState<{ right: number; top: number; maxPx: number } | null>(null)
  const [loadedNames, setLoadedNames] = useState<readonly string[]>([])

  const wrapperRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const watchRef = useRef<ListValuesWatch | null>(null)
  const targetRef = useRef<ListValuesTarget | null>(null)
  const popRef = useTopLayer(isOpen)

  // INFO: This control is attached to one database and one path; when either changes, the gate removes it and attaches
  // a new one (checkAndRender.tsx). So this is read once, at mount.
  const [{ collectionKey, scope }] = useState(() => {
    const databasePrefix = readDatabasePrefix(new URL(consoleHref()))

    return {
      collectionKey: collectionKeyOf(databasePrefix, collectionPath),
      scope: listFieldsScopeOf(databasePrefix, collectionId),
    }
  })

  const isOff = useSyncExternalStore(subscribeRealtime, isRealtimeOff, isRealtimeOff)
  // INFO: In a blocked project (2026-12-13: not the free plan's active project, plan/projectPlan.ts) the chosen fields
  // are not attached to the list. The icon appears, and pressing it opens the pricing dialog.
  const isBlocked = isProjectBlocked(useProjectPlan())
  const readSelected = useCallback(() => readListFields(scope), [scope])
  const selected = useSyncExternalStore(subscribeListFields, readSelected, readSelected)

  // What to draw in the panel. null when real-time is off or nothing is chosen, which removes our lines from that
  // panel.
  const target = useMemo<ListValuesTarget | null>(
    () =>
      !isOff && !isBlocked && collectionKey !== null && selected.length > 0
        ? { collectionKey, fields: selected, locale: readConsoleLang() }
        : null,
    [isOff, isBlocked, collectionKey, selected],
  )

  useEffect(() => {
    targetRef.current = target
    watchRef.current?.refresh()
  }, [target])

  // INFO: Drawing the rows watches **the panel this control sits in**. The panel is taken once at mount, and when the
  // choice or real-time changes it is only told to draw again (detaching and attaching would make the lines disappear
  // for a moment and come back). The panel is found from our host: inside a shadow root, from that host; otherwise (the
  // test harness) going up from the wrapper itself (the same as the go-to control).
  useEffect(() => {
    const wrapper = wrapperRef.current
    const rootNode = wrapper?.getRootNode()
    const panel = closestListPanel(rootNode instanceof ShadowRoot ? rootNode.host : wrapper)

    if (!panel) {
      return
    }

    const watch = watchListValues(panel, () => targetRef.current)
    watchRef.current = watch

    return () => {
      watch.stop()
      watchRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!isOff) {
      trackListFieldsView()
    }
  }, [isOff])

  // INFO: When real-time is turned off the icon disappears, so an open box is closed too. When the project becomes
  // blocked (the pass ended), only the box is closed.
  useEffect(() => {
    if (isOff || isBlocked) {
      setIsOpen(false)
    }
  }, [isOff, isBlocked])

  // The choices follow the cache only while the box is open (it means going through the whole cache on every Listen
  // frame).
  useEffect(() => {
    if (!isOpen || collectionKey === null) {
      return
    }

    const update = () => {
      const names = loadedFieldNames(collectionKey)

      setLoadedNames((previous) =>
        previous.length === names.length && previous.every((name, index) => name === names[index]) ? previous : names,
      )
    }

    update()

    return subscribeToDocuments(update)
  }, [isOpen, collectionKey])

  useLayoutEffect(() => {
    const button = buttonRef.current

    if (!isOpen || !button) {
      return
    }

    // INFO: The same placement as the go-to control (PanelGoTo.tsx): the right edge is aligned with the button, and the
    // height is limited for the box as a whole, so that the list scrolls inside it.
    const anchor = button.getBoundingClientRect()
    const top = anchor.bottom + 6

    setPlacement({
      right: Math.max(
        0,
        Math.min(window.innerWidth - anchor.right, window.innerWidth - POP_WIDTH_PX - VIEWPORT_MARGIN_PX),
      ),
      top,
      maxPx: Math.min(MAX_POP_PX, Math.max(0, window.innerHeight - top - VIEWPORT_MARGIN_PX)),
    })

    inputRef.current?.focus()
  }, [isOpen])

  // **A press outside closes it**, by the same rule and for the same reason as the go-to control (see the comment at
  // this place in PanelGoTo.tsx: it is on the top layer, so composedPath tells inside from outside, with pointerdown in
  // the capture phase).
  useEffect(() => {
    if (!isOpen) {
      return
    }

    const wrapper = wrapperRef.current
    const root = wrapper?.getRootNode()
    const host = root instanceof ShadowRoot ? root.host : null

    const onPointerDown = (event: Event) => {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : []

      if ((wrapper && path.includes(wrapper)) || (host && path.includes(host))) {
        return
      }

      setIsOpen(false)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false)
      }
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [isOpen])

  // The choices: what is in the cache and what is already chosen (a field chosen in another subcollection, or missing
  // from the documents loaded now, must be removable too).
  const fieldNames = useMemo(() => {
    const names = new Set(loadedNames)

    for (const field of selected) {
      names.add(field)
    }

    return [...names].sort(compareCodeUnits)
  }, [loadedNames, selected])

  const shown = useMemo(() => {
    const needle = term.trim().toLowerCase()

    return needle ? fieldNames.filter((name) => name.toLowerCase().includes(needle)) : fieldNames
  }, [fieldNames, term])

  const toggle = (field: string) => {
    if (scope === null) {
      return
    }

    const next = toggleListField(selected, field)

    if (next === selected) {
      return
    }

    writeListFields(scope, next).catch((e) => console.log(e))
    // **Which field was chosen is not sent**: field names are user data. Only how many there are now is counted.
    trackConsoleTool('list_fields', { screen: 'firestore_panel', count_fields: next.length })
  }

  const popStyle: CSSProperties | undefined = placement
    ? { right: placement.right, top: placement.top, maxHeight: placement.maxPx }
    : undefined

  // INFO: The wrapper stays even when real-time is off, because drawing the rows finds the panel from this wrapper at
  // mount. When it is empty inside, it takes up no space.
  return (
    <div ref={wrapperRef} className="panel-list-fields">
      {isOff ? null : (
        <>
          <button
            ref={buttonRef}
            type="button"
            className={`panel-goto-button${isOpen ? ' on' : ''}${!isBlocked && selected.length > 0 ? ' active' : ''}`}
            title={t.panelListFields.button(collectionId)}
            aria-label={t.panelListFields.button(collectionId)}
            aria-haspopup="true"
            aria-expanded={isOpen}
            onClick={(event) => {
              // INFO: Stops the bubbling: this header is itself a click target of the console (the same as the go-to
              // control).
              event.stopPropagation()

              // INFO: Active project (2026-12-13): when a free user tries to open it in another project, the pricing
              // dialog opens. Closing is not blocked.
              if (!isOpen && !allowInProject('list_fields')) {
                return
              }

              setIsOpen((wasOpen) => !wasOpen)
            }}
          >
            <span className="icon">
              <VisibilityIcon />
            </span>
          </button>

          <div
            ref={popRef}
            popover="manual"
            className={`goto-pop list-fields-pop${isOpen ? ' open' : ''}`}
            style={popStyle}
            aria-hidden={!isOpen}
            onClick={(event) => {
              event.stopPropagation()
            }}
          >
            {/* States whose box this is, for the same reason as the go-to control. At the right end is the number
                chosen (out of the limit). */}
            <div className="brand">
              <FirexportBrand size={14} />
              <span className="title">{t.panelListFields.title}</span>
              <span className="count">{t.panelListFields.count(selected.length, MAX_LIST_FIELDS)}</span>
            </div>

            <input
              ref={inputRef}
              type="text"
              className="term"
              placeholder={t.panelListFields.placeholder}
              value={term}
              tabIndex={isOpen ? 0 : -1}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setTerm(event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setIsOpen(false)
                }
              }}
            />

            <div className="fields">
              {shown.length === 0 ? (
                <div className="empty">
                  {fieldNames.length === 0 ? t.panelListFields.noFields : t.panelListFields.noMatch}
                </div>
              ) : (
                shown.map((field) => {
                  const order = selected.indexOf(field)
                  const isChecked = order >= 0
                  const isDisabled = !isChecked && selected.length >= MAX_LIST_FIELDS

                  return (
                    <label
                      key={field}
                      className={`field${isChecked ? ' checked' : ''}${isDisabled ? ' disabled' : ''}`}
                      title={field}
                    >
                      <input
                        type="checkbox"
                        className="check"
                        checked={isChecked}
                        disabled={isDisabled}
                        tabIndex={isOpen ? 0 : -1}
                        onChange={() => {
                          toggle(field)
                        }}
                      />
                      {/* The order of choosing: the values appear in the row in this order. */}
                      <span className="box" aria-hidden="true">
                        {isChecked ? order + 1 : null}
                      </span>
                      <span className="name">{field}</span>
                    </label>
                  )
                })
              )}
            </div>

            {/* The sign-in row, the same as at the end of the quick query list (2026-12-10). After signing in, what
                was chosen is saved together with that account's settings. */}
            <CloudSaveLine from="list_fields" />
          </div>
        </>
      )}
    </div>
  )
}

/**
 * `ui_view` (`panel_list_fields`) fires **once per tab**, for the same reason as the go-to control (`panel_goto`): this
 * control is mounted again every time the user moves to another collection, and there are several when the path is
 * deep. In a database with real-time off the icon does not appear, so it is not sent.
 */
let isViewTracked = false

function trackListFieldsView() {
  if (isViewTracked) {
    return
  }

  isViewTracked = true
  trackUiView('panel_list_fields')
}
