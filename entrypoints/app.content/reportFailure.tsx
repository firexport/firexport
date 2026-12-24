import { bugReportFields, newIssueUrl } from '../../utils/github'
import type { BugScreen } from '../../utils/github'
import { getLocale, getMessages } from '../../utils/i18n/current'
import { showBodyToast } from './newsToast'
import { ReportToast } from './ui/DoneToast'

// A failure that Firexport did not expect: the console changed, or a bug. The alert says that it failed, as before, and
// after it is closed a toast has a link to the bug form of the repository (utils/github.ts) with the screen and the
// reason filled in. Failures with a cause the user can fix (no data, page translated, sign-in …) keep their own alert
// and have no link.

/** Longer than a completion toast (5 seconds): it comes right after an alert, and there is something to decide. */
export const REPORT_TOAST_MS = 12_000

/**
 * The reason, as far as it can go into a public issue. The link is an address, so GitHub has it from the click on,
 * before the user has read the form. An error message can quote the user's data (`JSON.parse` quotes its input), so only
 * two shapes of it pass: a code of ours (`unreadable_capture`), and a message that starts with `no` or `timeout` and is
 * letters and spaces only, which is how the errors we throw read (`no next button`). Otherwise it is the error's name.
 * A pure function.
 */
export function publicReason(reason: unknown): string {
  if (typeof reason === 'string') {
    return /^[a-z][a-z_]{0,39}$/.test(reason) ? reason : 'unknown'
  }

  if (!(reason instanceof Error) || !/^[A-Za-z]{1,40}$/.test(reason.name)) {
    return 'unknown'
  }

  return /^(no|timeout)( [A-Za-z ]{1,60})?$/.test(reason.message) ? `${reason.name}: ${reason.message}` : reason.name
}

/** The alert, then the toast with the link. `reason` is the error that was caught, or a code of ours. */
export function alertFailure(message: string, screen: BugScreen, action: string, reason: unknown): void {
  alert(message)

  // The failure was already told by the alert. If the toast cannot be shown, that is all there is.
  try {
    const href = newIssueUrl('bug', {
      what: `${action} failed (${publicReason(reason)}).\n\n`,
      screen,
      ...bugReportFields({
        version: browser.runtime.getManifest().version,
        browser: import.meta.env.BROWSER,
        userAgent: navigator.userAgent,
        locale: getLocale(),
      }),
    })

    showBodyToast(
      <ReportToast text={message} href={href} label={getMessages().popup.feedbackKinds.bug} />,
      REPORT_TOAST_MS,
    )
  } catch (e) {
    console.log(e)
  }
}
