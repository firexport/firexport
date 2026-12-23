// The **stored shape** of the read meter (2026-09-26): the contract between the writing side and the reading side.
//
// A console tab (content script, `app.content/firestore/readMeter.ts`) counts the Firestore reads that the console
// received in that tab and writes them to this device's `storage.local`, **one key per session**. The extension page
// (`entrypoints/meter/`) reads those keys and draws them. Nothing is sent anywhere. That is why this file is in
// `utils/`: so that the extension page does not import a module of the content script (the same reason as
// exportOptions.ts).
//
// A **session** is the lifetime of one content script. Opening or refreshing a console tab starts a new session, and
// SPA navigation within it stays in the same session. The console also receives its real-time queries again from the
// start on a refresh (which means they are billed again), so the boundary is the same.
//
// **Why each session has its own key**: with several console tabs there are several writers. If they edited one shared
// key, they would overwrite each other's counts between read, modify and write (storage has no transactions). With one
// writer per key, that race cannot exist by construction. There is no list key (index) either, because that would again
// be a key edited by several writers. The reading side picks the keys by prefix from `get(null)`.
//
// **There are two units.** The Standard edition bills by document reads, and the Enterprise edition bills by read units
// (counted by data size). For a run of the Enterprise query editor, `explainStats` in the response states the **exact**
// `read units` of that run (measured fixture of 2026-09-24; the console always sends `explain_options.mode: analyze`).
// `:runQuery` of the query builder is similar: `explainMetrics` in the response states the billed read count of that
// run (in document reads; measured 2026-10-20). Everything else is an **approximation counted** by the billing rules
// from what the console received. The two units are never added into one number.
//
// **The key prefix and the field names are a contract from the moment they ship**: if they change, the reading side
// silently drops the records already collected.
//
// ## Console usage (since 2026-12-11)
//
// The name on screen changed from 'read meter' to **'Console usage'**, the same word as the 'Usage' tab of the
// console's Firestore. What is counted grew too: not only reads but also the console's **writes and deletes**, and the
// Firestore calls that Firexport makes with the user's Google account (OAuth) (`firexport_*`). Despite the new name,
// the keys (the `readMeter:` prefix, `readMeterTrimmedBefore`, `readMeterTabHidden`) and the analytics event
// (`read_meter`) are unchanged, because they are a contract. The names in the code (`ReadSource` …) were left alone
// too. **The version (`v`) is still 1**: things were only added (new source keys, the fourth and fifth slots of a
// minute entry), so the reading side of an old version drops the sources it does not know and reads only the first
// three slots. The new version reads the missing slots of old records as 0.
//
// ## Free: the active project only (2026-12-13)
//
// Since the day the limit of the Free plan became 1 active project (header comment of utils/googleProject.ts).
// - **Not counted**: a console tab does not count the databases of a Free user's other projects (of any project while
//   there is no active project yet), and when the decision changes to that (changed in the popup, or a pass ended), it
//   also removes those counts from memory (app.content/firestore/readMeter.ts). While the decision is not known yet, it
//   counts but does not write.
// - **Hidden**: for a Free user the extension page draws only the databases of the active project (`keepDatabases`,
//   entrypoints/meter/). This hides the records collected before the block and those from a time on Pro.
// - **Deleted**: when a Free user changes the active project to another project in the popup, all sessions on this
//   device are deleted (`clearReadMeterSessions`; google/projectSwitch.ts of the background, where settings and quick
//   queries are deleted). The first choice of a project, and Pro, delete nothing, as the rules there say.
// If the decision cannot be read (`unknown`), nothing is blocked or hidden, the same as the rule of the active project
// decision (header comment of app.content/plan/projectPlan.ts).

/**
 * Session key = prefix + session ID. The prefix keeps it apart from other `storage.local` keys (`analyticsQueue`,
 * `exportOptions` …).
 */
export const READ_METER_KEY_PREFIX = 'readMeter:'

/**
 * A session not updated for longer than this is deleted (by the writing side, when a tab opens). 30 days is long enough
 * to compare with a monthly bill.
 */
