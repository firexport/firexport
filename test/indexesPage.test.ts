/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  PAGE_MOVE_GUARD_MS,
  findIndexesExportAnchor,
  readIndexesPresence,
  readIndexesTotal,
  readIndexesView,
  scrapIndexesPage,
  walkIndexesPages,
} from '../entrypoints/app.content/indexes/page'
import type { CompositeRow, IndexesRow } from '../entrypoints/app.content/indexes/page'
import { ExportCanceled } from '../entrypoints/app.content/firestore/util'
import { DEFAULT_EXEMPTION_ROWS, DEFAULT_INDEX_ROWS, mountIndexesPage } from './helpers/indexesPage'
import type { FakeIndexRow, IndexesPageOptions } from './helpers/indexesPage'

// **This is a regression test.** The contract with the console on the Firestore > Indexes page (indexes/page.ts,
// 2026-09-30): the table on screen, the two tables that basic scrapes, and the walk that turns the pages of the table.
// This is the spec of a new behavior, so it asserts it as the correct behavior.
//
// The tables are the model in helpers/indexesPage.ts (the measured nesting: cells by class; icons as a ligature + a
// translated aria-label; the scope cells of exemptions as buttons with `+ N unchanged` or the "no changes" sentence;
// the paginator as classes and `aria-disabled` with a translated aria-label; page turns as a synchronous replacement
// inside the same tbody). Column names are fixed English and values are the text the console shows, so in a Korean
// console the modes, scopes and states are Korean.
//
// **The place of Export is the action row of the card** (fixed the same day: the manual/automatic toggle row of the
// first version does not exist for Enterprise databases, so Export did not appear at all). For manual it is after "Add
// index" of the composite indexes card, for automatic it is after "Add exemption" inside the `.table-actions` of the
// exemptions card, and the empty state has no place. The MongoDB compatible table has different cells (no `queryScope`,
// a `multikey`, and `unique` as a check), carried over from what was seen in the real console the same day.
//
// **What this does not prove**: that the real console has this shape (especially the nesting inside the cells of the
// Enterprise and MongoDB compatible tables, which is a guess in the model), and the order of a real table with more
// than 12 rows.

let root: HTMLDivElement

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(() => {
  vi.useRealTimers()
  root.remove()
  document.body.innerHTML = ''
})

function mount(options: IndexesPageOptions) {
  return mountIndexesPage(root, options)
}

const EN_FIRST: IndexesRow = {
  collectionGroup: 'fx_basic',
  fields: [
    { fieldPath: 'status', mode: 'Ascending' },
    { fieldPath: '__name__', mode: 'Descending' },
  ],
  queryScope: 'Collection',
  indexId: 'CICAgJim14AK',
  status: 'Enabled',
}

