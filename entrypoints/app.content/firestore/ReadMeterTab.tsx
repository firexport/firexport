import { useRef } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { OpenInNewIcon } from '../ui/icons'
import { NewsDot, useNewsSpot } from '../ui/NewsMark'
import { FirexportLogo } from '../ui/FirexportLogo'
import { allowInProject } from '../plan/projectPlan'
import { trackConsoleTool } from '../views'
import { currentReadMeterSessionId, flushReadMeter } from './readMeter'

// The **entry point** of the read meter (2026-09-26): the `Console usage` tab (`Read meter` until 2026-12-11) at the
// end of the Firestore tab bar ('Data, Rules, Indexes, Disaster Recovery, Usage, Query insights'). A click writes the
// reads counted by this tab to `storage.local` and opens the extension page (`meter.html`) in a new tab next to this
// console tab (background/message/readMeter.message.ts).
//
// **Everyone sees the tab, and the opened page shows the counts to everyone** (decided 2026-09-28; for the two days
// before that, the page checked the license and showed Free users a locked screen). This tab never asked for the
// license. Since 2026-12-13 a Free user's counts are only those of the active project; other projects are neither
// counted nor shown (header comment of utils/readMeter.ts, "Free: the active project only").
//
// **It looks like a console tab but is not one.** Its appearance (40px high, 16px left and right, Google Sans 500 14px,
// ink-2 text) follows the console tab (`a.mat-mdc-tab-link`) measured on 2026-09-26. But it is not a console route, so
// it **never gets the active state (primary color, underline)**: a click only opens a new tab and this screen stays as
// it is. The logo and the new-tab icon show that difference (the logo says that it belongs to the extension, not to the
// console; the same reasoning as the brand line of PanelGoTo).
//
// **It is a button, not a link (`<a href>`)**, because the background does the opening. A link from a console page to
// an extension page would need `web_accessible_resources`, which means changing the manifest.
//
// The text follows the console's language (utils/i18n, 2026-09-27), all the more because it sits among the console's
// own tabs.

export function ReadMeterTab() {
  const t = useMessages()
  // A click while it is opening is ignored, because two clicks would open two meter tabs. It is a ref and not state
  // because a second click in the same tick has to be blocked too, before the next render.
  const isOpeningRef = useRef(false)
  // The dot shown while this tab is new (2026-12-13, ui/NewsMark.tsx; `console-usage` in utils/news.ts). It disappears
  // on click.
  const newsSpot = useNewsSpot('console-usage')

  const open = async () => {
    if (isOpeningRef.current) {
      return
    }

    isOpeningRef.current = true

    try {
      // INFO: Opens even when the write fails: the page shows the counts written so far. Slightly old counts are better
      // than a tab that does nothing when clicked.
      try {
        await flushReadMeter()
      } catch (e) {
        console.log(e)
      }

      await requestOpenReadMeter(currentReadMeterSessionId())

      // Sent only when it opened. Carries no database, path or count (`ConsoleTool` in background/analytics/views.ts).
      trackConsoleTool('read_meter', { outcome: 'open' })
    } catch (e) {
      console.log(e)
    } finally {
      isOpeningRef.current = false
    }
  }

  return (
    <button
      type="button"
      className="read-meter-tab"
      title={t.readMeterTab.label}
      aria-label={t.readMeterTab.label}
      onClick={() => {
        newsSpot.open()

        // INFO: Active project (2026-12-13, plan/projectPlan.ts): when a Free user clicks in another project, the
        // pricing dialog opens instead of the usage page.
        if (allowInProject('read_meter')) {
          open()
        }
      }}
    >
      <FirexportLogo size={16} />
      <span className="text">{t.readMeterTab.text}</span>
      <span className="icon">
        <OpenInNewIcon />
      </span>
      {newsSpot.hasDot ? <NewsDot /> : null}
    </button>
  )
}
