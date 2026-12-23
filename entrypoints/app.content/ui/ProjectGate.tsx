import { createContext, useCallback, useContext } from 'react'
import type { ReactNode } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { ErrorRow } from '../import/ErrorRow'
import type { GoogleAccountState } from '../import/useGoogleAccount'
import { UpgradeDialogs } from './UpgradeDialogs'
import { useUpgrade } from './useUpgrade'
import { isUserGesture } from './userGesture'
import type { GestureEvent } from './userGesture'

// On Free, the features that need Google access work in one project only (2026-11-18, see the header comment of
// utils/googleProject.ts). The screen calls that one the **active project**, and **the popup is the only place** to
// change it (popup/AccountView.tsx). This file has the lines and the pricing dialog shared by the dialogs of those
// features (the two imports, changing a document or collection ID, document history, editing a user, adding a user).
//
// - **`ProjectGate`**: another project is the active project (`status: 'project'`). It shows only the one-project limit
//   line ('The free plan works only in the active project ({ID}).') and [Activate all projects]. It takes the place of
//   the connect button (Allow access): connecting would not help in this project. The popup is the only place that
//   changes the active project, so this line has only the limit and [Activate all projects] (third version, same day).
//   It does say which project is active (fourth version). The two versions before that had [Switch to this project] or
//   [Activate this project ({ID})] and a line for the free project.
// - **If there is no active project yet (`status: 'claim'`), it is a confirmation line** (2026-11-20): before a project
//   is activated automatically, the user confirms once. Paid plans do not need this confirmation. It shows 'The free
//   plan can activate only one project.' with [Activate this project ({ID})] and [Activate all projects]. The first
//   sets it on the spot (only while there is none, `googleFreeProjectClaim`) and the dialog simply continues (document
//   history is read at that point). It appears only once everything else is ready (Allow access comes first,
//   useGoogleAccount.ts). Before that (11-18 to 11-19), the first call that used this project set it silently.
// - If this project is the active project, there is no line.
// - Document editing does not show the locked line: even when locked, it saves through the console's own path (nothing
//   is blocked), and the pricing dialog opens only after this dialog is closed, which would lose the edits. It does
//   show the confirmation line, but only when the number of writes differs from the console's path (two or more
//   changes, the same case as the Allow access line), and only with [Activate this project ({ID})] (no pricing dialog:
//   document editing is outside `ProjectUpgradeHost`).
// - **`ProjectUpgradeHost`**: the root of a dialog wraps the dialog in it. [Activate all projects] is Advanced: it
//   closes that dialog (in the same order as 'See plans' in document history: the pricing dialog is not opened on top
//   of a dialog, because a popover outside `showModal()` cannot be clicked) and opens the pricing dialog
//   (`from: google_project`). After activation the license fields change and the dialogs ask again
//   (useGoogleAccount.ts); they are not reopened.

/**
 * Closes this dialog and opens the pricing dialog. null when the root did not provide it: then there is no [Activate
 * all projects].
 */
const ProjectUpgradeContext = createContext<(() => void) | null>(null)

export function ProjectUpgradeHost({ close, children }: { close: () => void; children: ReactNode }) {
  const upgrade = useUpgrade({ onActivated: noop })
  const { open } = upgrade
  const requestUpgrade = useCallback(() => {
    close()
    open('google_project')
  }, [close, open])

  return (
    <ProjectUpgradeContext.Provider value={requestUpgrade}>
      {children}
      <UpgradeDialogs {...upgrade} />
    </ProjectUpgradeContext.Provider>
  )
}

function noop() {}

/**
 * The line for when another project is the active project (`project`) and for when there is no active project yet
 * (`claim`). Otherwise null. `variant`: `hint` is the line above the footer of a document dialog (`.doc-edit-hint`),
 * `import` is inside the card or the blocked area of an import dialog.
 */
export function ProjectGate({
  google,
  variant = 'hint',
}: {
  google: GoogleAccountState | null
  variant?: 'hint' | 'import'
}) {
  const t = useMessages()
  const texts = t.googleProject
  const requestUpgrade = useContext(ProjectUpgradeContext)
  const project = google?.project ?? null

  if (google?.status === 'claim' && project !== null) {
    const activate = (event: GestureEvent) => {
      if (!isUserGesture(event)) {
        return
      }

      project.claim().catch((e) => console.log(e))
    }
    const activateLabel = project.isClaiming ? texts.activating : texts.activateProject(project.projectId)

    if (variant === 'import') {
      return (
        <>
          <p className="import-account-text">{texts.claimLimit}</p>
          <div className="import-actions">
            <button type="button" className="primary" disabled={project.isClaiming} onClick={activate}>
              {activateLabel}
            </button>
            {requestUpgrade !== null ? (
              <button type="button" className="text-button" onClick={requestUpgrade}>
                {texts.activateAll}
              </button>
            ) : null}
          </div>
          {project.claimFailed ? <ErrorRow text={texts.activateFailed} /> : null}
        </>
      )
    }

    return (
      <div className="doc-edit-hint project-gate">
        <p>{texts.claimLimit}</p>
        <button type="button" className="text-button" disabled={project.isClaiming} onClick={activate}>
          {activateLabel}
        </button>
        {requestUpgrade !== null ? (
          <button type="button" className="text-button" onClick={requestUpgrade}>
            {texts.activateAll}
          </button>
        ) : null}
        {project.claimFailed ? <p className="doc-edit-hint-error">{texts.activateFailed}</p> : null}
      </div>
    )
  }

  if (google?.status !== 'project') {
    return null
  }

  const limit = texts.limit(project?.freeProject ?? '')

  if (variant === 'import') {
    return (
      <>
        <p className="import-account-text">{limit}</p>
        {requestUpgrade !== null ? (
          <div className="import-actions">
            <button type="button" className="primary" onClick={requestUpgrade}>
              {texts.activateAll}
            </button>
          </div>
        ) : null}
      </>
    )
  }

  return (
    <div className="doc-edit-hint project-gate">
      <p>{limit}</p>
      {requestUpgrade !== null ? (
        <button type="button" className="text-button" onClick={requestUpgrade}>
          {texts.activateAll}
        </button>
      ) : null}
    </div>
  )
}
