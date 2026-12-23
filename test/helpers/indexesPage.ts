// Harness for tests of the Firestore > Indexes page (2026-09-30). It is a helper, not a test file: vitest collects only
// *.test.*. Used by test/indexesPage.test.ts, test/indexesApp.test.tsx and test/checkAndRenderIndexes.gate.test.ts.
//
// The model is reduced from what was measured (2026-09-30, Chrome 154, `firexport-test`, English and Korean consoles;
// see the header comment of indexes/page.ts). Things are found by tag and class (`indexes`,
// `mat-button-toggle.single-field-toggle`, `composite-container`, `fire-card-action-bar > .fire-card-action-bar`,
// `.table-actions`, `table.indexes-table`, `f7e-exemptions-list`, `table#exemptions-table`, `tr.data-row`,
// `td.cdk-column-*`, `span.field`, `mat-icon.field-icon`, `mat-icon.enabled-icon`, `span.field-path`,
// `button.status-button`, `f7e-status-icon`, `span.no-changes-label`, `mat-paginator` and the classes, `aria-disabled`
// and label of its buttons), so that nesting is as in the real console and the rest (Angular attributes, ripples, the
// SVG of the spinner, the actions menu) is left out.
//
// **What differs per database** (seen in the real console the same day):
// - Standard (`(default)`): there is a manual/automatic toggle row at the top of the page. The composite indexes table
//   has a `queryScope` cell and lists `__name__`.
// - Enterprise Native (`enterprise`): **no toggle row** (only `indexes > div.indexes > div > composite-container`). The
//   table also has the cells `density`, `unique` and `name`.
// - MongoDB compatible (`mongo`): no toggle row, and the cells are `collectionId`, `fieldsIndexed`, `density`,
//   `multikey`, `unique`, `name`, `indexId`, `info`, `status` and `actions`. **There is no `queryScope` cell**, and
//   `multikey` and `unique` are a `mat-icon.enabled-icon` 'check' when true.
//
// The paginator imitates **the measured page turn**: a press replaces the rows of the same `tbody` **on the spot
// (synchronously)** and updates the label and the `aria-disabled` of the buttons. There is no request.
// `paging: 'async'` changes them after 50ms, and `'stuck'` never does (to test the guard of the walk). The paginator of
// composite indexes has first and last buttons, and the one of exemptions does not (measured).
//
// **What this does not prove:** that the console has exactly this shape. In particular, the cells of the Enterprise and
// MongoDB compatible tables (`density`, `multikey`, `unique`, `name`) are copied from notes taken in the real console
// (the cell classes and the check icon), without a DOM dump, so the nesting inside those cells (whether the icon is
// directly below the cell) is a guess of this model.

export type Lang = 'en' | 'ko'

type FieldMode = 'asc' | 'desc' | 'array' | { vector: number }

/** One row of the composite indexes table. */
export type FakeIndexRow = {
  collectionGroup: string
  fields: Array<[fieldPath: string, mode: FieldMode]>
  scope?: 'collection' | 'group'
  id: string
  status?: 'enabled' | 'building'
  /** Enterprise table: the check of the "Sparse" cell. */
  sparse?: boolean
  /** MongoDB compatible table: the check of the "Multikey" cell. */
  multikey?: boolean
  /**
   * Enterprise table: the unique cell. `true` gives a check icon (as measured in the MongoDB compatible table), a
   * string gives that text, and without a value the cell is empty.
   */
  unique?: string | boolean
  /** Enterprise table: the text of the name cell. */
  name?: string
}

/**
 * The inside of a cell that holds only a check icon (`density`, `multikey`, `unique`): `mat-icon.enabled-icon` 'check'
 * when true, otherwise empty (measured).
 */
function checkHtml(on: boolean | undefined): string {
  return on
    ? '<mat-icon class="mat-icon notranslate enabled-icon google-symbols" aria-label="Enabled" role="img">check</mat-icon>'
    : ''
}

type ScopeButton =
  | { mode: 'asc' | 'desc' | 'array'; status: 'enabled' | 'disabled' | 'creating' }
  | { unchanged: number }

