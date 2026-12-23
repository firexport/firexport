import { getInstallRecord } from '../identity'
import { buildEvent, readEnv } from '../api/mixpanel.api'
import { isTechnicalDataAllowed } from '../dataCollection'
import { enqueue, flush, isViewEvent, scheduleFlush } from './queue'
import { takePageViewQuota } from './views'

/**
 * The order in which one event goes out.
 *
 * (0) Gate: if `technicalAndInteraction` is denied in Firefox, the event is **not even queued** (D-7). The install UUID
 *     is an identifier that exists only for analytics, so when that category is denied there is nothing to use as
 *     distinct_id.
 * (0') `page_view` only: the daily cap (views.ts). Over the cap, the event is not queued, and the number counted is
 * sent with the next page_view.
 * (1) Get the record → (2) write the event to the queue **first** → (3) try a flush. View events are not sent right
 *     away; they are collected for a moment and then sent (the header comment of queue.ts).
 *
 * Events from outside the console (`installed`, `purchased`) do not go through this function and call the queue
 * directly, because they have no tab. Returns true if the event was queued, false if the gate or the cap stopped it. A
 * failed send is not visible here: it stays in the queue and the backoff.
 */
export async function track(event: string, props: Record<string, any>): Promise<boolean> {
  if (!(await isTechnicalDataAllowed())) {
    return false
  }

  let quotaProps: Record<string, number> = {}

  if (event === 'page_view') {
    const { admitted, capped } = await takePageViewQuota()

    if (!admitted) {
      return false
    }

    if (capped > 0) {
      quotaProps = { page_view_capped: capped }
    }
  }

  const [record, env] = await Promise.all([getInstallRecord(), readEnv()])

  await enqueue(buildEvent(event, { ...props, ...quotaProps }, record, env))

  if (isViewEvent(event)) {
    scheduleFlush()
  } else {
    await flush()
  }

  return true
}
