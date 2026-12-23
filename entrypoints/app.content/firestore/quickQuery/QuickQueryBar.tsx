import { useEffect, useRef, useState } from 'react'

import { useFeatureOn } from '../../../../utils/featureSwitchStore'
import { useMessages } from '../../../../utils/i18n/current'
import { FREE_QUICK_QUERY_LIMIT, quickQueriesElsewhere, quickQueriesOf } from '../../../../utils/quickQuery'
import type { QuickQuery } from '../../../../utils/quickQuery'
import { CloudSaveLine } from '../../ui/CloudSaveLine'
import { isComposing } from '../../ui/dialog'
import { Feature } from '../../ui/Feature'
import { trackUiView } from '../../views'
import { AskForm, failureText, useAskReturnFocus } from './AskForm'
import type { CurrentFilter } from './currentFilter'
import { startCreateQuickQuery, startEditQuickQuery } from './dialogHost'
import { isFreeFullOpener, isQuickQueryUpgradeOpen, useQuickQueryDialog } from './dialogStore'
import {
  closeFilterCard,
  FILTER_CARD,
  fieldHintsOf,
  fitCardToViewport,
  openFilterCard,
  readPanelFilter,
  shareCardWithGemini,
} from './panelFilter'
import { questionPrompt } from './question'
import { askQuestion } from './questionStore'
import { QuickChips, QuickHead } from './QuickChips'
import { QuickQuestion } from './QuickQuestion'
import { executeQuickQuery, runQuickQuery } from './run'
import { askedFilters, blockOf, quickPlaceLabel } from './support'
import { useQuickQueries } from './useQuickQueries'
import type { QuickQueryPlace } from './useQuickQueries'
import { isPlanDialogOpen } from '../../plan/PlanDialogHost'
import { allowInProject } from '../../plan/projectPlan'

// The **quick query row at the very top** of the filter card in the Panel view (2026-10-23). Pressing the filter icon
// shows the quick query list right at the top of the card, with the add button at the end of the list. Since 2026-12-11
// (the header comment of QuickChips.tsx) it has four parts.
//
// - Header line: a lightning bolt · `Quick queries` … with the logo and `Firexport` at the right end (it is inside the
//   console's card, so it says whose this is, for the same reason as in PanelGoTo and the edit dialogs).
// - Natural language field (QuickQuestion.tsx): typing and pressing Enter or ↑ asks the console's Gemini, **with the
//   card left open** (2026-12-11: it closes when the query is applied; before that, the card was closed while asking).
//   The card survives a press on the Gemini panel next to it and Escape there (`shareCardWithGemini` in
//   panelFilter.ts). The query of the answer is put into that card and applied, and the console closes the card on
//   apply. If the card was closed in the meantime, it is reopened to put the query in (`openFilterCard`; the row in
//   that card does not count as opened by the user). If it cannot, the reason shows below the field, reopening the card
//   if it was closed (questionStore.ts).
// - Pills: the quick queries of this collection, wrapping onto the next line (until 2026-12-11 it was one line with
//   horizontal scrolling). Pressing one runs it at once. If it asks for a value, the asked fields take the place of the
//   pill, and Enter runs it (AskForm.tsx). When it runs, the console closes the card (the same as applying). A quick
//   query that cannot work in this card is dimmed and does not run: pressing it gives the reason below the pills
//   (`blockOf` in support.ts; a title shows only for the mouse). A long name is cut with an ellipsis, and the title has
//   the full name, text and reason. Hovering shows ✎ at the corner of the pill (edit and delete, in the form). At the
//   end is the dashed pill `+ New quick query`, and, only when the card has a filter in it, `Save current filter` (a
//   new quick query form filled with that filter; it follows the query text at the bottom of the card,
//   `readPanelFilter` in panelFilter.ts). When there is nothing, only the dashed pills appear: there is no text telling
//   what to do.
// - Footer: the sign-in row (ui/CloudSaveLine.tsx, only when not signed in).
// - **When the free number is used up**, `+` (and "Save current filter") opens the pricing dialog (dialogHost.tsx), and
//   below the pills behind that dialog it says so and where the quick queries of other places are
//   (`name (project · database · collection)`, 2026-10-27). It shows only while the free number is still used up:
//   deleting one or activating a license removes it. Deleting is done in that collection.
// - The whole row can hold the focus (`tabIndex` -1): pressing our text (the title, the reason line) leaves the focus
//   on the row instead of `<body>`, so that we send the next Escape the console's way (measured 2026-10-27: Escape
//   after pressing that text killed the icon; it does so after pressing the console's own text too, but that is the
//   console's matter).
// - The field suggestions of the form opened by `+`, ✎ and "Save current filter", and the fields that the natural
//   language field gives to Gemini, are the card's suggested fields. A card with a chosen field does not draw
//   suggestions, so the chosen field is added to the suggestions seen earlier in this collection (`fieldHintsOf` in
//   panelFilter.ts).
// - **Escape closes the card the console's way** (`closeFilterCard`). No key of our row goes up to the card: if an
//   Escape that did not pass through the console's form reaches the cdk overlay, the filter icon is dead until a
//   refresh (measured 2026-10-27). For the same reason focus is never dropped to `<body>`: it goes back to the pill
//   when asking is canceled, to `+` after deleting with ✎, and to `+` when the pricing dialog that `+` opened closes.
//   While the pricing dialog is up, Escape does not close the card.
// - Analytics: `ui_view` (`quick_queries`, `screen: firestore_panel`) each time the user opens the card (by pressing
//   the filter icon). Runs are sent by run.ts, and the natural language field by questionStore.ts.

