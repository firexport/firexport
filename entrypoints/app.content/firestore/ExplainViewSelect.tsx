import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import type { Messages } from '../../../utils/i18n/messages/en'
import { QUERY_EXPLAIN_VIEWS } from '../../../utils/queryExplainView'
import type { QueryExplainView } from '../../../utils/queryExplainView'
import { allowInProject, currentProjectPlan, isProjectBlocked, useProjectPlan } from '../plan/projectPlan'
import { ChartIcon, CodeIcon, SplitViewIcon } from '../ui/icons'
import { trackConsoleTool, trackUiView } from '../views'
import { chooseExplainView, currentExplainView, useExplainView } from './explainView'

// The view button of query explain (2026-10-23; see the header comment of utils/queryExplainView.ts). It appears
// **immediately to the left of the copy button** of the console's code block, in the same shape (a 40px round icon
// button, the same text color). The gate in checkAndRender.tsx decides the place and style.scss positions it.
//
// It follows Notion's Mermaid block: the button is the icon of the current view, and a click opens a small box below it
// with three icons (Raw `</>`, Split, Visual). The current one looks pressed (`aria-pressed`). Choosing one closes the
// box and returns the focus to the button. A click outside or Escape closes it (the same check as PanelGoTo:
// composedPath).
//
// Analytics: one `ui_view` `query_explain` on mount (`screen`, `view`: the current view). This button is mounted every
// time "Query explain" is opened for a run that a summary card can be built for, so one event = that tab was opened
// once. Choosing sends `console_tool` `query_explain_view` (`screen`, `view`: the chosen one). Counts, paths and query
// text are not sent.

export type ExplainScreen = 'firestore' | 'firestore_editor' | 'firestore_mongo'

const ICONS: { [view in QueryExplainView]: () => ReactNode } = {
  raw: () => <CodeIcon />,
  split: () => <SplitViewIcon />,
  visual: () => <ChartIcon />,
}

export function ExplainViewSelect({ screen }: { screen: ExplainScreen }) {
  const t = useMessages()
  const chosen = useExplainView()
  // INFO: In a blocked project (2026-12-13, plan/projectPlan.ts) the card is not attached, so the view is raw: the
  // button draws Raw too, and a click opens the pricing dialog.
  const isBlocked = isProjectBlocked(useProjectPlan())
  const view: QueryExplainView = isBlocked ? 'raw' : chosen
  const [isOpen, setIsOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  useEffect(() => {
    trackUiView('query_explain', {
      screen,
      view: isProjectBlocked(currentProjectPlan()) ? 'raw' : currentExplainView(),
    })
  }, [screen])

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

    document.addEventListener('pointerdown', onPointerDown, true)

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [isOpen])

  const close = () => {
    setIsOpen(false)
    triggerRef.current?.focus()
  }

  const choose = (next: QueryExplainView) => {
    close()

    if (next === view) {
      return
    }

    chooseExplainView(next).catch((e) => console.log(e))
    trackConsoleTool('query_explain_view', { screen, view: next })
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: this box receives Escape; what gets clicked are the buttons inside.
    <div
      ref={wrapperRef}
      className="explain-view"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && isOpen) {
          event.stopPropagation()
          close()
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="explain-view-trigger"
        aria-haspopup="true"
        aria-expanded={isOpen}
        aria-controls={menuId}
        aria-label={t.explainView.current(viewLabel(view, t))}
        title={t.explainView.current(viewLabel(view, t))}
        onClick={() => {
          // INFO: Active project (2026-12-13): when a free user tries to open it in another project, the pricing dialog
          // opens. Closing is not blocked.
          if (!isOpen && !allowInProject('query_explain_view')) {
            return
          }

          setIsOpen((open) => !open)
        }}
      >
        <span className="icon">{ICONS[view]()}</span>
      </button>
      {isOpen && (
        <div id={menuId} className="explain-view-menu" role="group" aria-label={t.explainView.title}>
          {QUERY_EXPLAIN_VIEWS.map((option) => (
            <button
              key={option}
              type="button"
              className={`explain-view-option ${option}`}
              aria-pressed={option === view}
              aria-label={viewLabel(option, t)}
              title={`${viewLabel(option, t)} — ${viewDescription(option, t)}`}
              onClick={() => choose(option)}
            >
              <span className="icon">{ICONS[option]()}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function viewLabel(view: QueryExplainView, t: Messages): string {
  return view === 'raw' ? t.explainView.raw : view === 'split' ? t.explainView.split : t.explainView.visual
}

function viewDescription(view: QueryExplainView, t: Messages): string {
  return view === 'raw' ? t.explainView.rawHint : view === 'split' ? t.explainView.splitHint : t.explainView.visualHint
}
