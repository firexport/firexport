import { describe, expect, it } from 'vitest'
import {
  LIST_PRICE_USD,
  PRICING_V2_STARTS_AT,
  VARIANTS,
  netUsd,
  pricingVersion,
  variantOf,
} from '../entrypoints/background/analytics/pricing'

// This is a regression test. It pins the list price table as the correct behavior: the fee formula, the variant → tier
// mapping, and that the pricing dialog and purchased read the same numbers.

describe('netUsd', () => {
  it.each([
    [2.9, 2.9, 0.65, 2.25],
    [4.9, 4.9, 0.75, 4.15],
    [1, 1, 0.55, 0.45],
    [10, 10, 1, 9],
    // Rounding to cents: a fee of 1.495 becomes 1.5.
    [19.9, 19.9, 1.5, 18.4],
  ])('$%s → gross %s / fee %s / net %s', (list, gross, fee, net) => {
    expect(netUsd(list)).toEqual({ grossUsd: gross, feeUsd: fee, netUsd: net })
  })

  it('with list price 0 (an unknown variant) only the fee is left, and the net does not go below 0', () => {
    expect(netUsd(0)).toEqual({ grossUsd: 0, feeUsd: 0.5, netUsd: 0 })
  })

  it('leaves no floating-point residue: computed in integer cents', () => {
    expect(netUsd(19.9).netUsd).toBe(18.4)
    expect(String(netUsd(19.9).netUsd)).toBe('18.4')
  })
})

describe('variantOf', () => {
  it.each([
    [668070, 'month', LIST_PRICE_USD.month],
    [668069, 'year', LIST_PRICE_USD.year],
    [621271, 'lifetime', LIST_PRICE_USD.lifetime],
  ])('%s → %s $%s: numeric ids read from the public checkout pages on 2026-09-11', (variantId, tier, listUsd) => {
    expect(variantOf(variantId)).toEqual({ tier, listUsd })
  })

  it.each([
    [2178320, 'pass', 2.9],
    [2178354, 'pass_5', 4.9],
  ])(
    '%s → %s $%s: the two passes of the 2026-10-06 change (numeric ids read from the LS dashboard)',
    (variantId, tier, listUsd) => {
      expect(variantOf(variantId)).toEqual({ tier, listUsd })
    },
  )

  it('the 1-month and 1-year variants stay after the change: a key bought before it still gets its revenue when activated now', () => {
    expect(variantOf(668070).tier).toBe('month')
    expect(variantOf(668069).tier).toBe('year')
  })

  it.each([
    ['a number not in the table', 999999],
    ['a string', '668070'],
    ['undefined', undefined],
    ['null', null],
  ])('%s is unknown / 0', (_label, variantId) => {
    expect(variantOf(variantId)).toEqual({ tier: 'unknown', listUsd: 0 })
  })

  it('the numbers of the price table equal the LIST_PRICE_USD drawn by the pricing dialog: the same number is not kept in two places', () => {
    const listed = Object.values(VARIANTS).map((variant) => variant.listUsd)

    expect(listed).toEqual(expect.arrayContaining(Object.values(LIST_PRICE_USD)))
    expect(listed).toHaveLength(Object.keys(LIST_PRICE_USD).length)
  })
})

describe('pricingVersion', () => {
  it('everything is v1 without an effective time', () => {
    expect(pricingVersion(Date.parse('2030-01-01T00:00:00Z'), null)).toBe('v1')
  })

  it('is v2 from the time the two passes were published in LS on 2026-10-06', () => {
    expect(PRICING_V2_STARTS_AT).toBe('2026-10-06T13:19:36Z')
    expect(pricingVersion(Date.parse('2026-10-06T13:19:35.999Z'))).toBe('v1')
    expect(pricingVersion(Date.parse('2026-10-06T13:19:36Z'))).toBe('v2')
  })

  it('with an effective time it is decided by the order time: the variant cannot tell (lifetime has the same variant before and after the change)', () => {
    const startsAt = '2026-10-01T00:00:00Z'

    expect(pricingVersion(Date.parse('2026-09-30T23:59:59Z'), startsAt)).toBe('v1')
    expect(pricingVersion(Date.parse('2026-10-01T00:00:00Z'), startsAt)).toBe('v2')
    expect(pricingVersion(Date.parse('2026-10-02T00:00:00Z'), startsAt)).toBe('v2')
  })
})
