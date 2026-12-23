import { readBrowserUiLanguage } from '../../utils/i18n/uiLanguage'
import { IS_OFFICIAL_BUILD } from '../../utils/officialBuild'
import { isTechnicalDataAllowed } from './dataCollection'
import type { InstallRecord } from './identity'
import { buildUninstallUrl } from './uninstall'

// The welcome tab opened right after an install (`tabs.create`, 2026-09-22). The landing site's welcome page lets the
// user do one export within 30 seconds on a static mock of the console, and then sends them to their own console.
//
// **Why it exists.** Most people who install without a console tab never come to the console, and those who do come
// right after installing. Someone whose console is not open has no place to experience what an export is like, so such
// a place is opened at the very moment of the install.
//
// **Who gets it.** This is decided in recordInstall of identity.ts: only when onInstalled `install` writes a new
// install record or promotes one, and the value goes out as `onboarding` of `installed`. The priority is `admin`
// (forced enterprise install: a tab must not pop up on every managed device) > `console_open` (there already is a
// console tab, where it can be experienced right away) > `tour`. The tab opens only for `tour`. The names become an
// analytics contract the moment they go out.
//
// **There is no control group (decided 2026-09-23).** 1.4.7 set part of the installs aside as `holdout` and did not
// open the tab. That was dropped because the cost of those people not seeing the tour was judged to be higher. The
// `holdout` of 1.4.7 installs is still in Mixpanel.
//
// **The URL is the same contract as the uninstall page.** It uses buildUninstallUrl of uninstall.ts as is and adds only
// two things, `ct` (the number of console tabs counted) and `arm=tour`. The shared parameters have the same names and
// meanings on both pages. The token is not included. When technical data is denied in Firefox, neither the install ID
// nor `ct` is included (D-7, dataCollection.ts). **`lang` (the browser UI language, 2026-09-27) comes from there too**:
// by design, the welcome tab has to open in the same language as the extension name just seen in the store (see the
// header comment of uninstall.ts).
//
// **Under D-7 it is decided with the same function, but the result can differ.** `onboarding` is decided even if
// `installed` does not go out. But under D-7 console tabs are not counted (identity.ts; the D-7 test of 2026-09-21 pins
// that `tabs.query` is not called), so such an install goes to `tour` and not `console_open` even if the console was
// open: uncounted is treated the same as "there was none". An install with consent in the same situation gets no tab.
// To count them and use the number only for this decision, that pin would have to be reversed first.
//
// **Permissions.** Both `tabs.create` and `management.getSelf` are called without a permission (in both Chrome and
// Firefox). The manifest stays as it is: on an update that adds a permission warning, Chrome turns off all existing
// installs.

/**
 * Dev builds go to the local landing site, so installing in a dev browser does not reach the production landing site
 * (and with it prod Mixpanel). It is 3001 for the same reason as UNINSTALL_PAGE_URL: it is the port of the landing
 * site's dev server (the WXT dev server is 4000).
 */
export const WELCOME_PAGE_URL = import.meta.env.DEV
  ? 'http://localhost:3001/welcome/'
  : 'https://firexport.dev/welcome/'

/**
 * `onboarding` of `installed`. The set of values is an analytics contract. 1.4.7 also sent `holdout` here (see the
 * header comment); in Mixpanel that value is seen only on 1.4.7 installs.
 */
export type Onboarding = 'tour' | 'console_open' | 'admin'

type BuildMeta = Parameters<typeof buildUninstallUrl>[2]

/**
 * What to do for this install. A pure function. The order is admin > console_open > tour (see the header comment).
 *
 * `consoleTabs` is `console_tabs` of `installed`. If they could not be counted (null), it is treated the same as no
 * console tab.
 */
export function decideOnboarding({
  consoleTabs,
  installType,
}: {
  consoleTabs: number | null
  installType: string | null
}): Onboarding {
  if (installType === 'admin') {
    return 'admin'
  }

  if (consoleTabs !== null && consoleTabs > 0) {
    return 'console_open'
  }

  return 'tour'
}

/**
 * The installType of `management.getSelf()` (`admin`, `development`, `normal`, `sideload`, `other`). null if it cannot
 * be read for any reason, which is then treated as not admin.
 */
export async function readInstallType(): Promise<string | null> {
  try {
    const self = await browser.management.getSelf()

    return typeof self?.installType === 'string' ? self.installType : null
  } catch (e) {
    console.log(e)
    return null
  }
}

/**
 * The welcome page URL. A pure function. It adds `ct` and `arm` to the parameters of the uninstall page
 * (buildUninstallUrl). The names are a contract with the landing site.
 *
 * `ct` is included only when console tabs were counted (0 is included too: it means "there was none"). `arm` is always
 * `tour`: this page opens only for installs whose `onboarding` is `tour`.
 */
export function buildWelcomeUrl(
  base: string,
  record: InstallRecord | null,
  meta: BuildMeta,
  consoleTabs: number | null,
): string {
  const url = new URL(buildUninstallUrl(base, record, meta))

  if (consoleTabs !== null) {
    url.searchParams.set('ct', String(consoleTabs))
  }

  url.searchParams.set('arm', 'tour')

  return url.toString()
}

/**
 * Opens the welcome page in a new tab. When technical data is denied, it opens without the install ID and `ct` (D-7).
 */
export async function openWelcomePage(record: InstallRecord, consoleTabs: number | null): Promise<void> {
  if (!IS_OFFICIAL_BUILD) {
    return
  }

  const allowed = await isTechnicalDataAllowed()
  const url = buildWelcomeUrl(
    WELCOME_PAGE_URL,
    allowed ? record : null,
    {
      version: browser.runtime.getManifest().version,
      browser: import.meta.env.BROWSER,
      lang: readBrowserUiLanguage(),
    },
    allowed ? consoleTabs : null,
  )

  await browser.tabs.create({ url })
}
