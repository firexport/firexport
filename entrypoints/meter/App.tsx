import { useMessages } from '../../utils/i18n/current'
import { MeterView } from './MeterView'
import { useConsoleTabToggle } from './useConsoleTabToggle'

// The extension page of the read meter (2026-09-26). The `Console usage` tab (`Read meter` until 2026-12-11) at the end
// of the console's Firestore tab row opens `meter.html?session=<session ID of that tab>` in a new tab through the
// background.
//
// **The numbers are shown to everyone** (free for all since 2026-09-28). For the two days before that, the license was
// the gate: free users saw a description, a dimmed fake preview and an upgrade card. That screen and the check were
// removed as a whole. This page makes no requests to LemonSqueezy. Since 2026-12-13 free users see only the numbers of
// the active project; the stored decision (`googleFreeProject`) is asked for it (useShownProject.ts). There is no
// pricing card then either. `ui_view` (`read_meter`) is sent by main.tsx.

export function App({ sessionId }: { sessionId: string | null }) {
  const t = useMessages()
  // The button that hides the console tab and brings it back (2026-09-27). The tab appears for everyone, so anyone may
  // find it in the way.
  const consoleTab = useConsoleTabToggle()

  return (
    <div className="meter">
      <header className="meter-header">
        <div className="meter-header-inner">
          {/* This is an extension page, so the extension asset is loaded simply by its path (as in the popup). The
              name is next to it as text, so it is decoration. */}
          <img className="meter-logo" src="/icon/128.png" alt="" aria-hidden="true" width={20} height={20} />
          <span className="meter-brand">Firexport</span>
          <span className="meter-crumb-sep" aria-hidden="true">
            /
          </span>
          <span className="meter-crumb">{t.meter.crumb}</span>
          <div className="meter-header-actions">{consoleTab.button}</div>
        </div>
        {consoleTab.line}
      </header>

      <div className="meter-content">
        <MeterView sessionId={sessionId} />
      </div>
    </div>
  )
}
