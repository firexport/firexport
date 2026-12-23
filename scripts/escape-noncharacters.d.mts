// Type declarations for escape-noncharacters.mjs. They are written by hand for the same reason as in the header comment
// of google-api-release.d.mts.

import type { Plugin } from 'vite'

/**
 * Replaces Unicode noncharacters in a string (U+FDD0–U+FDEF, and code points ending in FFFE or FFFF) with JS escapes.
 * Without any, the string is unchanged.
 */
export declare function escapeNoncharacters(code: string): string

/**
 * A Vite plugin that applies `escapeNoncharacters` to every output chunk, because Chrome does not load a content script
 * that contains noncharacters (see the header comment).
 */
export declare function escapeNoncharactersPlugin(): Plugin
