import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { handleDialogEscape, showDialog, useConsoleDark, useScrimClose } from '../ui/dialog'
import { FirexportBrand } from '../ui/FirexportLogo'
import { CloseIcon } from '../ui/icons'
import { isUserGesture } from '../ui/userGesture'
import type { GestureEvent } from '../ui/userGesture'
import { trackConsoleTool, trackUiView } from '../views'
import { claimProject } from './projectPlan'
import type { ProjectFeature } from './projectPlan'

// The **confirmation dialog** opened by a gated feature while there is no active project yet (2026-12-15). It only asks
// whether to activate, instead of opening the pricing dialog, because the activate button inside the pricing dialog is
// easy to miss and people just close it. From 12-13 to 12-15 the pricing dialog opened, and [Activate this project
// ({ID})] on the Free card was the confirmation. That button is still there when someone opens the pricing dialog
// themselves (the upgrade item in the Export menu, for example; ui/UpgradeDialogs.tsx).
//
// - One question and the limit line ('The free plan can activate only one project.'), with [Cancel] and [Activate].
//   Nothing is decided automatically: [Activate] is the confirmation (only the user's own input).
// - It closes once that is settled. The blocked feature just has to be clicked again (things like that feature's save
//   dialog open only from the original click, the same as with the pricing dialog).
// - If another project became active in another tab in the meantime (`claimProject` is false), this dialog closes and
//   the pricing dialog opens (`locked`, with the one-project limit line), the same thing that clicking the feature now
//   would open (`onLocked`).
// - On opening it sends `ui_view` `project_claim_dialog` (`feature`), and once settled `console_tool` `project_claim`
//   (`from: project_limit`, `feature`, `access: unclaimed`; the same shape as with the pricing dialog).
//
// The shell is the same as that of the cut values dialog (`.doc-edit` in style.scss; `.project-claim` reduces its width
// and height).

export type ClaimRequest = { feature: ProjectFeature; projectId: string; serial: number }

export function ClaimProjectDialog({
  request,
  onClose,
  onLocked,
}: {
  request: ClaimRequest | null
  onClose: () => void
  /** Another project became active in the meantime. This dialog is closed. */
  onLocked: (feature: ProjectFeature) => void
}) {
  const t = useMessages()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const isOpen = request !== null
  const isDark = useConsoleDark(isOpen)
  const titleId = useId()
  const scrim = useScrimClose(onClose)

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
      className={`doc-edit project-claim${isDark ? ' dark' : ''}`}
      aria-labelledby={titleId}
      style={{ colorScheme: isDark ? 'dark' : 'light' }}
      onKeyDown={(event) => {
        handleDialogEscape(event, dialogRef.current, onClose)
      }}
      onCancel={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
      onClose={() => {
        // If the browser closed it, the user gave up. If we closed it, `request` is already null. If it was opened
        // again for the next request in the meantime, this event does not belong to that dialog.
        if (dialogRef.current?.open !== true && request !== null) {
          onClose()
        }
      }}
      {...scrim}
    >
      {request !== null ? (
        <div className="doc-edit-shell">
          <header className="doc-edit-head">
            <h2 id={titleId} className="doc-edit-title">
              {t.googleProject.claimTitle}
            </h2>
            <FirexportBrand size={14} className="doc-edit-brand" />
            <button
              type="button"
              className="doc-edit-close"
              aria-label={t.common.close}
              title={t.common.close}
              onClick={onClose}
            >
              <span className="icon">
                <CloseIcon />
              </span>
            </button>
          </header>
          <ClaimBody key={request.serial} request={request} onClose={onClose} onLocked={onLocked} />
        </div>
      ) : null}
    </dialog>
  )
}

function ClaimBody({
  request,
  onClose,
  onLocked,
}: {
  request: ClaimRequest
  onClose: () => void
  onLocked: (feature: ProjectFeature) => void
}) {
  const t = useMessages()
  const texts = t.googleProject
  const [claim, setClaim] = useState<'idle' | 'claiming' | 'failed'>('idle')
  const { feature, projectId } = request

  useEffect(() => {
    trackUiView('project_claim_dialog', { feature })
  }, [feature])

  const activate = (event: GestureEvent) => {
    if (claim === 'claiming' || !isUserGesture(event)) {
      return
    }

    setClaim('claiming')
    claimProject(projectId).then(
      (claimed) => {
        setClaim('idle')
        onClose()

        if (claimed) {
          trackConsoleTool('project_claim', { feature, access: 'unclaimed', from: 'project_limit' })
        } else {
          onLocked(feature)
        }
      },
      (e) => {
        console.log(e)
        setClaim('failed')
      },
    )
  }

  return (
    <>
      <div className="doc-edit-body">
        <p className="project-claim-text">
          {texts.claimConfirm(projectId)} {texts.claimLimit}
        </p>
        {claim === 'failed' ? (
          <p className="project-claim-error" role="alert">
            {texts.activateFailed}
          </p>
        ) : null}
      </div>
      <footer className="doc-edit-foot">
        <button type="button" className="secondary" onClick={onClose}>
          {t.common.cancel}
        </button>
        <button type="button" className="primary" disabled={claim === 'claiming'} onClick={activate}>
          {claim === 'claiming' ? texts.activating : texts.activate}
        </button>
      </footer>
    </>
  )
}
