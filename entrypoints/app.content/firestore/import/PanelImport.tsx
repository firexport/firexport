import { useRef } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import { consoleHref } from '../../consoleLocation'
import { openImportDialog } from '../../import/dialogHost'
import { ImportIcon } from '../../ui/icons'
import { allowInProject } from '../../plan/projectPlan'
import { isUserGesture } from '../../ui/userGesture'
import { findPanelShowing } from '../panelDoc'
import { destinationOfConsoleUrl } from './target'

// The icon at the right of the "Add document" row of a collection in Panel view (2026-10-12). It is the **only entry
// point** of the Firestore import. Pressing it opens the dialog at the end of `<body>` (import/dialogHost.tsx).
//
// The gate (`checkAndRenderFirestorePanelImport` in checkAndRender.tsx) only attaches it when the screen shows that
// collection at exactly that path, but the screen may have changed since, so **it checks again on press** (the same
// rule as PanelDocCopy). If they do not match, it does not open. The destination is fixed from the console URL at this
// moment and the path of this panel (`destinationOfConsoleUrl` in target.ts). It cannot be changed in the dialog
// (2026-10-23: the collection picker was removed).
//
// - **It only accepts a press by the user** (`isUserGesture`): a `click()` from a page script does not open the dialog.
//   The host is a closed shadow root as well.
// - The **first line of the click and auxclick handlers stops bubbling.** Our host is a later sibling of the "Add
//   document" host (which has click and auxclick listeners, measured), so the event does not go up through that, but
//   delegated listeners the console may keep on ancestors could not be measured (the same kind of problem that
//   PanelDocCopy had in the header).
// - Analytics are sent when the dialog opens (ImportDialog, `firestore_import`). The icon being shown is not reported.

export function PanelImport({ collectionPath, collectionId }: { collectionPath: string; collectionId: string }) {
  const t = useMessages()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const label = t.firestoreImport.button(collectionId)

  const open = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()

    if (!isUserGesture(event)) {
      return
    }

    // Check the screen again on press: if no collection panel shows exactly that path, do not open.
    if (findPanelShowing(collectionPath) === null) {
      return
    }

    // INFO: active project (2026-12-13, plan/projectPlan.ts). When a free user presses this in another project, the
    // pricing dialog opens instead of this dialog.
    if (!allowInProject('firestore_import')) {
      return
    }

    const destination = destinationOfConsoleUrl(consoleHref(), collectionPath)

    if (destination === null) {
      return
    }

    openImportDialog({ kind: 'firestore', destination }, buttonRef.current).catch((e) => console.log(e))
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      className="panel-import-button"
      // INFO: this is only an icon, so it has no name of its own. The screen reader and the tooltip use the same
      // sentence.
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={open}
      onAuxClick={(event) => {
        event.stopPropagation()
      }}
    >
      <span className="icon">
        <ImportIcon />
      </span>
    </button>
  )
}
