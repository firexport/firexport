import { bugReportFields, ISSUE_KINDS, ISSUES_URL, newIssueUrl } from '../../utils/github'
import type { IssueKind } from '../../utils/github'
import { useLocale, useMessages } from '../../utils/i18n/current'
import { BackIcon, OpenInNewIcon } from '../app.content/ui/icons'

// The feedback view. `Send feedback` in the footer opens it. Each row opens an issue form in the repository
// (utils/github.ts), and the bug form comes with the version, the browser and the language filled in. The landing
// site's `/feedback/` page has the same rows and texts. Issues are public, so the last line has the address for what
// should not be (purchases, license keys).
//
// Until 2.1.0 there was a form here whose text went to our Firestore.
//
// **It does not send `ui_view`** (the popup's contract: the only event the popup sends is the `ui_view` (`popup`) of
// `main.tsx`). The issue itself is the signal.
export function FeedbackView({ onBack }: { onBack: () => void }) {
  const t = useMessages()
  const locale = useLocale()
  const [beforeEmail, afterEmail] = t.popup.feedbackPrivate.split('{email}')

  const href = (kind: IssueKind) =>
    newIssueUrl(
      kind,
      kind === 'bug'
        ? bugReportFields({
            version: browser.runtime.getManifest().version,
            browser: import.meta.env.BROWSER,
            userAgent: navigator.userAgent,
            locale,
          })
        : {},
    )

  return (
    <main className="view">
      <div className="view-header">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t.common.back}>
          <BackIcon />
        </button>
        <span className="title">{t.popup.feedback}</span>
      </div>

      <p className="blurb">{t.popup.feedbackLead}</p>

      <ul className="issue-rows">
        {ISSUE_KINDS.map((kind) => (
          <li key={kind}>
            <a href={href(kind)} target="_blank" rel="noopener">
              {t.popup.feedbackKinds[kind]}
              <span className="icon">
                <OpenInNewIcon />
              </span>
            </a>
          </li>
        ))}
      </ul>

      <p className="note">
        <a href={ISSUES_URL} target="_blank" rel="noopener">
          {t.popup.feedbackBrowse}
        </a>
      </p>

      {/* `mailto:` does not open a new tab (in a browser without a mail app nothing happens, so the address is visible
          as text). */}
      <p className="note">
        {beforeEmail}
        <a href="mailto:jerry@firexport.dev">jerry@firexport.dev</a>
        {afterEmail}
      </p>
    </main>
  )
}
