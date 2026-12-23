/** @vitest-environment happy-dom */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { probeAuthUsersContract } from '../scripts/console-auth-probe.mjs'
import {
  AUTH_USERS_URL_RULE,
  HarnessError,
  passesAuthUsersGate,
  pickAuthUsersTarget,
  requireEnv,
  waitForAuthUsersView,
} from '../scripts/console-cdp.mjs'
import {
  SNAPSHOT_SURFACES,
  decideReport,
  diagnoseHints,
  diffContracts,
  extractCssVarNames,
  findEmptyContractKeys,
  flattenContracts,
  formatDiffLines,
  isUninitializedBaseline,
  parseSnapshotArgs,
} from '../scripts/console-contract.mjs'

// **This is a regression test** (2026-09-30). It covers the second surface of Tier 1, Authentication > Users
// (`pnpm console:check --surface auth`), and specifies that the new harness behaves correctly (the same nature as
// test/console.probe.test.ts).
//
//  - Proven: which DOM the probe turns into which verdict (by planting one fault at a time), that no value of an end
//    user leaves the page, that the probe still runs after being serialized, that the harness's gate picks the same
//    URLs as the product's gate, and the surface argument, tab picking, readiness wait and exit codes.
//  - Not proven: the WebSocket half of CDP, and **whether the real console still looks like this.** Half of the input
//    is real: the second page of users of a Korean console, captured on 2026-09-29
//    (test/fixtures/auth-users/users-page2.ko.html, without our host). The other half (the synthetic first page) is a
//    reduced copy of the skeleton measured in a tab of our own on 2026-09-30 (tags, classes and attributes, without the
//    text). Even when all of this is green, the real check is `console:check --surface auth`.
//
// Two properties of happy-dom are the same as in the header comment of console.probe.test.ts: getComputedStyle returns
// only inline custom properties (so the variables are planted inline where the probe reads them), and
// getClientRects().length is always 1 (so the 'hidden' value of anchor.visibility cannot be exercised). Resource timing
// is empty, so performance.getEntriesByType is replaced.

const HOST_VAR_NAMES = extractCssVarNames(
  readFileSync(join(process.cwd(), 'entrypoints', 'app.content', 'firestore', 'style.scss'), 'utf-8'),
).hostOwned

const CONSOLE_ORIGIN = 'https://console.firebase.google.com'
const USERS_PATH = '/project/demo-proj/authentication/users'

