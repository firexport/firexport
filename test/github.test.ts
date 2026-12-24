import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bugReportFields, ISSUE_KINDS, newIssueUrl } from '../utils/github'

// The links to the issue forms (utils/github.ts) name files and field ids in .github/ISSUE_TEMPLATE. GitHub says
// nothing about a name that is not there: it opens an empty issue, or leaves the answer out. So both are checked here.

function form(url: string): string {
  const name = new URL(url).searchParams.get('template')

  return readFileSync(resolve(__dirname, '../.github/ISSUE_TEMPLATE', String(name)), 'utf8')
}

const FIELDS = bugReportFields({
  version: '2.1.1',
  browser: 'chrome',
  userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
  locale: 'zh-TW',
})

describe('links to the issue forms', () => {
  it.each(ISSUE_KINDS)('%s: the form is in the repository', (kind) => {
    expect(form(newIssueUrl(kind))).toMatch(/^name: /)
  })

  it('the bug form has a field for each answer filled in ahead', () => {
    const url = newIssueUrl('bug', FIELDS)

    for (const id of Object.keys(FIELDS)) {
      expect(form(url), id).toContain(`    id: ${id}\n`)
    }
  })

  it('the answers are the version, and the browser with its major version and the language', () => {
    expect(FIELDS).toEqual({ version: '2.1.1', browser: 'Chrome 155, Chinese (Taiwan)' })
  })

  it('a browser whose version cannot be read still has its name', () => {
    expect(bugReportFields({ version: '2.1.1', browser: 'firefox', userAgent: '', locale: 'ko' }).browser).toBe(
      'Firefox, Korean',
    )
  })
})
