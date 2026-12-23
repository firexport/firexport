import { useEffect, useId, useLayoutEffect, useRef } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { AuthImport } from '../auth/import/AuthImport'
import { FirestoreImport } from '../firestore/import/FirestoreImport'
import { handleDialogEscape, leaveFocusedControl, showDialog, useConsoleDark, useScrimClose } from '../ui/dialog'
import { DoneToast, useDoneToast } from '../ui/DoneToast'
import { CloseIcon } from '../ui/icons'
import { FirexportBrand } from '../ui/FirexportLogo'
import { trackUiView } from '../views'
import { closeImportDialog, takeReturnFocus, useImportDialog } from './dialogStore'
import type { ImportDialogRequest } from './dialogStore'

// The shell of the import dialog (2026-10-12: the UI lives inside the console, not on an extension page). It has a
// header (title, small brand, close) and one body. The kind of request picks the body: FirestoreImport for Firestore,
// AuthImport (auth/import/) for Authentication.
//
// It goes to the top layer with `<dialog>.showModal()` (ui/dialog.ts, the same behavior as the query editor builder).
// It closes with Esc, the close button or a click on the backdrop, and **it does not close while writing**: Esc is
// blocked and the close button is disabled (dialogStore.ts). The backdrop color follows the console theme through
// `.dark` (::backdrop cannot receive CSS variables).
//
// **When it closes by itself after writing everything, it shows one notice** (2026-10-20: the dialog closes when the
// import finishes). Once the dialog is gone nothing shows what happened, so the text that RunSection left (`done` in
// dialogStore) appears briefly at the bottom center of the screen, on the same inverse surface as the copy notice
// (`.copied-toast`, PanelDocCopy), with '[logo] Firexport' attached. It lets clicks through (`pointer-events: none`),
// and being `role="status"` it is also read once by a screen reader. Opening the dialog again removes it. Since
// 2026-10-26 the notice is ui/DoneToast.tsx, and the advanced add-user dialog shows the same one.
//
// `ui_view` is sent once **per opening** (the dialog rule, same as the builder). It has no props: the destination
// (project, collection) is user data, so it is not included. It is a console event, so the background adds
// `$current_url` and `account_email` (views.ts).

export function ImportDialog() {
  const t = useMessages()
  const { request, isRunning, serial, done } = useImportDialog()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const wasOpenRef = useRef(false)
  const trackedSerialRef = useRef(0)
  const isOpen = request !== null
  const toast = useDoneToast(done, isOpen)
  const isDark = useConsoleDark(isOpen)
  const titleId = useId()

  const close = () => {
    closeImportDialog()
  }

  const scrim = useScrimClose(close)

  // Puts the dialog on the top layer and takes it down. The body is only rendered while it is open.
  useLayoutEffect(() => {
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

    takeReturnFocus()?.focus()
  }, [isOpen])

  // One per opening. `serial` grows on every opening (closing and reopening counts as one more), so a re-render within
  // the same opening does not send it again.
  useEffect(() => {
    if (request !== null && trackedSerialRef.current !== serial) {
      trackedSerialRef.current = serial
      trackUiView(request.kind === 'firestore' ? 'firestore_import' : 'auth_import')
    }
  }, [request, serial])

  return (
    <>
      <dialog
        ref={dialogRef}
        className={`import-dialog${isDark ? ' dark' : ''}`}
        aria-labelledby={titleId}
        style={{ colorScheme: isDark ? 'dark' : 'light' }}
        onKeyDown={(event) => {
          // Esc does nothing while writing. The browser is kept from closing the dialog too. The user has to press Stop
          // first.
          if (event.key === 'Escape' && isRunning) {
            event.preventDefault()
            return
          }

          handleDialogEscape(event, dialogRef.current, close)
        }}
        onCancel={(event) => {
          // **Only accepts the cancel of this `<dialog>` itself.** The file field (`<input type=file>`) fires `cancel`
          // when the user cancels the file picker, and that event bubbles up (per the HTML spec). Reading it as a
          // request to close the dialog meant that canceling the file picker closed the dialog as well (found
          // 2026-10-13).
          if (event.target !== event.currentTarget) {
            return
          }

          // Other close requests (such as Back on Android). Blocked while writing.
          if (isRunning) {
            event.preventDefault()
            return
          }

          leaveFocusedControl(dialogRef.current)
          close()
        }}
        onClose={() => {
          // A close that could not be blocked (the browser ignored cancel). While writing, show the dialog again.
          // Otherwise bring the state in line.
          const dialog = dialogRef.current

          if (request === null || dialog === null) {
            return
          }

          if (isRunning) {
            showDialog(dialog)
            return
          }

          close()
        }}
        onDragOver={(event) => {
          // Keeps a drop from happening outside the drop area (`.import-drop` of FileSection, which does not let its
          // own `dragover` bubble up to here). With the default action prevented and `dropEffect` set to none, the
          // browser neither fires `drop` nor opens the file (opening it would navigate the console tab away to that
          // file). The event is not passed on to ancestors, so that a page listener that runs later cannot reset
          // `dropEffect` and re-enable drops outside the area.
          event.preventDefault()
          event.stopPropagation()

          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = 'none'
          }
        }}
        onDrop={(event) => {
          // If something is dropped outside the area anyway, do not read it; only keep the browser from opening it.
          event.preventDefault()
        }}
        {...scrim}
      >
        {request !== null ? (
          <div className="import-shell">
            <header className="import-head">
              <h2 id={titleId} className="import-title">
                {titleOf(t, request)}
              </h2>
              {/* Says who opened this dialog: it appears inside the console and looks like the console (the same
                  reason as the brand line of PanelGoTo). */}
              <FirexportBrand size={14} className="import-brand" />
              <button
                type="button"
                className="import-close"
                aria-label={t.common.close}
                title={isRunning ? t.importDialog.closeWhileRunning : t.common.close}
                disabled={isRunning}
                onClick={close}
              >
                <span className="icon">
                  <CloseIcon />
                </span>
              </button>
            </header>
            <div className="import-body">
              {request.kind === 'firestore' ? (
                <FirestoreImport key={serial} destination={request.destination} />
              ) : (
                <AuthImport key={serial} projectId={request.projectId} />
              )}
            </div>
          </div>
        ) : null}
      </dialog>

      <DoneToast text={toast} />
    </>
  )
}

function titleOf(t: ReturnType<typeof useMessages>, request: ImportDialogRequest): string {
  switch (request.kind) {
    case 'firestore':
      return t.firestoreImport.title
    case 'auth':
      return t.authImport.title
  }
}