export const READ_METER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/**
 * The size budget for the other sessions: the sum of their `JSON.stringify` lengths (the writing side measures it when
 * a tab opens). Over it, sessions are deleted starting with the one that has gone longest without an update.
 *
 * **The limit is the size, not the count.** `storage.local` is limited to 10MB (there is no `unlimitedStorage`
 * permission), and `analyticsQueue`, `install` and `exportOptions` share those 10MB; when it is full, their writes fail
 * silently. 3MB leaves them plenty and holds a thousand ordinary sessions (one database, one hour, twenty collections:
 * about 3KB). The earlier count limit (200) hardly bounded the size (about 0.6MB) but silently cut off the 30 days of
 * people who often reopen the console (2026-09-26 review).
 */
export const READ_METER_BYTE_BUDGET = 3 * 1024 * 1024

/**
 * The size limit of one session (`JSON.stringify` length). Over it, that tab stops writing; what was already written
 * stays. The limits below (number of databases and collections, path length, minute records) keep an ordinary session
 * far smaller than this. This is a backstop so that whatever slips past them (long names in forged messages) cannot eat
 * the quota from one tab. The budget plus one of these is all that the meter can use.
 */
export const READ_METER_SESSION_BYTE_LIMIT = 1024 * 1024

/**
 * The limit on the number of sessions: a safety net in front of the size budget (READ_METER_BYTE_BUDGET). It keeps the
 * per-session work of the reading side from growing without end. Over 30 days it is about 66 a day, so normally the
 * size budget is reached first.
 */
export const READ_METER_SESSION_LIMIT = 2000

/**
 * The limit on the number of databases one session records. Reads of a new database over the limit are dropped (one tab
 * moving between twenty databases has never been seen). A database name longer than `READ_METER_DATABASE_NAME_LIMIT` is
 * dropped too: Firestore allows 30 characters for a project ID and 63 for a database ID, so a longer name can only be
 * forged.
 */
export const READ_METER_DATABASE_LIMIT = 20
export const READ_METER_DATABASE_NAME_LIMIT = 256

/**
 * The limit on the number of collection paths recorded per session and database. In a collection group query every
 * result row can have a different parent path (`users/u1/orders`, `users/u2/orders` …), so the paths grow with every
 * page. At the limit, a new path is folded into its shape with the document ID segments replaced by
 * READ_METER_WILDCARD, and if that needs a new slot too, it goes to the database level (`DATABASE_LEVEL`). A path
 * longer than `READ_METER_COLLECTION_PATH_LIMIT` also goes to the database level. No counts are lost; only the
 * breakdown gets coarser.
 */
export const READ_METER_COLLECTION_LIMIT = 500
export const READ_METER_COLLECTION_PATH_LIMIT = 1024

// The mark of a path whose document ID segments are folded: `users/u1/orders` and `users/u2/orders` become
// `users/*/orders`. The limit of the writing side (READ_METER_COLLECTION_LIMIT) and the grouping of the reading side
// (topCollections in meter/aggregate.ts) make the same shape.
export const READ_METER_WILDCARD = '*'

/**
 * A collection path with its document ID segments (the odd ones, counting from 0: 1, 3, …) replaced by
 * READ_METER_WILDCARD. A top-level collection stays as is.
 */
export function wildcardCollectionPath(collection: string): string {
  const segments = collection.split('/')

  for (let index = 1; index < segments.length; index += 2) {
    segments[index] = READ_METER_WILDCARD
  }

  return segments.join('/')
}

/**
 * The limit on the minute records of one session (per database). Over it, records are **not dropped but merged more
 * coarsely**: the newer half stays as minute entries, and the older part is merged into 15-minute entries
 * (`READ_METER_COARSE_MS`). If merging is not enough, entries are dropped from the oldest. For a tab that reads every
 * minute, that is 12 hours by the minute and the 7.5 days before them by 15 minutes, so the daily counts of a tab left
 * open all weekend (“Open tabs keep reading”) survive.
 */
export const READ_METER_TIMELINE_LIMIT = 1440

/**
 * The width of a coarse entry. **Why 15 minutes**: every time zone offset is a multiple of 15 minutes (+5:30, +5:45 …),
 * so a 15-minute entry cut in UTC never straddles local midnight. The rule by which the reading side splits by local
 * date (header comment of meter/aggregate.ts) stays right as it is. Cutting by the hour or by the day would break it.
 */
export const READ_METER_COARSE_MS = 15 * 60_000