function setHref(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

function readFixture(name: string): string {
  return readFileSync(join(process.cwd(), 'test/fixtures/auth-users', name), 'utf8')
}

/* ------------------------------------------------------------------ resource timing */

type FakeEntry = { name: string; initiatorType: string }

const accountsQuery = (project = 'demo-proj', host = 'identitytoolkit.clients6.google.com') =>
  `https://${host}/v1/projects/${project}/accounts:query?alt=json&key=AIzaFAKEKEY`

/**
 * The shape measured in the real console (2026-09-30, a newly opened tab): two accounts:query requests (the count and
 * the list), a settings request to the same host, and the console's own script.
 */
const REAL_LIKE_ENTRIES: FakeEntry[] = [
  { name: accountsQuery(), initiatorType: 'xmlhttprequest' },
  { name: accountsQuery(), initiatorType: 'xmlhttprequest' },
  {
    name: 'https://identitytoolkit.clients6.google.com/v2/projects/demo-proj/config?alt=json',
    initiatorType: 'xmlhttprequest',
  },
  { name: 'https://www.gstatic.com/firebasejs/console/main.js', initiatorType: 'script' },
]

function stubResources(entries: FakeEntry[]) {
  vi.spyOn(performance, 'getEntriesByType').mockImplementation(((type: string) =>
    type === 'resource' ? entries : []) as any)
}

/* ------------------------------------------------------------------ the page with the extension attached */

type ExtensionOptions = {
  mounted?: boolean
  /** append: 'before' is right. 'after' is the fault where the position slipped. */
  hostPlacement?: 'before-anchor' | 'after-anchor'
  /**
   * The element between Export and the anchor: an unfamiliar element the console put there, or the host of the import
   * icon we attached from 2026-10-12 to 10-26 (removed, so now it is an unfamiliar element too).
   */
  between?: 'import-host' | 'foreign'
  interceptorScript?: boolean
  fetchPatched?: boolean
  cssVarNames?: string[]
}

/**
 * Puts our host, the interceptor script tag, the monkey-patch marker and the host CSS variables on the current document
 * (whichever DOM it holds).
 */
function applyExtension({
  mounted = true,
  hostPlacement = 'before-anchor',
  between,
  interceptorScript = true,
  fetchPatched = true,
  cssVarNames = HOST_VAR_NAMES,
}: ExtensionOptions = {}) {
  const anchor = document.querySelector('user-search-bar [data-test-id="reload-user-button"]')

  if (mounted && anchor) {
    const host = document.createElement('firexport-auth-users-app')
    host.attachShadow({ mode: 'open' })

    if (hostPlacement === 'before-anchor') {
      anchor.before(host)
    } else {
      anchor.after(host)
    }

    if (between !== undefined) {
      const el = document.createElement(between === 'import-host' ? 'firexport-auth-users-import' : 'div')
      host.after(el)
    }
  }

  if (interceptorScript) {
    // A script in the SVG namespace, for the same reason as in console.probe.test.ts (so that happy-dom does not really
    // fetch the src).
    const script = document.createElementNS('http://www.w3.org/2000/svg', 'script')
    script.setAttribute('src', 'chrome-extension://fake-id/interceptor.js')
    document.head.append(script)
  }

  // happy-dom has no inheritance, so the variables are planted inline in both places the probe may read (the host and
  // the parent of the anchor).
  const declaration = cssVarNames.map((name) => `${name}: 1px`).join('; ')

  for (const el of [document.querySelector('firexport-auth-users-app'), anchor?.parentElement ?? null]) {
    el?.setAttribute('style', declaration)
  }

  ;(globalThis.fetch as any).isModifiedByFirexport = fetchPatched ? true : undefined
  ;(XMLHttpRequest.prototype as any).isModifiedByFirexport = fetchPatched ? true : undefined
}

/* ------------------------------------------------------------------ the synthetic first page */

type FakeRow = { identifier: string; uid: string; providers?: string[]; disabled?: boolean }

type FakeUsersPageOptions = {
  rows?: FakeRow[]
  anchorTestId?: string
  userTableTag?: string
  /** Changes the class name of that column. For example, { uid: 'user-id' } gives `cdk-column-user-id`. */
  renamedColumns?: { [column: string]: string }
  identifierTextClass?: string
  /**
   * 'wrapper-child' is what was measured (a direct child of .mat-cell-wrapper). 'nested' is the fault where it sits one
   * level deeper.
   */
  chipShape?: 'wrapper-child' | 'nested'
  /** The fault where the provider icon is drawn outside its cell (in the identifier cell). */
  iconsInIdentifierCell?: boolean
  prevLabel?: string | null
  nextLabel?: string | null
  usePlainDisabled?: boolean
  rangeLabelText?: string
  rangeLabelClass?: string
  /** One other table before the user table. */
  tableBefore?: boolean
  firestoreApp?: boolean
  lang?: string
}

/**
 * The synthetic users of the first page. **The real first page has no disabled user**; one is added here to exercise
 * the verdict.
 */
const DEFAULT_ROWS: FakeRow[] = [
  { identifier: 'alice@example.invalid', uid: 'uid-alice-0001', providers: ['Email'] },
  { identifier: 'bob@example.invalid', uid: 'uid-bob-0002', providers: ['Email'], disabled: true },
  { identifier: '+15005550100', uid: 'uid-phone-0003', providers: ['Phone'] },
  { identifier: '(익명)', uid: 'uid-anon-0004', providers: ['Anonymous'] },
]

const COLUMNS = ['identifier', 'providers', 'created-at', 'last-login', 'uid', 'actions']

function renderFakeUsersPage({
  rows = DEFAULT_ROWS,
  anchorTestId = 'reload-user-button',
  userTableTag = 'user-table',
  renamedColumns = {},
  identifierTextClass = 'identifier-text',
  chipShape = 'wrapper-child',
  iconsInIdentifierCell = false,
  prevLabel = 'Previous page',
  nextLabel = 'Next page',
  usePlainDisabled = false,
  rangeLabelText = '1 – 4 of 4',
  rangeLabelClass = 'mat-mdc-paginator-range-label',
  tableBefore = false,
  firestoreApp = false,
  lang = 'ko',
}: FakeUsersPageOptions = {}) {
  const columnClass = (column: string) => {
    const name = renamedColumns[column] ?? column
    return `cdk-column-${name} mat-column-${name}`
  }
  const chip =
    '<fire-chip class="is-size__default is-hairline"><div class="chip-content"><span class="content">사용 중지됨</span></div></fire-chip>'
  const iconsOf = (row: FakeRow) =>
    (row.providers ?? [])
      .map((label) => `<auth-provider-icon aria-label="${label}"><mat-icon role="img"></mat-icon></auth-provider-icon>`)
      .join('')

  const bodyHtml = rows
    .map((row) => {
      const identifierContent =
        `<div class="auth-user-identifier-content"><div class="mat-mdc-tooltip-trigger ${identifierTextClass}">${row.identifier}</div>` +
        `${row.disabled && chipShape === 'nested' ? chip : ''}</div>`
      const identifierCell =
        `<td class="mat-mdc-cell cdk-cell auth-user-identifier-cell ${columnClass('identifier')}" role="gridcell">` +
        `<div class="mat-cell-wrapper">${identifierContent}${row.disabled && chipShape === 'wrapper-child' ? chip : ''}` +
        `${iconsInIdentifierCell ? iconsOf(row) : ''}</div></td>`

      return (
        '<tr class="mat-mdc-row mdc-data-table__row cdk-row" role="row">' +
        identifierCell +
        `<td class="mat-mdc-cell cdk-cell ${columnClass('providers')}"><div class="mat-cell-wrapper">${iconsInIdentifierCell ? '' : iconsOf(row)}</div></td>` +
        `<td class="mat-mdc-cell cdk-cell ${columnClass('created-at')}"><div class="mat-cell-wrapper">2026. 8. 24.</div></td>` +
        `<td class="mat-mdc-cell cdk-cell ${columnClass('last-login')}"><div class="mat-cell-wrapper"></div></td>` +
        `<td class="mat-mdc-cell cdk-cell ${columnClass('uid')}"><div class="mat-cell-wrapper">${row.uid}</div></td>` +
        // Measured in the real console: the aria-label of a row's button holds the end user's email. The probe must not
        // read it.
        `<td class="mat-mdc-cell cdk-cell mat-cell-action ${columnClass('actions')}">` +
        `<button class="copy-button" aria-label="${row.identifier}의 사용자 UID 복사"></button>` +
        `<edit-account-menu><button data-test-id="edit-account-button" aria-label="${row.identifier}의 옵션 더보기"></button></edit-account-menu></td>` +
        '</tr>'
      )
    })
    .join('')

  const headerHtml = ['식별자', '제공업체', '생성한 날짜', '로그인한 날짜', '사용자 UID', '']
    .map(
      (text, index) =>
        `<th class="mat-mdc-header-cell cdk-header-cell ${columnClass(COLUMNS[index] ?? '')}" role="columnheader">${text}</th>`,
    )
    .join('')

  const disabledAttr = usePlainDisabled ? 'disabled' : 'aria-disabled="true"'
  const buttonHtml = [
    prevLabel === null
      ? ''
      : `<button class="mat-mdc-paginator-navigation-previous" aria-label="${prevLabel}" ${disabledAttr} type="button"></button>`,
    nextLabel === null
      ? ''
      : `<button class="mat-mdc-paginator-navigation-next" aria-label="${nextLabel}" type="button"></button>`,
  ].join('')

  document.documentElement.lang = lang
  document.body.innerHTML = `
    ${tableBefore ? '<table class="filters"><tbody><tr><td>필터</td></tr></tbody></table>' : ''}
    ${firestoreApp ? '<firexport-firestore-app></firexport-firestore-app>' : ''}
    <authentication-users><mat-card>
      <div>
        <user-search-bar><fire-card-action-bar><div class="fire-card-action-bar on-grey-theme-container">
          <fire-card-action-bar-primary-action><fire-search-bar><input type="search" aria-label="이메일 주소, 전화번호 또는 사용자 UID로 검색" value="alice@example.invalid"></fire-search-bar></fire-card-action-bar-primary-action>
          <div><button data-test-id="add-user-button" aria-label="사용자 추가">사용자 추가</button></div>
          <button data-test-id="${anchorTestId}" aria-label="새로고침"><mat-icon role="img">refresh</mat-icon></button>
          <div class="menu-action"><button data-test-id="password-hash-button" aria-label="메뉴 열기"></button></div>
        </div></fire-card-action-bar></user-search-bar>
      </div>
      <div><${userTableTag}>
        <table class="mat-mdc-table mdc-data-table__table cdk-table mat-sort auth-user-table">
          <thead role="rowgroup"><tr class="mat-mdc-header-row" data-test-id="user-table-header-row" role="row">${headerHtml}</tr></thead>
          <tbody role="rowgroup">${bodyHtml}</tbody>
        </table>
      </${userTableTag}></div>
      <mat-card-actions><user-paginator><mat-paginator class="mat-mdc-paginator" role="group">
        <div class="mat-mdc-paginator-range-actions">
          ${rangeLabelText === '' ? '' : `<div class="${rangeLabelClass}" role="status">${rangeLabelText}</div>`}
          ${buttonHtml}
        </div>
      </mat-paginator></user-paginator></mat-card-actions>
    </mat-card></authentication-users>
  `
}

function probe(page: FakeUsersPageOptions = {}, extension: ExtensionOptions = {}, entries = REAL_LIKE_ENTRIES) {
  setHref(`${CONSOLE_ORIGIN}${USERS_PATH}?hl=ko`)
  stubResources(entries)
  renderFakeUsersPage(page)
  applyExtension(extension)
  return probeAuthUsersContract(HOST_VAR_NAMES)
}

/** Puts the extension on top of the real fixture (page 2) and takes a snapshot. */
function probeFixture(extension: ExtensionOptions = {}) {
  setHref(`${CONSOLE_ORIGIN}${USERS_PATH}?hl=ko`)
  stubResources(REAL_LIKE_ENTRIES)
  document.documentElement.lang = 'ko'
  document.body.innerHTML = readFixture('users-page2.ko.html')
  applyExtension(extension)
  return probeAuthUsersContract(HOST_VAR_NAMES)
}

beforeEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  ;(globalThis.fetch as any).isModifiedByFirexport = undefined
  ;(XMLHttpRequest.prototype as any).isModifiedByFirexport = undefined
})

