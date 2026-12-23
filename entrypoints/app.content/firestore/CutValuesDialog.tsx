import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { useGoogleAccount } from '../import/useGoogleAccount'
import { handleDialogEscape, showDialog, useConsoleDark, useScrimClose } from '../ui/dialog'
import { FirexportBrand } from '../ui/FirexportLogo'
import { CloseIcon } from '../ui/icons'
import { isUserGesture } from '../ui/userGesture'
import type { GestureEvent } from '../ui/userGesture'
import { ConnectHint } from './edit/GoogleHints'

// The cut values dialog (since 2026-12-14). When the result of the Enterprise query editor has cut values
// (pipelineCells.ts), the export shows it before writing the file (`exportPipelineResult` in useApp.tsx). Without cut
// values it does not appear, because the result already is the original.
//
// - **With the permission**, it says that only the N documents with cut values are read with the Google permission to
//   fill in the originals. [Export with originals] reads them (pipelineOriginals.ts: 1 read per document, billed).
// - **Without the permission**, it says that filling in the originals needs the Google permission, and that only those
//   N documents are read with it. The same row asking for access as in the other Google dialogs appears (`ConnectHint`
//   in edit/GoogleHints.tsx: [Allow access and export with originals] and 'Allow with {account}'), and [Export with
//   originals] is disabled. That button opens the consent window with the console's account as the `login_hint`, and
//   once granted it **exports with the originals right away** (as the button says, without requiring another click).
// - In both cases there is [Export as is], because reads are billed and take time. ×, Esc and the scrim cancel the
//   export (no file is written).
// - Choosing with **'Don’t show again'** checked makes the choice the setting (utils/cutValueOptions.ts; with
//   originals: `always`, as is: `never`). The caller writes it (it is carried in the answer as `remember`). It is
//   undone in the settings of the toolbar popup.
//
// The decision at opening (`access`) is what the caller has already read. For the moment that this dialog's list of
// connections (`useGoogleAccount`) is still being read, it draws with that decision, so that the text does not change
// and jump. The consent window and the path that reads with the Google permission are taken only on user input
// (`isUserGesture`).
//
// **Charts use the same dialog** (2026-12-15, chart/originals.ts: when a field being charted has cut values, it follows
// the same setting). The title and body are the same, and only the texts of the three buttons say 'chart' (`actions`).
// ×, Esc and the scrim draw that run with the values cut short.
//
// The shell, the buttons and the row asking for access are those of the edit dialog (`.doc-edit` in style.scss, with
// `.cut-values` only reducing the width and height). The `export` event does the measuring (`cut_prompt`,
// `cut_restore`; useApp.tsx). Neither document values nor paths are drawn, only the two numbers.

/** The user's answer. `remember`: 'Don’t show again' was checked (always false when canceling). */
export type CutAnswer = { choice: 'originals' | 'as_is' | 'cancel'; remember: boolean }

/**
 * One appearance of the dialog. When `serial` changes, it is a new dialog (the checkbox and the consent state start
 * anew).
 */
export type CutPrompt = {
  /** The number of cut values, told by the title. */
  values: number
  /** The number of documents whose originals are read (`cutDocumentCount` in pipelineOriginals.ts). */
  documents: number
  /** The decision at opening (`cutRestoreAccess` in pipelineOriginals.ts): whether the permission is there. */
  access: 'ready' | 'permission'
  serial: number
  answer: (answer: CutAnswer) => void
}

/**
 * The texts of the three buttons, which say what the originals are used for. When not given, they are those of the
 * export (`cutValues`).
 */
export type CutActionTexts = { allow: string; withOriginals: string; asIs: string }

