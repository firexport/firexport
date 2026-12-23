import { useRef } from 'react'
import type { MouseEvent } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import { consoleHref } from '../../consoleLocation'
import { HistoryIcon } from '../../ui/icons'
import { isUserGesture } from '../../ui/userGesture'
import { findPanelShowing } from '../panelDoc'
import type { PanelDocument } from '../panelDoc'
import { readDatabasePrefix } from '../util'
import { allowInProject } from '../../plan/projectPlan'
import { openDocHistoryDialog } from './dialogHost'

// The **clock icon** in the document header of Panel view (2026-10-23). It is in the same host as the copy and edit
// icons, after them: copy, edit, history, ⋮. Pressing it opens the dialog at the end of `<body>` (dialogHost.tsx) with
// the past versions of that document.
//
// - **It is always shown, whatever the plan and connection** (by design: free users see the feature too). The dialog is
//   what blocks: first the connection, then the plan. Since 2026-12-13, when a free user presses it outside the active
//   project, the pricing dialog opens instead (plan/projectPlan.ts).
// - **It only opens on a press by the user.** This host is an open shadow root, so the page could `click()` the button.
//   Once the dialog opens, billed reads go out right away (if the plan is Advanced and an account is connected).
// - **It checks the screen again on press.** If no document panel shows exactly that path, it does not open (the same
//   rule as copy and edit). The place to read and write is the database and path frozen from **the URL at this
//   moment**; text in the DOM is not read.
// - It stops click and auxclick from bubbling (for the same reason as the edit icon: the header is a click target of
//   the console).

export function PanelDocHistory({ target }: { target: PanelDocument }) {
  const t = useMessages()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const label = t.docHistory.button

  const open = (event: MouseEvent) => {
    if (!isUserGesture(event) || findPanelShowing(target.path) === null) {
      return
    }

    // INFO: active project (2026-12-13, plan/projectPlan.ts). When a free user presses this in another project, the
    // pricing dialog opens instead of this dialog.
    if (!allowInProject('doc_history')) {
      return
    }

    const databasePrefix = readDatabasePrefix(new URL(consoleHref()))

    if (databasePrefix === null) {
      return
    }

    openDocHistoryDialog({ path: target.path, databasePrefix }, buttonRef.current).catch((e) => console.log(e))
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      className="panel-doc-copy panel-doc-history"
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={(event) => {
        event.stopPropagation()
        open(event)
      }}
      onAuxClick={(event) => {
        event.stopPropagation()
      }}
    >
      <span className="icon">
        <HistoryIcon />
      </span>
    </button>
  )
}
