/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resetCapturedAuthUsers } from '../entrypoints/app.content/auth/capture'
import { ensureAuthTable, removeAuthTable } from '../entrypoints/app.content/auth/table/draw'
import {
  isAuthTableExpanded,
  resetAuthTableForTest,
  setAuthTableExpanded,
  writeAuthTableColumns,
} from '../entrypoints/app.content/auth/table/store'
import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import { resetLocale } from '../utils/i18n/current'
import { authUsersFixtureRecords, seedAuthUsers, setAuthConsoleUrl } from './helpers/authApp'

// The two changes made to the Authentication > Users table in the console's DOM (2026-12-10, auth/table/draw.ts): added
// columns and the wide view. The table is the real fixture (`user-table` of
// test/fixtures/auth-users/users-page2.ko.html, 17 rows) put into the measured nesting (`.gmp-module-canvas` > notice
// bar, hidden h2, `mat-card[data-test-id="user-card"]` > `.fire-spinner-container` > `div` > `user-table`), and the
// records are a real response (accounts-query-offset50.response.json).
//
// **What this does not prove**: widths, scrolling, the look when widened, and shadows (happy-dom has no layout, so only
// the rule text and the markers are checked; whether something is covered is checked by planting scroll values), and
// winning over the console's stylesheet (seen by measuring).

const PROJECT = 'firexport-test'
const UID = {
  verified: 'fx-seed-u01-verified',
  disabled: 'fx-seed-u03-disabled',
  phoneOnly: 'fx-seed-u04-phone-only',
  claims: 'fx-seed-u13-claims',
  mfa: 'fx-seed-u14-mfa',
  anonymous: 'fx-seed-u15-anonymous',
} as const

function userTableHtml(): string {
  const template = document.createElement('template')
  template.innerHTML = readFileSync(resolve(process.cwd(), 'test/fixtures/auth-users/users-page2.ko.html'), 'utf8')

  const userTable = template.content.querySelector('user-table')

  if (!userTable) {
    throw new Error('no user-table in fixture')
  }

  return userTable.outerHTML
}

function renderPage() {
  document.body.innerHTML =
    '<div class="gmp-module-canvas users-page-content"><fire-fdl-deprecation-banner></fire-fdl-deprecation-banner>' +
    '<h2 class="cdk-visually-hidden">Users</h2>' +
    '<mat-card data-test-id="user-card"><div class="user-card-header"></div><div class="fire-spinner-container">' +
    `<div>${userTableHtml()}</div><mat-card-actions></mat-card-actions></div></mat-card></div>`
}

/**
 * happy-dom has no layout, so this plants the widths and position of the sideways scroll. The returned function moves
 * the scroll position and fires scroll.
 */
function plantScroll(element: HTMLElement, scrollWidth: number, clientWidth: number) {
  let left = 0

  Object.defineProperty(element, 'scrollWidth', { configurable: true, get: () => scrollWidth })
  Object.defineProperty(element, 'clientWidth', { configurable: true, get: () => clientWidth })
  Object.defineProperty(element, 'scrollLeft', {
    configurable: true,
    get: () => left,
    set: (value: number) => {
      left = value
    },
  })

  return (to: number) => {
    left = to
    element.dispatchEvent(new Event('scroll'))
  }
}

const table = () => document.querySelector('user-table > table') as HTMLTableElement
const userTable = () => document.querySelector('user-table') as HTMLElement
const rowOf = (uid: string) => {
  const row = [...table().querySelectorAll('tbody > tr')].find(
    (tr) => tr.querySelector(':scope > .cdk-column-uid')?.textContent?.trim() === uid,
  )

  if (!row) {
    throw new Error(`no row ${uid}`)
  }

  return row
}
const userRows = () =>
  [...table().querySelectorAll('tbody > tr')].filter((tr) => tr.querySelector(':scope > .cdk-column-uid'))
const value = (uid: string, column: string) =>
  rowOf(uid).querySelector<HTMLElement>(`:scope > td[data-firexport-col="${column}"] > .firexport-auth-cell`)
const headLabels = () => [...table().querySelectorAll('thead > tr > th.firexport-auth-col')].map((th) => th.textContent)
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function recordOf(uid: string) {
  const record = authUsersFixtureRecords().find((item) => item.localId === uid)

  if (!record) {
    throw new Error(`no record ${uid}`)
  }

  return record
}

beforeEach(() => {
  resetLocale()
  resetCapturedAuthUsers()
  resetAuthTableForTest()
  resetFeatureSwitchesForTest()
  setAuthConsoleUrl({ project: PROJECT })
  renderPage()
})

