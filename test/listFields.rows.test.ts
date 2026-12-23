/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  LINE_CLASS,
  ROW_ATTRIBUTE,
  drawListValues,
  loadedFieldNames,
  readItemId,
  watchListValues,
} from '../entrypoints/app.content/firestore/listFields/rows'
import type { ListValuesTarget } from '../entrypoints/app.content/firestore/listFields/rows'
import { extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import type { CachedDocument } from '../entrypoints/app.content/firestore/store'

// The field values in the rows of the Panel view list (2026-12-10, listFields/rows.ts). They stand in the place of the
// console's filter value (right before the label), and in rows where the console draws its own value because of a
// filter or sort, they follow that value (2026-12-15). Virtual scrolling reuses the rows, so when the label text
// changes they follow it. The fake DOM is a reduced form of the real console's row (the bundle of 2026-12-10).

const COLLECTION_KEY = 'projects/demo/databases/(default)/documents/users'
const TARGET: ListValuesTarget = { collectionKey: COLLECTION_KEY, fields: ['name', 'age'], locale: 'en-US' }

function row(id: string, { filterValue }: { filterValue?: string } = {}) {
  const filter = filterValue === undefined ? '' : `<div class="filter-value">${filterValue}</div>`

  return `<f7e-panel-list-item${filterValue === undefined ? '' : ' class="has-filter-value"'}>
      <div class="panel-list-item"><div class="left-container"><div class="item-display-container">${filter}<!--container--><button class="item-label-button a11y-unstyled"> ${id} </button></div></div></div>
    </f7e-panel-list-item>`
}

function panelWith(rows: string): HTMLElement {
  document.body.innerHTML = `<f7e-panel><f7e-panel-header></f7e-panel-header><div class="cdk-virtual-scrollable">${rows}</div></f7e-panel>`

  const panel = document.querySelector<HTMLElement>('f7e-panel')

  if (!panel) {
    throw new Error('no panel')
  }

  return panel
}

function cache(id: string, fields: CachedDocument['fields']) {
  extendDocumentById({ [`${COLLECTION_KEY}/${id}`]: { createTime: null, updateTime: null, fields } })
}

function lineOf(id: string): HTMLElement | null {
  const label = [...document.querySelectorAll('.item-label-button')].find((button) => button.textContent === ` ${id} `)

  return label?.parentElement?.querySelector<HTMLElement>(`.${LINE_CLASS}`) ?? null
}

async function nextFrames() {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

beforeEach(() => {
  resetDocumentById()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
  resetDocumentById()
})

describe('drawListValues', () => {
  it("joins the values in the chosen order in the place of the console's filter value (right before the label) and leaves the label alone", () => {
    const panel = panelWith(row('u1'))
    cache('u1', { age: { integerValue: '30' }, name: { stringValue: 'Kim' } })

    drawListValues(panel, TARGET)

    const line = lineOf('u1')
    expect(line?.textContent).toBe('"Kim" · 30')
    expect(line?.nextElementSibling?.classList.contains('item-label-button')).toBe(true)
    expect(line?.getAttribute('title')).toBe('name: "Kim"\nage: 30')
    expect(document.querySelector('f7e-panel-list-item')?.hasAttribute(ROW_ATTRIBUTE)).toBe(true)
    // The way a document is opened from the list (clickListItem of panelList.ts) finds the row by this text.
    expect(document.querySelector('.item-label-button')?.textContent).toBe(' u1 ')
  })

  it('a field the document does not have is a dimmed dash, so the places do not shift', () => {
    const panel = panelWith(row('u1'))
    cache('u1', { age: { integerValue: '30' } })

    drawListValues(panel, TARGET)

    const line = lineOf('u1')
    expect(line?.textContent).toBe('— · 30')
    expect(line?.querySelector('.missing')?.textContent).toBe('—')
  })

  it('a document not in the cache yet only holds its place with an empty line, filled in when the values arrive', () => {
    const panel = panelWith(row('u1'))

    drawListValues(panel, TARGET)

    expect(lineOf('u1')?.textContent).toBe('')
    expect(lineOf('u1')?.hasAttribute('title')).toBe(false)

    cache('u1', { name: { stringValue: 'Kim' }, age: { integerValue: '30' } })
    drawListValues(panel, TARGET)

    expect(lineOf('u1')?.textContent).toBe('"Kim" · 30')
  })

  it('reads a name of Object.prototype as a missing field when it is chosen', () => {
    const panel = panelWith(row('u1'))
    cache('u1', { name: { stringValue: 'Kim' } })

    drawListValues(panel, { ...TARGET, fields: ['constructor'] })

    expect(lineOf('u1')?.textContent).toBe('—')
  })

  it("in a row where the console draws its own value (filter, sort), puts the chosen fields after that value and hides the console's line", () => {
    const panel = panelWith(row('u1', { filterValue: ' 1000.5 ' }))
    cache('u1', { name: { stringValue: 'Kim' }, age: { integerValue: '30' } })
    const watch = watchListValues(panel, () => TARGET)

    drawListValues(panel, TARGET)

    const item = document.querySelector('f7e-panel-list-item')
    expect(lineOf('u1')?.textContent).toBe('1000.5 · "Kim" · 30')
    expect(lineOf('u1')?.getAttribute('title')).toBe('1000.5\nname: "Kim"\nage: 30')
    expect(lineOf('u1')?.nextElementSibling?.classList.contains('item-label-button')).toBe(true)
    expect(item?.hasAttribute(ROW_ATTRIBUTE)).toBe(true)
    expect(getComputedStyle(document.querySelector('.filter-value') as Element).display).toBe('none')

    watch.stop()
  })

  it("writes only the console's value while the document of a filtered or sorted row is not in the cache yet, and follows when the console's value changes", () => {
    const panel = panelWith(row('u1', { filterValue: '7' }))

    drawListValues(panel, TARGET)
    expect(lineOf('u1')?.textContent).toBe('7')

    const filterValue = document.querySelector('.filter-value')

    if (filterValue) {
      filterValue.textContent = '8'
    }

    cache('u1', { name: { stringValue: 'Kim' } })
    drawListValues(panel, TARGET)

    expect(lineOf('u1')?.textContent).toBe('8 · "Kim" · —')
  })

  it("does not hide the console's value when no fields are chosen (null)", () => {
    const panel = panelWith(row('u1', { filterValue: '30' }))
    cache('u1', { name: { stringValue: 'Kim' } })
    const watch = watchListValues(panel, () => null)

    drawListValues(panel, TARGET)
    drawListValues(panel, null)

    expect(lineOf('u1')).toBeNull()
    expect(document.querySelector('f7e-panel-list-item')?.hasAttribute(ROW_ATTRIBUTE)).toBe(false)
    expect(getComputedStyle(document.querySelector('.filter-value') as Element).display).not.toBe('none')

    watch.stop()
  })

  it('a reused row changes to the values of the new ID', () => {
    const panel = panelWith(row('u1'))
    cache('u1', { name: { stringValue: 'Kim' }, age: { integerValue: '30' } })
    cache('u2', { name: { stringValue: 'Lee' }, age: { integerValue: '41' } })
    drawListValues(panel, TARGET)

    const label = document.querySelector('.item-label-button')

    if (label?.firstChild) {
      label.firstChild.textContent = ' u2 '
    }

    drawListValues(panel, TARGET)

    expect(document.querySelectorAll(`.${LINE_CLASS}`)).toHaveLength(1)
    expect(lineOf('u2')?.textContent).toBe('"Lee" · 41')
  })

  it('removes all our lines from the panel when there is nothing to draw (null)', () => {
    const panel = panelWith(row('u1') + row('u2'))
    cache('u1', { name: { stringValue: 'Kim' } })
    drawListValues(panel, TARGET)
    expect(document.querySelectorAll(`.${LINE_CLASS}`)).toHaveLength(2)

    drawListValues(panel, null)

    expect(document.querySelectorAll(`.${LINE_CLASS}`)).toHaveLength(0)
    expect(document.querySelectorAll(`[${ROW_ATTRIBUTE}]`)).toHaveLength(0)
  })

  it('does not touch a row with the same values, so that the observer does not see our own change and wake up again', () => {
    const panel = panelWith(row('u1'))
    cache('u1', { name: { stringValue: 'Kim' }, age: { integerValue: '30' } })
    drawListValues(panel, TARGET)

    const firstChild = lineOf('u1')?.firstChild
    drawListValues(panel, TARGET)

    expect(lineOf('u1')?.firstChild).toBe(firstChild)
  })
})

describe('watchListValues', () => {
  it('draws again when the cache changes, and draws a new row when it comes in', async () => {
    const panel = panelWith(row('u1'))
    const watch = watchListValues(panel, () => TARGET)

    await nextFrames()
    expect(lineOf('u1')?.textContent).toBe('')

    cache('u1', { name: { stringValue: 'Kim' }, age: { integerValue: '30' } })
    await nextFrames()
    expect(lineOf('u1')?.textContent).toBe('"Kim" · 30')

    cache('u3', { name: { stringValue: 'Park' }, age: { integerValue: '25' } })
    panel.querySelector('.cdk-virtual-scrollable')?.insertAdjacentHTML('beforeend', row('u3'))
    await nextFrames()
    expect(lineOf('u3')?.textContent).toBe('"Park" · 25')

    watch.stop()
  })

  it('puts the style that shrinks the label into <head> only once', () => {
    const panel = panelWith(row('u1'))
    const first = watchListValues(panel, () => TARGET)
    const second = watchListValues(panel, () => TARGET)

    const styles = document.querySelectorAll('#firexport-list-values-style')
    expect(styles).toHaveLength(1)
    expect(styles[0]?.textContent).toContain(`f7e-panel-list-item[${ROW_ATTRIBUTE}] .item-label-button`)
    expect(styles[0]?.textContent).toContain('font-size: 10px')
    expect(styles[0]?.textContent).toContain(`f7e-panel-list-item[${ROW_ATTRIBUTE}] .filter-value`)

    first.stop()
    second.stop()
  })

  it('removes the lines a moment after stopping, but not if a new watcher takes the same panel in the meantime', async () => {
    const panel = panelWith(row('u1'))
    cache('u1', { name: { stringValue: 'Kim' }, age: { integerValue: '30' } })

    const first = watchListValues(panel, () => TARGET)
    await nextFrames()
    expect(lineOf('u1')).not.toBeNull()

    vi.useFakeTimers()
    first.stop()
    expect(lineOf('u1')).not.toBeNull()

    const second = watchListValues(panel, () => TARGET)
    vi.advanceTimersByTime(2_000)
    expect(lineOf('u1')).not.toBeNull()

    second.stop()
    vi.advanceTimersByTime(2_000)
    expect(lineOf('u1')).toBeNull()
  })
})

describe('loadedFieldNames', () => {
  it('only top-level fields of documents directly under that collection, in character order', () => {
    cache('u1', { name: { stringValue: 'Kim' }, Age: { integerValue: '1' } })
    cache('u2', { email: { stringValue: 'a@b' }, name: { stringValue: 'Lee' } })
    extendDocumentById({
      [`${COLLECTION_KEY}/u1/orders/o1`]: {
        createTime: null,
        updateTime: null,
        fields: { total: { integerValue: '1' } },
      },
      [`${COLLECTION_KEY}_archive/x`]: { createTime: null, updateTime: null, fields: { old: { integerValue: '1' } } },
    })

    expect(loadedFieldNames(COLLECTION_KEY)).toEqual(['Age', 'email', 'name'])
  })
})

describe('readItemId', () => {
  it('strips only the one space that the console adds at each end', () => {
    expect(readItemId(' u1 ')).toBe('u1')
    expect(readItemId('   spaced   ')).toBe('  spaced  ')
    expect(readItemId('bare')).toBe('bare')
  })
})
