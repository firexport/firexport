import type { ConsoleTool, ViewedUi } from '../background/analytics/views'
import { readAccountUserId } from './firestore/identity'
import { langProps } from './i18n'

// The two view events fired inside the console (docs/analytics.md). The rules for making events (the daily cap, what is
// dropped first, collecting before sending) are all in the background (analytics/views.ts, queue.ts); this file only
// sends them with the account email. They must carry the same `account_email` as export, so that the share of
// `account_email is not set` can be read regardless of the event type.
//
// **Since 2026-09-27 every console event carries two languages** (`console_lang` and `ui_lang`, from `langProps` in
// i18n.ts). It is the only number that measures which language the console is shown in (docs/i18n-language-selection.md
// "Which languages are translated"). export and copy carry the same two.
//
// Nothing waits for this: tracking does not block the screen. A failure is only logged.

/** One console page. The background adds the URL of the sender tab (`$current_url`, its filter values masked). */
export function trackPageView(): void {
  requestTrack('page_view', langProps(), readAccountUserId()).catch((e) => console.log(e))
}

/**
 * One piece of the extension's UI was shown to the user. The popup and the read meter page are outside the console, so
 * they do not use this function (popup/main.tsx, meter/main.tsx).
 *
 * `props` tells how that UI was opened: `from` of the pricing dialog (2026-09-21), `screen` of the query editor's
 * builder dialog (2026-09-25; a dialog since 2026-09-26) and of other views such as quick queries, query explain and
 * the result chart. What each view sends, with the values, is in the comment of `ViewedUi` in
 * background/analytics/views.ts. Like `ui`, the set of values is a contract from the moment it ships
 * (docs/analytics.md).
 */
export function trackUiView(ui: ViewedUi, props: { [key: string]: string } = {}): void {
  requestTrack('ui_view', { ui, ...props, ...langProps() }, readAccountUserId()).catch((e) => console.log(e))
}

/**
 * A console control was **pressed** (2026-09-23). It is an action that only changes the screen, so it is not mixed with
 * `export` and `copy`: those two count data that left the console.
 *
 * Never put user data in `props`. They carry things like which screen it was (`screen`), which way it went (`outcome`)
 * and counts; what each tool sends, with the values, is in the comment of `ConsoleTool` in
 * background/analytics/views.ts. **What was typed is not sent.**
 */
export function trackConsoleTool(tool: ConsoleTool, props: { [key: string]: string | boolean | number } = {}): void {
  requestTrack('console_tool', { tool, ...props, ...langProps() }, readAccountUserId()).catch((e) => console.log(e))
}
