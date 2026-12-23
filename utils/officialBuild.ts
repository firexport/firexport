declare const __FIREXPORT_OFFICIAL__: boolean

/**
 * Whether this is an official build. wxt.config.ts decides it from the Mixpanel token and bakes it into the build
 * (`isOfficialBuild` in that file).
 *
 * Builds made without `.env` and forks are false. They do not use Firexport's server (feedback, console change alerts,
 * cloud save, the welcome and uninstall pages) or its Google OAuth client, so that a build made by someone else does
 * not pass itself off as the official extension or write to production data. Analytics is turned off separately when
 * there is no token (entrypoints/background/dataCollection.ts).
 */
export const IS_OFFICIAL_BUILD: boolean = __FIREXPORT_OFFICIAL__
