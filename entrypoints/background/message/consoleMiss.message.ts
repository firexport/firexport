import { reportConsoleMiss } from '../consoleMiss'
import type { MessageHandler } from './type'

// For when the content script detects that the console has changed (entrypoints/app.content/consoleMiss.ts). See
// ../consoleMiss.ts for what is sent and when.

export const consoleMissHandler: MessageHandler = {
  async reportConsoleMiss(data) {
    return reportConsoleMiss({
      point: data?.point,
      shape: data?.shape,
      lang: data?.lang,
      edition: data?.edition,
    })
  },
}
