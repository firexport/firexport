import { isLocale } from '../../../utils/i18n/locale'
import { clearFeedbackDraft, FEEDBACK_EMAIL_PATTERN, FEEDBACK_LIMITS, isFeedbackKind } from '../../../utils/feedback'
import type { FeedbackDraft } from '../../../utils/feedback'
import { buildFeedbackFields, sendFeedback } from '../api/feedback.api'
import { isTechnicalDataAllowed } from '../dataCollection'
import { getInstallRecord } from '../identity'
import type { MessageHandler } from './type'

// `submitFeedback`, sent by the feedback view of the toolbar popup (2026-10-06, see the header comment of
// utils/feedback.ts). There are two reasons the background sends it and not the popup: calls to external APIs belong in
// the background, and the popup closes when it loses focus, which cuts off a fetch in progress. Here it runs to the end
// even if the popup closes, and the draft is deleted once it is saved.
//
// **What is attached**: the extension version, the browser, the popup's language, and the **install UUID, only when
// technical data is not denied in Firefox** (dataCollection.ts, the same rule as the uninstall page URL). The install
// UUID is Mixpanel's distinct_id, so it can be linked to what the install that sent the feedback went through in its
// exports. The account email, console URL and license are not included. No analytics event is sent either (the popup's
// contract: the only one the popup sends is `ui_view` (`popup`)).
//
// **It is filtered here before the rules.** The rules are the last door, but there is no reason to send something
// malformed over the network and learn it only from a 403.

export const feedbackHandler: MessageHandler = {
  async submitFeedback(data): Promise<{ sent: true }> {
    const draft = parseFeedback(data)
    const lang = isLocale(data?.lang) ? data.lang : 'en'
    const record = (await isTechnicalDataAllowed()) ? await getInstallRecord() : null

    await sendFeedback(
      buildFeedbackFields(draft, {
        installId: record?.id ?? null,
        version: browser.runtime.getManifest().version,
        browser: import.meta.env.BROWSER,
        lang,
      }),
    )

    // INFO: The save is already done. If a failure to delete the draft were answered as a failure, the popup would ask
    // to send again, and the same text would go twice.
    await clearFeedbackDraft().catch((e) => console.log(e))

    return { sent: true }
  },
}

/**
 * Turns the values sent by the popup into the shape the rules accept, or throws (the message is a fixed phrase; it does
 * not quote the user's text).
 */
export function parseFeedback(data: unknown): FeedbackDraft {
  const input = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  const message = typeof input.message === 'string' ? input.message.trim() : ''
  const email = typeof input.email === 'string' ? input.email.trim() : ''
  const kind = input.kind === null || input.kind === undefined ? null : input.kind

  if (!message || message.length > FEEDBACK_LIMITS.message) {
    throw new Error('invalid feedback message')
  }

  if (email && (email.length > FEEDBACK_LIMITS.email || !FEEDBACK_EMAIL_PATTERN.test(email))) {
    throw new Error('invalid feedback email')
  }

  if (kind !== null && !isFeedbackKind(kind)) {
    throw new Error('invalid feedback kind')
  }

  return { kind, message, email }
}