afterEach(() => {
  removeAuthTable()
  resetAuthTableForTest()
  resetCapturedAuthUsers()
  document.body.innerHTML = ''
})

describe('added columns', () => {
  it('leaves the table alone when no columns are chosen: no cells, attributes or rules', () => {
    ensureAuthTable()

    expect(document.querySelectorAll('.firexport-auth-col')).toHaveLength(0)
    expect(userTable().hasAttribute('data-firexport-cols')).toBe(false)
    expect(table().style.minWidth).toBe('')
    expect(document.getElementById('firexport-auth-table')).toBeNull()
  })

  it('inserts the chosen columns right before the actions cell in the order of the list, in the header and in each user row', async () => {
    seedAuthUsers(PROJECT, authUsersFixtureRecords())
    await writeAuthTableColumns(['multiFactor', 'email', 'customClaims'])

    ensureAuthTable()

    expect(headLabels()).toEqual(['Email', 'Custom claims', 'Second factors'])
    expect(
      [...table().querySelectorAll('thead th.firexport-auth-col')]
        .at(-1)
        ?.nextElementSibling?.matches('.cdk-column-actions'),
    ).toBe(true)

    const rows = userRows()
    expect(rows).toHaveLength(17)

    for (const row of rows) {
      const cells = [...row.querySelectorAll(':scope > td.firexport-auth-col')]

      expect(cells.map((cell) => cell.getAttribute('data-firexport-col'))).toEqual([
        'email',
        'customClaims',
        'multiFactor',
      ])
      expect(cells.at(-1)?.nextElementSibling?.matches('.cdk-column-actions')).toBe(true)
      expect(cells.every((cell) => cell.matches('.mat-mdc-cell.mdc-data-table__cell.cdk-cell[role="gridcell"]'))).toBe(
        true,
      )
    }

    expect(userTable().getAttribute('data-firexport-cols')).toBe('3')
    expect(document.getElementById('firexport-auth-table')?.textContent).toContain('position: sticky')
  })

  it('cell text: the same record as the card, on one line. Empty when missing, claims as one-line JSON (indented JSON in the tooltip), second factors as method with name or number', async () => {
    seedAuthUsers(PROJECT, authUsersFixtureRecords())
    await writeAuthTableColumns(['displayName', 'email', 'emailVerified', 'phoneNumber', 'customClaims', 'multiFactor'])

    ensureAuthTable()

    expect(value(UID.verified, 'email')?.textContent).toBe('u01@fx-seed.invalid')
    expect(value(UID.verified, 'email')?.title).toBe('u01@fx-seed.invalid')
    expect(value(UID.verified, 'emailVerified')?.textContent).toBe('Yes')
    expect(value(UID.verified, 'displayName')?.textContent).toBe('검증된 사용자')

    // Without an email, the email verified cell is empty too.
    expect(value(UID.phoneOnly, 'email')?.textContent).toBe('')
    expect(value(UID.phoneOnly, 'emailVerified')?.textContent).toBe('')
    expect(value(UID.phoneOnly, 'phoneNumber')?.textContent).toBe('+15005550401')

    const claims = value(UID.claims, 'customClaims')
    expect(JSON.parse(claims?.textContent ?? '')).toEqual(JSON.parse(recordOf(UID.claims).customAttributes))
    expect(claims?.textContent).not.toContain('\n')
    expect(claims?.title).toContain('\n')

    const factor = value(UID.mfa, 'multiFactor')?.textContent ?? ''
    expect(factor.startsWith('SMS ')).toBe(true)
    expect(factor).toContain('업무 전화')

    // An anonymous user: cells without a value are all empty and have no tooltip either.
    for (const column of ['displayName', 'email', 'emailVerified', 'phoneNumber', 'customClaims', 'multiFactor']) {
      expect(value(UID.anonymous, column)?.textContent).toBe('')
      expect(value(UID.anonymous, column)?.hasAttribute('title')).toBe(false)
    }
  })

  it('times are a date in the language of the console down to the minute, with the original value (ISO) in the tooltip', async () => {
    seedAuthUsers(PROJECT, authUsersFixtureRecords())
    await writeAuthTableColumns(['tokensValidAfterTime'])

    ensureAuthTable()

    const cell = value(UID.verified, 'tokensValidAfterTime')
    const iso = new Date(Number(recordOf(UID.verified).validSince) * 1000).toISOString()

    expect(cell?.title).toBe(iso)
    expect(cell?.textContent).toBe(
      new Intl.DateTimeFormat('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(iso)),
    )
  })

  it('cells are empty without a record, and when a record arrives only that row is redrawn', async () => {
    await writeAuthTableColumns(['email'])
    ensureAuthTable()

    expect(value(UID.verified, 'email')?.textContent).toBe('')
    const untouched = value(UID.claims, 'email')

    seedAuthUsers(PROJECT, [recordOf(UID.verified)])
    await tick()

    expect(value(UID.verified, 'email')?.textContent).toBe('u01@fx-seed.invalid')
    expect(value(UID.claims, 'email')).toBe(untouched)
  })

  it('makes up no values when the record does not match the row on screen (the disabled badge differs)', async () => {
    seedAuthUsers(PROJECT, [{ ...recordOf(UID.disabled), disabled: false }])
    await writeAuthTableColumns(['email'])

    ensureAuthTable()

    expect(value(UID.disabled, 'email')?.textContent).toBe('')
  })

  it('does not touch the DOM if nothing changed, even when called on every loop', async () => {
    seedAuthUsers(PROJECT, authUsersFixtureRecords())
    await writeAuthTableColumns(['email', 'customClaims'])
    ensureAuthTable()

    const records: MutationRecord[] = []
    const observer = new MutationObserver((list) => records.push(...list))
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })

    ensureAuthTable()
    ensureAuthTable()
    await tick()

    observer.disconnect()
    expect(records).toHaveLength(0)
  })

  it('when the console draws rows anew, inserts cells into the new rows; not into rows that are not user rows', async () => {
    await writeAuthTableColumns(['email'])
    ensureAuthTable()

    const tbody = table().querySelector('tbody') as HTMLTableSectionElement
    const fresh = userRows()
      .slice(0, 2)
      .map((row) => {
        const clone = row.cloneNode(true) as Element
        for (const cell of clone.querySelectorAll('.firexport-auth-col')) {
          cell.remove()
        }

        return clone
      })
    const empty = document.createElement('tr')
    empty.innerHTML = '<td class="mat-mdc-no-data-row">no users</td>'
    tbody.replaceChildren(...fresh, empty)

    ensureAuthTable()

    expect(userRows().map((row) => row.querySelectorAll(':scope > .firexport-auth-col').length)).toEqual([1, 1])
    expect(empty.querySelectorAll('.firexport-auth-col')).toHaveLength(0)
  })

  it('sets the marker only while a column is covered under the actions cell, measuring again on every draw and scroll (the shadow left of the actions cell)', async () => {
    const scrollTo = plantScroll(userTable(), 1500, 936)
    await writeAuthTableColumns(['email', 'customClaims'])
    ensureAuthTable()

    const hidden = () => userTable().hasAttribute('data-firexport-hidden-right')
    expect(hidden()).toBe(true)

    // To the end (1500 - 936): nothing is covered. A mismatch from fractional widths (1px) counts as the end.
    scrollTo(563)
    expect(hidden()).toBe(false)
    scrollTo(300)
    expect(hidden()).toBe(true)

    const style = document.getElementById('firexport-auth-table')?.textContent ?? ''
    expect(style).toContain('[data-firexport-hidden-right] > table > tbody > tr > td.cdk-column-actions::before')
    expect(style).toContain('body.fire-scheme-dark')
    // The original vertical divider was replaced by the shadow.
    expect(style).not.toContain('inset 1px 0 0')

    // Removing all columns removes the marker and stops listening.
    await writeAuthTableColumns([])
    await tick()
    expect(hidden()).toBe(false)
    scrollTo(0)
    expect(hidden()).toBe(false)
  })

  it('removing all columns removes the cells and attributes and restores the previous inline min-width of the table', async () => {
    table().style.minWidth = '50px'
    await writeAuthTableColumns(['email', 'photoURL'])
    ensureAuthTable()

    expect(document.querySelectorAll('.firexport-auth-col').length).toBeGreaterThan(0)
    expect(table().style.minWidth).not.toBe('50px')

    await writeAuthTableColumns([])
    await tick()

    expect(document.querySelectorAll('.firexport-auth-col')).toHaveLength(0)
    expect(userTable().hasAttribute('data-firexport-cols')).toBe(false)
    expect(table().hasAttribute('data-firexport-min-width')).toBe(false)
    expect(table().style.minWidth).toBe('50px')
  })
})

