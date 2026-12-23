// The feedback form (2026-10-06): feedback and questions are accepted in both the extension and the landing site, and
// stored in Firestore like the uninstall reasons.
// The feedback view of the toolbar popup (popup/FeedbackView.tsx) uses it and the background
// (message/feedback.message.ts) sends it. Submissions are stored in the Firestore `feedback` of the landing project
// `firexport---prod`, the same collection as the landing site's `/feedback/` page, told apart by `source`.
//
// **The codes and limits below are a contract with the landing site's `firestore.rules` (`isFeedback`) and
// `lib/feedback.ts`.** Change all three together and deploy the rules (`firebase deploy --only firestore:rules` over
// there). The limits are character counts, and `size()` in the rules counts in the same UTF-16 units as `length` in JS
// (measured with the emulator on 2026-10-06: it accepts 5,000 Korean characters and rejects 2,500 emoji + 1 character).
// So `maxLength` is the rule itself.

export const FEEDBACK_KINDS = ['bug', 'idea', 'question', 'other'] as const

export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]

export const FEEDBACK_LIMITS = { message: 5000, email: 254 } as const

/** Same as `email.matches('[^@ ]+@[^@ ]+')` in the rules (matches in the rules has to match the whole string). */
export const FEEDBACK_EMAIL_PATTERN = /^[^@ ]+@[^@ ]+$/

export type FeedbackDraft = {
  kind: FeedbackKind | null
  message: string
  email: string
}

export const EMPTY_FEEDBACK_DRAFT: FeedbackDraft = { kind: null, message: '', email: '' }

/**
 * Feedback that is not finished. The popup closes the moment it loses focus (even just clicking the page to copy down a
 * console error), so the typed text is kept in this device's `storage.local`. The background deletes it once sent, so
 * that the same text does not show up again even if the popup closes while sending.
 */
export const FEEDBACK_DRAFT_KEY = 'feedbackDraft'

export function isFeedbackKind(value: unknown): value is FeedbackKind {
  return typeof value === 'string' && (FEEDBACK_KINDS as readonly string[]).includes(value)
}

/**
 * Turns a value read from storage into a draft. Fields of a different shape become empty values. Text longer than the
 * limit is cut.
 */
export function toFeedbackDraft(value: unknown): FeedbackDraft {
  const stored = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

  return {
    kind: isFeedbackKind(stored.kind) ? stored.kind : null,
    message: typeof stored.message === 'string' ? stored.message.slice(0, FEEDBACK_LIMITS.message) : '',
    email: typeof stored.email === 'string' ? stored.email.slice(0, FEEDBACK_LIMITS.email) : '',
  }
}

export async function readFeedbackDraft(): Promise<FeedbackDraft> {
  const stored = await browser.storage.local.get(FEEDBACK_DRAFT_KEY)

  return toFeedbackDraft(stored[FEEDBACK_DRAFT_KEY])
}

export async function writeFeedbackDraft(draft: FeedbackDraft): Promise<void> {
  await browser.storage.local.set({ [FEEDBACK_DRAFT_KEY]: toFeedbackDraft(draft) })
}

export async function clearFeedbackDraft(): Promise<void> {
  await browser.storage.local.remove(FEEDBACK_DRAFT_KEY)
}