/**
 * The latest update time among the sessions deleted because of size (not the retention period). The key is **outside**
 * the prefix (it is not a session). Records up to this time may have sessions missing; after it they are complete. The
 * extension page says so next to the "30 days" count. Several tabs edit it, but they only ever keep the larger value,
 * so a race cannot make it wrong.
 */
export const READ_METER_TRIMMED_KEY = 'readMeterTrimmedBefore'

/**
 * Where a read came from. **One value is one billing rule.** The rules for counting are on the writing side
 * (`app.content/firestore/readMeter.ts`), and what the user is told is on the extension page.
 *
 * - `listen`: the real-time queries of `Listen/channel` (panels and documents in the data view, the first 50 rows of a
 *   query builder result). 1 every time a document **enters the result or changes** (per target), and also 1 when it
 *   **leaves** the result because it changed (2026-12-11, billing documentation). A query that ended without documents
 *   is at least 1. A deleted document is 0, and so is a document that left without the response saying whether it
 *   changed or was deleted (`documentRemove`). Documents that the server **sends again** after a RESET are 0 too
 *   (measured 2026-09-26: the usage metric did not charge them).
 * - `run_query`: `POST …/documents:runQuery` (2026-10-20; the query builder fetches the whole result once with this.
 *   The first 50 rows also come through `listen`; on the server these are two queries, so **both** are billed). Exactly
 *   `explainMetrics.executionStats.readOperations` of the response (the console always calls with
 *   `explainOptions.analyze`), which is the **billed read count** of that run as stated by the server. Without it, 1
 *   per returned document, at least 1.
 * - `document_list`: the document ID list that the Panel view fetches when it opens a collection
 *   (`mask.fieldPaths=_none_`, at most 300 at a time). 1 **per returned document** even when only IDs come without
 *   values, and at least 1 for an empty list.
 * - `collection_list`: `:listCollectionIds`. 1 per request (billing rule). The console's usage dashboard counts 1 per
 *   returned ID, so it differs **in both directions**: the check of a document without subcollections is 0 there
 *   (measured 2026-09-26), and a top-level list that returns several is larger there. The query builder calls this once
 *   **per row** of the result (measured 2026-09-26: 60 rows → 60 calls), and the Panel view calls it for every document
 *   it opens. It was never compared with a bill.
 * - `kind_query`: the `__kind__` metadata query of the Datastore API (when the query builder fills its collection
 *   list). It is a keys-only query, so 1 per query.
 * - `pipeline`: a run of the Enterprise query editor. **The unit is read units and the value is exact** (see the header
 *   comment).
 *
 * Added 2026-12-11 (header comment, "Console usage"). The console's sources were measured on 2026-12-11
 * (`firexport-test`, Chrome 159, Korean console; compared with the audit log and with `write_ops_count` and
 * `delete_ops_count` of Cloud Monitoring), and the rules for counting them are in the interceptor
 * (firestore.interceptor.ts):
 * - `run_query` now includes COUNT of the query builder (`:runAggregationQuery`): exactly `readOperations` of the
 *   response, 1 without it.
 * - `write_check`: what the console reads **before** it writes or deletes. The `:batchGet` when a document or field is
 *   added (1 per requested document, 1 for a missing one too), `verify` in a `:commit` (a write that only checks a
 *   precondition; the billing documentation counts it as a **read**), and the `?recursive=true` list that walks the
 *   subdocuments before a document is deleted (1 per returned document, at least 1).
 * - `write`: writes of the console. 1 for each created document or edited field (`PATCH …/documents/{document}`), and 1
 *   for each `update` and `transform` in a `:commit` or the Write stream. Deleting a field is also an `update` (with a
 *   field mask), so it is a write.
 * - `delete`: deletes of the console. 1 for each `delete` in a `:commit` or the Write stream (when subdocuments are
 *   deleted too, 1 per document).
 * - `firexport_read`, `firexport_write`, `firexport_delete`: Firestore REST calls that Firexport made with the user's
 *   Google account (document history, renaming, editing, import …). It is the background that calls, not the console,
 *   but this tab asked for it, so it is recorded in this tab's session. The rules for counting are the same
 *   (`noteGoogleApiCall` of the writing side). Authentication (Identity Toolkit) calls are not Firestore usage and are
 *   not counted.
 *
 * Added 2026-12-12:
 * - `panel_filter`: the field mask query that the console sends when a filter card of the Panel view is applied
 *   (`:runQuery` with `select`, `offset 300` and `limit 1`). 1 per document skipped by the offset and per returned
 *   document, at least 1; that is 1 per matching document, at most 301 per apply (measured 2026-12-11: 68 skipped,
 *   `read_ops_count` 68). The rule for counting is in the interceptor (postMaskedRunQueryRead). Before that it was 0.
 *
 * Added 2026-12-16 (stage 3 of the script runner):
 * - `script`, `script_write`, `script_delete`: Firestore REST calls made by the user's code on the Script screen
 *   (`firestoreFetch` of the background). The rules for counting are the same as for the run's `reads · writes` counts
 *   (app.content/firestore/jsQuery/counts.ts). A run is not tied to one collection, so it is recorded at the database
 *   level (`DATABASE_LEVEL`).
 *
 * Added 2026-12-19 (query explain for scripts: the run sends pipelines with the explain option,
 * jsQuery/explainWire.ts):
 * - `script_units`: the **read units** read by a script's pipelines. Exactly the value stated by `explainStats` in the
 *   response (the same slot as `pipeline`). A pipeline without explain (a pipeline that writes, a run that stopped
 *   attaching it) and a classic query on Enterprise still go to `script` as a document count.
 */