describe('wide view: into the empty space on both sides of the card', () => {
  it('when on, marks only the canvas that wraps the card, and removes the mark when off; does not go full screen', async () => {
    setAuthTableExpanded(true)
    ensureAuthTable()

    expect([...document.querySelectorAll('[data-firexport-expanded]')]).toEqual([
      document.querySelector('.gmp-module-canvas'),
    ])

    const style = document.getElementById('firexport-auth-table')?.textContent ?? ''
    expect(style).toContain('[data-firexport-expanded] {')
    // The canvas's children (notice bar, card) fill it, and the visually hidden heading is left alone.
    expect(style).toContain('[data-firexport-expanded] > :not(.cdk-visually-hidden) {')
    expect(style).not.toContain('position: fixed')

    setAuthTableExpanded(false)
    await tick()

    expect(document.querySelector('[data-firexport-expanded]')).toBeNull()
  })

  it('if the console draws the canvas anew, marks the new canvas again; nothing stays on the old one', async () => {
    setAuthTableExpanded(true)
    ensureAuthTable()
    const old = document.querySelector('.gmp-module-canvas')

    renderPage()
    ensureAuthTable()

    expect(old?.hasAttribute('data-firexport-expanded')).toBe(true)
    expect(document.querySelector('.gmp-module-canvas')?.hasAttribute('data-firexport-expanded')).toBe(true)
    expect(document.querySelectorAll('[data-firexport-expanded]')).toHaveLength(1)
  })

  it('keeps the mark while the card is briefly missing', async () => {
    setAuthTableExpanded(true)
    ensureAuthTable()
    const canvas = document.querySelector('.gmp-module-canvas')

    document.querySelector('mat-card')?.remove()
    ensureAuthTable()

    expect(canvas?.hasAttribute('data-firexport-expanded')).toBe(true)
  })

  it('uses the parent of the card if the canvas cannot be found, but never marks body', async () => {
    document.body.innerHTML = `<mat-card data-test-id="user-card"><div>${userTableHtml()}</div></mat-card>`
    setAuthTableExpanded(true)
    ensureAuthTable()

    expect(document.querySelector('[data-firexport-expanded]')).toBeNull()

    document.body.innerHTML = `<section><mat-card data-test-id="user-card"><div>${userTableHtml()}</div></mat-card></section>`
    ensureAuthTable()

    expect(document.querySelector('section')?.hasAttribute('data-firexport-expanded')).toBe(true)
  })
})