/* ================================================================== */

describe('a healthy users page', () => {
  it('synthetic page 1: every contract has the expected value and there are no hints', () => {
    const { contracts } = probe()

    expect(contracts).toEqual({
      urlGate: {
        hostIsFirebaseConsole: true,
        passesProductGate: true,
        pathTemplate: '/project/{project}/authentication/users',
      },
      anchor: { count: 1, visibility: 'visible', searchBarCount: 1 },
      mount: { hostCount: 1, hostBeforeAnchor: true, shadowRootMode: 'open', firestoreAppCount: 0 },
      table: {
        userTableCount: 1,
        documentTableCount: 1,
        firstTableIsUsersTable: true,
        firstTbodyIsInUsersTable: true,
        bodyRowCountPositive: true,
        cells: {
          identifier: 'every-row',
          providers: 'every-row',
          'created-at': 'every-row',
          'last-login': 'every-row',
          uid: 'every-row',
          actions: 'every-row',
        },
        identifierText: 'every-row',
        disabledBadge: 'wrapper-child-in-identifier',
        providerIconPlacement: 'providers-cell',
        providerIconLabels: 'all-ascii',
      },
      paginator: {
        rootCount: 1,
        anyPaginatorLikeElement: true,
        prevButtonCount: 1,
        nextButtonCount: 1,
        buttonCount: 2,
        buttonLabelLanguage: 'english',
        prevAriaDisabledAttr: 'present',
        prevDisabledAttr: 'absent',
      },
      rangeLabel: { count: 1, anyRangeLabelLike: true, separator: 'of-word', parses: true },
      extension: { fetchPatched: true, xhrPatched: true, interceptorScriptTag: true },
      accountsQuery: { status: 'observed', sawHost: true, sawPath: true, initiatorTypes: ['xmlhttprequest'] },
      cssVars: { probeAnchor: 'mount-element', status: 'probed', probedCount: HOST_VAR_NAMES.length, missingNames: [] },
    })

    expect(findEmptyContractKeys(contracts)).toEqual([])
    expect(diagnoseHints(contracts, 'auth')).toEqual([])
  })

  it('real fixture (page 2 of a Korean console): the real DOM gives the same verdicts', () => {
    const { contracts, observed } = probeFixture()

    // Two things differ from page 1 (a newly opened tab) because this is page 2: prev is enabled (it has no
    // aria-disabled), and this page has a disabled user (u03).
    expect(contracts.paginator).toMatchObject({
      rootCount: 1,
      prevButtonCount: 1,
      nextButtonCount: 1,
      buttonLabelLanguage: 'english',
      prevAriaDisabledAttr: 'absent',
      prevDisabledAttr: 'absent',
    })
    expect(contracts.table.disabledBadge).toBe('wrapper-child-in-identifier')

    expect(contracts.table).toMatchObject({
      userTableCount: 1,
      documentTableCount: 1,
      firstTableIsUsersTable: true,
      firstTbodyIsInUsersTable: true,
      bodyRowCountPositive: true,
      identifierText: 'every-row',
      providerIconPlacement: 'providers-cell',
      providerIconLabels: 'all-ascii',
    })

    for (const column of COLUMNS) {
      expect(contracts.table.cells[column], column).toBe('every-row')
    }

    expect(contracts.anchor).toEqual({ count: 1, visibility: 'visible', searchBarCount: 1 })
    expect(contracts.mount).toMatchObject({ hostCount: 1, hostBeforeAnchor: true })
    // The label measured in the real console is not translated (`51 – 67 of 67`). The digits are masked in observed
    // too.
    expect(contracts.rangeLabel).toEqual({ count: 1, anyRangeLabelLike: true, separator: 'of-word', parses: true })
    expect(observed.rangeLabelShape).toBe('# – # of #')
    expect(findEmptyContractKeys(contracts)).toEqual([])
  })

  it('without a disabled user, as on a newly opened page 1, the badge is no-chips: its shape was not seen', () => {
    // Measured in the real console (2026-09-30): page 1 of firexport-test (newest created first) has no disabled user.
    // A baseline of that page does not guard the shape of the badge.
    const { contracts } = probe({ rows: DEFAULT_ROWS.map((row) => ({ ...row, disabled: false })) })

    expect(contracts.table.disabledBadge).toBe('no-chips')
  })

  it('a /u/N/ prefix gives the same path template and passes the gate', () => {
    setHref(`${CONSOLE_ORIGIN}/u/1${USERS_PATH}`)
    renderFakeUsersPage()
    applyExtension()

    const { urlGate } = probeAuthUsersContract(HOST_VAR_NAMES).contracts

    expect(urlGate).toEqual({
      hostIsFirebaseConsole: true,
      passesProductGate: true,
      pathTemplate: '/project/{project}/authentication/users',
    })
  })
})

