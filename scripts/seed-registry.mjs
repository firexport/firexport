// The registry of seed targets. **This is the only place where a new console surface is attached.**
//
// One service is one file, and as long as it keeps the contract below, the runner runs it. This began as Firestore
// only, and the plumbing was pulled out when Auth, Storage and Data Connect were added. Indexes came in on 2026-09-30
// (`firestore-indexes`), and RTDB and usage will come in with the same shape.
//
// ## The service contract
//
//   name        The name chosen with `--service`.
//   optIn       (optional) If true, it runs **only when named explicitly**. Left out of the runner's default list.
//               Used only for what has no reason to run every time because it makes tens of thousands of writes
//               (`firestore-bulk`), and for long-running operations where seed:drop → seed without arguments would
//               collide (`firestore-indexes`).
//   why         Why it is planted. One sentence on which line of docs/console-export-survey.md or which known bug it
//               corresponds to.
//   requires    The googleapis hosts it needs. It exists to tell people what they have to enable.
//   supportsDatabase (optional) If true, `--database <id>` seeds into a named database (2026-09-24, the three Firestore
//               services). It arrives as ctx.database, and is `(default)` if absent. If a service that does not support
//               it is included, the runner stops.
//   emulator    (optional) If false, it does not run with `--emulator`: the emulator has the host but not that API
//               (`firestore-indexes`). A service whose host is not in EMULATOR_HOSTS of seed-http.mjs (`dataconnect`)
//               is left out without saying so here. In emulator mode ctx.emulator is true (2026-10-03).
//   consoleUrl  (projectId, database?) => the console address for a person to look at. The runner prints it at the end.
//   plan(ctx)   **Pure. It knows nothing about the network.** Returns `{ groups, items }`.
//   apply(ctx, items)  Seeds.
//   drop(ctx, items)   Deletes.
//   verify(ctx, items) (optional) Reads back. The runner calls it after apply.
//
// ## What this contract guarantees: one rule and one exception
//
// **Every service decides the IDs of what it creates by itself.** Automatic IDs are not used. Therefore:
//
//  - **Running it twice gives the same state.** Documents, accounts, objects and rows use upsert paths, and indexes are
//    compared with the list so that only the missing ones are created (a 409 means `indexKey` failed to recognize the
//    server's shape, so it stops as a failure).
//  - **`--drop` deletes only what we seeded.** `drop` receives the items given by `plan()` **as an argument**. There is
//    no code at all that scans the project to choose what to delete, so a path that deletes data we did not create
//    **structurally does not exist.** This is the most important property of this harness, and
//    test/seed.registry.test.ts pins it together with the prefixes.
//
// **One exception: for indexes, the shape is the ID** (2026-09-30). The server decides the ID of a composite index
// (there are only automatic IDs). So the item IDs of `firestore-indexes` are labels on our side that spell out the
// shape, and drop still receives items only as an argument, but **reads the list** to learn the server IDs of the
// indexes to delete. It reads only the `fx_` collection groups that are in items (it does not read
// `collectionGroups/-`), and it deletes only indexes whose shape matches a plan item exactly one to one. One database
// cannot have two of the same shape (409), so 'the shape is the same' means 'it is that index'.
// test/seed.firestoreIndexes.test.ts pins this boundary with `ownedIndexes`.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { auth } from './seed-auth.mjs'
import { dataconnect } from './seed-dataconnect.mjs'
import { firestore } from './seed-firestore.mjs'
import { firestoreBulk } from './seed-firestore-bulk.mjs'
import { firestoreIndexes } from './seed-firestore-indexes.mjs'
import { EMULATOR_HOSTS } from './seed-http.mjs'
import { storage } from './seed-storage.mjs'

export const SERVICES = [firestore, auth, storage, dataconnect, firestoreBulk, firestoreIndexes]

/** What runs when `pnpm seed` is called without arguments. optIn services are left out. */
export const DEFAULT_SERVICES = SERVICES.filter((s) => !s.optIn)

/**
 * The ID mark of each service. A test asserts that "everything we seed carries this mark": if even one item lacks it,
 * the boundary of `--drop` is blurred by that much.
 */
export const MARKERS = {
  firestore: 'fx_',
  'firestore-bulk': 'fx_',
  // For indexes the mark is in the collection group name: item IDs start with `fx_basic/indexes/…` or
  // `fx_ttl/fields/…`.
  'firestore-indexes': 'fx_',
  auth: 'fx-seed-',
  storage: 'fx-seed/',
  dataconnect: 'fc5eed00-0000-4000-8000-',
}

export function serviceByName(name) {
  return SERVICES.find((s) => s.name === name)
}

/**
 * Whether it runs with `--emulator`. Every host it needs must be in the emulator, and the service must not state that
 * the API is missing there.
 */
export function runsOnEmulator(service) {
  return service.emulator !== false && service.requires.every((host) => host in EMULATOR_HOSTS)
}
