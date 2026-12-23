// **The only switch that decides which builds get** the cloud save of quick queries and settings (2026-11-03). It has
// the same shape as google-api-release.mjs. It is read in one place, `hasCloudBackup` in utils/cloudBackup.ts, and
// everything looks at that: the background's upload and onStartup, the console's visit, and the popup's backup view.
// The manifest does not change (`identity` is already in every build, see google-api-release.mjs).
//
// There are three values.
// - `'off'`: in no build.
// - `'dev'`: in dev builds only (the extension of `pnpm dev`). A dev build writes to the `firexport---dev` project
//   (`cloudBackupTarget` in utils/cloudBackup.ts). This was the value from the daytime to the night of 2026-11-03,
//   while it was being checked in dev.
// - `'all'`: in every build. A production build writes to `firexport---prod`. **This has been the value since the night
//   of 2026-11-03.** Auth, the key, the database and the rules of prod were prepared the same day. The landing site's
//   privacy policy and removal page must be deployed, and the store's data disclosure corrected, on **the same day** as
//   the release that contains this value.
//
// The reasons for `.mjs` and for hand-written types are the same as for google-api-release.mjs
// (cloud-backup-release.d.mts).

/** @type {'off' | 'dev' | 'all'} */
export const CLOUD_BACKUP_RELEASE = 'all'

/**
 * Whether a build of this mode (`development` | `production`) has cloud save.
 *
 * @param {string} mode
 * @param {'off' | 'dev' | 'all'} [release]
 * @returns {boolean}
 */
export function hasCloudBackupInBuild(mode, release = CLOUD_BACKUP_RELEASE) {
  return release === 'all' || (release === 'dev' && mode === 'development')
}
