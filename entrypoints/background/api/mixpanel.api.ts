import type { QueuedEvent } from '../analytics/queue'
import type { InstallRecord } from '../identity'

// A thin layer over the Mixpanel HTTP API. **Building** an event (buildEvent) and **sending** it (sendBatch) are
// separate, because the queue (analytics/queue.ts) sits between them. All common properties are attached when the event
// is built; it goes into the queue in exactly that shape and then out to /import as an array.
//
// The distinct_id is always the id of the install record (identity.ts), neither an email nor a random number
// (docs/analytics.md). Merge events ($identify/$merge/$create_alias) and the $user_id/$device_id properties are not
// here and are never created: the new project is Simplified, so if those two were in one event together, a merge would
// happen.

export const MIXPANEL_API_URL = 'https://api.mixpanel.com'

/**
 * Environment values attached when an event is built. They are fixed at the time it is queued (see the header comment
 * of queue.ts).
 */
export type EventEnv = {
  os: string
  version: string
  browser: string
  ip: string
}

export async function readEnv(): Promise<EventEnv> {
  const [platform, manifest, ip] = await Promise.all([
    browser.runtime.getPlatformInfo(),
    browser.runtime.getManifest(),
    getIp(),
  ])

  return { os: platform.os, version: manifest.version, browser: import.meta.env.BROWSER, ip }
}

/**
 * One event in the shape sent to `/import`. All common properties are attached here.
 *
 * If the caller gave `time` and `$insert_id`, those are used: purchased passes the order time and
 * `purchased-<order_id>`. Otherwise they are the time of queueing and a UUID. The caller cannot override the other
 * common properties (distinct_id, install_*).
 */
export function buildEvent(
  event: string,
  props: Record<string, any>,
  record: InstallRecord,
  env: EventEnv,
  queuedAt: number = Date.now(),
): QueuedEvent {
  const { time = queuedAt, $insert_id = crypto.randomUUID(), ...rest } = props
  const projectId = readProjectId(rest.$current_url)

  return {
    event,
    properties: {
      ...rest,
      time,
      $insert_id,
      // Why distinct_id and install_id have the same value: Mixpanel can change distinct_id to a canonical value after
      // a merge. We do not merge, but it takes a property for a breakdown "by install ID" to be safe.
      distinct_id: record.id,
      install_id: record.id,
      install_origin: record.origin,
      install_cohort_week: record.cohortWeek,
      installed_at: record.installedAt,
      browser: env.browser,
      $os: env.os,
      $lib_version: env.version,
      ip: env.ip,
      ...(projectId ? { project_id: projectId } : {}),
    },
    queuedAt,
  }
}

// INFO: projectId is a property, not an identity. Used as the distinct_id, one person using 5 projects would be counted
// as 5 people, and a team of 5 using one project as 1.
function readProjectId(currentUrl: unknown): string | undefined {
  if (typeof currentUrl !== 'string' || !currentUrl) {
    return undefined
  }

  try {
    const paths = new URL(currentUrl).pathname.split('/')
    const projectIndex = paths.indexOf('project')

    if (projectIndex !== -1 && paths[projectIndex + 1]) {
      return paths[projectIndex + 1]
    }
  } catch {
    // If it is not a URL, it is the same as missing.
  }

  return undefined
}

/**
 * Sends a batch to `/import?strict=1`. Returns the response as is; the queue handles it by status. `queuedAt` is a
 * field only for the queue, so it is stripped.
 */
export async function sendBatch(events: QueuedEvent[]): Promise<Response> {
  const token = btoa(`${import.meta.env.WXT_MIXPANEL_PROJECT_TOKEN}:`)

  return fetch(`${MIXPANEL_API_URL}/import?strict=1`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      accept: 'application/json',
      authorization: `Basic ${token}`,
    },
    body: JSON.stringify(events.map(({ event, properties }) => ({ event, properties }))),
  })
}

/**
 * Updates one profile through `/engage`. There are three calls: `$set_once` on install, `$set` for the email
 * (identity.ts), and `$set` when the state a user has set up changes (analytics/profile.ts, 2026-09-28). Returns
 * whether the response was ok; a network failure is thrown as is.
 *
 * With `ignoreTime` it sends `$ignore_time: true`, so that Mixpanel does not move the profile's Last Seen because of
 * this update.
 */
export async function setProfile({
  distinctId,
  operator,
  profile,
  ignoreTime = false,
}: {
  distinctId: string
  operator: '$set' | '$set_once'
  profile: Record<string, string | number | boolean | null>
  ignoreTime?: boolean
}): Promise<boolean> {
  const response = await fetch(`${MIXPANEL_API_URL}/engage?strict=1`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      accept: 'text/plain',
    },
    body: JSON.stringify([
      {
        $token: import.meta.env.WXT_MIXPANEL_PROJECT_TOKEN,
        $distinct_id: distinctId,
        [operator]: profile,
        ...(ignoreTime ? { $ignore_time: true } : {}),
      },
    ]),
  })

  return response.ok
}

// INFO: The IP is an extra property, not a precondition. A rejection from ipify used to pass straight through
// Promise.race and swallow the whole track: when offline, with ipify blocked, or when it returned an error page that is
// not JSON, the entire event was lost. Now it falls back to an empty value (the same value as the fallback of the
// 1-second timeout).
//
// An IP that was obtained is not asked for again for `IP_CACHE_MS` (2026-09-17). ipify used to be called for every
// event, and once page_view existed, every page change in the console sent a third-party request and waited up to 1
// second. There is a time limit because the Firefox MV2 background page does not die: relying on the worker's lifetime,
// a laptop that moves to another network would send the old IP forever. An empty value is not cached (the next event
// asks again).
const IP_CACHE_MS = 10 * 60 * 1000

let cachedIp: { ip: string; at: number } | undefined
let pendingIp: Promise<string> | undefined

async function getIp(): Promise<string> {
  if (cachedIp && Date.now() - cachedIp.at < IP_CACHE_MS) {
    return cachedIp.ip
  }

  // Events that happen at the same time (several tabs, quick navigation) share a single lookup.
  if (!pendingIp) {
    pendingIp = lookupIp().finally(() => {
      pendingIp = undefined
    })
  }

  return pendingIp
}

function lookupIp(): Promise<string> {
  const ipPromise = fetch('https://api.ipify.org/?format=json')
    .then((response) => response.json())
    .then((json) => (typeof json?.ip === 'string' ? json.ip : ''))
    .catch(() => '')
    .then((ip) => {
      // A response that lost to the 1-second timeout is cached here too: this event goes with an empty IP, but the next
      // one has it.
      if (ip) {
        cachedIp = { ip, at: Date.now() }
      }

      return ip
    })

  const timeoutPromise = new Promise<string>((resolve) => setTimeout(() => resolve(''), 1000))

  return Promise.race([ipPromise, timeoutPromise])
}
