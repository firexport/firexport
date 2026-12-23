// The list price table.
//
// The `/activate` response of Lemon Squeezy has no amounts (only order webhooks give total and tax, and we do not build
// those). So the revenue of `purchased` is set from constants inside the extension. **That revenue is based on list
// prices and on activations, and does not reflect refunds**: taxes, discount codes, exchange rates and refunds all make
// `net_usd` higher than it really is. The fee constants are to be corrected against the first payout statement.
//
// The numeric `variant_id`s were read on 2026-09-11 from the Inertia `data-page` JSON of the public checkout pages
// (`/checkout/buy/<slug>`). `variant.name` is `Default` for all three, so the tier is decided **only by this number,
// not by the name**.
//
// The numbers drawn by the pricing dialog (app.content/ui/UpgradeDialogs.tsx) and the toolbar popup
// (popup/PlansView.tsx) are the `LIST_PRICE_USD` here too, so the same number is not kept in several places. The
// landing site has one more copy of the same table: when one side is changed, change the other too.
//
// **Prices were changed on 2026-10-06** (as announced on 2026-09-29). The 3-day pass at $2.9 and the 5-pass pack at
// $4.9 are newly on sale; lifetime stays at $19.9 with its activation limit going from 3 → 1; 1-month ($1) and 1-year
// ($10) are no longer sold. The two pass products were published by hand in LS after 1.4.11 went out to the store, and
// 1-month and 1-year were taken down; that time is `PRICING_V2_STARTS_AT` below.

export type Tier = 'pass' | 'pass_5' | 'lifetime' | 'month' | 'year' | 'unknown'

// **Since 2026-11-23 only the lifetime license is sold** (Personal Pro on the landing site is also just the lifetime
// license). So the list of terms on sale (`PLAN_TERMS`: from 2026-10-06 to 11-23 the 3-day pass, the 5-pass pack and
// lifetime, shown as the term toggle of the pricing dialog and the rows of the popup's price table) was removed. The
// pricing dialog and the popup have a Personal / Team toggle, and Personal Pro draws `LIST_PRICE_USD.lifetime`. The two
// passes stay in `Tier`, `LIST_PRICE_USD` and `VARIANTS`: keys already bought are still activated (for the 5-pass pack
// the extension counts the 72 hours, `isPassVariant`), the popup's active card draws their name (`upgrade.term`), and
// `purchased` sets the revenue from those values. It is the same as when 1-month and 1-year were taken down.

/**
 * The number in the activation limit row of the lifetime license (`upgrade.activateUpTo`), the same value as in the LS
 * product settings (2026-10-06; 3 before the change). The real limit is set per key by LS, and the popup's active card
 * draws that value. Drawn by both the pricing dialog (ui/useUpgrade.ts) and the popup's pricing view
 * (popup/PlansView.tsx, 2026-11-20).
 */
export const LIFETIME_ACTIVATION_LIMIT = 1

/**
 * The two ways prices are shown: personal and team (2026-11-23; the Personal / Team switch of the landing site's
 * pricing section, with the text in `upgrade.audience`). The toggle of the popup's pricing view (popup/PlansView.tsx)
 * switches the Pro card between personal (lifetime) and Team Pro, and the toggle of the console's pricing dialog
 * (ui/UpgradeDialogs.tsx) has the same two. The Free card is the same in both. The first one is selected initially. It
 * is not included in any event.
 */
export const PRICING_AUDIENCES = ['personal', 'team'] as const

export type PricingAudience = (typeof PRICING_AUDIENCES)[number]

/**
 * The Team Pro price per member per month (USD, 2026-11-23; the same number as the Team price on the landing site).
 * **Not on sale yet**: the pricing dialog and the popup's pricing view only draw it with 'Coming soon'. There is no
 * product in LS, so it is not in `VARIANTS` or `Tier`; when sales start, add its variant there.
 */
export const TEAM_PRICE_USD = 3.9

/**
 * List prices (USD). On a price change, edit only this. 'month' and 'year' (since 2026-10-06) and 'pass' and 'pass_5'
 * (since 2026-11-23) are no longer sold but **are not deleted**: when a key bought before that is activated now,
 * `purchased` still sets the revenue from these values (`VARIANTS` below).
 */
