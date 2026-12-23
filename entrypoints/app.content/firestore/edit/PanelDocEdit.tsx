import { useRef } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import { consoleHref } from '../../consoleLocation'
import { EditIcon } from '../../ui/icons'
import { findPanelShowing } from '../panelDoc'
import type { PanelDocument } from '../panelDoc'
import { documentById } from '../store'
import { documentKeyOf, readDatabasePrefix } from '../util'
import { allowInProject } from '../../plan/projectPlan'
import { openDocEditDialog } from './dialogHost'

// The **edit icon** in the document header of Panel view (2026-10-14). It is in the same host as the copy icon
// (PanelDocCopy.tsx), after it: copy, edit, ⋮ (exactly where the first attempt had it). Pressing it opens the dialog at
// the end of `<body>` (dialogHost.tsx), which shows all fields of that document at once in the shape of the console's
// edit form.
//
// - **It checks the screen again on press.** If no document panel shows exactly that path, it does not open (the same
//   rule as the copy icon; editing the wrong document is silent data corruption). That panel is also what the dialog
//   edits (run.ts finds the field panel with the same comparison).
// - The editor values are frozen from **the cached document at this moment**, so there is no read. If there is none (a
//   document opened before the extension loaded), the dialog tells the user to refresh.
// - It stops click and auxclick from bubbling. The header that holds our button is itself a click target of the
//   console, so without this the console would select that document and change the URL (the copy icon ran into this on
//   2026-09-23).
// - Until 2026-12-13 it did not depend on the plan. Now the free plan only opens it in the active project
//   (plan/projectPlan.ts). Analytics are sent when the dialog opens (DocEditDialog, `panel_doc_edit`). The icon being
//   shown is not reported.

export function PanelDocEdit({ target }: { target: PanelDocument }) {
  const t = useMessages()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const label = t.docEdit.button

  const open = () => {
    // INFO: if the console panel is **not there at all** (as in the mirror of the onboarding demo, removed on
    // 2026-11-23), there is no screen to edit, so it does not open (unlike copy, which works from the cache alone).
    if (findPanelShowing(target.path) === null) {
      return
    }

    // INFO: active project (2026-12-13, plan/projectPlan.ts). When a free user presses this in another project, the
    // pricing dialog opens instead of this dialog (this also blocks the route that presses the console).
    if (!allowInProject('doc_edit')) {
      return
    }

    const databasePrefix = readDatabasePrefix(new URL(consoleHref()))
    const key = documentKeyOf(databasePrefix, target.path)

    if (databasePrefix === null || key === null) {
      return
    }

    const document_ = Object.hasOwn(documentById, key) ? documentById[key] : undefined

    openDocEditDialog({ path: target.path, databasePrefix, key, document: document_ ?? null }, buttonRef.current).catch(
      (e) => console.log(e),
    )
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      className="panel-doc-copy panel-doc-edit"
      // INFO: this is only an icon, so it has no name of its own. The screen reader and the tooltip use the same
      // sentence.
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={(event) => {
        event.stopPropagation()
        open()
      }}
      onAuxClick={(event) => {
        event.stopPropagation()
      }}
    >
      <span className="icon">
        <EditIcon />
      </span>
    </button>
  )
}