/** One row of the exemptions table. A scope cell is either "no changes" or a list of buttons. */
export type FakeExemptionRow = {
  collectionGroup: string
  fieldPath: string
  collection: 'no-changes' | ScopeButton[]
  group: 'no-changes' | ScopeButton[]
}

const WORDS = {
  en: {
    asc: 'Ascending',
    desc: 'Descending',
    array: 'Arrays',
    vector: (dimension: number) => `Vector<${dimension}>`,
    collection: 'Collection',
    group: 'Collection group',
    enabled: 'Enabled',
    building: 'Building...',
    noChanges: 'No changes from automatic index settings',
    manual: 'Manual',
    automatic: 'Automatic',
    nav: { first: 'First page', previous: 'Previous page', next: 'Next page', last: 'Last page' },
    range: (start: number, end: number, total: number) => ` ${start} – ${end} of ${total} `,
  },
  ko: {
    asc: '오름차순',
    desc: '내림차순',
    array: '배열',
    vector: (dimension: number) => `벡터<${dimension}>`,
    collection: '컬렉션',
    group: '컬렉션 그룹',
    enabled: '사용 설정됨',
    building: '빌드 중...',
    noChanges: '자동 색인 설정 변경사항 없음',
    manual: '수동',
    automatic: '자동',
    nav: { first: '첫 페이지', previous: '이전 페이지', next: '다음 페이지', last: '마지막 페이지' },
    range: (start: number, end: number, total: number) => ` ${start}~${end}/${total} `,
  },
} as const

const LIGATURE = { asc: 'arrow_upward', desc: 'arrow_downward', array: 'data_array', vector: 'polyline' } as const

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function td(column: string, inner: string): string {
  return `<td class="mat-mdc-cell mdc-data-table__cell cdk-cell cdk-column-${column} mat-column-${column}" role="cell">${inner}</td>`
}

function th(column: string, text: string): string {
  return `<th class="mat-mdc-header-cell mdc-data-table__header-cell cdk-header-cell cdk-column-${column} mat-column-${column}" role="columnheader">${text}</th>`
}

function fieldHtml([fieldPath, mode]: [string, FieldMode], lang: Lang, ariaLabel: boolean): string {
  const words = WORDS[lang]
  const [ligature, label] =
    typeof mode === 'object' ? [LIGATURE.vector, words.vector(mode.vector)] : [LIGATURE[mode], words[mode]]
  const aria = ariaLabel ? ` aria-label="${escapeHtml(label)}"` : ''

  return (
    '<span class="field ng-star-inserted"><div class="field-icon-wrapper">' +
    `<mat-icon class="mat-icon notranslate mat-mdc-tooltip-trigger field-icon google-symbols"${aria} role="img">${ligature}</mat-icon>` +
    `</div><span class="field-path"> ${escapeHtml(fieldPath)} </span></span>`
  )
}

/** One row of the composite indexes table. As in the real console, the cell text has template whitespace. */
export function indexRowHtml(
  row: FakeIndexRow,
  {
    lang = 'en',
    enterprise = false,
    mongo = false,
    ariaLabel = true,
  }: { lang?: Lang; enterprise?: boolean; mongo?: boolean; ariaLabel?: boolean } = {},
): string {
  const words = WORDS[lang]
  const status = row.status === 'building' ? words.building : words.enabled
  const unique = typeof row.unique === 'string' ? ` ${escapeHtml(row.unique)} ` : checkHtml(row.unique)

  return (
    '<tr class="mat-mdc-row mdc-data-table__row cdk-row fire-table-row data-row" role="row">' +
    td('collectionId', ` ${escapeHtml(row.collectionGroup)} `) +
    td(
      'fieldsIndexed',
      `<f7e-index-fields><div class="fields-container">${row.fields.map((field) => fieldHtml(field, lang, ariaLabel)).join('')}</div></f7e-index-fields>`,
    ) +
    // The MongoDB compatible table has no `queryScope` cell (measured).
    (mongo ? '' : td('queryScope', ` ${row.scope === 'group' ? words.group : words.collection} `)) +
    (enterprise || mongo
      ? td('density', checkHtml(row.sparse)) +
        (mongo ? td('multikey', checkHtml(row.multikey)) : '') +
        td('unique', unique) +
        td('name', ` ${escapeHtml(row.name ?? '')} `)
      : '') +
    td('indexId', ` ${escapeHtml(row.id)} `) +
    td('info', '<mat-progress-bar role="progressbar"></mat-progress-bar>') +
    td('status', `<span class="ng-star-inserted"><span>${status}</span></span>`) +
    td(
      'actions',
      '<button class="mat-mdc-icon-button indexes-actions" aria-label="Menu"><mat-icon class="mat-icon">more_vert</mat-icon></button>',
    ) +
    '</tr>'
  )
}