export const LIST_PRICE_USD = {
  pass: 2.9,
  pass_5: 4.9,
  lifetime: 19.9,
  month: 1,
  year: 10,
} as const

/**
 * Numeric `variant_id` of LS → tier and list price. When a new variant appears, **add it here**: if it is missing, that
 * purchase goes out as `tier: 'unknown'`, `gross_usd: 0` and lowers the numerator. The first three were read from the
 * public checkout pages on 2026-09-11, and the two passes were added on 2026-10-06; after publishing, their prices of
 * 290 and 490 cents were checked against the LS API (`GET /v1/variants/<id>`).
 */
export const VARIANTS: Record<number, { tier: Tier; listUsd: number }> = {
  2178320: { tier: 'pass', listUsd: LIST_PRICE_USD.pass },
  2178354: { tier: 'pass_5', listUsd: LIST_PRICE_USD.pass_5 },
  621271: { tier: 'lifetime', listUsd: LIST_PRICE_USD.lifetime },
  668070: { tier: 'month', listUsd: LIST_PRICE_USD.month },
  668069: { tier: 'year', listUsd: LIST_PRICE_USD.year },
}

/**
 * The effective time of the price change (ISO 8601 UTC). **It is the time the two passes were published in LS**; if
 * null, every order is `v1`. The variant cannot tell, because lifetime has the same variant before and after the change
 * (`pricing_version`).
 *
 * Read from the product `updated_at` of the LS API (2026-10-06): the 3-day pass was published at 13:19:36Z and the
 * 5-pass pack at :39; 1-month, 1-year and lifetime went to draft at :43, :45 and :47. It was all changed in one go
 * within 11 seconds. No order falls on this boundary.
 */
export const PRICING_V2_STARTS_AT: string | null = '2026-10-06T13:19:36Z'

export const UNKNOWN_VARIANT = { tier: 'unknown', listUsd: 0 } as const satisfies { tier: Tier; listUsd: number }

/** An unknown variant (not a number, or not in the table) is `unknown`/0. The caller logs it with console.log. */
export function variantOf(variantId: unknown): { tier: Tier; listUsd: number } {
  if (typeof variantId !== 'number') {
    return UNKNOWN_VARIANT
  }

  return VARIANTS[variantId] ?? UNKNOWN_VARIANT
}

/**
 * Whether it is a 5-pass key: whether `variant_id` is `pass_5` in `VARIANTS` (2026-10-07). Only for this key does the
 * extension count 72 hours per activation. LS counts a key's duration **from the time of purchase** and has no setting
 * to change that, so the LS duration is set long, as "the period in which passes can be used", and the extension counts
 * the 72 hours of a single pass. The number (2178354) is not written anywhere else; the check is always this function.
 * The 3-day pass (`pass`) is not included: it stays exactly as LS sells it (3 days from the purchase).
 */
export function isPassVariant(variantId: unknown): boolean {
  return variantOf(variantId).tier === 'pass_5'
}

/**
 * Net revenue based on the list price. The LS fee is 5% of the order total + $0.50, rounded to cents. 0 if below 0.
 * $2.9 → 2.25, $4.9 → 4.15, $19.9 → 18.40 ($1 → 0.45, $10 → 9.00). Computed in integer cents so that no floating-point
 * residue is left.
 */
export function netUsd(listUsd: number): { grossUsd: number; feeUsd: number; netUsd: number } {
  const listCents = Math.round(listUsd * 100)
  const feeCents = Math.round(0.05 * listCents) + 50
  const netCents = Math.max(0, listCents - feeCents)

  return { grossUsd: listCents / 100, feeUsd: feeCents / 100, netUsd: netCents / 100 }
}

/** `v2` if the order time (ms) is at or after the effective time. The second argument is for tests. */
export function pricingVersion(orderTimeMs: number, startsAt: string | null = PRICING_V2_STARTS_AT): 'v1' | 'v2' {
  if (startsAt === null) {
    return 'v1'
  }

  return orderTimeMs >= Date.parse(startsAt) ? 'v2' : 'v1'
}