export type ReadSource =
  | 'listen'
  | 'run_query'
  | 'document_list'
  | 'panel_filter'
  | 'collection_list'
  | 'kind_query'
  | 'write_check'
  | 'firexport_read'
  | 'script'
  | 'pipeline'
  | 'script_units'
  | 'write'
  | 'firexport_write'
  | 'script_write'
  | 'delete'
  | 'firexport_delete'
  | 'script_delete'

/**
 * The drawing order. The extension page lists its rows in this order; it goes by kind, so that each kind (USAGE_KINDS)
 * stays together.
 */
export const READ_SOURCES: readonly ReadSource[] = [
  'listen',
  'run_query',
  'document_list',
  'panel_filter',
  'collection_list',
  'kind_query',
  'write_check',
  'firexport_read',
  'script',
  'pipeline',
  'script_units',
  'write',
  'firexport_write',
  'script_write',
  'delete',
  'firexport_delete',
  'script_delete',
]

/**
 * The kind of a count: the three that the console's 'Usage' tab tells apart (reads, writes, deletes), and the read
 * units of Enterprise. **Counts of different kinds are never added into one number.** Each kind also has its own slot
 * in a minute entry (ReadMinute).
 */
export type UsageKind = 'reads' | 'readUnits' | 'writes' | 'deletes'

/** The drawing order. */
export const USAGE_KINDS: readonly UsageKind[] = ['reads', 'writes', 'deletes', 'readUnits']

/** Source → kind. */
export const SOURCE_KIND: { readonly [source in ReadSource]: UsageKind } = {
  listen: 'reads',
  run_query: 'reads',
  document_list: 'reads',
  panel_filter: 'reads',
  collection_list: 'reads',
  kind_query: 'reads',
  write_check: 'reads',
  firexport_read: 'reads',
  script: 'reads',
  pipeline: 'readUnits',
  script_units: 'readUnits',
  write: 'writes',
  firexport_write: 'writes',
  script_write: 'writes',
  delete: 'deletes',
  firexport_delete: 'deletes',
  script_delete: 'deletes',
}

/**
 * The place for reads whose collection is unknown. Requests about the whole database (the list of top-level
 * collections, the `__kind__` query, runs of the query editor) go here, and so do queries that ended without documents,
 * where the response does not say which collection it was.
 */
export const DATABASE_LEVEL = ''

/** One set of collected counts, by source. A source without counts has no key. */
export type ReadCounts = { [source in ReadSource]?: number }

/**
 * The record of one entry: `[start of the entry in epoch ms, document reads, read units, writes, deletes]`. Normally it
 * is a minute entry, cut in UTC (`Math.floor(t / 60000) * 60000`). The older part of a session over the limit
 * (READ_METER_TIMELINE_LIMIT) has 15-minute entries (READ_METER_COARSE_MS): the shape is the same and only the start is
 * aligned to 15 minutes. The reading side looks only at the start and adds up, so it does not tell the two apart. The
 * reading side decides the day boundary by the user's time zone.
 *
 * The slots for writes and deletes were appended on 2026-12-11 (header comment, "Console usage"). Records from before
 * that have three slots, and the reading side (toReadMeterSession) fills in 0.
 */