export function QuickQueryBar({
  card,
  place,
  trigger,
  isOpenedByUs = false,
}: {
  card: Element
  /**
   * `collection` is the collection of this card (the name in the panel header, panelBar.tsx). It is also the key for
   * remembering field suggestions per collection.
   */
  place: QuickQueryPlace
  /**
   * The filter icon that opened this card: the natural language field reopens the card to put the answer in
   * (`openFilterCard` in panelFilter.ts).
   */
  trigger: Element
  /** This card was reopened by us: it does not count as opened by the user (`ui_view`). */
  isOpenedByUs?: boolean
}) {
  const t = useMessages()
  // With quick queries turned off (2026-12-20, utils/featureSwitches.ts) only the natural language field remains,
  // without the pills and the footer about saving. With both off, the whole host is gone (panelBar.tsx).
  const isQuickOn = useFeatureOn('firestore/collection/quick-query')
  const { queries, isLoaded } = useQuickQueries()
  const [asking, setAsking] = useState<QuickQuery | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [isRunning, setIsRunning] = useState(false)
  const addRef = useRef<HTMLButtonElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  // When the asked fields disappear, focus falls to `<body>`, and the next Escape from there kills the icon (see the
  // header comment). It is returned to that pill, or to `+` if the pill is gone.
  const askReturn = useAskReturnFocus(asking?.id ?? null, addRef)
  const fieldsKey = `${place.project}/${place.database}/${place.collection}`
  const here = quickQueriesOf(queries, place)
  const { freeFull } = useQuickQueryDialog()
  // `+` in this row requested the pricing dialog because the free number is used up (see the header comment). The
  // message is drawn only while it is still used up.
  const [isFreeFull, setIsFreeFull] = useState(false)

  const current = useCardFilter(card)

  // While the card is open, the Gemini panel next to it can be used, because the card stays open even when the natural
  // language field asks (see the header comment).
  useEffect(() => shareCardWithGemini(card), [card])

  // Keeps the card, made longer by our row, from going out of the window: limits it to the bottom of the window and
  // scrolls (`fitCardToViewport` in panelFilter.ts).
  useEffect(() => fitCardToViewport(card), [card])

  useEffect(() => {
    if (!isOpenedByUs) {
      trackUiView('quick_queries', { screen: 'firestore_panel' })
    }
  }, [isOpenedByUs])

  // `+` in this row opened the pricing dialog because the free number is used up (the same for a request from the
  // recount on saving): says where the quick queries of other places are (see the header comment). It is taken back
  // when the request is from another button or a license was activated.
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
    isFreeFull && queries.length >= FREE_QUICK_QUERY_LIMIT
      ? freeFullText(t, quickQueriesElsewhere(queries, place))
      : null

  // Remembers the suggested fields from when the card first opened: after a pill runs, the card keeps the field chosen,
  // and from then on the suggestions do not appear (`fieldHintsOf` in panelFilter.ts).
  useEffect(() => {
    fieldHintsOf(card, fieldsKey)
  }, [card, fieldsKey])

  const run = async (query: QuickQuery, values: string[]) => {
    setIsRunning(true)
    setFailure(null)

    const result = await runQuickQuery(query, values, { surface: 'panel', card })

    setIsRunning(false)

    // INFO: When it ran, the console closes the card and our row disappears with it. When it could not run, the card
    // stays, so the reason goes below it (if the value of an asked field is wrong, that field says so; AskForm handles
    // it).
    if (!result.ok && result.reason !== 'value') {
      setFailure(failureText(t, result.reason))
    }

    return result
  }

  // The natural language field: asks with the card left open (see the header comment). The query of the answer is put
  // into this card and applied, reopening it first if it was closed in the meantime. If it cannot, the reason shows
  // below the field, reopening the card if it was closed. If another card is open, it shows in that card's row
  // (questionStore.ts).
  const ask = (text: string) => {
    if (!allowInProject('quick_query')) {
      return
    }

    const prompt = questionPrompt(
      { question: text, collection: place.collection, fields: fieldHintsOf(card, fieldsKey), surface: 'panel' },
      t.quickQuery,
    )

    if (prompt === null) {
      return
    }

    const collection = place.collection

    askQuestion({
      place: 'panel',
      surface: 'panel',
      screen: 'firestore_panel',
      prompt,
      run: async (shape) => {
        const target = card.isConnected ? card : await openFilterCard(trigger, collection)

        return target === null ? 'gone' : executeQuickQuery(shape, { surface: 'panel', card: target })
      },
      reopen: () => {
        if (document.querySelector(FILTER_CARD) === null) {
          openFilterCard(trigger, collection).catch((e) => console.log(e))
        }
      },
    })
  }

  // "Save current filter": a new quick query form filled with the filter in the card (currentFilter.ts). The card is
  // read again at the moment of the press.
  const saveCurrent = () => {
    if (!allowInProject('quick_query')) {
      return
    }

    const draft = readPanelFilter(card) ?? current

    if (draft === null) {
      return
    }

    startCreateQuickQuery(place, fieldHintsOf(card, fieldsKey), saveRef.current, undefined, draft).catch((e) =>
      console.log(e),
    )
  }

  const pick = (query: QuickQuery) => {
    // INFO: Active project (2026-12-13, plan/projectPlan.ts): the row appears, and when a free user presses anything in
    // another project (a pill, `+`, the pencil, save, ask), the pricing dialog opens.
    if (isRunning || !allowInProject('quick_query')) {
      return
    }

    setIsFreeFull(false)

    // A dimmed pill: says the reason instead of running (a title does not show for keyboard and touch). Nothing was
    // run, so there is no event either.
    const block = blockOf(query, 'panel')

    if (block !== null) {
      setFailure(t.quickQuery.block[block])
      return
    }

    if (askedFilters(query).length > 0) {
      setFailure(null)
      setAsking(query)
      return
    }

    run(query, []).catch((e) => console.log(e))
  }

  return (
    <div
      className="quick-bar"
      // Focus stays on the row even when our text is pressed (see the header comment).
      tabIndex={-1}
      role="group"
      aria-label={t.quickQuery.title}
      onKeyDown={(event) => {
        // Keeps the keys of our fields from going up to the console's card (the accordion's keyboard handling, the
        // overlay's Escape). Escape is sent again from inside the console's form, so the card closes and the icon stays
        // alive (see the header comment). Escape in an asked field is taken first by AskForm (it only cancels the
        // question). If the pricing dialog is up (`+` after the free number is used up), the key belongs to that
        // dialog: it is a popover, so the Escape comes from `+`. The card under the dialog is not closed (the same as
        // in the box; `isQuickQueryUpgradeOpen` in dialogStore.ts).
        event.stopPropagation()

        if (
          event.key === 'Escape' &&
          !isComposing(event) &&
          !event.defaultPrevented &&
          !isQuickQueryUpgradeOpen() &&
          !isPlanDialogOpen()
        ) {
          event.preventDefault()
          closeFilterCard(card)
        }
      }}
    >
      <QuickHead isTitled={isQuickOn} />

      <Feature id="firestore/collection/query-in-words">
        <QuickQuestion place="panel" onAsk={ask} />
      </Feature>

      {!isQuickOn ? null : asking !== null ? (
        <AskForm
          query={asking}
          onRun={(values) => run(asking, values)}
          onCancel={() => {
            askReturn.cancel(asking.id)
            setAsking(null)
            setFailure(null)
          }}
        />
      ) : !isLoaded ? null : (
        <QuickChips
          queries={here}
          surface="panel"
          openerRef={askReturn.openerRef}
          onPick={pick}
          onEdit={(query, pencil) => {
            if (!allowInProject('quick_query')) {
              return
            }

            startEditQuickQuery(query, fieldHintsOf(card, fieldsKey), pencil, addRef.current).catch((e) =>
              console.log(e),
            )
          }}
          addRef={addRef}
          onAdd={() => {
            if (!allowInProject('quick_query')) {
              return
            }

            startCreateQuickQuery(place, fieldHintsOf(card, fieldsKey), addRef.current).catch((e) => console.log(e))
          }}
          saveRef={saveRef}
          onSaveCurrent={current === null ? null : saveCurrent}
        />
      )}

      {(failure ?? freeFullLine) !== null ? <p className="quick-problem">{failure ?? freeFullLine}</p> : null}
      {isQuickOn ? (
        <div className="quick-foot">
          <CloudSaveLine from="quick_queries" />
        </div>
      ) : null}
    </div>
  )
}

