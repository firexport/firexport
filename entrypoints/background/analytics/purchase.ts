import type { Activation } from '../api/lemonsqueezy.api'
import { isTechnicalDataAllowed } from '../dataCollection'
import { getInstallRecord, noteReportedOrder } from '../identity'
import { netUsd, pricingVersion, variantOf } from './pricing'
import { track } from './track'

// `purchased`, from the license activation response (what it carries is in docs/analytics.md).
//
// The extension that activates is that install, so attribution is 100%: neither a checkout deep link nor a server
// webhook is needed. There are two costs: the response has no amounts, so they are set from the list price table
// (pricing.ts), and someone who buys but never enters the key is not captured.
//
// **It is sent only when both conditions are met.**
//  - `activation_usage === 1`: activating the same key on two devices would send it twice with different distinct_ids,
//    and since Mixpanel's deduplication key includes distinct_id, fixing the $insert_id does not prevent it. Only the
//    first activation of the key counts as revenue. Old lifetime licenses have a limit of 3, so without this the
//    revenue would be counted up to 3 times.
//  - `order_id` is not in the record's `reportedOrders`: reactivating after a deactivate brings the usage back to 1.
// If it cannot be sent, it is skipped silently. The caller (license.message.ts) calls it after saving the key, without
// waiting.

/**
 * true if it was sent. false if a condition is not met, the gate is closed or the response lacks something. If it
 * throws, the caller swallows it with a log.
 */
export async function reportPurchase(activation: Activation): Promise<boolean> {
  const { meta, licenseKeyInfo } = activation

  if (!meta || !licenseKeyInfo) {
    return false
  }

  const orderId = meta.order_id

  // INFO: $insert_id is `purchased-<order_id>`, so without an order_id it would be `purchased-undefined`. Such an event
  // is never created.
  if (typeof orderId !== 'number' || !Number.isFinite(orderId)) {
    return false
  }

  if (licenseKeyInfo.activation_usage !== 1) {
    return false
  }

  // D-7. track() looks at the same gate, but it has to be checked here first so that no install record is created in a
  // Firefox where it was denied.
  if (!(await isTechnicalDataAllowed())) {
    return false
  }

  const record = await getInstallRecord()

  if (record.reportedOrders.includes(orderId)) {
    return false
  }

  const { tier, listUsd } = variantOf(meta.variant_id)

  if (tier === 'unknown') {
    console.log(`analytics: unknown variant ${String(meta.variant_id)} — not in VARIANTS of pricing.ts`)
  }

  const money = netUsd(listUsd)

  // INFO: Not the activation time but **the time the key was created**, that is, the order time. Even if the activation
  // comes days later, the cohort and p50/p90 do not shift. /import accepts past times. If it cannot be read, it is now.
  const createdAt = typeof licenseKeyInfo.created_at === 'string' ? Date.parse(licenseKeyInfo.created_at) : Number.NaN
  const orderTime = Number.isFinite(createdAt) ? createdAt : Date.now()

  const queued = await track('purchased', {
    time: orderTime,
    // Mixpanel accepts only up to 36 bytes of [A-Za-z0-9-], so no colons. order_id is a number.
    $insert_id: `purchased-${orderId}`,
    order_id: orderId,
    variant_id: meta.variant_id,
    variant_name: meta.variant_name,
    product_name: meta.product_name,
    tier,
    gross_usd: money.grossUsd,
    fee_usd: money.feeUsd,
    net_usd: money.netUsd,
    pricing_version: pricingVersion(orderTime),
    activation_limit: licenseKeyInfo.activation_limit,
    activation_usage: licenseKeyInfo.activation_usage,
    // Neither the license key nor the buyer's email (`customer_email`, until 2026-12-23) is included. A purchase is
    // looked up by its order: the email → the order in Lemon Squeezy → `order_id`, which is the ID of the order in their
    // API and not the `order_number` printed on the receipt.
  })

  if (queued) {
    await noteReportedOrder(orderId)
  }

  return queued
}