describe('planting one fault at a time', () => {
  it('when the data-test-id of the Refresh button changes, there are 0 anchors, Export is not attached, and the hint names that id', () => {
    const { contracts } = probe({ anchorTestId: 'refresh-users-button' })

    expect(contracts.anchor).toEqual({ count: 0, visibility: 'absent', searchBarCount: 1 })
    expect(contracts.mount.hostCount).toBe(0)
    expect(contracts.mount.hostBeforeAnchor).toBe(false)
    expect(contracts.cssVars).toMatchObject({ probeAnchor: 'none', status: 'no-anchor', missingNames: [] })
    expect(diagnoseHints(contracts, 'auth').some((hint) => hint.includes('reload-user-button'))).toBe(true)
  })

  it('with an anchor but no host, it says this is not a Google change and reads the CSS variables from the parent of the anchor', () => {
    const { contracts } = probe({}, { mounted: false })

    expect(contracts.anchor.count).toBe(1)
    expect(contracts.mount).toMatchObject({ hostCount: 0, hostBeforeAnchor: false, shadowRootMode: 'no-element' })
    expect(contracts.cssVars).toMatchObject({ probeAnchor: 'anchor-parent', status: 'probed', missingNames: [] })
    expect(diagnoseHints(contracts, 'auth').some((hint) => hint.includes('auth/checkAndRender.tsx'))).toBe(true)
  })

  it('when the host is after the anchor (its position slipped), only hostBeforeAnchor turns red', () => {
    const baseline = probe().contracts
    const observed = probe({}, { hostPlacement: 'after-anchor' }).contracts

    expect(formatDiffLines(diffContracts(baseline, observed))).toEqual(['  ~ mount.hostBeforeAnchor: true → false'])
  })

  // regression (2026-10-26): from 2026-10-12 the host of the import icon right after Export was the one element
  // skipped. When that icon was removed, the skipping was removed too. If an element with that name shows up there
  // again (an old build is running), it is red like any other unfamiliar element.
  it('the host of the removed import icon is no longer skipped: hostBeforeAnchor turns red', () => {
    const baseline = probe().contracts
    const observed = probe({}, { between: 'import-host' }).contracts

    expect(formatDiffLines(diffContracts(baseline, observed))).toEqual(['  ~ mount.hostBeforeAnchor: true → false'])
  })

  it('hostBeforeAnchor turns red when an unfamiliar element sits in between', () => {
    const baseline = probe().contracts
    const observed = probe({}, { between: 'foreign' }).contracts

    expect(formatDiffLines(diffContracts(baseline, observed))).toEqual(['  ~ mount.hostBeforeAnchor: true → false'])
  })

  it('with another table before the user table, it says that paging watches the wrong tbody', () => {
    const { contracts } = probe({ tableBefore: true })

    // The table to scrape is still found (user-table table). But moveTo in util.ts watches the first tbody of the
    // document.
    expect(contracts.table).toMatchObject({
      userTableCount: 1,
      documentTableCount: 2,
      firstTableIsUsersTable: false,
      firstTbodyIsInUsersTable: false,
    })
  })

  it('when the user-table element is renamed, the table is not found and the cells are recorded as no-rows (not none)', () => {
    const { contracts } = probe({ userTableTag: 'users-table' })

    expect(contracts.table.userTableCount).toBe(0)
    expect(contracts.table.documentTableCount).toBe(1)
    expect(contracts.table.firstTableIsUsersTable).toBe(false)
    expect(contracts.table.bodyRowCountPositive).toBe(false)
    expect(contracts.table.cells.uid).toBe('no-rows')
    expect(contracts.table.identifierText).toBe('no-rows')
    expect(contracts.table.disabledBadge).toBe('no-chips')
    expect(contracts.table.providerIconPlacement).toBe('no-icons')
  })

  it('when the class of the UID cell changes, only that cell is none: the product takes every such row for a non-row and skips it', () => {
    const baseline = probe().contracts
    const observed = probe({ renamedColumns: { uid: 'user-id' } }).contracts

    expect(formatDiffLines(diffContracts(baseline, observed))).toEqual(['  ~ table.cells.uid: "every-row" → "none"'])
  })

  it('when .identifier-text changes, it says that the identifier is exported as an empty cell', () => {
    const { contracts } = probe({ identifierTextClass: 'identifier-label' })

    expect(contracts.table.cells.identifier).toBe('every-row')
    expect(contracts.table.identifierText).toBe('none')
  })

  it('a badge one level deeper is elsewhere: this is the shape in which disabled users are silently exported as disabled: false', () => {
    const { contracts } = probe({ chipShape: 'nested' })

    expect(contracts.table.disabledBadge).toBe('elsewhere')
  })

  it('a translated aria-label on a provider icon is non-ascii, and an empty one is some-unlabelled', () => {
    const translated = probe({
      rows: [{ identifier: 'a@example.invalid', uid: 'u1', providers: ['이메일'] }],
    }).contracts
    const unlabelled = probe({
      rows: [
        { identifier: 'a@example.invalid', uid: 'u1', providers: ['Email'] },
        { identifier: 'b@example.invalid', uid: 'u2', providers: [''] },
      ],
    }).contracts

    expect(translated.table.providerIconLabels).toBe('non-ascii')
    expect(unlabelled.table.providerIconLabels).toBe('some-unlabelled')
  })

  it('icons outside the provider cell are elsewhere: providers in basic is silently empty', () => {
    const { contracts } = probe({ iconsInIdentifierCell: true })

    expect(contracts.table.providerIconPlacement).toBe('elsewhere')
    expect(contracts.table.providerIconLabels).toBe('all-ascii')
  })

  it('a page without any icon is no-icons', () => {
    const { contracts } = probe({ rows: [{ identifier: 'a@example.invalid', uid: 'u1' }] })

    expect(contracts.table.providerIconPlacement).toBe('no-icons')
    expect(contracts.table.providerIconLabels).toBe('no-icons')
  })

  it('translated paginator aria-labels are not explained away as translation: on this page it is a real change', () => {
    const { contracts } = probe({ prevLabel: '이전 페이지', nextLabel: '다음 페이지' })

    expect(contracts.paginator).toMatchObject({
      prevButtonCount: 0,
      nextButtonCount: 0,
      buttonCount: 2,
      buttonLabelLanguage: 'non-english',
      prevAriaDisabledAttr: 'no-button',
    })

    // On the query builder surface this shape would have collapsed into 'because of a translation, treat this run as
    // invalid'. The labels of this page were English in the Korean, German and Japanese consoles too.
    expect(diagnoseHints(contracts, 'auth').some((hint) => hint.includes('because of a translation'))).toBe(false)
    expect(diagnoseHints(contracts, 'firestore').some((hint) => hint.includes('because of a translation'))).toBe(true)
  })

  it('when aria-disabled disappears and disabled appears, it names that migration', () => {
    const { contracts } = probe({ usePlainDisabled: true })

    expect(contracts.paginator.prevAriaDisabledAttr).toBe('absent')
    expect(contracts.paginator.prevDisabledAttr).toBe('present')
  })

  it('when only the class of the range label changes, it says that the element is still there', () => {
    const { contracts } = probe({ rangeLabelClass: 'mat-mdc-paginator-range-label-v2' })

    expect(contracts.rangeLabel).toEqual({ count: 0, anyRangeLabelLike: true, separator: 'absent', parses: false })
    expect(diagnoseHints(contracts, 'auth')).toContain(
      'The range label element is still there and only its class name changed. Fixing PAGE_RANGE_SELECTOR in util.ts is enough.',
    )
  })

  it('says that a label without a total does not parse (what Material draws at length 0 is this shape too)', () => {
    expect(probe({ rangeLabelText: '0 of 0' }).contracts.rangeLabel).toMatchObject({
      separator: 'of-word',
      parses: false,
    })
    expect(probe({ rangeLabelText: '1 – 50' }).contracts.rangeLabel.parses).toBe(false)
  })

  it('when accounts:query comes through fetch, initiatorTypes shows it and a top-priority hint is added', () => {
    const { contracts } = probe({}, {}, [{ name: accountsQuery(), initiatorType: 'fetch' }])

    expect(contracts.accountsQuery).toEqual({
      status: 'observed',
      sawHost: true,
      sawPath: true,
      initiatorTypes: ['fetch'],
    })
    expect(diagnoseHints(contracts, 'auth').some((hint) => hint.includes('The fetch branch'))).toBe(true)
  })

  it('when accounts:query goes to another host, the path is seen but initiatorTypes is empty, and it says that the host changed', () => {
    const { contracts } = probe({}, {}, [
      { name: accountsQuery('demo-proj', 'identitytoolkit.googleapis.com'), initiatorType: 'xmlhttprequest' },
    ])

    expect(contracts.accountsQuery).toEqual({ status: 'observed', sawHost: false, sawPath: true, initiatorTypes: [] })
    expect(diagnoseHints(contracts, 'auth').some((hint) => hint.includes('ACCOUNTS_QUERY_HOST'))).toBe(true)
  })

  it('a tenant path does not count as accounts:query: auth.interceptor.ts does not accept that path', () => {
    const { contracts, observed } = probe({}, {}, [
      {
        name: 'https://identitytoolkit.clients6.google.com/v1/projects/demo-proj/tenants/t-1/accounts:query',
        initiatorType: 'xmlhttprequest',
      },
    ])

    expect(contracts.accountsQuery).toEqual({ status: 'observed', sawHost: true, sawPath: false, initiatorTypes: [] })
    expect(observed.identitytoolkitPaths).toEqual(['/v1/projects/{project}/tenants/{tenant}/accounts:query'])
  })

  it('empty resource timing is no-entries, not a failure', () => {
    const { contracts } = probe({}, {}, [])

    expect(contracts.accountsQuery).toEqual({
      status: 'no-entries',
      sawHost: false,
      sawPath: false,
      initiatorTypes: [],
    })
    expect(diagnoseHints(contracts, 'auth')).toEqual([
      'Resource timing is empty. Read everything about accounts:query as not checked.',
    ])
  })

  it('when the extension is not loaded, it says this is not a Google change', () => {
    const { contracts } = probe({}, { mounted: false, interceptorScript: false, fetchPatched: false })

    expect(contracts.extension).toEqual({ fetchPatched: false, xhrPatched: false, interceptorScriptTag: false })
    expect(diagnoseHints(contracts, 'auth').some((hint) => hint.includes('web-ext'))).toBe(true)
    // A host that is missing because there is no extension is not misdiagnosed as "look at the product's gate".
    expect(diagnoseHints(contracts, 'auth').some((hint) => hint.includes('auth/checkAndRender.tsx'))).toBe(false)
  })

  it('when one host CSS variable is renamed, only that name comes out', () => {
    const renamed = HOST_VAR_NAMES.filter((name) => name !== '--theme-color-primary')
    const { contracts } = probe({}, { cssVarNames: renamed })

    expect(contracts.cssVars.missingNames).toEqual(['--theme-color-primary'])
  })

  it('shows it when the Firestore app is attached to this page: the two gates got mixed up', () => {
    expect(probe({ firestoreApp: true }).contracts.mount.firestoreAppCount).toBe(1)
  })

  it('records that another Authentication tab does not pass the product gate', () => {
    setHref(`${CONSOLE_ORIGIN}/project/demo-proj/authentication/providers`)
    renderFakeUsersPage()
    applyExtension()

    expect(probeAuthUsersContract(HOST_VAR_NAMES).contracts.urlGate).toEqual({
      hostIsFirebaseConsole: true,
      passesProductGate: false,
      pathTemplate: '/project/{project}/authentication/{seg}',
    })
  })
})

