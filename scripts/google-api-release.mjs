// **The only switch that decides which builds ship** the Google account connection (OAuth) and the features that depend
// on it (Firestore and Authentication import) (2026-10-14).
//
// It is read in one place (until 2026-11-23 the import step of the onboarding tour `demo/` and its smoke test read it
// too; they were deleted with the tour).
// - wxt.config.ts: the `identity` permission in the manifest. Every gate inside the extension (`hasGoogleApiPermission`
//   and `canSignInWithGoogle` in utils/googleApi.ts: the Google account button in the popup, the two import icons in
//   the console, the import line on the `basic` card of the pricing dialog) looks at that permission. Without the
//   permission, the background answers `google_api_unavailable`.
//
// There are three values.
// - `'off'`: in no build. This was the value from 2026-10-14 to 10-20, by decision, until verification of the Google
//   OAuth app finished.
// - `'dev'`: in dev builds only (the extension of `pnpm dev`). This was the value from 2026-10-12 to 10-14 and on
//   2026-10-20 (turned on again on 10-20, when verification of the OAuth app finished).
// - `'all'`: in every build (the extension in the store). **This is the value since 2026-10-21 (1.4.14)**. The list of
//   permission warnings was measured the same day: adding `identity` does not change it. The remaining tasks (GCP
//   consent screen, publishing status, store description, privacy policy …) are done by hand.
//
// It is `.mjs` for the same reason as dev-paths.mjs: it is read by node as well as by wxt.config.ts, vite and vitest.
// The types are written by hand in google-api-release.d.mts.

/** @type {'off' | 'dev' | 'all'} */
export const GOOGLE_API_RELEASE = 'all'

/**
 * Whether a build in this mode (`development` | `production`, the mode of WXT's manifest and of vite) has this path.
 *
 * @param {string} mode
 * @param {'off' | 'dev' | 'all'} [release]
 * @returns {boolean}
 */
export function hasGoogleApiInBuild(mode, release = GOOGLE_API_RELEASE) {
  return release === 'all' || (release === 'dev' && mode === 'development')
}