function scopeHtml(scope: FakeExemptionRow['collection'], lang: Lang): string {
  const words = WORDS[lang]

  if (scope === 'no-changes') {
    return `<span class="no-changes-label ng-star-inserted">${words.noChanges}</span>`
  }

  return scope
    .map((button) => {
      if ('unchanged' in button) {
        // Measured: it is English in a Korean console too.
        return `<div class="ng-star-inserted"><button class="mdc-button mat-mdc-button-base status-button mat-mdc-button mat-secondary"><span class="mdc-button__label">+ ${button.unchanged} unchanged</span></button></div>`
      }

      const icon =
        button.status === 'creating'
          ? '<fire-spinner class="no-scrim fire-spinner-inline"><mat-spinner role="progressbar"><svg></svg></mat-spinner></fire-spinner>'
          : `<mat-icon class="mat-icon notranslate google-symbols" role="img">${button.status === 'enabled' ? 'check' : 'not_interested'}</mat-icon>`

      return (
        '<button class="mdc-button mat-mdc-button-base status-button mat-mdc-button mat-unthemed">' +
        `<span class="mdc-button__label"><f7e-status-icon class="${button.status}">${icon}</f7e-status-icon> ${words[button.mode]} </span></button>`
      )
    })
    .join('')
}

/** One row of the exemptions table. */
export function exemptionRowHtml(row: FakeExemptionRow, lang: Lang = 'en'): string {
  return (
    '<tr class="mat-mdc-row mdc-data-table__row cdk-row fire-table-row data-row" role="row">' +
    td('collectionId', `<span class="ellipsis">${escapeHtml(row.collectionGroup)}</span>`) +
    td('fieldPath', `<span class="ellipsis">${escapeHtml(row.fieldPath)}</span>`) +
    td('collectionScope', scopeHtml(row.collection, lang)) +
    td('collectionGroupScope', scopeHtml(row.group, lang)) +
    td(
      'actions',
      '<div class="f7e-exemptions-table-actions-menu"><button class="f7e-indexes-actions" aria-label="Menu"><mat-icon>more_vert</mat-icon></button></div>',
    ) +
    '</tr>'
  )
}

function paginatorHtml(lang: Lang, firstLast: boolean): string {
  const nav = WORDS[lang].nav
  const button = (kind: keyof typeof nav) =>
    `<button class="mdc-icon-button mat-mdc-icon-button mat-mdc-button-base mat-mdc-tooltip-trigger mat-mdc-paginator-navigation-${kind}" aria-label="${nav[kind]}"><svg class="mat-mdc-paginator-icon"></svg></button>`

  return (
    '<mat-paginator class="mat-mdc-paginator" role="group"><div class="mat-mdc-paginator-outer-container"><div class="mat-mdc-paginator-container">' +
    '<div class="mat-mdc-paginator-page-size"><div class="mat-mdc-paginator-page-size-label">Items per page:</div></div>' +
    '<div class="mat-mdc-paginator-range-actions"><div class="mat-mdc-paginator-range-label" role="status"></div>' +
    (firstLast ? button('first') : '') +
    button('previous') +
    button('next') +
    (firstLast ? button('last') : '') +
    '</div></div></div></mat-paginator>'
  )
}

