// Seed: four large collections. **Not part of the default seed** (`optIn`).
//
// The other seeds plant "shapes" (23 types, 23 for quoting, 3 empty documents …). This one plants **size**: it exists
// so that a person can see how the behavior that depends on the number of rows looks in the real console. That is the
// denominator on the progress card, how many seconds a page change really takes, both sides of the streaming-write
// threshold (10,000 rows), and what text the paginator label becomes with large numbers (thousands separators, the
// premise of `readQueryResultCount`).
//
// **It makes 66,000 writes.** That is a different matter from all the other seeds, which make 321 together: it exceeds
// Firestore's free quota (20,000 writes a day) and costs (a little) money. So `pnpm seed` does not plant it
// automatically. Both to seed and to delete, **you have to name it yourself**:
//
//   … pnpm seed --service firestore-bulk
//   … pnpm seed:drop --service firestore-bulk
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { api, chunk } from './seed-http.mjs'
import { DEFAULT_DATABASE, base, consoleDatabaseSegment, docName, v } from './seed-firestore.mjs'

/** Uses the same mark as the other Firestore seeds: `--drop` has one boundary. */
export const PREFIX = 'fx_'

/**
 * The number of writes in one commit. Firestore's commit limit is 500, so this is the largest round number below it.
 * The other Firestore seeds use 200 because they have only 300-odd items and no reason to split them.
 */
const BATCH = 400

const SIZES = [
  {
    count: 1_000,
    why:
      '**The smallest size that gives the paginator 10 pages.** The first place where a person sees ' +
      'whether the progress card really draws the denominator and the page count, and how many seconds one page change takes. ' +
      'Exports of more than 1,000 rows are not rare either.',
  },
  {
    count: 5_000,
    why:
      '**The largest round size below the streaming-write threshold (10,000).** Up to here everything must be exactly as before: ' +
      'no save dialog appears, and one Blob is built and downloaded at once. This is also about where ' +
      'there starts to be time to press Cancel.',
  },
  {
    count: 10_000,
    why:
      '**Exactly at the threshold.** The check is `> 10_000`, so exactly 10,000 **does not exceed** it. Getting the boundary wrong ' +
      'by one (>=) shows up here at once. This is also where to see whether the thousands separator in the paginator label (`1~100/10,000`) ' +
      'passes the digit-group rule of `readQueryResultCount`.',
  },
  {
    count: 50_000,
    why:
      '**A size beyond the threshold.** Whether the save dialog really appears, whether transient user activation survives ' +
      'until the first await of the click handler, and what happens to memory while going through 500 pages: ' +
      'the only things about streaming writes that we **could not measure** all show up only at this size.',
  },
]

/** A name from which a person can read the size at once, such as `fx_bulk_1k`. */
function collectionOf(count) {
  return `fx_bulk_${count / 1_000}k`
}

export const firestoreBulk = {
  name: 'firestore-bulk',
  /** Runs only when named explicitly. Left out of the runner's default list. */
  optIn: true,
  why: 'Data for seeing the behavior that depends on the number of rows (progress, cancel, streaming-write threshold) at real size. It makes 66,000 writes, so it is left out of the default seed.',
  requires: ['firestore.googleapis.com'],
  supportsDatabase: true,
  consoleUrl: (p, database = DEFAULT_DATABASE) =>
    database === DEFAULT_DATABASE
      ? `https://console.firebase.google.com/project/${p}/firestore/databases/-default-/data/~2Ffx_bulk_50k?view=query-view`
      : `https://console.firebase.google.com/project/${p}/firestore/databases/${consoleDatabaseSegment(database)}/data/~2Ffx_bulk_50k`,

  plan({ projectId: _projectId }) {
    const groups = SIZES.map(({ count, why }) => ({ name: collectionOf(count), why, count }))

    const items = SIZES.flatMap(({ count }) => {
      const collection = collectionOf(count)
      const width = String(count).length

      return Array.from({ length: count }, (_, i) => {
        const n = i + 1

        return {
          // INFO: Pads with zeros. Firestore sorts document names lexicographically, so without padding the console's
          // first page would be d1, d10, d100 …, which confuses the eye counting rows.
          id: `${collection}/d${String(n).padStart(width, '0')}`,
          fields: {
            n: v.int(n),
            label: v.str(`row ${n}`),
            // One column needs repeating values so that conditions can be tried on it in the query builder.
            bucket: v.str(`b${n % 10}`),
          },
        }
      })
    })

    return { groups, items }
  },

  async apply(ctx, items) {
    let created = 0

    for (const batch of chunk(items, BATCH)) {
      const writes = batch.map((d) => ({ update: { name: docName(ctx.projectId, d.id, ctx.database), fields: d.fields } }))
      const res = await api(ctx, `${base(ctx.projectId, ctx.database)}:commit`, { method: 'POST', body: { writes } })
      created += (res.writeResults ?? []).length

      // INFO: This run takes several minutes. Without printing progress it cannot be told apart from a hang.
      if (created % (BATCH * 20) === 0) {
        ctx.log(`   … ${created.toLocaleString('en-US')} / ${items.length.toLocaleString('en-US')}`)
      }
    }

    return { created }
  },

  async drop(ctx, items) {
    let deleted = 0

    for (const batch of chunk(items, BATCH)) {
      const writes = batch.map((d) => ({ delete: docName(ctx.projectId, d.id, ctx.database) }))
      const res = await api(ctx, `${base(ctx.projectId, ctx.database)}:commit`, { method: 'POST', body: { writes } })
      deleted += (res.writeResults ?? []).length

      if (deleted % (BATCH * 20) === 0) {
        ctx.log(`   … ${deleted.toLocaleString('en-US')} / ${items.length.toLocaleString('en-US')}`)
      }
    }

    return { deleted }
  },

  /**
   * Reads back the last document of each of the four collections. The size is right only if the end is there, not the
   * beginning.
   */
  async verify(ctx, items) {
    const lasts = SIZES.map(({ count }) => {
      const collection = collectionOf(count)
      return `${collection}/d${String(count).padStart(String(count).length, '0')}`
    })

    let found = 0

    for (const id of lasts) {
      try {
        await api(ctx, `${base(ctx.projectId, ctx.database)}/${id.split('/').map(encodeURIComponent).join('/')}`)
        found++
      } catch {
        // If one is not found, it is reported with `found` short by that many. The runner looks at that to decide the
        // exit code.
      }
    }

    return { checked: lasts.length, found, planned: items.length }
  },
}