/**
 * How many quick queries of other places are named in the line: the rest are given as a number (the card is narrow).
 */
const ELSEWHERE_SHOWN = 3

/**
 * The line that the free number is used up: if other places have quick queries,
 * `name (project · database · collection)` follows.
 */
export function freeFullText(t: ReturnType<typeof useMessages>, elsewhere: QuickQuery[]): string {
  const full = t.quickQuery.freeFull(FREE_QUICK_QUERY_LIMIT)

  if (elsewhere.length === 0) {
    return full
  }

  const items = elsewhere.slice(0, ELSEWHERE_SHOWN).map((query) => `${query.name} (${quickPlaceLabel(query)})`)

  return `${full} ${t.quickQuery.elsewhere(items.join(t.quickQuery.listJoiner), elsewhere.length - items.length)}`
}

/**
 * The filter in the card right now ("Save current filter", `readPanelFilter` in panelFilter.ts). It is read again when
 * the fields of the card change: this watches the console editing the query text at the bottom of the card (our row is
 * in a shadow tree, so this observer does not see it). It is read only once per tick.
 */
function useCardFilter(card: Element): CurrentFilter | null {
  const [current, setCurrent] = useState<CurrentFilter | null>(() => readPanelFilter(card))

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null

    const read = () => {
      timer = null

      const next = readPanelFilter(card)

      setCurrent((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
    }

    const observer = new MutationObserver(() => {
      if (timer === null) {
        timer = setTimeout(read, 0)
      }
    })

    observer.observe(card, { subtree: true, childList: true, characterData: true, attributes: true })
    read()

    return () => {
      observer.disconnect()

      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  }, [card])

  return current
}