describe('runs the same after being serialized', () => {
  it('captures nothing from the outer scope', () => {
    setHref(`${CONSOLE_ORIGIN}${USERS_PATH}`)
    stubResources(REAL_LIKE_ENTRIES)
    renderFakeUsersPage()
    applyExtension()

    // An expression of the same shape as the one the runner (evaluateInPage) sends to the page. If the probe captured
    // the module scope, it would die here with a ReferenceError.
    const expression = `return (${probeAuthUsersContract.toString()})(${JSON.stringify(HOST_VAR_NAMES)})`
    const rebuilt = new Function(expression)()

    expect(rebuilt).toEqual(probeAuthUsersContract(HOST_VAR_NAMES))
    expect(rebuilt.contracts.table.disabledBadge).toBe('wrapper-child-in-identifier')
  })

  it('the returned value survives a JSON round trip', () => {
    const result = probeFixture()

    expect(JSON.parse(JSON.stringify(result))).toEqual(result)
  })
})

describe('no value of an end user is left anywhere', () => {
  it('real fixture: no email, UID, display name, header text, row count or label number is in contracts or in observed', () => {
    // The fixture is 17 seeded users (51–67 of 67). Every email is @fx-seed.invalid and every UID is fx-seed-*.
    setHref(`${CONSOLE_ORIGIN}/project/secret-proj-123/authentication/users?hl=ko`)
    document.title = 'secret-proj-123 – Authentication – Firebase Console'
    stubResources([
      { name: accountsQuery('secret-proj-123'), initiatorType: 'xmlhttprequest' },
      {
        name: 'https://identitytoolkit.clients6.google.com/v2/projects/secret-proj-123/config?key=AIzaFAKEKEY',
        initiatorType: 'xmlhttprequest',
      },
    ])
    document.body.innerHTML = readFixture('users-page2.ko.html')
    // An OIDC name that the project owner made up. It is ASCII, but it is a value.
    document.querySelector('auth-provider-icon')?.setAttribute('aria-label', 'oidc.acme-secret-idp')
    applyExtension({ cssVarNames: ['--theme-color-primary'] })

    const serialized = JSON.stringify(probeAuthUsersContract(['--theme-color-primary']))

    for (const leak of [
      '@',
      'fx-seed',
      'secret-proj-123',
      'AIzaFAKEKEY',
      'oidc.acme',
      '식별자',
      '사용 중지됨',
      'Firebase Console',
      // Only the names of the parameters stay. The 'ko' of documentLang is the language of the console, so it is right
      // that it stays (it is not a user's value).
      'hl=ko',
    ]) {
      expect(serialized, leak).not.toContain(leak)
    }

    // The row count (17), the range (51–67) and the total (67). They tell how many users there are.
    expect(serialized).not.toMatch(/\b(17|51|67)\b/)
  })

  it('synthetic page: emails in the aria-labels of row buttons and in the search box do not leak either', () => {
    const serialized = JSON.stringify(
      probe({ rows: [{ identifier: 'carol@example.invalid', uid: 'uid-carol-9', providers: ['Email'] }] }),
    )

    expect(serialized).not.toContain('example.invalid')
    expect(serialized).not.toContain('uid-carol')
    expect(serialized).not.toContain('demo-proj')
  })

  it('observed has no row count, unlike bodyRowCount in console-probe.mjs', () => {
    const { observed } = probeFixture()

    expect(observed.bodyRowCount).toBeUndefined()
    expect(observed.urlParamNames).toEqual(['hl'])
    expect(observed.accountsQueryEntryCount).toBe(2)
    expect(observed.bridgeCheck).toBe('skipped')
    // The fixture is three elements cut out and put together, so the parent of the paginator is body. In the real
    // console (measured 2026-09-30) it is user-paginator, and the synthetic page has that shape.
    expect(observed.paginatorParentTag).toBe('body')
    expect(probe().observed.paginatorParentTag).toBe('user-paginator')
  })
})

