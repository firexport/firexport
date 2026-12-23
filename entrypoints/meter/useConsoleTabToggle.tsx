import { useMessages } from '../../utils/i18n/current'
import { readReadMeterTabHidden, setReadMeterTabHidden, watchReadMeterTabHidden } from '../../utils/readMeter'

// The button that hides the `Console usage` tab (`Read meter` until 2026-12-11) at the end of the console's Firestore
// tab bar and brings it back (2026-09-27). It is for removing the tab from the console of someone it bothers, not for
// blocking the way in altogether. The value is READ_METER_TAB_HIDDEN_KEY of utils/readMeter.ts, and the console tab
// (the eighth gate of checkAndRender.tsx) listens to it and removes the tab or puts it back without a refresh.
//
// The tab appears for everyone, so it can bother anyone. When it is hidden, there is still a way to this page: the
// meter button in the header of the toolbar popup (popup/App.tsx) is always there, whatever this value is, and the line
// shown right after hiding points it out.
//
// The button in the header (`meter-tab-toggle`) and the notice line below the header (`meter-tab-status`) are returned
// separately, because they go in different places of the header.

type Status = 'hidden' | 'shown' | 'error' | null

export function useConsoleTabToggle() {
  const t = useMessages()
  /**
   * Whether the console tab is hidden. null before it has been read, and then the button is not rendered (so that the
   * opposite text does not show for an instant).
   */
  const [hidden, setHidden] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  /**
   * The result of the click just made. Before a click there is no line: someone who hid the tab long ago is not told
   * about it every time. The text of the button states the current state.
   */
  const [status, setStatus] = useState<Status>(null)

  useEffect(() => {
    let isMounted = true
    // INFO: If a changed value (this page in another window) arrives before the first read finishes, that value is
    // newer, so a late first read does not overwrite it.
    let hasChanged = false

    const unwatch = watchReadMeterTabHidden((next) => {
      hasChanged = true

      if (isMounted) {
        setHidden(next)
      }
    })

    readReadMeterTabHidden().then((stored) => {
      if (isMounted && !hasChanged) {
        setHidden(stored)
      }
    })

    return () => {
      isMounted = false
      unwatch()
    }
  }, [])

  const toggle = useCallback(async () => {
    if (hidden === null || busy) {
      return
    }

    const next = !hidden

    setBusy(true)

    try {
      await setReadMeterTabHidden(next)
      setHidden(next)
      setStatus(next ? 'hidden' : 'shown')
    } catch (e) {
      console.log(e)
      setStatus('error')
    } finally {
      setBusy(false)
    }
  }, [hidden, busy])

  const button =
    hidden === null ? null : (
      <button
        type="button"
        className="meter-tab-toggle"
        title={hidden ? undefined : t.meter.hideTabHint}
        disabled={busy}
        onClick={() => {
          toggle().catch((e) => console.log(e))
        }}
      >
        {hidden ? t.meter.showTab : t.meter.hideTab}
      </button>
    )

  // INFO: The place for the notice is there from the start (with no height when empty). A screen reader reads the
  // changed text of a `role="status"` that already exists; some do not read it when the element itself is inserted
  // after the click.
  const line = (
    <div className="meter-tab-status" role="status">
      {status === null ? null : (
        <p className={status === 'error' ? 'error' : undefined}>
          {status === 'hidden' ? t.meter.tabHidden : status === 'shown' ? t.meter.tabShown : t.meter.tabToggleError}
        </p>
      )}
    </div>
  )

  return { button, line }
}
