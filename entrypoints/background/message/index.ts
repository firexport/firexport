import type { Browser } from 'wxt/browser'

import { flushIfPending } from '../analytics/queue'
import { analyticsHandler } from './analytics.message'
import { cloudBackupHandler } from './cloudBackup.message'
import { consoleMissHandler } from './consoleMiss.message'
import { feedbackHandler } from './feedback.message'
import { googleHandler } from './google.message'
import { licenseHandler } from './license.message'
import { readMeterHandler } from './readMeter.message'
import { updateHandler } from './update.message'

const handler = {
  ...analyticsHandler,
  ...cloudBackupHandler,
  ...consoleMissHandler,
  ...feedbackHandler,
  ...googleHandler,
  ...licenseHandler,
  ...readMeterHandler,
  ...updateHandler,
}

export function messageHandler(req: any, ctx: Browser.runtime.MessageSender, sendRes: (response?: any) => void) {
  ;(async () => {
    try {
      const { type } = req

      if (typeof type !== 'string') {
        throw new Error('no req type')
      }

      if (!handler[type]) {
        throw new Error(`unknown req type: ${type}`)
      }

      const resData = await handler[type](req.data, ctx)
      sendRes({
        data: resData === undefined ? null : resData,
        error: null,
      })
    } catch (e) {
      console.log(e)

      sendRes({
        data: null,
        error: {
          name: e instanceof Error ? e.name : 'unknown',
          message: e instanceof Error ? e.message : 'unknown',
        },
      })
    }

    // INFO: After handling any message, the queue is sent if anything is left in it: reopening the console is the next
    // flush. This is in place of using a new permission (alarms). The response has already gone out, so waiting here
    // does not hold up the caller.
    await flushIfPending().catch((e) => console.log(e))
  })()

  return true
}
