import type { FormEvent, ReactNode } from 'react'
import {
  EMPTY_FEEDBACK_DRAFT,
  FEEDBACK_KINDS,
  FEEDBACK_LIMITS,
  readFeedbackDraft,
  writeFeedbackDraft,
} from '../../utils/feedback'
import type { FeedbackDraft } from '../../utils/feedback'
import { useLocale, useMessages } from '../../utils/i18n/current'
import { BackIcon, CheckIcon, ErrorIcon } from '../app.content/ui/icons'

// The feedback view (2026-10-06, see the header comment of utils/feedback.ts). `Send feedback` in the footer opens it;
// on the landing site the same footer link opens the `/feedback/` page. It takes a topic (need not be chosen), a
// message and an email for the reply (optional), and sends one `submitFeedback` to the background. The background both
// sends it and deletes the draft once it is saved (message/feedback.message.ts), so it runs to the end even if the
// popup closes in the meantime.
//
// **The draft is kept on this device** (`feedbackDraft`). The popup closes the moment it loses focus, so a single click
// on the page to copy down a console error message would lose the typed text. Every edit is written to `storage.local`,
// and reopening starts from there.
//
// **It does not send `ui_view`** (the popup's contract: the only event the popup sends is the `ui_view` (`popup`) of
// `main.tsx`). The feedback itself is the signal.
//
// **Height.** This is a drill-down view without a footer.
export function FeedbackView({ onBack }: { onBack: () => void }) {
  const t = useMessages()
  const locale = useLocale()
  const [draft, setDraft] = useState<FeedbackDraft | null>(null)
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')

  useEffect(() => {
    let isMounted = true

    readFeedbackDraft()
      .catch((e) => {
        console.log(e)
        return EMPTY_FEEDBACK_DRAFT
      })
      .then((stored) => {
        if (isMounted) {
          setDraft(stored)
        }
      })

    return () => {
      isMounted = false
    }
  }, [])

  const update = (next: FeedbackDraft) => {
    setDraft(next)
    setStatus('idle')
    writeFeedbackDraft(next).catch((e) => console.log(e))
  }

  const canSend = draft !== null && draft.message.trim() !== '' && status !== 'sending'

  // INFO: Handled through the submit of the `<form>`, so that the browser first checks the `type="email"` of the email
  // field (stricter than the shape in the rules).
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()

    if (!draft || !canSend) {
      return
    }

    setStatus('sending')
    requestSubmitFeedback({ ...draft, lang: locale })
      .then(() => {
        setDraft(EMPTY_FEEDBACK_DRAFT)
        setStatus('sent')
      })
      .catch((err) => {
        console.log(err)
        setStatus('failed')
      })
  }

  // The same link as the email row that used to be in the footer. `mailto:` does not open a new tab (in a browser
  // without a mail app nothing happens, so the address is visible as text).
  const email = <a href="mailto:jerry@firexport.dev">jerry@firexport.dev</a>

  return (
    <main className="view">
      <div className="view-header">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t.common.back}>
          <BackIcon />
        </button>
        <span className="title">{t.popup.feedback}</span>
      </div>

      {status === 'sent' ? (
        <div className="feedback-sent" role="status">
          <span className="saved-row">
            <span className="icon">
              <CheckIcon />
            </span>
            {t.popup.feedbackThanksTitle}
          </span>
          <p className="blurb">{t.popup.feedbackThanksBody}</p>
        </div>
      ) : (
        <form className="feedback" onSubmit={onSubmit}>
          <p className="blurb">{t.popup.feedbackLead}</p>

          {/* The fields are locked before the draft is read and while sending: so that the draft does not overwrite
              text typed before it was read, and so that text edited while sending is not written back into the draft
              the background deletes. */}
          <fieldset className="fields" disabled={draft === null || status === 'sending'}>
            <fieldset className="kinds">
              <legend className="sr-only">{t.popup.feedbackKindLegend}</legend>
              {FEEDBACK_KINDS.map((kind) => (
                <label key={kind} className="kind">
                  <input
                    type="radio"
                    name="kind"
                    value={kind}
                    checked={draft?.kind === kind}
                    onChange={() => draft && update({ ...draft, kind })}
                  />
                  <span>{t.popup.feedbackKinds[kind]}</span>
                </label>
              ))}
            </fieldset>

            <div className="field">
              <label htmlFor="feedbackMessage">{t.popup.feedbackMessage}</label>
              <textarea
                id="feedbackMessage"
                rows={4}
                placeholder={t.popup.feedbackMessagePlaceholder}
                maxLength={FEEDBACK_LIMITS.message}
                value={draft?.message ?? ''}
                onChange={(e) => draft && update({ ...draft, message: e.target.value })}
              />
            </div>

            <div className="field">
              <label htmlFor="feedbackEmail">{t.popup.feedbackEmailLabel}</label>
              <input
                type="email"
                id="feedbackEmail"
                autoComplete="email"
                placeholder={t.popup.feedbackEmailPlaceholder}
                maxLength={FEEDBACK_LIMITS.email}
                value={draft?.email ?? ''}
                onChange={(e) => draft && update({ ...draft, email: e.target.value })}
              />
            </div>
          </fieldset>

          <p className="note">{t.popup.feedbackAttached}</p>

          <div className="actions feedback-actions">
            <button type="submit" className="primary" disabled={!canSend}>
              {status === 'sending' ? t.popup.feedbackSending : t.popup.feedbackSend}
            </button>

            {status === 'failed' ? (
              <span className="error-row" role="alert">
                <span className="icon">
                  <ErrorIcon />
                </span>
                <span>{withEmail(t.popup.feedbackFailed, email)}</span>
              </span>
            ) : null}
          </div>
        </form>
      )}

      <p className="note">{withEmail(t.popup.feedbackOrEmail, email)}</p>
    </main>
  )
}

/** Puts the email link in the place of `{email}`. The place differs per language. */
function withEmail(template: string, email: ReactNode): ReactNode {
  const [before, after] = template.split('{email}')

  return (
    <>
      {before}
      {email}
      {after}
    </>
  )
}
