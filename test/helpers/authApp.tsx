import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { saveAuthUsers } from '../../entrypoints/app.content/auth/capture'
import { useAuthUsersApp } from '../../entrypoints/app.content/auth/useApp'
import { flushAsync } from './firestoreApp'

// Harness for the hook tests of Export in Authentication > Users (2026-09-29). It is a helper, not a test file: vitest
// collects only *.test.*. test/authApp.export.test.ts uses it, and the API is kept small so that other suites can use
// it too. The background stub, download interception and flushing are those of the Firestore harness
// (helpers/firestoreApp.tsx) as is, because this screen goes through the same messages and the same file functions.
//
// The premises are the same as in the Firestore harness.
// - It works only in the happy-dom environment. The first line of the test file that uses it must be
//   @vitest-environment happy-dom.
// - setup.ts has replaced URL.createObjectURL with vi.fn(() => 'blob:test') (captureDownloads reads it back).
//
// The fake user table is a reduced version of what was measured (2026-09-29, `firexport-test`, Korean console:
// test/fixtures/auth-users/users-page2.ko.html). Cells are found **by class** (see the header comment of users.ts), so
// the classes and nesting are as in the real one and the rest (Angular attributes, icon SVGs, copy buttons) is left
// out. When the real rows are needed unchanged, put the `<tr>` text of authUsersFixtureRows() into the page as is.
//
// **What this does not prove**: whether the real console queries the users again when the page changes, and whether
// that response arrives before the table. The fake table only **imitates** that order with `onPageShown`.

export { captureDownloads, flushAsync, stubBackground } from './firestoreApp'
export type { StubLicense, TrackCall } from './firestoreApp'

/**
 * One row of the fake table: the text of the identifier cell, the disabled badge, the aria-labels of the provider
 * icons, and the text of the two date cells.
 */
export type FakeAuthUser = {
  uid: string
  identifier: string
  disabled?: boolean
  providers?: string[]
  createdAt?: string
  lastLogin?: string
}

/**
 * Moves happy-dom's window to the Authentication > Users URL (only the URL, without navigation:
 * window.happyDOM.setURL). useApp reads the project from the path (`projectOfConsoleUrl`) and stops if the path changes
 * during the run.
 *
 * `path` is the path after the project. The default is the user table (`authentication/users`); change it to imitate
 * leaving for another screen.
 */