describe("the harness's gate picks the same URLs as the product's gate", () => {
  // Picking a tab that the product (isAuthUsersPage in auth/checkAndRender.tsx) would not attach to and reporting "the
  // contract is broken" is the worst false positive. The table has the same shape as the one in
  // test/checkAndRenderAuthUsers.gate.test.ts.
  const PROJECT = `${CONSOLE_ORIGIN}/project/firexport-test`
  const URLS = [
    `${PROJECT}/authentication/users`,
    `${PROJECT}/authentication/users?hl=en`,
    `${CONSOLE_ORIGIN}/u/1/project/firexport-test/authentication/users`,
    `${PROJECT}/authentication/users/details`,
    `${PROJECT}/authentication/providers`,
    `${PROJECT}/authentication/settings`,
    `${PROJECT}/authentication`,
    `${PROJECT}/firestore/databases/-default-/data?view=query-view`,
    `${PROJECT}/overview`,
    `${PROJECT}/authentication/usersX`,
    'https://example.com/project/p/authentication/users',
    'https://console.cloud.google.com/project/p/authentication/users',
    `${CONSOLE_ORIGIN}/project//authentication/users`,
    `${CONSOLE_ORIGIN}/authentication/users`,
  ]

  it.each(URLS)('%s', async (href) => {
    const { isAuthUsersPage } = await import('../entrypoints/app.content/auth/checkAndRender')
    const expected = isAuthUsersPage(new URL(href))

    expect(passesAuthUsersGate(href)).toBe(expected)
    // AUTH_USERS_URL_RULE is the rule that requireEnv applies to FIREXPORT_CONSOLE_URL. It has to be the same function.
    expect(AUTH_USERS_URL_RULE.accepts(href)).toBe(expected)

    // The probe inside the page uses the same expression (happy-dom goes to that URL only when it is the console host).
    if (new URL(href).host === 'console.firebase.google.com') {
      setHref(href)
      expect(probeAuthUsersContract([]).contracts.urlGate.passesProductGate).toBe(expected)
    }
  })

  it('is false for something that is not a URL', () => {
    expect(passesAuthUsersGate('not a url')).toBe(false)
  })
})

describe('the surface argument', () => {
  it('defaults to firestore: the old command still does what it did', () => {
    expect(parseSnapshotArgs([])).toEqual({
      ok: true,
      options: { write: false, json: false, surface: 'firestore' },
      reason: null,
    })
    expect(parseSnapshotArgs(['--write', '--json']).options).toEqual({ write: true, json: true, surface: 'firestore' })
  })

  it('accepts both --surface auth and --surface=auth', () => {
    // pnpm console:snapshot --surface auth arrives with --write in front (package.json).
    expect(parseSnapshotArgs(['--write', '--surface', 'auth']).options).toEqual({
      write: true,
      json: false,
      surface: 'auth',
    })
    expect(parseSnapshotArgs(['--surface=auth', '--json']).options).toEqual({
      write: false,
      json: true,
      surface: 'auth',
    })
  })

  it('rejects an unknown surface, --surface without a value and an unknown option (the runner turns this into BAD_ARGS)', () => {
    for (const argv of [
      ['--surface', 'storage'],
      ['--surface'],
      ['--surface=toString'],
      ['--surface', '__proto__'],
      ['--frobnicate'],
    ]) {
      const parsed = parseSnapshotArgs(argv)

      expect(parsed.ok, argv.join(' ')).toBe(false)
      expect(parsed.reason).toBeTruthy()
    }
  })

  it('the rejection message does not carry a line break from the user as it is', () => {
    const parsed = parseSnapshotArgs(['--surface', 'auth\nfake line'])

    expect(parsed.ok).toBe(false)
    expect(parsed.reason?.split('\n')).toHaveLength(2)
  })

  it('every surface has a baseline file, and Biome does not cover it', () => {
    // The runner writes with JSON.stringify(…, null, 2) while Biome folds short arrays onto one line. If the file were
    // covered, the first --write would break pnpm check.
    const includes: string[] = JSON.parse(readFileSync(join(process.cwd(), 'biome.json'), 'utf-8')).files.includes

    for (const [surface, { baselineFile }] of Object.entries(SNAPSHOT_SURFACES)) {
      expect(existsSync(join(process.cwd(), 'scripts', baselineFile)), surface).toBe(true)
      expect(includes, surface).toContain(`!scripts/${baselineFile}`)
    }

    expect(Object.keys(SNAPSHOT_SURFACES).sort()).toEqual(['auth', 'firestore'])
  })
})