export type ReadMinute = [minute: number, documentReads: number, readUnits: number, writes: number, deletes: number]

/** Kind → its slot in a minute entry (ReadMinute). */
export const MINUTE_SLOT: { readonly [kind in UsageKind]: 1 | 2 | 3 | 4 } = {
  reads: 1,
  readUnits: 2,
  writes: 3,
  deletes: 4,
}

export type ReadMeterSession = {
  /** The version of the shape. Raise it when the shape changes; the reading side drops versions it does not know. */
  v: 1
  id: string
  startedAt: number
  updatedAt: number
  /**
   * Recorded when the tab is closed or left (`pagehide`). It may be missing, because the browser does not wait for that
   * write.
   */
  closedAt: number | null
  /** The database of the last read (`projects/{p}/databases/{db}`). The extension page shows this database first. */
  lastDatabase: string | null
  /**
   * Database (`projects/{p}/databases/{db}`, with the wire's `(default)`, not the `-default-` of the console URL) →
   * collection path (`fx_types`, `users/u1/orders`; `DATABASE_LEVEL` if unknown) → counts by source.
   */
  counts: { [database: string]: { [collection: string]: ReadCounts } }
  /**
   * The part of the `listen` reads that came **after** the query had received its first result in full (CURRENT): reads
   * caused by documents that changed while being watched.
   */
  liveUpdates: { [database: string]: number }
  /**
   * The number of real-time queries (Listen targets) that were open at the last write. As long as the tab is open,
   * every change to them causes a read.
   */
  watching: { [database: string]: number }
  /** Minute records per database, in time order. */
  timeline: { [database: string]: ReadMinute[] }
}

export function readMeterKey(id: string): string {
  return `${READ_METER_KEY_PREFIX}${id}`
}

export function isReadMeterKey(key: string): boolean {
  return key.startsWith(READ_METER_KEY_PREFIX) && key.length > READ_METER_KEY_PREFIX.length
}

/** The project of `projects/{p}/databases/{db}`. null if malformed. */
export function projectOfDatabase(database: string): string | null {
  return /^projects\/([^/]+)\/databases\/[^/]+$/.exec(database)?.[1] ?? null
}

/**
 * The session with only the databases for which `keep` is true (2026-12-13, header comment, "Free: the active project
 * only"; the extension page uses it to hide). Counts, live updates, the watching count and the minute records are all
 * per database, so they are removed together. If `lastDatabase` was removed, it becomes null. If there is nothing to
 * remove, the result is **the same object**. A pure function.
 */
export function keepDatabases(session: ReadMeterSession, keep: (database: string) => boolean): ReadMeterSession {
  const pick = <T>(byDatabase: { [database: string]: T }): { [database: string]: T } =>
    Object.fromEntries(Object.entries(byDatabase).filter(([database]) => keep(database)))
  const databases = new Set([
    ...Object.keys(session.counts),
    ...Object.keys(session.liveUpdates),
    ...Object.keys(session.watching),
    ...Object.keys(session.timeline),
  ])

  if ([...databases].every(keep)) {
    return session
  }

  return {
    ...session,
    lastDatabase: session.lastDatabase !== null && keep(session.lastDatabase) ? session.lastDatabase : null,
    counts: pick(session.counts),
    liveUpdates: pick(session.liveUpdates),
    watching: pick(session.watching),
    timeline: pick(session.timeline),
  }
}

/**
 * Deletes the console usage on this device: every session, and the marker for sessions deleted because of size
 * (READ_METER_TRIMMED_KEY; with everything gone, saying that the time before it is incomplete would be wrong). Used
 * when a Free user changes the active project (2026-12-13, see the header comment). Tab hiding
 * (READ_METER_TAB_HIDDEN_KEY) is a setting, so it is not touched here. **Throws on failure**, and then the side that
 * switches does not switch. Open console tabs hear that the decision changed and remove the counts from their own
 * memory (app.content/firestore/readMeter.ts); otherwise their next write would bring the data back.
 */
