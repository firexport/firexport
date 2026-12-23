import {
  browserLabel,
  buildConsoleMissBody,
  CONSOLE_MISS_ENDPOINT,
  isConsoleMissPoint,
  SELFTEST_POINT,
  utcDay,
} from '../../utils/consoleMiss'
import type { ConsoleMissBody } from '../../utils/consoleMiss'
import { IS_OFFICIAL_BUILD } from '../../utils/officialBuild'
import { track } from './analytics/track'
import { isTechnicalDataAllowed } from './dataCollection'

// Sends one detected console change to our server (see the header comment of utils/consoleMiss.ts). The content script
// calls it with the `reportConsoleMiss` message.
//
// **The gate is the same as for `track()`**: nothing is sent when technical data is denied in Firefox. Unofficial
// builds do not send either (utils/officialBuild.ts).
// **Once a day**: the same (point, version) is sent once per UTC day per install. The server's count is then an
// approximation of "how many installs ran into it". It is recorded **after** sending, so if sending failed, the next
// detection sends it again.
// **No host permission was added.** The server answers the extension origin with CORS (`cors: true`, preflight 204 on
// 2026-12-21).
// The body is sent as `text/plain`, so it goes without a preflight; the server reads the raw text as JSON.

/**
 * The `storage.local` key that holds the days of sending. The value is `{ '<point>@<version>': 'YYYY-MM-DD' }`, and
 * only today's entries are kept.
 */
export const CONSOLE_MISS_SENT_KEY = 'consoleMissSent'

export type ConsoleMissInput = {
  point: unknown
  shape?: unknown
  lang?: unknown
  edition?: unknown
}

export type ConsoleMissResult = 'sent' | 'already_sent' | 'not_allowed' | 'bad_point' | 'failed'

export async function reportConsoleMiss(input: ConsoleMissInput, now = Date.now()): Promise<ConsoleMissResult> {
  const { point } = input

  if (!isConsoleMissPoint(point) && point !== SELFTEST_POINT) {
    return 'bad_point'
  }

  if (!IS_OFFICIAL_BUILD || !(await isTechnicalDataAllowed())) {
    return 'not_allowed'
  }

  const version = browser.runtime.getManifest().version
  const key = `${point}@${version}`
  const today = utcDay(now)
  const { [CONSOLE_MISS_SENT_KEY]: stored } = await browser.storage.local.get(CONSOLE_MISS_SENT_KEY)
  const sent = sentToday(stored, today)

  if (sent[key] === today && point !== SELFTEST_POINT) {
    return 'already_sent'
  }

  const body = buildConsoleMissBody({
    point,
    version,
    browser: browserLabel(import.meta.env.BROWSER, navigator.userAgent),
    lang: input.lang,
    edition: input.edition,
    shape: input.shape,
    dev: import.meta.env.DEV,
  })

  try {
    await send(body)
  } catch (e) {
    console.log(e)
    return 'failed'
  }

  await browser.storage.local.set({ [CONSOLE_MISS_SENT_KEY]: { ...sent, [key]: today } })

  // INFO: Long-term totals are on the Mixpanel side (a destination that is already disclosed). A failure there does not
  // block the report.
  if (point !== SELFTEST_POINT) {
    await track('console_miss', {
      point,
      ...(body.shape !== undefined ? { shape: body.shape } : {}),
      ...(body.edition !== undefined ? { edition: body.edition } : {}),
    }).catch((e) => console.log(e))
  }

  return 'sent'
}

/**
 * Keeps only what was sent today and deletes older entries (so that the keys, which differ per version, do not pile
 * up).
 */
function sentToday(stored: unknown, today: string): { [key: string]: string } {
  const out: { [key: string]: string } = {}

  if (stored === null || typeof stored !== 'object') {
    return out
  }

  for (const [key, day] of Object.entries(stored as { [key: string]: unknown })) {
    if (day === today) {
      out[key] = today
    }
  }

  return out
}

async function send(body: ConsoleMissBody): Promise<void> {
  const response = await fetch(CONSOLE_MISS_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    throw new Error(`reportConsoleMiss ${response.status}`)
  }
}