/**
 * The toggle row: manual and automatic, with `.mat-button-toggle-checked` on the selected side. As in the real console,
 * the box around the toggle has margin-left:auto.
 */
export function indexesToolbarHtml(view: 'composite' | 'field_overrides', lang: Lang = 'en'): string {
  const words = WORDS[lang]
  const checked = (on: boolean) => (on ? ' mat-button-toggle-checked' : '')

  return (
    '<fire-canvas-bar><div class="fire-canvas-bar-container"><div style="margin-left: auto">' +
    '<mat-button-toggle-group class="mat-button-toggle-group fire-popover-trigger" role="radiogroup">' +
    `<mat-button-toggle class="mat-button-toggle${checked(view === 'composite')}" role="presentation"><button><span class="mat-button-toggle-label-content">${words.manual}</span></button></mat-button-toggle>` +
    `<mat-button-toggle class="mat-button-toggle single-field-toggle${checked(view === 'field_overrides')}" role="presentation"><button><span class="mat-button-toggle-label-content">${words.automatic}</span></button></mat-button-toggle>` +
    '</mat-button-toggle-group><fire-cdk-popover class="index-tabs-rename-coachmark-popover"></fire-cdk-popover></div></div></fire-canvas-bar>'
  )
}

function compositeCardHtml(lang: Lang, enterprise: boolean, mongo: boolean, empty: boolean): string {
  if (empty) {
    // The empty state has no table, no paginator and **no action row** (measured).
    return '<composite-container><div class="indexes-zero-state"><p>No composite indexes</p></div></composite-container>'
  }

  const heads =
    th('collectionId', 'Collection ID') +
    th('fieldsIndexed', '<div class="header-with-tooltip"><span>Fields indexed</span></div>') +
    (mongo ? '' : th('queryScope', 'Query scope')) +
    (enterprise || mongo
      ? th('density', 'Sparse') +
        (mongo ? th('multikey', 'Multikey') : '') +
        th('unique', 'Unique') +
        th('name', 'Name')
      : '') +
    th('indexId', 'Index ID') +
    th('info', '') +
    th('status', 'Status') +
    th('actions', '')

  return (
    '<composite-container><mat-card class="mat-mdc-card">' +
    // The action row, the place of Export (as the last child). Measured: `div.flex-spacer` (flex 1 1 0%) and then "Add
    // index" (margin-left 8px, a pill).
    '<fire-card-action-bar><div class="fire-card-action-bar on-grey-theme-container"><div class="flex-spacer"></div><button class="mdc-button mat-primary"><span class="mdc-button__label"><span>Add index</span></span></button></div></fire-card-action-bar>' +
    `<table class="mat-mdc-table mdc-data-table__table cdk-table fire-table indexes-table" role="table"><thead><tr class="mat-mdc-header-row">${heads}</tr></thead><tbody class="mdc-data-table__content"></tbody><tfoot></tfoot></table>` +
    paginatorHtml(lang, true) +
    '</mat-card></composite-container>'
  )
}

function exemptionsCardHtml(lang: Lang, empty: boolean): string {
  const title =
    '<fire-canvas-bar class="card-level"><div class="fire-canvas-bar-container">Exemptions</div></fire-canvas-bar>'
  const settings =
    '<f7e-automatic-settings><mat-card><table><tbody><tr><td>*</td></tr></tbody></table></mat-card></f7e-automatic-settings>'

  if (empty) {
    return `${settings}<f7e-exemptions-list>${title}<div class="exemption-zero-state"><p>No exemptions</p></div></f7e-exemptions-list>`
  }

  const heads =
    th('collectionId', 'Collection ID') +
    th('fieldPath', 'Field Path') +
    th('collectionScope', 'Collection Scope') +
    th('collectionGroupScope', 'Collection Group Scope') +
    th('actions', '<span class="cdk-visually-hidden">Actions</span>')

  return (
    `${settings}<f7e-exemptions-list>${title}<mat-card class="mat-mdc-card"><section class="fire-table-container">` +
    // The action row: the place of Export is the last child of the `.table-actions` inside it. Measured: "Add
    // exemption" has `fire-narrow-only` on it (it is visible on desktop).
    '<fire-card-action-bar><div class="fire-card-action-bar on-grey-theme-container"><div class="table-actions"><button class="mdc-button fire-narrow-only">Add exemption</button></div></div></fire-card-action-bar>' +
    `<table id="exemptions-table" class="mat-mdc-table mdc-data-table__table cdk-table mat-sort fire-table" role="table"><thead><tr class="mat-mdc-header-row">${heads}</tr></thead><tbody class="mdc-data-table__content"></tbody><tfoot></tfoot></table>` +
    paginatorHtml(lang, false) +
    '</section></mat-card></f7e-exemptions-list>'
  )
}