describe('the place and the table on screen', () => {
  it("manual: the place of Export is the action row of the composite indexes card (the row that holds 'Add index'), not the toggle row", () => {
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    const anchor = findIndexesExportAnchor()

    expect(anchor?.matches('composite-container fire-card-action-bar > .fire-card-action-bar')).toBe(true)
    expect(anchor?.lastElementChild?.textContent).toBe('Add index')
    expect(anchor?.querySelector('mat-button-toggle')).toBeNull()
  })

  it("automatic: the `.table-actions` of the exemptions card (the box that holds 'Add exemption'), neither the card's title row nor the toggle row", () => {
    mount({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })

    const anchor = findIndexesExportAnchor()

    expect(anchor?.matches('f7e-exemptions-list fire-card-action-bar .table-actions')).toBe(true)
    expect(anchor?.lastElementChild?.textContent).toBe('Add exemption')
    expect(anchor?.classList.contains('fire-canvas-bar-container')).toBe(false)
    // There are two `.fire-canvas-bar-container` on the same page (the toggle row and the title row of the exemptions
    // card), and neither is the place.
    expect(document.querySelectorAll('.fire-canvas-bar-container')).toHaveLength(2)
  })

  // Seen in the real console 2026-09-30: the indexes page of Enterprise databases (Native and MongoDB compatible) has
  // neither the manual/automatic toggle nor its row. The first version looked for the place from the toggle, so Export
  // did not appear at all in those databases.
  it.each([
    ['Enterprise Native', { enterprise: true }],
    ['MongoDB compatible', { mongo: true }],
  ] as const)(
    '%s: the action row of the composite indexes card is the place even without the toggle row',
    (_label, database) => {
      mount({
        view: 'composite',
        ...database,
        rows: [{ collectionGroup: 'fx_bson', fields: [['sku', 'asc']], id: 'E1' }],
      })

      expect(root.querySelector('mat-button-toggle')).toBeNull()
      expect(root.querySelector('fire-canvas-bar')).toBeNull()
      expect(readIndexesView()).toBe('composite')
      expect(
        findIndexesExportAnchor()?.matches('composite-container fire-card-action-bar > .fire-card-action-bar'),
      ).toBe(true)
    },
  )

  it.each([
    ['manual', 'composite'],
    ['automatic', 'field_overrides'],
  ] as const)(
    'the empty state of %s has no action row and so no place: that table has nothing to export',
    (_label, view) => {
      mount({ view, rows: [] })

      expect(readIndexesView()).toBe(view)
      expect(findIndexesExportAnchor()).toBeNull()
    },
  )

  it('there is no place when the card is not drawn yet or the only action rows are of another page', () => {
    expect(findIndexesExportAnchor()).toBeNull()

    // The rules card and the Authentication card have action rows of the same name: only the one inside an index card
    // is the place.
    root.innerHTML =
      '<fire-rules-card><fire-card-action-bar><div class="fire-card-action-bar"></div></fire-card-action-bar></fire-rules-card>'

    expect(findIndexesExportAnchor()).toBeNull()
  })

  it('looks for the place in the card of the table on screen: with both cards there, the side the toggle selects', () => {
    mount({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })
    const exemptions = findIndexesExportAnchor()

    // In the middle of a switch: the composite indexes card (with its action row) is drawn as well.
    root
      .querySelector('indexes')
      ?.insertAdjacentHTML(
        'beforeend',
        '<composite-container><mat-card><fire-card-action-bar><div class="fire-card-action-bar"></div></fire-card-action-bar></mat-card></composite-container>',
      )

    expect(findIndexesExportAnchor()).toBe(exemptions)

    root.querySelector('.single-field-toggle')?.classList.remove('mat-button-toggle-checked')

    expect(findIndexesExportAnchor()?.closest('composite-container')).not.toBeNull()
  })

  it.each([
    ['composite', DEFAULT_INDEX_ROWS],
    ['field_overrides', DEFAULT_EXEMPTION_ROWS],
  ] as const)('%s: decided by the card that is drawn (even in the empty state)', (view, rows) => {
    mount({ view, rows })
    expect(readIndexesView()).toBe(view)

    mount({ view, rows: [] })
    expect(readIndexesView()).toBe(view)
  })

  it('with both cards (in the middle of a switch) it is the side the toggle selects, and with neither it is null', () => {
    mount({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })
    root.querySelector('indexes')?.insertAdjacentHTML('beforeend', '<composite-container></composite-container>')

    expect(readIndexesView()).toBe('field_overrides')

    root.querySelector('.single-field-toggle')?.classList.remove('mat-button-toggle-checked')
    expect(readIndexesView()).toBe('composite')

    // Without any toggle (Enterprise) it counts as manual: that database has only the composite indexes card.
    root.querySelector('fire-canvas-bar')?.remove()
    expect(readIndexesView()).toBe('composite')

    root.innerHTML = ''
    expect(readIndexesView()).toBeNull()
  })

  it.each([
    ['has rows', { view: 'composite', rows: DEFAULT_INDEX_ROWS }, 'rows'],
    ['no composite indexes (the empty state)', { view: 'composite', rows: [] }, 'empty'],
    ['has exemptions', { view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS }, 'rows'],
    ['no exemptions (the empty state)', { view: 'field_overrides', rows: [] }, 'empty'],
  ] as const)('presence — %s: %s', (_label, options, presence) => {
    mount(options as IndexesPageOptions)

    expect(readIndexesPresence()).toBe(presence)
  })

  it('presence: unknown when nothing is drawn yet or there is only the card (does not block)', () => {
    expect(readIndexesPresence()).toBe('unknown')

    root.innerHTML = '<composite-container><mat-card></mat-card></composite-container>'
    expect(readIndexesPresence()).toBe('unknown')
  })

  it('the total in the label: English and Korean, and 0 in the empty state', () => {
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    expect(readIndexesTotal('composite')).toBe(12)

    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS.slice(0, 6), lang: 'ko' })
    expect(root.querySelector('.mat-mdc-paginator-range-label')?.textContent).toBe(' 1~6/6 ')
    expect(readIndexesTotal('composite')).toBe(6)

    mount({ view: 'field_overrides', rows: [] })
    expect(readIndexesTotal('field_overrides')).toBe(0)
  })

  it('reads only the label of its own card, not the paginator of another card', () => {
    mount({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })
    root.insertAdjacentHTML(
      'afterbegin',
      '<mat-paginator><div class="mat-mdc-paginator-range-label"> 1 – 10 of 99 </div></mat-paginator>',
    )

    expect(readIndexesTotal('field_overrides')).toBe(3)
  })
})

