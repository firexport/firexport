/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FilterOp } from '../entrypoints/app.content/firestore/editorQuery'
import {
  applyToFilterCard,
  closeFilterCard,
  fitCardToViewport,
  panelPlanOf,
  readSuggestedFields,
} from '../entrypoints/app.content/firestore/quickQuery/panelFilter'
import { JA_OPERATORS, mountFakeFilterCard } from './helpers/fakeFilterCard'

// **regression test.** Running a quick query in the Panel view with the console's filter card
// (quickQuery/panelFilter.ts, 2026-10-23), written as the spec of the new behavior. Examples: [Filter → click "Newest
// first"], [Filter → click "Name search" → type the name].
//
// The fake card has the shape measured on 2026-10-23 (test/helpers/fakeFilterCard.ts; the 2026-10-27 QA added the
// Japanese options, the select for boolean values, that pressing the same option again changes nothing as in Angular,
// and Escape). What this pins: the field is typed into the input and becomes a pill with Enter (another field already
// there is cleared with ×); the operator is picked by its symbol in parentheses (the first option is 'No condition';
// full-width parentheses work too); the value type is picked by position, and in the select for boolean values also by
// position, only when there are exactly two options; a list adds rows or deletes them from the end; the sort is a
// radio; and then Apply, which counts as run only when the card closes. What was left in the card (an operator, value
// rows or descending order that were not applied) is always overwritten with our values. If something cannot be picked,
// it says where it stopped and does not press Apply. After applying, the second press of a double-click does not reach
// the console. To close the card, Escape is sent from inside the form.
//
// Not covered here: whether the real Angular form accepts synthetic events (seen in the console on 2026-10-23), the
// shape of the delete button of a value row (not measured), a real press by a person (`isTrusted` is overridden), and
// the double-click interval of the OS.

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  document.body.replaceChildren()
  for (const style of Array.from(document.head.querySelectorAll('style'))) {
    style.remove()
  }
})