describe('the Authentication baseline and exit codes', () => {
  const committed = JSON.parse(
    readFileSync(join(process.cwd(), 'scripts', SNAPSHOT_SURFACES.auth.baselineFile), 'utf-8'),
  )

  it('the committed baseline is either a skeleton or a real snapshot with every value filled in', () => {
    expect(typeof committed).toBe('object')
    expect(committed).not.toBeNull()

    if (!isUninitializedBaseline(committed)) {
      expect(findEmptyContractKeys(committed.contracts)).toEqual([])
      expect(committed.environment?.surface).toBe('auth')
    }
  })

  it("a filled baseline has the same keys as the current probe: changing the probe's keys requires a new snapshot", () => {
    // When this turns red, the contracts keys of console-auth-probe.mjs and the baseline have diverged. Left alone, the
    // next console:check reports the added and removed keys as drift (exit 1, "Google changed something"). Take a new
    // snapshot with `pnpm console:snapshot --surface auth` and read the diff.
    if (isUninitializedBaseline(committed)) {
      return
    }

    expect(Object.keys(flattenContracts(committed.contracts)).sort()).toEqual(
      Object.keys(flattenContracts(probe().contracts)).sort(),
    )
  })

  it('refuses to compare without a baseline and points to the command of this surface', () => {
    const decision = decideReport({
      snapshot: { contracts: probe().contracts },
      baseline: { uninitialized: true },
      write: false,
      surface: 'auth',
    })

    expect(decision.code).toBe(3)
    expect(decision.writeBaseline).toBe(false)
    expect(decision.lines).toContain('Capture it once first: pnpm console:snapshot --surface auth   (--write)')
  })

  it('the guidance of the query builder surface is unchanged', () => {
    const decision = decideReport({ snapshot: { contracts: probe().contracts }, baseline: null, write: false })

    expect(decision.lines).toContain('Capture it once first: pnpm console:snapshot   (--write)')
  })

  it('does not write a baseline from a run where the extension was not loaded (exit 2)', () => {
    const snapshot = {
      contracts: probe({}, { mounted: false, interceptorScript: false, fetchPatched: false }).contracts,
    }

    for (const write of [true, false]) {
      const decision = decideReport({ snapshot, baseline: null, write, surface: 'auth' })

      expect(decision.code).toBe(2)
      expect(decision.writeBaseline).toBe(false)
    }
  })

  it('a match is exit 0 and also says what green does not prove on this surface', () => {
    const snapshot = { contracts: probe().contracts }
    const decision = decideReport({
      snapshot,
      baseline: { contracts: snapshot.contracts },
      write: false,
      surface: 'auth',
    })

    expect(decision.code).toBe(0)
    expect(decision.lines.join('\n')).toContain('authUsersProject·authUsers')
    expect(decision.lines.join('\n')).toContain('disabledBadge')
  })

  it('drift is exit 1 and names each key that moved on its own line', () => {
    const baseline = { contracts: probe().contracts }
    const snapshot = { contracts: probe({ anchorTestId: 'refresh-users-button' }).contracts }
    const decision = decideReport({ snapshot, baseline, write: false, surface: 'auth' })

    expect(decision.code).toBe(1)
    expect(decision.lines).toContain('  ~ anchor.count: 1 → 0')
    expect(decision.lines).toContain('  ~ mount.hostCount: 1 → 0')
    expect(decision.lines.some((line) => line.includes('reload-user-button'))).toBe(true)
  })

  it('with a baseline taken from a page 1 without a badge, a disabled user who moves up to page 1 changes only that one line', () => {
    // Google did not change anything here; the data of that project did. A baseline is tied to the one screen it was
    // taken from.
    const baseline = probe({ rows: DEFAULT_ROWS.map((row) => ({ ...row, disabled: false })) }).contracts
    const observed = probe().contracts

    expect(formatDiffLines(diffContracts(baseline, observed))).toEqual([
      '  ~ table.disabledBadge: "no-chips" → "wrapper-child-in-identifier"',
    ])
  })
})

describe('requireEnv: the URL rule of each surface', () => {
  const KEYS = ['FIREXPORT_DEV_CDP_PORT', 'FIREXPORT_CONSOLE_URL']

  beforeEach(() => {
    const saved: { [key: string]: string | undefined } = {}

    for (const key of KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }

    return () => {
      for (const key of KEYS) {
        if (saved[key] === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = saved[key]
        }
      }
    }
  })

  it('with the auth rule, accepts the address of the users page', () => {
    process.env.FIREXPORT_CONSOLE_URL = `${CONSOLE_ORIGIN}/project/firexport-test/authentication/users?hl=ko`

    expect(requireEnv({ urlRule: AUTH_USERS_URL_RULE }).consoleUrl).toBe(process.env.FIREXPORT_CONSOLE_URL)
  })

  it('with the auth rule, rejects the address of the query builder', () => {
    process.env.FIREXPORT_CONSOLE_URL = `${CONSOLE_ORIGIN}/project/p/firestore/databases/-default-/data?view=query-view`

    expect(() => requireEnv({ urlRule: AUTH_USERS_URL_RULE })).toThrow(/the Authentication > Users gate/)
  })

  it('without a rule, it is still the gate of the query builder: the address of the users page is rejected loudly', () => {
    process.env.FIREXPORT_CONSOLE_URL = `${CONSOLE_ORIGIN}/project/p/authentication/users`

    expect(() => requireEnv()).toThrow(/mount gate/)
    expect(() => requireEnv({ urlRule: undefined })).toThrow(/mount gate/)
  })
})