/** The Firestore tab row that the read meter tab gate attaches to. The indexes page has the same row (measured). */
export function featureBarHtml(
  labels = ['Data', 'Rules', 'Indexes', 'Disaster Recovery', 'Usage', 'Query insights'],
): string {
  return (
    '<fire-feature-bar><h2 class="fire-feature-bar-title">Cloud Firestore</h2><fire-feature-bar-tabs><div>' +
    '<nav class="mat-mdc-tab-nav-bar" role="tablist"><div class="mat-mdc-tab-link-container"><div class="mat-mdc-tab-list">' +
    '<div class="mat-mdc-tab-links">' +
    labels.map((label) => `<a class="mat-mdc-tab-link">${label}</a>`).join('') +
    '</div></div></div></nav></div></fire-feature-bar-tabs></fire-feature-bar>'
  )
}

export type IndexesPageOptions = {
  view: 'composite' | 'field_overrides'
  lang?: Lang
  /** The rows of the table on screen. When empty, it is the empty state (no table and no paginator). */
  rows?: FakeIndexRow[] | FakeExemptionRow[]
  /** The number of rows per page. In the real console it is 10 for composite and 25 for exemptions. */
  pageSize?: number
  /** The page at the moment Export was clicked (from 0). */
  startPage?: number
  /** The composite indexes table of Enterprise Native (with three more cells). No toggle row. */
  enterprise?: boolean
  /** The composite indexes table of MongoDB compatible (no `queryScope`, with `multikey`). No toggle row. */
  mongo?: boolean
  /**
   * Whether to draw the manual/automatic toggle row. If omitted, it is drawn only for Standard (measured: Enterprise
   * does not have that row).
   */
  toggle?: boolean
  /** Leaves out the aria-label of the icons (to test the fallback to the ligature). */
  noAriaLabel?: boolean
  /**
   * The page turn: synchronous as measured (`sync`). `async` changes the label, buttons and rows together after 50ms;
   * `label-first` changes the label and `aria-disabled` at once and **only the rows 30ms later** (a common shape of an
   * asynchronous page turn, where the paginator draws its own state first and the rows follow); `stuck` changes
   * nothing.
   */
  paging?: 'sync' | 'async' | 'label-first' | 'stuck'
  /** Draws the tab row for the read meter tab too. */
  featureBar?: boolean
}

/**
 * The HTML of the whole indexes page (the rows of the current page are empty; `mountIndexesPage` fills them in). The
 * gate test uses only this text.
 */
export function indexesPageHtml({
  view,
  lang = 'en',
  rows = [],
  enterprise = false,
  mongo = false,
  toggle = !enterprise && !mongo,
  featureBar = false,
}: IndexesPageOptions): string {
  const empty = rows.length === 0
  const card =
    view === 'composite' ? compositeCardHtml(lang, enterprise, mongo, empty) : exemptionsCardHtml(lang, empty)
  const toolbar = toggle ? `<div class="ng-star-inserted">${indexesToolbarHtml(view, lang)}</div>` : ''

  return (
    (featureBar ? featureBarHtml() : '') +
    `<indexes class="ng-star-inserted"><div class="indexes">${toolbar}<div>${card}</div></div></indexes>`
  )
}