describe('applyToFilterCard', () => {
  it('newest first: types the field, picks descending and applies', async () => {
    const fake = mountFakeFilterCard()

    await expect(applyToFilterCard(fake.card, { field: 'createdAt', filter: null, sort: 'desc' })).resolves.toEqual({
      ok: true,
    })
    expect(fake.applied).toEqual({ field: 'createdAt', operator: null, values: [], sort: 'desc' })
    // On apply the console closes the card.
    expect(fake.card.isConnected).toBe(false)
  })

  it('name search: an equality condition with a string value, and the sort stays off', async () => {
    const fake = mountFakeFilterCard()

    await applyToFilterCard(fake.card, {
      field: 'name',
      filter: { field: 'name', op: 'eq', values: [{ type: 'string', value: 'item 1' }] },
      sort: null,
    })

    expect(fake.applied).toEqual({
      field: 'name',
      operator: '(==)',
      values: [{ type: '문자열', text: 'item 1' }],
      sort: null,
    })
  })

  it('overwrites another field, operator and sort left in the card', async () => {
    // Fields that were not applied are left: another field, a range condition, descending order.
    const fake = mountFakeFilterCard({ field: 'qty', operator: 3, sort: 'desc' })

    await applyToFilterCard(fake.card, { field: 'price', filter: null, sort: 'asc' })

    expect(fake.applied).toEqual({ field: 'price', operator: null, values: [], sort: 'asc' })
  })

  it('a range condition with a number, and the sort direction', async () => {
    const fake = mountFakeFilterCard()

    await applyToFilterCard(fake.card, {
      field: 'price',
      filter: { field: 'price', op: 'gte', values: [{ type: 'number', raw: '1000' }] },
      sort: 'desc',
    })

    expect(fake.applied).toEqual({
      field: 'price',
      operator: '(>=)',
      values: [{ type: '숫자', text: '1000' }],
      sort: 'desc',
    })
  })

  it('a list: adds as many rows as there are values, with a type and value in each row', async () => {
    const fake = mountFakeFilterCard()

    await applyToFilterCard(fake.card, {
      field: 'active',
      filter: {
        field: 'active',
        op: 'in',
        values: [
          { type: 'boolean', value: true },
          { type: 'string', value: 'b' },
          { type: 'number', raw: '3' },
        ],
      },
      sort: null,
    })

    expect(fake.applied).toEqual({
      field: 'active',
      operator: '(in)',
      values: [
        { type: '부울', text: 'true' },
        { type: '문자열', text: 'b' },
        { type: '숫자', text: '3' },
      ],
      sort: null,
    })
  })

  it('tells array-contains from array-contains-any', async () => {
    const fake = mountFakeFilterCard()

    await applyToFilterCard(fake.card, {
      field: 'tags',
      filter: { field: 'tags', op: 'array_contains', values: [{ type: 'string', value: 'x' }] },
      sort: null,
    })

    expect(fake.applied?.operator).toBe('(array-contains)')
  })

  it('says the step where it stopped and does not apply when an option is not found', async () => {
    const fake = mountFakeFilterCard()
    fake.breakOptions()

    await expect(
      applyToFilterCard(fake.card, {
        field: 'name',
        filter: { field: 'name', op: 'eq', values: [{ type: 'string', value: 'a' }] },
        sort: null,
      }),
    ).resolves.toEqual({ ok: false, step: 'operator' })
    expect(fake.applied).toBeNull()
    expect(fake.card.isConnected).toBe(true)
  })

  it('hides the option lists of the console only while it runs', async () => {
    const fake = mountFakeFilterCard()

    await applyToFilterCard(fake.card, { field: 'name', filter: null, sort: 'asc' })

    expect(document.getElementById('firexport-doc-edit-hide')).toBeNull()
  })

  it('reads the suggested fields (the suggestions of the form)', () => {
    const fake = mountFakeFilterCard({}, ['active', 'name', ' name '])

    expect(readSuggestedFields(fake.card)).toEqual(['active', 'name'])
  })

  it('the boolean value field is a select: picks by position (0 is true)', async () => {
    const fake = mountFakeFilterCard()

    await expect(
      applyToFilterCard(fake.card, {
        field: 'active',
        filter: { field: 'active', op: 'eq', values: [{ type: 'boolean', value: false }] },
        sort: null,
      }),
    ).resolves.toEqual({ ok: true })
    expect(fake.applied?.values).toEqual([{ type: '부울', text: 'false' }])
  })

  it('does not pick and does not apply when the select for boolean values does not have exactly two options', async () => {
    // With a placeholder in front, the order is off: picking 0 is not 'true'.
    const fake = mountFakeFilterCard({}, undefined, { booleans: ['—', 'true', 'false'] })

    await expect(
      applyToFilterCard(fake.card, {
        field: 'active',
        filter: { field: 'active', op: 'eq', values: [{ type: 'boolean', value: true }] },
        sort: null,
      }),
    ).resolves.toEqual({ ok: false, step: 'value' })
    expect(fake.applied).toBeNull()
    expect(fake.card.isConnected).toBe(true)
  })

  it('does not say that it ran when the card does not close after Apply is pressed', async () => {
    const fake = mountFakeFilterCard({}, undefined, { ignoreApply: true })

    await expect(applyToFilterCard(fake.card, { field: 'createdAt', filter: null, sort: 'desc' })).resolves.toEqual({
      ok: false,
      step: 'apply',
    })
    expect(fake.card.isConnected).toBe(true)
  })

  it('deletes from the end the value rows left under the same list operator', async () => {
    // `status in [a, b, c]`, applied before, is left in the card. Picking the same '(in)' again makes the console emit
    // no change, so the rows stay.
    const fake = mountFakeFilterCard({
      field: 'status',
      operator: 7,
      rows: [{ text: 'a' }, { text: 'b' }, { text: 'c' }],
    })
    let removes = 0
    fake.card.addEventListener(
      'click',
      (event) => {
        if (event.target instanceof Element && event.target.matches('.delete-button-wrapper button')) {
          removes += 1
        }
      },
      { capture: true },
    )

    await expect(
      applyToFilterCard(fake.card, {
        field: 'status',
        filter: { field: 'status', op: 'in', values: [{ type: 'string', value: 'x' }] },
        sort: null,
      }),
    ).resolves.toEqual({ ok: true })
    expect(fake.applied).toEqual({
      field: 'status',
      operator: '(in)',
      values: [{ type: '문자열', text: 'x' }],
      sort: null,
    })
    expect(removes).toBe(2)
  })

  it('overwrites descending order left under the same range operator with ascending (a range condition without a sort)', async () => {
    const fake = mountFakeFilterCard({ field: 'price', operator: 4, rows: [{ type: 1, text: '9' }], sort: 'desc' })
    const filter = { field: 'price', op: 'gte' as const, values: [{ type: 'number' as const, raw: '10' }] }
    const plan = panelPlanOf({ filters: [], sorts: [] }, [filter])

    expect(plan).toEqual({ field: 'price', filter, sort: 'asc' })

    if (plan === null) {
      return
    }

    await expect(applyToFilterCard(fake.card, plan)).resolves.toEqual({ ok: true })
    expect(fake.applied).toEqual({
      field: 'price',
      operator: '(>=)',
      values: [{ type: '숫자', text: '10' }],
      sort: 'asc',
    })
  })
})