export function setAuthConsoleUrl({
  project,
  accountIndex = 0,
  path = 'authentication/users',
}: {
  project: string
  /** The n of `/u/{n}/`. */
  accountIndex?: number
  path?: string
}) {
  const url = `https://console.firebase.google.com/u/${accountIndex}/project/${project}/${path}`
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(url)
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttribute(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;')
}

/**
 * The measured classes and nesting of the cells (`.mat-cell-wrapper > .auth-user-identifier-content > .identifier-text`
 * of the identifier cell, the `fire-chip` badge).
 */
export function authUserRowHtml(user: FakeAuthUser): string {
  const chip = user.disabled
    ? '<fire-chip><div class="chip-content"><span class="content">Disabled</span></div></fire-chip>'
    : ''
  const icons = (user.providers ?? [])
    .map(
      (provider) =>
        `<auth-provider-icon aria-label="${escapeAttribute(provider)}"><mat-icon></mat-icon></auth-provider-icon>`,
    )
    .join('')
  const cell = (column: string, inner: string) =>
    `<td class="mat-mdc-cell mdc-data-table__cell cdk-cell cdk-column-${column} mat-column-${column}">${inner}</td>`

  return (
    `<tr class="mat-mdc-row mdc-data-table__row cdk-row${user.disabled ? ' disabled' : ''}">` +
    cell(
      'identifier',
      '<div class="mat-cell-wrapper"><div class="auth-user-identifier-content">' +
        `<div class="mat-mdc-tooltip-trigger identifier-text"> ${escapeHtml(user.identifier)} </div>` +
        `</div>${chip}</div>`,
    ) +
    cell('providers', `<div class="mat-cell-wrapper">${icons}</div>`) +
    cell('created-at', `<div class="mat-cell-wrapper"> ${escapeHtml(user.createdAt ?? '')} </div>`) +
    cell('last-login', `<div class="mat-cell-wrapper"> ${escapeHtml(user.lastLogin ?? '')} </div>`) +
    cell('uid', `<div class="mat-cell-wrapper"> ${escapeHtml(user.uid)} </div>`) +
    cell('actions', '<button class="copy-button"></button><edit-account-menu><button></button></edit-account-menu>') +
    '</tr>'
  )
}

/**
 * Draws a fake user table with several pages into body. Pressing Next/Previous replaces **the rows of tbody all at
 * once** (measured: the console redraws the whole page), brings the label (shaped like `51 – 67 of 67`) and
 * `aria-disabled` of the two buttons in line, and then calls `onPageShown`. There the test feeds in the capture of that
 * page with saveAuthUsers to imitate the console querying again on each page: the intercepted response arrives before
 * the table is redrawn (XHR loadend, measured). So it is called **right after replacing tbody, in the same synchronous
 * section** (before MutationObserver reports it).
 *
 * As in the real one, a button that cannot move has `aria-disabled="true"`, and one that can does not have the
 * attribute. With `paginator: false` the paginator is not drawn at all (only one page is used).
 *
 * A row is a FakeAuthUser (drawn by the helper) or `<tr>` text (a real fixture row as is). They can be mixed on one
 * page.
 */
export function renderAuthUsersConsole({
  pages,
  startPage = 0,
  total,
  paginator = true,
  pagesPerMove = 1,
  onPageShown,
}: {
  pages: Array<Array<FakeAuthUser | string>>
  /** The page at the moment Export was clicked (from 0). */
  startPage?: number
  /** The total in the label. If omitted, the sum of the rows of the pages. */
  total?: number
  paginator?: boolean
  /**
   * How many pages one click moves (2026-10-22). If it is not 1, the console skips pages. Past the end, it stops at the
   * end.
   */
  pagesPerMove?: number
  /** Called after the page was replaced because of a button press. Not called on the first draw. */
  onPageShown?: (pageIndex: number, direction: 'prev' | 'next') => void
}) {
  const offsets: number[] = []
  let sum = 0

  for (const rows of pages) {
    offsets.push(sum)
    sum += rows.length
  }

  const labelTotal = total ?? sum
  const paginatorHtml = paginator
    ? `<mat-paginator class="mat-mdc-paginator"><div class="mat-mdc-paginator-range-actions">
        <div class="mat-mdc-paginator-range-label"></div>
        <button type="button" aria-label="Previous page"></button>
        <button type="button" aria-label="Next page"></button>
      </div></mat-paginator>`
    : ''

  document.body.innerHTML = `
    <user-search-bar>
      <button data-test-id="add-user-button">Add user</button>
      <button data-test-id="reload-user-button" aria-label="Refresh"></button>
    </user-search-bar>
    <user-table>
      <table class="mat-mdc-table mdc-data-table__table cdk-table auth-user-table" id="auth-users-table">
        <thead><tr class="mat-mdc-header-row">
          <th class="cdk-column-identifier">Identifier</th>
          <th class="cdk-column-providers">Providers</th>
          <th class="cdk-column-created-at">Created</th>
          <th class="cdk-column-last-login">Signed In</th>
          <th class="cdk-column-uid">User UID</th>
          <th class="cdk-column-actions"></th>
        </tr></thead>
        <tbody class="mdc-data-table__content"></tbody>
      </table>
    </user-table>
    ${paginatorHtml}
  `

  const tbody = document.querySelector('user-table tbody') as HTMLElement
  const label = document.querySelector('.mat-mdc-paginator-range-label') as HTMLElement | null
  const prevButton = document.querySelector('button[aria-label="Previous page"]') as HTMLButtonElement | null
  const nextButton = document.querySelector('button[aria-label="Next page"]') as HTMLButtonElement | null

  let pageIndex = startPage
  /** The order in which the buttons were pressed. Presses on a button that cannot move count too. */
  const clicks: Array<'prev' | 'next'> = []

  const setDisabled = (button: HTMLButtonElement | null, disabled: boolean) => {
    if (disabled) {
      button?.setAttribute('aria-disabled', 'true')
    } else {
      button?.removeAttribute('aria-disabled')
    }
  }

  function paint() {
    const rows = pages[pageIndex] ?? []
    const start = (offsets[pageIndex] ?? 0) + 1

    tbody.innerHTML = rows.map((row) => (typeof row === 'string' ? row : authUserRowHtml(row))).join('')

    if (label) {
      label.textContent =
        rows.length === 0 ? ` 0 of ${labelTotal} ` : ` ${start} – ${start + rows.length - 1} of ${labelTotal} `
    }

    setDisabled(prevButton, pageIndex <= 0)
    setDisabled(nextButton, pageIndex >= pages.length - 1)
  }

  const move = (direction: 'prev' | 'next') => {
    clicks.push(direction)

    const nextIndex = Math.min(
      pages.length - 1,
      Math.max(0, direction === 'prev' ? pageIndex - pagesPerMove : pageIndex + pagesPerMove),
    )

    if (nextIndex === pageIndex) {
      return
    }

    pageIndex = nextIndex
    paint()
    onPageShown?.(pageIndex, direction)
  }

  prevButton?.addEventListener('click', () => move('prev'))
  nextButton?.addEventListener('click', () => move('next'))

  paint()

  return {
    clicks,
    /** The page shown now (from 0). */
    pageIndex: () => pageIndex,
  }
}

/** Feeds capture.ts exactly the message shape that the interceptor sends (`{ authUsersProject, authUsers }`). */
export function seedAuthUsers(project: string, users: unknown[]) {
  saveAuthUsers({ authUsersProject: project, authUsers: users }, {} as any)
}

/** In happy-dom, import.meta.url is not a file path, so this reads relative to process.cwd(). */
function readAuthFixture(name: string): string {
  return readFileSync(resolve(process.cwd(), `test/fixtures/auth-users/${name}`), 'utf8')
}

/** The raw `userInfo` of a real `accounts:query` response (offset 50, 17 users): the shape before filtering. */
export function authUsersFixtureRecords(): Array<{ [key: string]: any }> {
  const response = JSON.parse(readAuthFixture('accounts-query-offset50.response.json')) as {
    userInfo: Array<{ [key: string]: any }>
  }

  return response.userInfo
}

/** The 17 `<tr>` texts of the second page of the real user table (`51 – 67 of 67`), in the order drawn in the table. */
export function authUsersFixtureRows(): string[] {
  const template = document.createElement('template')

  template.innerHTML = readAuthFixture('users-page2.ko.html')

  return [...template.content.querySelectorAll('user-table table > tbody > tr')].map((tr) => tr.outerHTML)
}

/**
 * Mounts a component that calls useAuthUsersApp in a detached div, and flushes enough for the two license requests to
 * settle. Call stubBackground first. The container is not attached to document, because renderAuthUsersConsole replaces
 * the whole body.
 */
export async function renderAuthHook() {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  let latest: ReturnType<typeof useAuthUsersApp> | null = null

  function Probe() {
    latest = useAuthUsersApp()
    return null
  }

  const root = createRoot(document.createElement('div'))

  await act(async () => {
    root.render(<Probe />)
  })

  await flushAsync()

  return {
    /**
     * The hook's return value from the last render. onExport is a new function each time license changes, so read it
     * again every time.
     */
    current: () => {
      if (latest === null) {
        throw new Error('hook not rendered')
      }
      return latest
    },
    unmount: async () => {
      await act(async () => {
        root.unmount()
      })
    },
  }
}