export type IndexesPageControl = {
  /**
   * The order of the buttons pressed (`first`, `previous`, `next`, `last`). Presses on a button that cannot go anywhere
   * are counted too.
   */
  clicks: string[]
  /** The page shown now (from 0). */
  pageIndex: () => number
  /** The number of pages. */
  pageCount: number
}

/**
 * Draws the indexes page into `root` and attaches the paginator. A press replaces the rows of the same `tbody` and
 * updates the label and `aria-disabled` (measured). A button has `aria-disabled="true"` when it cannot go anywhere and
 * `"false"` when it can (there is never a `disabled` attribute; measured).
 */
export function mountIndexesPage(root: HTMLElement, options: IndexesPageOptions): IndexesPageControl {
  const {
    view,
    lang = 'en',
    rows = [],
    enterprise = false,
    mongo = false,
    noAriaLabel = false,
    paging = 'sync',
  } = options
  const pageSize = options.pageSize ?? (view === 'composite' ? 10 : 25)

  root.innerHTML = indexesPageHtml(options)

  const pages: string[][] = []
  const html = rows.map((row) =>
    view === 'composite'
      ? indexRowHtml(row as FakeIndexRow, { lang, enterprise, mongo, ariaLabel: !noAriaLabel })
      : exemptionRowHtml(row as FakeExemptionRow, lang),
  )

  for (let start = 0; start < html.length; start += pageSize) {
    pages.push(html.slice(start, start + pageSize))
  }

  const clicks: string[] = []
  let pageIndex = Math.min(options.startPage ?? 0, Math.max(pages.length - 1, 0))

  const card = root.querySelector(view === 'composite' ? 'composite-container' : 'f7e-exemptions-list') as Element
  const tbody = card.querySelector('tbody')
  const label = card.querySelector('.mat-mdc-paginator-range-label')
  const buttons = {
    first: card.querySelector<HTMLButtonElement>('.mat-mdc-paginator-navigation-first'),
    previous: card.querySelector<HTMLButtonElement>('.mat-mdc-paginator-navigation-previous'),
    next: card.querySelector<HTMLButtonElement>('.mat-mdc-paginator-navigation-next'),
    last: card.querySelector<HTMLButtonElement>('.mat-mdc-paginator-navigation-last'),
  }

  function paintRows() {
    if (tbody) {
      tbody.innerHTML = (pages[pageIndex] ?? []).join('')
    }
  }

  function paintPaginator() {
    if (!tbody) {
      return
    }

    const pageRows = pages[pageIndex] ?? []
    const start = pageIndex * pageSize + 1

    if (label) {
      label.textContent = WORDS[lang].range(start, start + pageRows.length - 1, rows.length)
    }

    const atFirst = pageIndex <= 0
    const atLast = pageIndex >= pages.length - 1

    buttons.first?.setAttribute('aria-disabled', String(atFirst))
    buttons.previous?.setAttribute('aria-disabled', String(atFirst))
    buttons.next?.setAttribute('aria-disabled', String(atLast))
    buttons.last?.setAttribute('aria-disabled', String(atLast))
  }

  function paint() {
    paintRows()
    paintPaginator()
  }

  function go(kind: keyof typeof buttons) {
    clicks.push(kind)

    const target =
      kind === 'first' ? 0 : kind === 'last' ? pages.length - 1 : kind === 'previous' ? pageIndex - 1 : pageIndex + 1

    if (target < 0 || target >= pages.length || target === pageIndex) {
      return
    }

    if (paging === 'stuck') {
      return
    }

    const apply = () => {
      pageIndex = target
      paint()
    }

    if (paging === 'async') {
      setTimeout(apply, 50)
    } else if (paging === 'label-first') {
      pageIndex = target
      paintPaginator()
      setTimeout(paintRows, 30)
    } else {
      apply()
    }
  }

  for (const kind of ['first', 'previous', 'next', 'last'] as const) {
    buttons[kind]?.addEventListener('click', () => go(kind))
  }

  paint()

  return { clicks, pageIndex: () => pageIndex, pageCount: pages.length }
}

