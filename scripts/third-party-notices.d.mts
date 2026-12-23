// Type declarations for third-party-notices.mjs. They are written by hand for the same reason as in the header comment
// of google-api-release.d.mts.

import type { Plugin } from 'vite'

/** Module path → the folder of its package. null if outside node_modules. */
export declare function packageDirOf(id: string): string | null

/** A plugin that collects the folders of the packages in the Vite bundle into `dirs`. */
export declare function collectNoticesPlugin(dirs: Set<string>): Plugin

/** The notices text. Throws if a package has no license text. `patched` is `name@version`. */
export declare function noticesText(dirs: Iterable<string>, patched?: string[]): string

/** Writes `LICENSE.txt` and `THIRD-PARTY-NOTICES.txt` to `outDir`. */
export declare function writeNotices(options: { root: string; outDir: string; dirs: Iterable<string> }): void
