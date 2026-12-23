import type { UpdateCheck } from '../../utils'
import { requestCheckForUpdate } from '../../utils'
import { useMessages } from '../../utils/i18n/current'

// The version in the header of the toolbar popup (2026-11-19). Clicking it makes the background ask the store whether
// there is a new version (background/message/update.message.ts). If there is one, the extension is reloaded to install
// it, and the popup closes. In the meantime the text here tells the status. The result stays until the popup closes,
// and another click asks again.
//
// **Only `Try again later` (throttled) is shown briefly and then goes back to the version** (2026-11-20). While that
// text stays in the header, the version cannot be seen. After it goes back, the version can still be clicked again as
// before.
//
// **The place and the height are the same as before**: small text before the icon buttons on the right of the header.
// If the header grows by even 1px, the home view exceeds 600px (`.brand` in style.scss).
//
// When the browser does not know update checks (there is no `runtime.requestUpdateCheck`; this could not be measured in
// Firefox), only the text is shown, as before.

type State =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'done'; result: UpdateCheck }
  | { status: 'failed' }

/** How long `Try again later` is shown before it goes back to the version. */
export const THROTTLED_MS = 1_000

export function VersionButton() {
  const t = useMessages()
  const [current] = useState(manifestVersion)
  const [checkable] = useState(canCheckForUpdate)
  const [state, setState] = useState<State>({ status: 'idle' })

  const check = useCallback(async () => {
    setState({ status: 'checking' })

    try {
      setState({ status: 'done', result: await requestCheckForUpdate() })
    } catch (e) {
      console.log(e)
      setState({ status: 'failed' })
    }
  }, [])

  useEffect(() => {
    if (state.status !== 'done' || state.result.status !== 'throttled') {
      return
    }

    const timer = setTimeout(() => {
      setState({ status: 'idle' })
    }, THROTTLED_MS)

    return () => {
      clearTimeout(timer)
    }
  }, [state])

  if (!checkable || !current) {
    return <span className="version">{current}</span>
  }

  const updating = state.status === 'done' && state.result.status === 'update_available'

  return (
    <button
      type="button"
      className="version"
      title={t.popup.checkForUpdates}
      disabled={state.status === 'checking' || updating}
      onClick={() => {
        check().catch((e) => console.log(e))
      }}
    >
      {label(state, current, t)}
    </button>
  )
}

function label(state: State, current: string, t: ReturnType<typeof useMessages>): string {
  switch (state.status) {
    case 'idle':
      return current
    case 'checking':
      return t.popup.updateChecking
    case 'failed':
      return t.popup.updateFailed
    case 'done':
      switch (state.result.status) {
        case 'no_update':
          return t.popup.upToDate(current)
        case 'update_available':
          // When the browser does not give the new version (Chrome always does), only 'Updating' without a number, so
          // that no wrong number is drawn.
          return t.popup.updating(state.result.version ? `v${state.result.version}` : '')
        case 'throttled':
          return t.popup.updateThrottled
      }
  }
}

// INFO: Never throws. `getManifest` can throw without an extension context (the test harness), and an empty space here
// is better than the whole popup failing to open because of a version.
function manifestVersion(): string {
  try {
    return `v${browser.runtime.getManifest().version}`
  } catch (e) {
    console.log(e)
    return ''
  }
}

function canCheckForUpdate(): boolean {
  try {
    return typeof browser.runtime.requestUpdateCheck === 'function'
  } catch (e) {
    console.log(e)
    return false
  }
}