/**
 * The 12 composite indexes of the seed's (default), in the order of the console's table (by collection ID). At 10 per
 * page that is two pages (the same reason as for the measured seed).
 */
export const DEFAULT_INDEX_ROWS: FakeIndexRow[] = [
  {
    collectionGroup: 'fx_basic',
    fields: [
      ['status', 'asc'],
      ['__name__', 'desc'],
    ],
    id: 'CICAgJim14AK',
  },
  {
    collectionGroup: 'fx_basic',
    fields: [
      ['status', 'asc'],
      ['total', 'desc'],
      ['__name__', 'desc'],
    ],
    id: 'CICAgOjXh4EK',
  },
  {
    collectionGroup: 'fx_fieldnames',
    fields: [
      ['`a b`', 'asc'],
      ['meta.score', 'desc'],
      ['__name__', 'desc'],
    ],
    id: 'CICAgJj7z4EK',
  },
  {
    collectionGroup: 'fx_group',
    fields: [
      ['kind', 'asc'],
      ['n', 'desc'],
      ['__name__', 'desc'],
    ],
    scope: 'group',
    id: 'CICAgOjXh4EJ',
  },
  {
    collectionGroup: 'fx_idshapes',
    fields: [
      ['k', 'asc'],
      ['v', 'asc'],
      ['__name__', 'asc'],
    ],
    scope: 'group',
    id: 'CICAgJj7z4EJ',
  },
  {
    collectionGroup: 'fx_pagecols',
    fields: [
      ['a', 'asc'],
      ['b', 'asc'],
      ['__name__', 'asc'],
    ],
    id: 'CICAgNiroIEK',
  },
  {
    collectionGroup: 'fx_paging',
    fields: [
      ['n', 'desc'],
      ['createdAt', 'asc'],
      ['__name__', 'asc'],
    ],
    id: 'CICAgJiUpoMJ',
  },
  {
    collectionGroup: 'fx_paging',
    fields: [
      ['n', 'asc'],
      ['createdAt', 'desc'],
      ['__name__', 'desc'],
    ],
    id: 'CICAgNjpgYIK',
  },
  {
    collectionGroup: 'fx_sparse',
    fields: [
      ['x', 'asc'],
      ['y', 'desc'],
      ['__name__', 'desc'],
    ],
    id: 'CICAgOjXh4EL',
  },
  {
    collectionGroup: 'fx_types',
    fields: [
      ['tags', 'array'],
      ['createdAt', 'desc'],
      ['__name__', 'desc'],
    ],
    id: 'CICAgJiUpoMK',
  },
  {
    collectionGroup: 'fx_types',
    fields: [
      ['flag', 'asc'],
      ['n', 'desc'],
      ['__name__', 'desc'],
    ],
    id: 'CICAgJj7z4EL',
  },
  {
    collectionGroup: 'fx_vectors',
    fields: [
      ['category', 'asc'],
      ['__name__', 'asc'],
      ['embedding', { vector: 3 }],
    ],
    id: 'CICAgJjF9oIK',
  },
]

/**
 * The three exemptions of the seed's (default), as in the measured table (the collection group scope of fx_group/kind
 * is collapsed to `+ 2 unchanged`).
 */
export const DEFAULT_EXEMPTION_ROWS: FakeExemptionRow[] = [
  {
    collectionGroup: 'fx_basic',
    fieldPath: 'note',
    collection: [
      { mode: 'asc', status: 'disabled' },
      { mode: 'desc', status: 'disabled' },
      { mode: 'array', status: 'disabled' },
    ],
    group: 'no-changes',
  },
  {
    collectionGroup: 'fx_group',
    fieldPath: 'kind',
    collection: 'no-changes',
    group: [{ mode: 'asc', status: 'enabled' }, { unchanged: 2 }],
  },
  {
    collectionGroup: 'fx_ttl',
    fieldPath: 'expireAt',
    collection: [
      { mode: 'asc', status: 'disabled' },
      { mode: 'desc', status: 'disabled' },
      { mode: 'array', status: 'disabled' },
    ],
    group: 'no-changes',
  },
]
