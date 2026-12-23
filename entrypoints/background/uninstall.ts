import { readBrowserUiLanguage } from '../../utils/i18n/uiLanguage'
import { IS_OFFICIAL_BUILD } from '../../utils/officialBuild'
import { isTechnicalDataAllowed } from './dataCollection'
import type { InstallRecord } from './identity'

// The page the browser opens when the extension is removed (`runtime.setUninstallURL`, 2026-09-21).
//
// **Why it exists.** For an install that never came to the console, the data cannot tell "removed it" from "installed
// it and does not use it". An extension cannot run code at the moment it is removed, so this URL, which the browser
// opens instead, is the only signal. The landing site's `/uninstalled/` page sends `uninstalled` to Mixpanel with the
// parameters of this URL and shows a survey asking why. The survey answers are stored with the same `id` in Firestore
// of the landing project (`firexport---prod`), which links them to the event (until 2026-09-27 it was a hidden field of
// a Tally survey).
//
// **The token is not included.** The landing site holds the Mixpanel token in its own environment variable. A URL stays
// in the user's address bar, browsing history and hosting logs, so a value that this repository protects with `.env`
// does not go there.
//
// **If technical data is denied in Firefox, the install ID is not included** (D-7, dataCollection.ts). Then only the
// version and the browser (and the language) are sent, and the landing site shows just the survey without sending an
// event.
//
// **`lang` is the browser UI language** (`browser.i18n.getUILanguage()`, decided 2026-09-27;
// docs/i18n-language-selection.md "How the language is chosen", items 3 and 4). It tells the landing site to render
// this page and the welcome page (onboarding.ts, built on the same function) in that language, and the order in which a
// translation is looked up is the same as for Chrome's `_locales` (full tag → its first part → English). Why the
// browser's language and not the console's: the browser opens both pages outside the console, so they must be in the
// same language as the extension name the user just saw in the store. The value is the one at the time of registration
// (install, update, browser start), so a change of the browser language is picked up at the next start. If it cannot be
// read, it is not included.
//
// **When it is registered.** On onInstalled (every reason) and onStartup. Chrome stores this URL in the extension
// settings, so it survives a restart. Whether Firefox still has it after a restart was not checked, so it is called
// again on onStartup too. It is also called again on update, so `v` is always the current version, and existing users
// are registered the moment they update to a version that has this code.

/**
 * Dev builds go to the local landing site, so removing the extension in a development browser does not reach the
 * production landing site (and so the prod Mixpanel). Why 3001: `pnpm dev` of this repository (the WXT dev server) used
 * 3000 (4000 since 2026-10-20). The landing site is still started with `pnpm dev --port 3001`.
 */
export const UNINSTALL_PAGE_URL = import.meta.env.DEV
  ? 'http://localhost:3001/uninstalled/'
  : 'https://firexport.dev/uninstalled/'

type BuildMeta = {
  version: string
  browser: string
  /** The browser UI language (see the header comment). Not included when empty or missing. */
  lang?: string
}

/**
 * The URL of the uninstall page. A pure function. The parameter names are a contract with the landing site: if you
 * change them, change the landing site too.
 *
 * If record is null (technical data denied), only `v` and `browser` are included. A legacy record has no install time
 * and no cohort, so those two are left out.
 */
export function buildUninstallUrl(base: string, record: InstallRecord | null, meta: BuildMeta): string {
  const url = new URL(base)

  if (record) {
    url.searchParams.set('id', record.id)
    url.searchParams.set('origin', record.origin)

    if (record.installedAt) {
      url.searchParams.set('installed_at', record.installedAt)
    }

    if (record.cohortWeek) {
      url.searchParams.set('cohort', record.cohortWeek)
    }
  }

  url.searchParams.set('v', meta.version)
  url.searchParams.set('browser', meta.browser)

  if (meta.lang) {
    url.searchParams.set('lang', meta.lang)
  }

  return url.toString()
}

/** Registers this install's uninstall page with the browser. */
export async function registerUninstallUrl(record: InstallRecord): Promise<void> {
  if (!IS_OFFICIAL_BUILD) {
    return
  }

  const allowed = await isTechnicalDataAllowed()
  const url = buildUninstallUrl(UNINSTALL_PAGE_URL, allowed ? record : null, {
    version: browser.runtime.getManifest().version,
    browser: import.meta.env.BROWSER,
    lang: readBrowserUiLanguage(),
  })

  await browser.runtime.setUninstallURL(url)
}