describe('basic scraping: composite indexes', () => {
  it('English console: cells by class, values as the visible text (without the template whitespace), modes from the aria-label of the icon', () => {
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    const rows = scrapIndexesPage('composite')

    expect(rows).toHaveLength(10)
    expect(rows[0]).toStrictEqual(EN_FIRST)
    expect(rows[3]).toStrictEqual({
      collectionGroup: 'fx_group',
      fields: [
        { fieldPath: 'kind', mode: 'Ascending' },
        { fieldPath: 'n', mode: 'Descending' },
        { fieldPath: '__name__', mode: 'Descending' },
      ],
      queryScope: 'Collection group',
      indexId: 'CICAgOjXh4EJ',
      status: 'Enabled',
    })
    expect(rows[2]?.fields).toStrictEqual([
      { fieldPath: '`a b`', mode: 'Ascending' },
      { fieldPath: 'meta.score', mode: 'Descending' },
      { fieldPath: '__name__', mode: 'Descending' },
    ])
    expect(rows[9]).toMatchObject({ fields: [{ fieldPath: 'tags', mode: 'Arrays' }, {}, {}] })
  })

  it('a vector is its aria-label as it is (Vector<3>), and one being created is Building...', () => {
    mount({ view: 'composite', rows: [{ ...(DEFAULT_INDEX_ROWS[11] as FakeIndexRow), status: 'building' }] })

    expect(scrapIndexesPage('composite')).toStrictEqual([
      {
        collectionGroup: 'fx_vectors',
        fields: [
          { fieldPath: 'category', mode: 'Ascending' },
          { fieldPath: '__name__', mode: 'Ascending' },
          { fieldPath: 'embedding', mode: 'Vector<3>' },
        ],
        queryScope: 'Collection',
        indexId: 'CICAgJjF9oIK',
        status: 'Building...',
      },
    ])
  })

  it("Korean console: modes, scopes and states are the console's Korean (column names stay English)", () => {
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS.slice(3, 4), lang: 'ko' })

    expect(scrapIndexesPage('composite')).toStrictEqual([
      {
        collectionGroup: 'fx_group',
        fields: [
          { fieldPath: 'kind', mode: '오름차순' },
          { fieldPath: 'n', mode: '내림차순' },
          { fieldPath: '__name__', mode: '내림차순' },
        ],
        queryScope: '컬렉션 그룹',
        indexId: 'CICAgOjXh4EJ',
        status: '사용 설정됨',
      },
    ])
  })

  it("falls back to English words from the icon's ligature when there is no aria-label", () => {
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS.slice(9, 12), lang: 'ko', noAriaLabel: true })

    expect(scrapIndexesPage('composite').map((row) => ('fields' in row ? row.fields.map((f) => f.mode) : []))).toEqual([
      ['Arrays', 'Descending', 'Descending'],
      ['Ascending', 'Descending', 'Descending'],
      ['Ascending', 'Ascending', 'Vector'],
    ])
  })

  it('Enterprise table: carries the density (check present), unique and name columns only when those cells exist', () => {
    mount({
      view: 'composite',
      enterprise: true,
      rows: [
        {
          collectionGroup: 'fx_basic',
          fields: [
            ['status', 'asc'],
            ['total', 'desc'],
          ],
          scope: 'group',
          id: 'E1',
          sparse: true,
        },
        {
          collectionGroup: 'fx_bson',
          fields: [['sku', 'asc']],
          scope: 'group',
          id: 'E2',
          unique: 'Yes',
          name: 'sku_1',
        },
      ],
    })

    expect(scrapIndexesPage('composite')).toStrictEqual([
      {
        collectionGroup: 'fx_basic',
        fields: [
          { fieldPath: 'status', mode: 'Ascending' },
          { fieldPath: 'total', mode: 'Descending' },
        ],
        queryScope: 'Collection group',
        indexId: 'E1',
        status: 'Enabled',
        density: true,
        unique: false,
        name: '',
      },
      {
        collectionGroup: 'fx_bson',
        fields: [{ fieldPath: 'sku', mode: 'Ascending' }],
        queryScope: 'Collection group',
        indexId: 'E2',
        status: 'Enabled',
        density: false,
        unique: 'Yes',
        name: 'sku_1',
      },
    ])
  })

  // Seen in the real console 2026-09-30 (`enter-mongo`): the cells are collectionId, fieldsIndexed, density, multikey,
  // unique, name, indexId, info, status and actions. There is no `queryScope` cell; `fx_bson [status↑, total↓]` had
  // multikey ✓, and `fx_bson [sku↑]` had density ✓ and unique ✓.
  it('MongoDB compatible table: no queryScope key, and multikey and unique are the presence of the check icon', () => {
    mount({
      view: 'composite',
      mongo: true,
      rows: [
        {
          collectionGroup: 'fx_bson',
          fields: [
            ['status', 'asc'],
            ['total', 'desc'],
          ],
          id: 'M1',
          multikey: true,
          name: 'status_1_total_-1',
        },
        { collectionGroup: 'fx_bson', fields: [['sku', 'asc']], id: 'M2', sparse: true, unique: true, name: 'sku_1' },
      ],
    })

    // Checks that the model has the measured order of cells: no `queryScope`, and `multikey` between `density` and
    // `unique`.
    expect(
      Array.from(root.querySelectorAll('table.indexes-table th')).map((th) =>
        Array.from(th.classList)
          .find((name) => name.startsWith('cdk-column-'))
          ?.slice('cdk-column-'.length),
      ),
    ).toEqual([
      'collectionId',
      'fieldsIndexed',
      'density',
      'multikey',
      'unique',
      'name',
      'indexId',
      'info',
      'status',
      'actions',
    ])

    const rows = scrapIndexesPage('composite')

    expect(rows).toStrictEqual([
      {
        collectionGroup: 'fx_bson',
        fields: [
          { fieldPath: 'status', mode: 'Ascending' },
          { fieldPath: 'total', mode: 'Descending' },
        ],
        indexId: 'M1',
        status: 'Enabled',
        density: false,
        multikey: true,
        unique: false,
        name: 'status_1_total_-1',
      },
      {
        collectionGroup: 'fx_bson',
        fields: [{ fieldPath: 'sku', mode: 'Ascending' }],
        indexId: 'M2',
        status: 'Enabled',
        density: true,
        multikey: false,
        unique: true,
        name: 'sku_1',
      },
    ])
    // A missing cell is not sent as an empty string: there is no key. This is the order of the columns in the file too.
    expect(Object.keys(rows[0] ?? {})).toEqual([
      'collectionGroup',
      'fields',
      'indexId',
      'status',
      'density',
      'multikey',
      'unique',
      'name',
    ])
  })

  it('an Enterprise Native table has no multikey cell and no key for it, but has queryScope', () => {
    mount({
      view: 'composite',
      enterprise: true,
      rows: [{ collectionGroup: 'fx_basic', fields: [['status', 'asc']], scope: 'group', id: 'E1', sparse: true }],
    })

    expect(Object.keys(scrapIndexesPage('composite')[0] ?? {})).toEqual([
      'collectionGroup',
      'fields',
      'queryScope',
      'indexId',
      'status',
      'density',
      'unique',
      'name',
    ])
  })

  it('a Standard table has none of those columns, and no keys for them', () => {
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS.slice(0, 1) })

    expect(Object.keys(scrapIndexesPage('composite')[0] ?? {})).toEqual([
      'collectionGroup',
      'fields',
      'queryScope',
      'indexId',
      'status',
    ])
  })

  it('[] in the empty state: does not throw even without a table', () => {
    mount({ view: 'composite', rows: [] })

    expect(scrapIndexesPage('composite')).toEqual([])
  })

  it('no indexes table and no exemptions table when there is neither a table nor the empty state', () => {
    root.innerHTML =
      '<composite-container><mat-card></mat-card></composite-container><f7e-exemptions-list></f7e-exemptions-list>'

    expect(() => scrapIndexesPage('composite')).toThrow(/^no indexes table$/)
    expect(() => scrapIndexesPage('field_overrides')).toThrow(/^no exemptions table$/)
  })
})

