// Type declarations for scripts/seed-firestore-indexes.mjs. `allowJs` is off, so without this file
// test/seed.firestoreIndexes.test.ts fails with TS7016.
//
// The leaves of server responses and index shapes are left as any. .mjs is not type-checked, so a precise declaration
// would be a claim, not a verified fact.

import type { SeedItem, SeedService } from './seed-registry.mjs'

export type Edition = 'STANDARD' | 'ENTERPRISE'

/** The mark in collection group names. The same as in the Firestore document seed. */
export declare const PREFIX: string

export declare const firestoreIndexes: SeedService

/** Turns an index shape into a human-readable label (the tail of the item ID). */
export declare function indexLabel(spec: any): string

/**
 * The canonical form of an index shape. The same function is applied to a plan item's `index` and to an index returned
 * by the list.
 */
export declare function indexKey(spec: any, edition: Edition): string

/** The boundary of drop: picks from the list only those whose shape matches a plan item, exactly one to one. */
export declare function ownedIndexes(
  listed: any[],
  items: SeedItem[],
  edition: Edition,
): { owned: any[]; ambiguous: string[]; missing: string[] }

/** Whether the current field (the GET response) has the shape that the plan item planted. */
export declare function fieldMatches(current: any, item: SeedItem): boolean

/** The mask and body of the PATCH that seeds. */
export declare function writeRequest(item: SeedItem): { mask: string; body: Record<string, unknown> }

/** The mask and body of the PATCH that reverts (the body is empty). */
export declare function revertRequest(item: SeedItem): { mask: string; body: Record<string, unknown> }

/** The two values of a database resource (GET) to compare with the table. */
export declare function shapeOfDatabase(db: any): { edition: string; mongo: boolean }