describe('removeAuthTable', () => {
  it('on leaving, removes all cells, attributes and rules and turns the wide view off; the next visit has the original width', async () => {
    seedAuthUsers(PROJECT, authUsersFixtureRecords())
    await writeAuthTableColumns(['email'])
    setAuthTableExpanded(true)
    const scrollTo = plantScroll(userTable(), 1500, 936)
    ensureAuthTable()
    expect(userTable().hasAttribute('data-firexport-hidden-right')).toBe(true)

    removeAuthTable()

    expect(isAuthTableExpanded()).toBe(false)
    expect(document.querySelectorAll('.firexport-auth-col')).toHaveLength(0)
    expect(
      document.querySelector('[data-firexport-cols], [data-firexport-expanded], [data-firexport-hidden-right]'),
    ).toBeNull()
    expect(document.getElementById('firexport-auth-table')).toBeNull()

    // It no longer listens to scroll either.
    scrollTo(100)
    expect(userTable().hasAttribute('data-firexport-hidden-right')).toBe(false)

    // Listening has stopped too: it does not redraw even when a record arrives.
    seedAuthUsers(PROJECT, authUsersFixtureRecords())
    await tick()
    expect(document.querySelectorAll('.firexport-auth-col')).toHaveLength(0)
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts) is removed without a reload, and comes back
// when turned on.
describe('features turned off', () => {
  it('turning Columns off removes the added columns; the choice is kept, so turning it on brings them back as they were', async () => {
    await startFeatureSwitches()
    seedAuthUsers(PROJECT, authUsersFixtureRecords())
    await writeAuthTableColumns(['email'])
    ensureAuthTable()
    expect(headLabels()).toEqual(['Email'])

    await setFeatureOn('auth/users/auth-columns', false)
    await tick()
    ensureAuthTable()
    expect(document.querySelectorAll('.firexport-auth-col')).toHaveLength(0)

    await setFeatureOn('auth/users/auth-columns', true)
    await tick()
    ensureAuthTable()
    expect(headLabels()).toEqual(['Email'])
  })

  it('turning the wide view off gives the original width: no widening mark is left, and turning it on makes it wide again', async () => {
    await startFeatureSwitches()
    ensureAuthTable()
    const narrow = document.body.innerHTML

    setAuthTableExpanded(true)
    ensureAuthTable()
    const wide = document.body.innerHTML
    expect(wide).not.toBe(narrow)

    await setFeatureOn('auth/users/auth-expand', false)
    await tick()
    ensureAuthTable()
    expect(document.body.innerHTML).toBe(narrow)
    expect(isAuthTableExpanded()).toBe(true)

    await setFeatureOn('auth/users/auth-expand', true)
    await tick()
    ensureAuthTable()
    expect(document.body.innerHTML).toBe(wide)
  })
})