describe('basic scraping: exemptions', () => {
  it('English console: `mode: state` per button, the text as it is for a collapsed button, and the sentence for no changes', () => {
    mount({ view: 'field_overrides', rows: DEFAULT_EXEMPTION_ROWS })

    expect(scrapIndexesPage('field_overrides')).toStrictEqual([
      {
        collectionGroup: 'fx_basic',
        fieldPath: 'note',
        collectionScope: ['Ascending: disabled', 'Descending: disabled', 'Arrays: disabled'],
        collectionGroupScope: ['No changes from automatic index settings'],
      },
      {
        collectionGroup: 'fx_group',
        fieldPath: 'kind',
        collectionScope: ['No changes from automatic index settings'],
        collectionGroupScope: ['Ascending: enabled', '+ 2 unchanged'],
      },
      {
        collectionGroup: 'fx_ttl',
        fieldPath: 'expireAt',
        collectionScope: ['Ascending: disabled', 'Descending: disabled', 'Arrays: disabled'],
        collectionGroupScope: ['No changes from automatic index settings'],
      },
    ])
  })

  it('Korean console: the modes and the no-changes sentence are Korean, `+ 2 unchanged` stays English (measured), and one being created is building', () => {
    mount({
      view: 'field_overrides',
      lang: 'ko',
      rows: [
        {
          collectionGroup: 'fx_group',
          fieldPath: 'kind',
          collection: [
            { mode: 'asc', status: 'creating' },
            { mode: 'desc', status: 'creating' },
          ],
          group: [{ mode: 'asc', status: 'enabled' }, { unchanged: 2 }],
        },
        { collectionGroup: 'fx_x', fieldPath: 'y', collection: 'no-changes', group: 'no-changes' },
      ],
    })

    expect(scrapIndexesPage('field_overrides')).toStrictEqual([
      {
        collectionGroup: 'fx_group',
        fieldPath: 'kind',
        collectionScope: ['오름차순: building', '내림차순: building'],
        collectionGroupScope: ['오름차순: enabled', '+ 2 unchanged'],
      },
      {
        collectionGroup: 'fx_x',
        fieldPath: 'y',
        collectionScope: ['자동 색인 설정 변경사항 없음'],
        collectionGroupScope: ['자동 색인 설정 변경사항 없음'],
      },
    ])
  })

  it('[] when there are no exemptions (the empty state): does not scrape the automatic index settings card (__default__)', () => {
    mount({ view: 'field_overrides', rows: [] })

    expect(scrapIndexesPage('field_overrides')).toEqual([])
  })
})

