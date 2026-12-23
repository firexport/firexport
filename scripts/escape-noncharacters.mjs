// **A Vite plugin that turns the Unicode noncharacters in the bundle back into `\uXXXX`** (2026-12-16, stage 2 of
// scripts).
//
// If a content script file contains a **raw** noncharacter (U+FDD0–U+FDEF, and code points ending in FFFE or FFFF, such
// as U+FFFF), Chrome says it is not UTF-8 encoded and does not load the file (the extension file reader checks with
// `base::IsStringUTF8`, which treats noncharacters as invalid characters). Then none of the extension's UI appears in
// the console and the page shows no error either; only `registerContentScripts` in the service worker throws.
//
// `@codemirror/view`, added on 2026-12-16 as the editor, is such a case. Its source has the escaped form
// `const LineBreakPlaceholder = "\uFFFF"`, but the bundler (rolldown in Vite 8) writes the character itself, so
// content-scripts/app.js of the dev build was rejected as a whole. rolldown has no setting to write ASCII-only output
// (esbuild's `charset: 'ascii'`), so we replace just those characters with escapes in the finished chunks.
// Noncharacters cannot appear in identifiers, so the only places that change are strings, regular expressions and
// comments, and the values stay the same.
//
// It is `.mjs` for the same reason as in the header comment of google-api-release.mjs. The types are written by hand in
// escape-noncharacters.d.mts.

/** Whether a code point is a noncharacter, that is, one that `base::IsValidCharacter` excludes. */
function isNoncharacter(codePoint) {
  return (codePoint >= 0xfdd0 && codePoint <= 0xfdef) || (codePoint & 0xfffe) === 0xfffe
}

const CANDIDATE = /[﷐-﷯￾￿]|[\uD800-\uDBFF][\uDFFE\uDFFF]/g

/**
 * Replaces the noncharacters in a string with JS escapes (`\uFFFF`; two surrogates for the supplementary planes).
 * Without any, returns the same string.
 */
export function escapeNoncharacters(code) {
  return code.replace(CANDIDATE, (match) => {
    const codePoint = match.codePointAt(0) ?? 0

    if (!isNoncharacter(codePoint)) {
      return match
    }

    return match
      .split('')
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
      .join('')
  })
}

/** Applies `escapeNoncharacters` to every output chunk, in `generateBundle`, which runs after minification. */
export function escapeNoncharactersPlugin() {
  return {
    name: 'firexport:escape-noncharacters',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') {
          const escaped = escapeNoncharacters(output.code)

          if (escaped !== output.code) {
            output.code = escaped
          }
        }
      }
    },
  }
}
