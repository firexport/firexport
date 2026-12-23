import type { FeedbackDraft } from '../../../utils/feedback'
import { IS_OFFICIAL_BUILD } from '../../../utils/officialBuild'

// Writes one piece of feedback to the Firestore of the landing project `firexport---prod` (2026-10-06, see the header
// comment of utils/feedback.ts). It is the same path as the landing site's uninstall survey and `/feedback/` page: a
// single REST `documents:commit`, without an SDK or a sign-in. What makes that safe is the landing site's
// `firestore.rules`: anyone can **only create** documents in that collection, not read them, and the rules check the
// shape of every field.
//
// **No host permission was added.** Putting `firestore.googleapis.com` in `host_permissions` adds an install warning,
// and on an update that adds a warning Chrome turns off existing installs until the user approves again (see the
// host_permissions comment in wxt.config.ts). Without the permission, an extension's fetch follows CORS like a web
// page, and Firestore echoes the extension origin back: the preflight was measured on 2026-10-06
// (`Origin: chrome-extension://jffbbophhgjoholadeeehbkecddgajhc` → 200, `access-control-allow-origin` is that origin,
// `access-control-allow-headers: content-type`).

const DATABASE = 'projects/firexport---prod/databases/(default)'

/**
 * Dev builds write separately, so that what is sent from a dev browser does not mix with real feedback (the same
 * collection as the landing site's `pnpm dev`).
 */
export const FEEDBACK_COLLECTION = import.meta.env.DEV ? 'feedback_dev' : 'feedback'

type FirestoreValue = { stringValue: string }

export type FeedbackContext = {
  /** The install UUID. null when technical data is denied in Firefox (feedback.message.ts). */
  installId: string | null
  version: string
  browser: string
  /** The language the popup was drawn in (`en`, `zh-TW` …): the language to reply in. */
  lang: string
}

/**
 * The fields of the document. A pure function. Exactly the shape the rules accept; empty values are left out instead of
 * being kept as empty strings (the same rule as the landing site's `buildFeedbackFields`). `source` is
 * `extension_popup`, which sets it apart from what comes from the landing site. `submitted_at` is the server time (the
 * commit below).
 */
export function buildFeedbackFields(draft: FeedbackDraft, context: FeedbackContext): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {}
  const put = (key: string, value: string | null) => {
    const trimmed = value?.trim()

    if (trimmed) {
      fields[key] = { stringValue: trimmed }
    }
  }

  put('message', draft.message)
  put('kind', draft.kind)
  put('email', draft.email)
  put('source', 'extension_popup')
  put('install_id', context.installId)
  put('version', context.version)
  put('browser', context.browser)
  put('lang', context.lang)

  return fields
}

/**
 * One `documents:commit` body. A pure function. It **creates** the document (with `exists: false` it fails instead of
 * overwriting) and sets `submitted_at` to the server time (the rules compare it with `request.time`).
 */
export function buildFeedbackCommit(collection: string, documentId: string, fields: Record<string, FirestoreValue>) {
  return {
    writes: [
      {
        update: { name: `${DATABASE}/documents/${collection}/${documentId}`, fields },
        currentDocument: { exists: false },
        updateTransforms: [{ fieldPath: 'submitted_at', setToServerValue: 'REQUEST_TIME' }],
      },
    ],
  }
}

/** Saves one piece of feedback. Throws if Firestore does not accept it (network, a rejection by the rules). */
export async function sendFeedback(fields: Record<string, FirestoreValue>): Promise<void> {
  // The popup of an unofficial build has no button that leads to this view (entrypoints/popup/App.tsx). It is blocked
  // here once more anyway.
  if (!IS_OFFICIAL_BUILD) {
    throw new Error('feedback not saved: unofficial build')
  }

  const body = buildFeedbackCommit(FEEDBACK_COLLECTION, newDocumentId(), fields)
  const response = await fetch(`https://firestore.googleapis.com/v1/${DATABASE}/documents:commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    throw new Error(`feedback not saved: ${response.status}`)
  }
}

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

/** 20 characters from the same alphabet as Firestore's automatic IDs. */
function newDocumentId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20))

  return Array.from(bytes, (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('')
}
