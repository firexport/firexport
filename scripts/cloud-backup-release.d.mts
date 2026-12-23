// Type declarations for cloud-backup-release.mjs. They are written by hand for the same reason as
// google-api-release.d.mts.

/** Which builds get cloud save: `off` (none), `dev` (dev builds only), `all` (every build). */
export type CloudBackupRelease = 'off' | 'dev' | 'all'

/** The current value. `all` since the night of 2026-11-03 (`dev` during the day before that). */
export declare const CLOUD_BACKUP_RELEASE: CloudBackupRelease

/**
 * Whether a build of this mode (`development` | `production`) has cloud save. `release` is for tests and defaults to
 * `CLOUD_BACKUP_RELEASE`.
 */
export declare function hasCloudBackupInBuild(mode: string, release?: CloudBackupRelease): boolean