export async function clearReadMeterSessions(): Promise<void> {
  const stored = await browser.storage.local.get(null)
  const keys = Object.keys(stored ?? {}).filter((key) => isReadMeterKey(key) || key === READ_METER_TRIMMED_KEY)

  if (keys.length > 0) {
    await browser.storage.local.remove(keys)
  }
}

/** The start of the minute. */
export function minuteOf(at: number): number {
  return Math.floor(at / 60_000) * 60_000
}

/**
 * Turns a stored value into a session. **null for an unknown shape**, and the reading side skips that key. A number is
 * accepted only if it is a finite integer of 0 or more, and any other entry is dropped (a value written by another
 * version of the extension, or edited by hand). Does not throw.
 */
export function toReadMeterSession(stored: unknown): ReadMeterSession | null {
  const record = asRecord(stored)

  if (record?.v !== 1 || typeof record.id !== 'string' || !record.id) {
    return null
  }

  if (!isTime(record.startedAt) || !isTime(record.updatedAt)) {
    return null
  }

  const counts: ReadMeterSession['counts'] = {}

  for (const [database, byCollection] of Object.entries(asRecord(record.counts) ?? {})) {
    // INFO: This is an object without a prototype. A collection path is user data, so names like `constructor` and
    // `__proto__` come as keys too, and `collections['__proto__'] = …` on a `{}` changes the prototype instead of
    // adding a property (the same reason as record() on the writing side).
    const collections: { [collection: string]: ReadCounts } = Object.create(null)

    for (const [collection, bySource] of Object.entries(asRecord(byCollection) ?? {})) {
      const sourceCounts: ReadCounts = {}

      for (const source of READ_SOURCES) {
        const value = asRecord(bySource)?.[source]

        if (isCount(value) && value > 0) {
          sourceCounts[source] = value
        }
      }

      if (Object.keys(sourceCounts).length > 0) {
        collections[collection] = sourceCounts
      }
    }

    if (Object.keys(collections).length > 0) {
      counts[database] = collections
    }
  }

  const timeline: ReadMeterSession['timeline'] = {}

  for (const [database, minutes] of Object.entries(asRecord(record.timeline) ?? {})) {
    if (!Array.isArray(minutes)) {
      continue
    }

    const kept: ReadMinute[] = []

    for (const entry of minutes) {
      if (Array.isArray(entry) && isTime(entry[0]) && isCount(entry[1]) && isCount(entry[2])) {
        // The slots for writes and deletes are 0 when they are missing (records from before 2026-12-11) or malformed;
        // that does not drop the first three slots.
        kept.push([entry[0], entry[1], entry[2], isCount(entry[3]) ? entry[3] : 0, isCount(entry[4]) ? entry[4] : 0])
      }
    }

    if (kept.length > 0) {
      timeline[database] = kept
    }
  }

  return {
    v: 1,
    id: record.id,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    closedAt: isTime(record.closedAt) ? record.closedAt : null,
    lastDatabase: typeof record.lastDatabase === 'string' && record.lastDatabase ? record.lastDatabase : null,
    counts,
    liveUpdates: toCountMap(record.liveUpdates),
    watching: toCountMap(record.watching),
    timeline,
  }
}

/**
 * Every session collected on this device. A failed read gives an empty list, which the extension page shows as "nothing
 * yet".
 */
export async function readReadMeterSessions(): Promise<ReadMeterSession[]> {
  try {
    const stored = await browser.storage.local.get(null)
    const sessions: ReadMeterSession[] = []

    for (const [key, value] of Object.entries(stored ?? {})) {
      if (!isReadMeterKey(key)) {
        continue
      }

      const session = toReadMeterSession(value)

      if (session) {
        sessions.push(session)
      }
    }

    return sessions
  } catch (e) {
    console.log(e)
    return []
  }
}

/**
 * Reports when session keys change: the changed sessions and the IDs of the deleted sessions. Calling the returned
 * function stops listening. Does nothing where `storage.onChanged` does not exist (the same as exportOptions.ts).
 */