export function CutValuesDialog({ prompt, actions }: { prompt: CutPrompt | null; actions?: CutActionTexts }) {
  const t = useMessages()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const isOpen = prompt !== null
  const isDark = useConsoleDark(isOpen)
  const titleId = useId()

  const cancel = () => {
    prompt?.answer({ choice: 'cancel', remember: false })
  }

  const scrim = useScrimClose(cancel)

  useLayoutEffect(() => {
    const dialog = dialogRef.current

    if (dialog === null) {
      return
    }

    if (isOpen) {
      if (!dialog.open) {
        showDialog(dialog)
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [isOpen])

  return (
    <dialog
      ref={dialogRef}
      className={`doc-edit cut-values${isDark ? ' dark' : ''}`}
      aria-labelledby={titleId}
      style={{ colorScheme: isDark ? 'dark' : 'light' }}
      onKeyDown={(event) => {
        handleDialogEscape(event, dialogRef.current, cancel)
      }}
      onCancel={(event) => {
        if (event.target === event.currentTarget) {
          cancel()
        }
      }}
      onClose={() => {
        // If we closed it, it has already been answered (`prompt` is null). If the browser closed it, that is
        // canceling. `close` arrives a beat after the closing. If the next dialog has appeared in the meantime (it is
        // open again), the event does not belong to that one.
        if (dialogRef.current?.open !== true) {
          cancel()
        }
      }}
      {...scrim}
    >
      {prompt !== null ? (
        <div className="doc-edit-shell">
          <header className="doc-edit-head">
            <h2 id={titleId} className="doc-edit-title">
              {t.cutValues.title(prompt.values)}
            </h2>
            {/* Shows who opened the dialog, because it talks about a Google permission (the same reasoning as in the
                edit dialog). */}
            <FirexportBrand size={14} className="doc-edit-brand" />
            <button
              type="button"
              className="doc-edit-close"
              aria-label={t.common.close}
              title={t.common.close}
              onClick={cancel}
            >
              <span className="icon">
                <CloseIcon />
              </span>
            </button>
          </header>
          <CutValuesBody key={prompt.serial} prompt={prompt} actions={actions} />
        </div>
      ) : null}
    </dialog>
  )
}

function CutValuesBody({ prompt, actions }: { prompt: CutPrompt; actions: CutActionTexts | undefined }) {
  const t = useMessages()
  const texts = actions === undefined ? t.cutValues : { ...t.cutValues, ...actions }
  // INFO: No project is given: this dialog appears only for an export in a project that has every feature (Pro or the
  // active project; `full` in useApp.tsx). The receiving side blocks anyway.
  const google = useGoogleAccount('firestore')
  const [remember, setRemember] = useState(false)
  // Went to get the permission. Once granted (`ready`), it exports with the originals, as the button says.
  const [isAllowing, setIsAllowing] = useState(false)
  const rememberRef = useRef(remember)

  rememberRef.current = remember

  // For the moment the list of connections is being read, it is the decision the caller has just read (see the header
  // comment).
  const isReady = google.connections === null ? prompt.access === 'ready' : google.status === 'ready'

  useEffect(() => {
    if (isAllowing && google.status === 'ready') {
      prompt.answer({ choice: 'originals', remember: rememberRef.current })
    }
  }, [isAllowing, google.status, prompt])

  const allow = (event: GestureEvent) => {
    const { consoleAccount } = google

    if (consoleAccount === null || !isUserGesture(event)) {
      return
    }

    google.connect(consoleAccount).then(setIsAllowing, (e) => console.log(e))
  }

  const withOriginals = (event: GestureEvent) => {
    if (isReady && isUserGesture(event)) {
      prompt.answer({ choice: 'originals', remember })
    }
  }

  return (
    <>
      <div className="doc-edit-body">
        <p className="cut-values-text">
          {texts.intro} {isReady ? texts.ready(prompt.documents) : texts.permission(prompt.documents)}
        </p>
      </div>
      {isReady ? null : (
        <ConnectHint texts={texts} google={google} hasTarget consoleAccount={google.consoleAccount} onConnect={allow} />
      )}
      <footer className="doc-edit-foot">
        <label className="doc-edit-summary cut-values-remember">
          <input
            type="checkbox"
            name="dontShowAgain"
            checked={remember}
            onChange={(event) => {
              setRemember(event.target.checked)
            }}
          />
          <span>{texts.dontShowAgain}</span>
        </label>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            prompt.answer({ choice: 'as_is', remember })
          }}
        >
          {texts.asIs}
        </button>
        <button type="button" className="primary" disabled={!isReady} onClick={withOriginals}>
          {texts.withOriginals}
        </button>
      </footer>
    </>
  )
}