describe('applyToFilterCard: the Japanese console', () => {
  // Measured 2026-10-27: the options with `hl=ja` look like `（==）次に等しい` (full-width parentheses). While only the
  // half-width head was looked for, every quick query with a condition stopped at 'operator'.
  it('picks options with full-width parentheses too: equality and boolean', async () => {
    const fake = mountFakeFilterCard({}, undefined, { operators: JA_OPERATORS })

    await expect(
      applyToFilterCard(fake.card, {
        field: 'active',
        filter: { field: 'active', op: 'eq', values: [{ type: 'boolean', value: true }] },
        sort: null,
      }),
    ).resolves.toEqual({ ok: true })
    expect(fake.applied).toEqual({
      field: 'active',
      operator: '(==)',
      values: [{ type: '부울', text: 'true' }],
      sort: null,
    })
  })

  it('picks options with full-width parentheses too: a list', async () => {
    const fake = mountFakeFilterCard({}, undefined, { operators: JA_OPERATORS })

    await expect(
      applyToFilterCard(fake.card, {
        field: 'status',
        filter: {
          field: 'status',
          op: 'in',
          values: [
            { type: 'string', value: 'a' },
            { type: 'string', value: 'b' },
          ],
        },
        sort: null,
      }),
    ).resolves.toEqual({ ok: true })
    expect(fake.applied).toEqual({
      field: 'status',
      operator: '(in)',
      values: [
        { type: '문자열', text: 'a' },
        { type: '문자열', text: 'b' },
      ],
      sort: null,
    })
  })

  // Tells apart operators whose beginnings overlap, like `(>)` and `(>=)`, `(in)` and `(not-in)`, `(array-contains)`
  // and `(array-contains-any)`.
  it.each<[FilterOp, string]>([
    ['eq', '(==)'],
    ['ne', '(!=)'],
    ['lt', '(<)'],
    ['lte', '(<=)'],
    ['gt', '(>)'],
    ['gte', '(>=)'],
    ['in', '(in)'],
    ['not_in', '(not-in)'],
    ['array_contains', '(array-contains)'],
    ['array_contains_any', '(array-contains-any)'],
  ])('%s → %s', async (op, operator) => {
    const fake = mountFakeFilterCard({}, undefined, { operators: JA_OPERATORS })

    await applyToFilterCard(fake.card, {
      field: 'n',
      filter: { field: 'n', op, values: [{ type: 'number', raw: '1' }] },
      sort: null,
    })

    expect(fake.applied?.operator).toBe(operator)
  })
})

describe('applyToFilterCard: a double-click', () => {
  // Measured 2026-10-27: when a pill was pressed twice, the second press landed on the collection list under the card
  // after applying had closed it, and moved to another collection (the filter was gone).
  const press = (target: Element, type: string, detail: number, trusted = true) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail })

    if (trusted) {
      Object.defineProperty(event, 'isTrusted', { value: true })
    }

    target.dispatchEvent(event)
  }

  const consoleRow = () => {
    const row = document.createElement('div')
    const reached: string[] = []

    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick']) {
      row.addEventListener(type, (event) => {
        reached.push(`${type}:${(event as MouseEvent).detail}`)
      })
    }

    document.body.append(row)

    return { row, reached }
  }

  it('the second press of a double-click after applying does not reach the console', async () => {
    const fake = mountFakeFilterCard()
    const { row, reached } = consoleRow()

    await applyToFilterCard(fake.card, { field: 'createdAt', filter: null, sort: 'desc' })

    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick']) {
      press(row, type, 2)
    }

    expect(reached).toEqual([])

    // Single presses and synthetic presses (`click()` by us or the console) go through as they are.
    press(row, 'click', 1)
    press(row, 'click', 2, false)
    expect(reached).toEqual(['click:1', 'click:2'])
  })

  it('ends at once when a new press starts', async () => {
    const fake = mountFakeFilterCard()
    const { row, reached } = consoleRow()

    await applyToFilterCard(fake.card, { field: 'createdAt', filter: null, sort: 'desc' })
    press(row, 'mousedown', 1)
    press(row, 'click', 2)

    expect(reached).toEqual(['mousedown:1', 'click:2'])
  })

  it('does not block anything when nothing was applied', async () => {
    const fake = mountFakeFilterCard()
    fake.breakOptions()
    const { row, reached } = consoleRow()

    await applyToFilterCard(fake.card, {
      field: 'name',
      filter: { field: 'name', op: 'eq', values: [{ type: 'string', value: 'a' }] },
      sort: null,
    })
    press(row, 'click', 2)

    expect(reached).toEqual(['click:2'])
  })
})