export function watchReadMeterSessions(
  listener: (change: { updated: ReadMeterSession[]; removed: string[] }) => void,
): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handler = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    if (areaName !== 'local') {
      return
    }

    const updated: ReadMeterSession[] = []
    const removed: string[] = []

    for (const [key, change] of Object.entries(changes)) {
      if (!isReadMeterKey(key)) {
        continue
      }

      const session = change.newValue === undefined ? null : toReadMeterSession(change.newValue)

      if (session) {
        updated.push(session)
      } else {
        removed.push(key.slice(READ_METER_KEY_PREFIX.length))
      }
    }

    if (updated.length > 0 || removed.length > 0) {
      listener({ updated, removed })
    }
  }

  onChanged.addListener(handler)

  return () => {
    onChanged.removeListener(handler)
  }
}

/**
 * The latest update time of the sessions deleted because of size (READ_METER_TRIMMED_KEY). null when it is missing,
 * malformed or the read fails.
 */
export async function readReadMeterTrimmedBefore(): Promise<number | null> {
  try {
    const stored = await browser.storage.local.get(READ_METER_TRIMMED_KEY)
    const value = stored?.[READ_METER_TRIMMED_KEY]

    return isTime(value) ? value : null
  } catch (e) {
    console.log(e)
    return null
  }
}

/**
 * Reports when READ_METER_TRIMMED_KEY changes (null when it is deleted). Calling the returned function stops listening.
 */
export function watchReadMeterTrimmedBefore(listener: (trimmedBefore: number | null) => void): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handler = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = areaName === 'local' ? changes[READ_METER_TRIMMED_KEY] : undefined

    if (change) {
      listener(isTime(change.newValue) ? change.newValue : null)
    }
  }

  onChanged.addListener(handler)

  return () => {
    onChanged.removeListener(handler)
  }
}

/**
 * Whether the `Read meter` tab ('Console usage' since 2026-12-11) at the end of the console's Firestore tab bar is
 * **hidden** (decided 2026-09-27). The user chooses with the button in the header of the meter page. The point is to
 * clutter the console less, not to block the way to the meter: the meter button in the toolbar popup is always there,
 * whatever this value is.
 *
 * It is in `storage.local`: `sync` is the place of the license, and this is a choice for this device (the same as
 * exportOptions.ts). Hiding writes `true`, and showing it again **deletes the key**, so a missing key is the default
 * (shown). The key name is a contract from the moment it ships (if it changes, the tab comes back for everyone who hid
 * it). It is outside the `readMeter:` prefix, so it is not read as a session.
 */
export const READ_METER_TAB_HIDDEN_KEY = 'readMeterTabHidden'

/**
 * Whether the tab is hidden. false (shown) when the key is missing, is not `true`, or the read fails: a failed read
 * does not remove the tab from the user's console.
 */
export async function readReadMeterTabHidden(): Promise<boolean> {
  try {
    const stored = await browser.storage.local.get(READ_METER_TAB_HIDDEN_KEY)

    return stored?.[READ_METER_TAB_HIDDEN_KEY] === true
  } catch (e) {
    console.log(e)
    return false
  }
}

/**
 * Hides the tab (`true`) or shows it again (deletes the key). **Throws when the write fails**: it must not tell the
 * person who clicked that it worked while the tab stays as it was.
 */
export async function setReadMeterTabHidden(hidden: boolean): Promise<void> {
  if (hidden) {
    await browser.storage.local.set({ [READ_METER_TAB_HIDDEN_KEY]: true })
  } else {
    await browser.storage.local.remove(READ_METER_TAB_HIDDEN_KEY)
  }
}

/**
 * Reports when READ_METER_TAB_HIDDEN_KEY changes. The console tab listens to this to remove or put back the tab without
 * a refresh, and the meter page follows a value changed in another window. Calling the returned function stops
 * listening.
 */
export function watchReadMeterTabHidden(listener: (hidden: boolean) => void): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handler = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = areaName === 'local' ? changes[READ_METER_TAB_HIDDEN_KEY] : undefined

    if (change) {
      listener(change.newValue === true)
    }
  }

  onChanged.addListener(handler)

  return () => {
    onChanged.removeListener(handler)
  }
}

function asRecord(value: unknown): { [key: string]: unknown } | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as { [key: string]: unknown })
    : null
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function toCountMap(value: unknown): { [database: string]: number } {
  const map: { [database: string]: number } = {}

  for (const [database, count] of Object.entries(asRecord(value) ?? {})) {
    if (isCount(count)) {
      map[database] = count
    }
  }

  return map
}