describe('pickAuthUsersTarget: picking the users tab from the DevTools list', () => {
  // This is the HTTP half (the fetch that devtoolsHttp calls is replaced). The WebSocket half cannot be proven here.
  const USERS = `${CONSOLE_ORIGIN}/project/firexport-test/authentication/users`
  const page = (url: string, id: string, ws = true) => ({
    type: 'page',
    id,
    url,
    ...(ws ? { webSocketDebuggerUrl: `ws://127.0.0.1:9333/devtools/page/${id}` } : {}),
  })

  function stubList(targets: unknown[]) {
    vi.spyOn(globalThis, 'fetch').mockImplementation((async () => new Response(JSON.stringify(targets))) as any)
  }

  async function codeOf(promise: Promise<unknown>) {
    try {
      await promise
    } catch (e) {
      return e instanceof HarnessError ? e.code : String(e)
    }

    return 'resolved'
  }

  it('among several tabs with the same path, picks the one whose whole address matches, and does not say it could not tell them apart', async () => {
    // Measured in the real console (2026-09-30): the user's tab and the tab an agent opened with /json/new were both
    // the users page of the same project. The path cannot tell them apart.
    stubList([
      page(USERS, 'human'),
      page(`${USERS}?hl=ko`, 'mine'),
      page(`${CONSOLE_ORIGIN}/project/firexport-test/overview`, 'other'),
    ])

    const { target, warnings } = await pickAuthUsersTarget(9333, `${USERS}?hl=ko`)

    expect((target as any).id).toBe('mine')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('There are 2 Users tabs')
  })

  it('when neither the address nor the path leaves a single tab, uses the first one and warns that it could not tell them apart', async () => {
    stubList([page(USERS, 'first'), page(USERS, 'second')])

    const { target, warnings } = await pickAuthUsersTarget(9333, null)

    expect((target as any).id).toBe('first')
    expect(warnings.some((line) => line.includes('Could not tell which tab'))).toBe(true)
  })

  it('no users tab is WRONG_VIEW, a sign-in page is SESSION_EXPIRED, and no console tab is NO_CONSOLE_TAB', async () => {
    stubList([page(`${CONSOLE_ORIGIN}/project/p/firestore/databases/-default-/data?view=query-view`, 'fs')])
    expect(await codeOf(pickAuthUsersTarget(9333, null))).toBe('WRONG_VIEW')

    stubList([page('https://accounts.google.com/signin', 'login')])
    expect(await codeOf(pickAuthUsersTarget(9333, null))).toBe('SESSION_EXPIRED')

    stubList([page('about:blank', 'blank')])
    expect(await codeOf(pickAuthUsersTarget(9333, null))).toBe('NO_CONSOLE_TAB')
  })

  it('a tab with DevTools attached (no webSocketDebuggerUrl) is DEVTOOLS_ATTACHED', async () => {
    stubList([page(USERS, 'attached', false)])

    expect(await codeOf(pickAuthUsersTarget(9333, null))).toBe('DEVTOOLS_ATTACHED')
  })
})

describe('waitForAuthUsersView: waiting until the page is ready', () => {
  // Runs the expression as it is in happy-dom instead of over CDP (the `(fn)(null)` that evaluateInPage sends). The
  // clock is fake.
  const cdp = {
    send: async (_method: string, params: any) => ({
      result: { value: JSON.parse(JSON.stringify(new Function(`return ${params.expression}`)())) },
    }),
    close() {},
  }

  function settle(promise: Promise<unknown>) {
    return promise.then(
      (value) => ({ value, code: null as string | null }),
      (e) => ({ value: null, code: e instanceof HarnessError ? e.code : String(e) }),
    )
  }

  beforeEach(() => {
    vi.useFakeTimers()

    return () => {
      vi.useRealTimers()
    }
  })

  it('returns at once when the table, a label with a total, the anchor and the host are all there', async () => {
    setHref(`${CONSOLE_ORIGIN}${USERS_PATH}`)
    renderFakeUsersPage()
    applyExtension()

    const result = await settle(waitForAuthUsersView(cdp))

    expect(result.code).toBeNull()
    expect(result.value).toMatchObject({
      rows: 4,
      rangeLabel: true,
      rangeLabelHasTotal: true,
      anchor: true,
      host: true,
    })
  })

  it('while the label is still `0 of 0`, waits for the total (the race seen in the German console on 2026-09-30)', async () => {
    setHref(`${CONSOLE_ORIGIN}${USERS_PATH}`)
    renderFakeUsersPage({ rangeLabelText: '0 of 0' })
    applyExtension()

    const pending = settle(waitForAuthUsersView(cdp))

    await vi.advanceTimersByTimeAsync(1_000)
    ;(document.querySelector('.mat-mdc-paginator-range-label') as HTMLElement).textContent = '1 – 4 of 4'
    await vi.advanceTimersByTimeAsync(500)

    const result = await pending

    expect(result.value).toMatchObject({ rangeLabelHasTotal: true })
  })

  it('returns after the grace period even if the host is never attached: it does not fail here but lets the probe tell', async () => {
    setHref(`${CONSOLE_ORIGIN}${USERS_PATH}`)
    renderFakeUsersPage()
    applyExtension({ mounted: false })

    const pending = settle(waitForAuthUsersView(cdp))

    await vi.advanceTimersByTimeAsync(11_000)

    const result = await pending

    expect(result.code).toBeNull()
    expect(result.value).toMatchObject({ rows: 4, host: false })
  })

  it('a newly opened tab at about:blank has not left the console, it has not arrived yet', async () => {
    setHref('about:blank')

    const pending = settle(waitForAuthUsersView(cdp))

    await vi.advanceTimersByTimeAsync(1_000)
    setHref(`${CONSOLE_ORIGIN}${USERS_PATH}`)
    renderFakeUsersPage()
    applyExtension()
    await vi.advanceTimersByTimeAsync(500)

    expect((await pending).code).toBeNull()
  })

  it('an address outside the console is NAVIGATED_AWAY, and a table that is never drawn is NOT_READY (both exit 2)', async () => {
    setHref('https://accounts.google.com/signin')
    expect((await settle(waitForAuthUsersView(cdp))).code).toBe('NAVIGATED_AWAY')

    setHref(`${CONSOLE_ORIGIN}${USERS_PATH}`)
    document.body.innerHTML = '<user-search-bar></user-search-bar>'

    const pending = settle(waitForAuthUsersView(cdp))

    await vi.advanceTimersByTimeAsync(61_000)

    expect((await pending).code).toBe('NOT_READY')
  })
})
