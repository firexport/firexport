import { browserLabel } from './consoleMiss'
import type { Locale } from './i18n/locale'

// The repository on GitHub. Links to it in the extension come from here (the popup's header and feedback view).
// Questions and feedback are taken as issues there since 2026-12-24. Before that there was a form in the popup whose
// text went to our Firestore.

export const GITHUB_URL = 'https://github.com/firexport/firexport'
export const ISSUES_URL = `${GITHUB_URL}/issues`

/** In the order they are shown. The landing site's `/feedback/` page has the same three (its data/config/github.ts). */
export const ISSUE_KINDS = ['bug', 'idea', 'question'] as const

export type IssueKind = (typeof ISSUE_KINDS)[number]

// File names in .github/ISSUE_TEMPLATE. With a name that is not there, GitHub opens an empty issue.
const TEMPLATES: Record<IssueKind, string> = {
  bug: 'bug_report.yml',
  idea: 'feature_request.yml',
  question: 'question.yml',
}

/** The options of the bug form's `screen` field, word for word. GitHub matches them by their text. */
export type BugScreen =
  | 'Firestore, panel view'
  | 'Firestore, query builder'
  | 'Firestore, query editor (Enterprise)'
  | 'Firestore, script'
  | 'Firestore, rules or indexes'
  | 'Firestore, query insights'
  | 'Authentication'
  | 'Other'

/** A new issue with the form of that kind. `fields` are answers filled in ahead, by the `id` of the form's field. */
export function newIssueUrl(kind: IssueKind, fields: Record<string, string> = {}): string {
  return `${ISSUES_URL}/new?${new URLSearchParams({ template: TEMPLATES[kind], ...fields })}`
}

/**
 * The two answers of the bug form that this install knows (`version` and `browser` in bug_report.yml). They only go into
 * the address of the link: nothing leaves this device until the link is clicked, and the user sees and can change both
 * in the form. A pure function.
 */
export function bugReportFields(install: {
  version: string
  browser: string
  userAgent: string
  locale: Locale
}): Record<string, string> {
  const browser = browserLabel(install.browser, install.userAgent) ?? install.browser
  const language = new Intl.DisplayNames(['en'], { type: 'language' }).of(install.locale) ?? install.locale

  return { version: install.version, browser: `${browser.charAt(0).toUpperCase()}${browser.slice(1)}, ${language}` }
}