describe('walkIndexesPages: scrapes while turning the pages of the table', () => {
  function walk(
    view: 'composite' | 'field_overrides',
    over: Partial<Parameters<typeof walkIndexesPages<IndexesRow>>[0]> = {},
  ) {
    const pages: IndexesRow[][] = []

    const promise = walkIndexesPages<IndexesRow>({
      view,
      scrap: () => scrapIndexesPage(view),
      onPage: (rows) => {
        pages.push(rows)
      },
      stillHere: () => true,
      ...over,
    })

    return { pages, promise }
  }

  function ids(pages: IndexesRow[][]): string[] {
    return pages.flat().map((row) => ('indexId' in row ? row.indexId : `${row.collectionGroup}/${row.fieldPath}`))
  }

  it('two pages: scrapes everything from the first page on, and returns to the first page when started there', async () => {
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    const { pages, promise } = walk('composite')

    await expect(promise).resolves.toEqual({ rows: 12, pages: 2 })

    expect(pages.map((rows) => rows.length)).toEqual([10, 2])
    expect(ids(pages)).toEqual(DEFAULT_INDEX_ROWS.map((row) => row.id))
    expect(page.clicks).toEqual(['next', 'previous'])
    expect(page.pageIndex()).toBe(0)
  })

  it('started on the second page: goes to the first page, scrapes everything and comes back to the second page', async () => {
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, startPage: 1 })
    const { pages, promise } = walk('composite')

    await promise

    expect(ids(pages)).toEqual(DEFAULT_INDEX_ROWS.map((row) => row.id))
    expect(page.clicks).toEqual(['previous', 'next'])
    expect(page.pageIndex()).toBe(1)
  })

  it('started in the middle of three pages, comes back to the middle, without using the first and last buttons', async () => {
    const rows = [...DEFAULT_INDEX_ROWS, ...DEFAULT_INDEX_ROWS].map((row, i) => ({ ...row, id: `ID${i}` }))
    const page = mount({ view: 'composite', rows, startPage: 1 })
    const { pages, promise } = walk('composite')

    await promise

    expect(ids(pages)).toEqual(rows.map((row) => row.id))
    expect(page.clicks).toEqual(['previous', 'next', 'next', 'previous'])
    expect(page.pageIndex()).toBe(1)
  })

  it('returns the scraped rows even when the way back fails (the button is gone): the position on screen is decoration', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    const pages: IndexesRow[][] = []

    const result = await walkIndexesPages<IndexesRow>({
      view: 'composite',
      scrap: () => scrapIndexesPage('composite'),
      onPage: (rows) => {
        pages.push(rows)

        if (pages.length === 2) {
          root.querySelector('.mat-mdc-paginator-navigation-previous')?.remove()
        }
      },
      stillHere: () => true,
    })

    expect(result).toEqual({ rows: 12, pages: 2 })
    expect(pages.flat()).toHaveLength(12)
  })

  it('turns pages by class in a Korean console too (where the aria-label is translated)', async () => {
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, lang: 'ko' })

    expect(root.querySelector('.mat-mdc-paginator-navigation-next')?.getAttribute('aria-label')).toBe('다음 페이지')

    const { pages, promise } = walk('composite')
    await promise

    expect(pages.flat()).toHaveLength(12)
    expect(page.clicks).toEqual(['next', 'previous'])
  })

  it('the exemptions table (without first and last buttons): 25 per page', async () => {
    const rows = Array.from({ length: 27 }, (_, i) => ({
      collectionGroup: `cg${String(i).padStart(2, '0')}`,
      fieldPath: 'f',
      collection: 'no-changes' as const,
      group: 'no-changes' as const,
    }))
    const page = mount({ view: 'field_overrides', rows })
    const { pages, promise } = walk('field_overrides')

    await expect(promise).resolves.toEqual({ rows: 27, pages: 2 })

    expect(pages.map((pageRows) => pageRows.length)).toEqual([25, 2])
    expect(root.querySelector('f7e-exemptions-list .mat-mdc-paginator-navigation-first')).toBeNull()
    expect(page.pageIndex()).toBe(0)
  })

  it('presses nothing when there is only one page (both buttons aria-disabled)', async () => {
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS.slice(0, 6) })
    const { pages, promise } = walk('composite')

    await expect(promise).resolves.toEqual({ rows: 6, pages: 1 })

    expect(pages).toHaveLength(1)
    expect(page.clicks).toEqual([])
    expect(root.querySelector('.mat-mdc-paginator-navigation-next')?.getAttribute('aria-disabled')).toBe('true')
    // Measured: there is no `disabled` attribute (false), so only aria-disabled tells them apart.
    expect((root.querySelector('.mat-mdc-paginator-navigation-next') as HTMLButtonElement).disabled).toBe(false)
  })

  it('a page turn is synchronous: it finishes without a timer (the measured shape)', async () => {
    vi.useFakeTimers()
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })

    const { pages, promise } = walk('composite')

    await expect(promise).resolves.toEqual({ rows: 12, pages: 2 })
    expect(pages).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits within the guard when the page turn is late (50ms)', async () => {
    vi.useFakeTimers()
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'async' })

    const { pages, promise } = walk('composite')
    await vi.advanceTimersByTimeAsync(500)

    await expect(promise).resolves.toEqual({ rows: 12, pages: 2 })
    expect(pages.flat()).toHaveLength(12)
    expect(page.pageIndex()).toBe(0)
  })

  // Review of 2026-09-30: a page counted as turned when **either** the label or the text of the rows had changed, so on
  // a page turn where the label changes first, the previous page was scraped again. A table of 12 rows gave 20 (the
  // first page twice), and the 2 rows of the second page were missing. The count is higher than the label, so the check
  // (`count_missing`) does not catch it either.
  it('waits for the rows even when the label and aria-disabled change first and the rows change late (30ms): does not scrape the previous page twice', async () => {
    vi.useFakeTimers()
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'label-first' })

    const { pages, promise } = walk('composite')
    await vi.advanceTimersByTimeAsync(500)

    await expect(promise).resolves.toEqual({ rows: 12, pages: 2 })

    const ids = (pages.flat() as CompositeRow[]).map((row) => row.indexId)

    expect(ids).toEqual(DEFAULT_INDEX_ROWS.map((row) => row.id))
    expect(new Set(ids).size).toBe(12)
    expect(pages.map((rows) => rows.length)).toEqual([10, 2])
    // The way back waits for the rows too: it finishes after the rows of the starting page are drawn.
    expect(page.pageIndex()).toBe(0)
    expect(root.querySelectorAll('tbody > tr.data-row')).toHaveLength(10)
  })

  it('does not count as turned when only the label changes and the rows never do: timeout', async () => {
    vi.useFakeTimers()
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'stuck' })

    // A paginator where pressing next changes only the label to that of the second page, while the rows stay the same.
    root.querySelector('.mat-mdc-paginator-navigation-next')?.addEventListener('click', () => {
      const label = root.querySelector('.mat-mdc-paginator-range-label') as Element

      label.textContent = ' 11 – 12 of 12 '
    })

    const { pages, promise } = walk('composite')
    const settled = promise.catch((e: Error) => e)

    await vi.advanceTimersByTimeAsync(PAGE_MOVE_GUARD_MS + 100)

    expect((await settled) as Error).toMatchObject({ message: 'timeout while moving to the next page' })
    expect(pages).toHaveLength(1)
  })

  it(`gives timeout while moving to the next page after ${PAGE_MOVE_GUARD_MS}ms when the rows do not change after a page turn`, async () => {
    vi.useFakeTimers()
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, paging: 'stuck' })

    const { promise } = walk('composite')
    const settled = promise.catch((e: Error) => e)

    await vi.advanceTimersByTimeAsync(PAGE_MOVE_GUARD_MS + 100)

    expect((await settled) as Error).toMatchObject({ message: 'timeout while moving to the next page' })
  })

  it('no previous button and no next button for a paginator without the buttons', async () => {
    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    root.querySelector('.mat-mdc-paginator-navigation-previous')?.remove()

    await expect(walk('composite').promise).rejects.toThrow(/^no previous button$/)

    mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    root.querySelector('.mat-mdc-paginator-navigation-next')?.remove()

    await expect(walk('composite').promise).rejects.toThrow(/^no next button$/)
  })

  it('scrapes once when there is no paginator (the empty state)', async () => {
    mount({ view: 'composite', rows: [] })

    const { pages, promise } = walk('composite')

    await expect(promise).resolves.toEqual({ rows: 0, pages: 1 })
    expect(pages).toEqual([[]])
  })

  it('cancel: ExportCanceled at the page boundary, and returns to the starting page if it is still that screen', async () => {
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, startPage: 1 })
    const controller = new AbortController()

    const { pages, promise } = walk('composite', {
      signal: controller.signal,
      onPage: () => {
        controller.abort()
      },
    })

    await expect(promise).rejects.toBeInstanceOf(ExportCanceled)
    expect(pages).toEqual([])
    expect(page.clicks).toEqual(['previous', 'next'])
    expect(page.pageIndex()).toBe(1)
  })

  it('presses nothing when canceled and it is no longer that screen (stillHere false)', async () => {
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, startPage: 1 })
    const controller = new AbortController()

    const { promise } = walk('composite', {
      signal: controller.signal,
      stillHere: () => false,
      onPage: () => {
        controller.abort()
      },
    })

    await expect(promise).rejects.toBeInstanceOf(ExportCanceled)
    expect(page.clicks).toEqual(['previous'])
    expect(page.pageIndex()).toBe(0)
  })

  it('stops without pressing anything when the signal is already aborted', async () => {
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS, startPage: 1 })
    const controller = new AbortController()
    controller.abort()

    await expect(walk('composite', { signal: controller.signal }).promise).rejects.toBeInstanceOf(ExportCanceled)
    expect(page.clicks).toEqual([])
  })

  it('when scraping throws (the page was left), throws it as it is and does not go back', async () => {
    const page = mount({ view: 'composite', rows: DEFAULT_INDEX_ROWS })
    let calls = 0

    const { promise } = walk('composite', {
      scrap: () => {
        calls += 1

        if (calls === 2) {
          throw new Error('left')
        }

        return scrapIndexesPage('composite')
      },
    })

    await expect(promise).rejects.toThrow('left')
    expect(page.clicks).toEqual(['next'])
    expect(page.pageIndex()).toBe(1)
  })
})