describe('closeFilterCard', () => {
  it('puts the focus on the header inside the form of the console and sends Escape from there: the card closes by way of the form', () => {
    const fake = mountFakeFilterCard()
    const header = fake.card.querySelector('form mat-expansion-panel-header')
    const seen: { key: string; keyCode: number; focused: boolean; cancelable: boolean }[] = []
    header?.addEventListener('keydown', (event) => {
      const key = event as KeyboardEvent
      seen.push({
        key: key.key,
        keyCode: key.keyCode,
        focused: document.activeElement === header,
        cancelable: key.cancelable,
      })
    })

    expect(closeFilterCard(fake.card)).toBe(true)
    expect(seen).toEqual([{ key: 'Escape', keyCode: 27, focused: true, cancelable: true }])
    expect(fake.closedBy).toBe('form')
    expect(fake.card.isConnected).toBe(false)
  })

  it('returns false and sends nothing when the form has no header', () => {
    const card = document.createElement('fire-card')
    card.append(document.createElement('mat-card'))
    document.body.append(card)
    const keys: string[] = []
    document.body.addEventListener('keydown', (event) => keys.push(event.key))

    expect(closeFilterCard(card)).toBe(false)
    expect(keys).toEqual([])
  })
})

// Reported 2026-12-13: the card, made longer by the quick query row, overflowed below the window and that part could
// not be seen. cdk places the pane at `top` by the height before the row appears (measured; the header comment of
// `fitCardToViewport` in panelFilter.ts). What this pins: the height of the card is limited to the space from its top
// to the bottom of the window and it scrolls vertically; it is measured again when the pane moves or the window size
// changes; removing it restores the original values. Not covered here: real layout and scrolling (happy-dom does no
// layout, so positions are overridden), and when cdk places the pane again.
describe('fitCardToViewport', () => {
  const mountCard = (top: { value: number }) => {
    const pane = document.createElement('div')
    pane.className = 'cdk-overlay-pane'
    pane.setAttribute('style', 'top: 347px;')
    const card = document.createElement('fire-card')
    card.className = 'f7e-query-menu'
    card.append(document.createElement('mat-card'))
    pane.append(card)
    document.body.append(pane)
    vi.spyOn(card, 'getBoundingClientRect').mockImplementation(() => ({ top: top.value }) as DOMRect)

    return { pane, card }
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('limits the height of the card to the space from its top to the bottom of the window, and scrolls it vertically', () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(806)
    const { card } = mountCard({ value: 347 })

    fitCardToViewport(card)

    expect(card.style.maxHeight).toBe('459px')
    expect(card.style.overflowY).toBe('auto')
  })

  it('measures again when the pane moves or the window size changes', async () => {
    const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(477)
    const top = { value: 55 }
    const { pane, card } = mountCard(top)

    fitCardToViewport(card)
    expect(card.style.maxHeight).toBe('422px')

    // cdk placed the pane again (the window was made larger).
    height.mockReturnValue(806)
    top.value = 177
    pane.setAttribute('style', 'top: 177px;')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(card.style.maxHeight).toBe('629px')

    height.mockReturnValue(700)
    window.dispatchEvent(new Event('resize'))
    expect(card.style.maxHeight).toBe('523px')
  })

  it('is 0 when the card is below the bottom of the window', () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(300)
    const { card } = mountCard({ value: 400 })

    fitCardToViewport(card)

    expect(card.style.maxHeight).toBe('0px')
  })

  it('restores the original values when removed, and stops measuring', () => {
    const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(806)
    const { card } = mountCard({ value: 347 })
    card.style.setProperty('overflow-y', 'hidden')

    const stop = fitCardToViewport(card)
    stop()

    expect(card.style.maxHeight).toBe('')
    expect(card.style.overflowY).toBe('hidden')

    height.mockReturnValue(500)
    window.dispatchEvent(new Event('resize'))
    expect(card.style.maxHeight).toBe('')
  })
})
