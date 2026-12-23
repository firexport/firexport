// Type declarations for scripts/seed-storage.mjs. `allowJs` is off, so without this file test/seed.emulator.test.ts
// fails with TS7016.

import type { SeedItem, SeedService } from './seed-registry.mjs'

/** The mark of the objects we uploaded, and the boundary of `--drop`. */
export declare const PREFIX: string

export declare const storage: SeedService

/** One emulator upload: the metadata and the body in a single `uploadType=multipart` request. */
export declare function multipartUpload(
  o: SeedItem,
  body: string | Uint8Array,
): { method: 'POST'; headers: Record<string, string>; body: Uint8Array }
