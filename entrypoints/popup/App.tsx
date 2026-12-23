import type { ActivationInfo } from '../../utils'
import { canSignInWithGoogle } from '../../utils/googleApi'
import { useMessages } from '../../utils/i18n/current'
import { useNewsState } from '../../utils/newsStore'
import { IS_OFFICIAL_BUILD } from '../../utils/officialBuild'
import { AccountIcon, ReadMeterIcon, SettingsIcon } from '../app.content/ui/icons'
import { AccountView } from './AccountView'
import { ActivateView } from './ActivateView'
import type { ConsoleScreenId } from './consoleFeatures'
import { FeaturesView } from './FeaturesView'
import { FeedbackView } from './FeedbackView'
import { HomeView } from './HomeView'
import { NewsLine, NewsView } from './NewsView'
import { PlansView } from './PlansView'
import { SettingsView } from './SettingsView'
import { VersionButton } from './VersionButton'

// The toolbar popup. It swaps three views inside one card: the header (brand) and the footer (links) are fixed, and
// only the middle changes.
//
// The order of the views is the same as the console's upgrade flow (pricing → license). The fourth view is the export
// options (2026-09-23), opened with the gear in the header; it writes to the same place (utils/exportOptions.ts) as the
// console's settings dialog. The fifth is feedback (2026-10-06, `FeedbackView.tsx`), opened by `Send feedback` in the
// footer; it is stored in the same place as `/feedback/` in the footer of the landing site. (From 2026-09-24 to 10-23
// there was a recent queries view opened by a clock in the header; that feature was removed.) Since 2026-11-20 the
// console screen rows at the top of the first screen open the view of buttons added to the console
// (`FeaturesView.tsx`), starting at that screen. Since 2026-12-13, if there is unseen news, one line appears below the
// header of the first screen and opens the news view (`NewsView.tsx`). **The console's code is not reused**:
// `ui/useUpgrade.ts` sends `ui_view` (`pricing_modal`, `license_modal`) every time a dialog opens, and its styles
// depend on the console's CSS variables. Reusing it here would silently start sending those events from a context with
// no tab and no account email. The popup sends only the one `ui_view` (`popup`) of `main.tsx`, and whether the popup
// sent someone to the console is told by the `page_view` that follows.
//
// Calls to the background use only the wrappers in `utils/`. This file used to have its own copy of the same function
// (`requestDeactivateLicense`).
//
// **`main.tsx` decides the language of the text before rendering** (utils/i18n/uiLanguage.ts, 2026-09-27): the language
// of the console seen last, or the browser's UI language if there is none. Here only the table of that language is used
// (`useMessages`).

type LicenseState =
  | { status: 'loading' }
  | { status: 'none' }
  | { status: 'active'; activation: ActivationInfo }
  | { status: 'error'; message: string }

export type View = 'home' | 'plans' | 'activate' | 'settings' | 'feedback' | 'google' | 'features' | 'news'

export function App() {
  const t = useMessages()
  const [license, setLicense] = useState<LicenseState>({ status: 'loading' })
  const [view, setView] = useState<View>('home')
  // The screen that the button view (2026-11-20) shows first: the row that was clicked.
  const [featureScreen, setFeatureScreen] = useState<ConsoleScreenId>('firestore')
  // Where the back button of the button view returns to. The same rows are in two places, the first screen and the
  // settings view (2026-12-20).
  const [featuresFrom, setFeaturesFrom] = useState<'home' | 'settings'>('home')
  // INFO: The Google account button is rendered only in a build whose manifest has the `identity` permission
  // (2026-10-12); since 2026-10-21 (1.4.14) every build has it (`GOOGLE_API_RELEASE` in
  // scripts/google-api-release.mjs). The manifest does not change while the popup is open, so it is checked only once.
  // Since 2026-11-06 that one button opens sign-in, permissions and cloud save together (AccountView.tsx; before that,
  // cloud save had its own cloud button).
  const [showGoogle] = useState(canSignInWithGoogle)
  // News (2026-12-13, NewsView.tsx): if there is unseen news, one line appears below the header of the first screen,
  // and clicking it opens the news view.
  const news = useNewsState()

  // INFO: Reads the license details. **It goes out to LemonSqueezy only when `storage.sync` has a key**; without a key
  // the background returns null before the network (license.message.ts).
  const load = useCallback(async () => {
    setLicense({ status: 'loading' })

    try {
      const activation = await requestGetActivationInfo()
      setLicense(activation ? { status: 'active', activation } : { status: 'none' })
    } catch (e) {
      console.log(e)
      setLicense({ status: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }, [])

  useEffect(() => {
    load().catch((e) => console.log(e))
  }, [load])

  // Right after activation only the key and the instanceId are there. The limit, usage and expiry are known only to
  // LemonSqueezy, so it reads again; only then does the active screen show what is really the case.
  const onActivated = useCallback(async () => {
    setView('home')
    await load()
  }, [load])

  const onDeactivated = useCallback(() => {
    setLicense({ status: 'none' })
  }, [])

  const onSeeFeatures = (from: 'home' | 'settings') => (screen: ConsoleScreenId) => {
    setFeatureScreen(screen)
    setFeaturesFrom(from)
    setView('features')
  }

  return (
    // INFO: The settings view fixes the height of the popup (2026-10-14; `.popup.fixed-height` in style.scss, header
    // comment of SettingsView.tsx). The Google account, button and pricing (2026-11-20) views do the same.
    <div
      className={`popup${view === 'settings' || view === 'google' || view === 'features' || view === 'plans' ? ' fixed-height' : ''}`}
    >
      <header className="brand">
        {/* This is an extension page, so extension assets are loaded by plain path. The UI injected into the console
            runs on someone else's page and needed `runtime.getURL` and web_accessible_resources; neither is needed
            here. The name is next to it as text, so the image is decoration: alt is empty and it is hidden from
            screen readers. */}
        <img className="logo" src="/icon/128.png" alt="" aria-hidden="true" width={20} height={20} />
        <span className="name">Firexport</span>
        {/* A click checks for a new version and, if there is one, downloads it and reloads the extension
            (2026-11-19, VersionButton.tsx). */}
        <VersionButton />
        {/* The read meter (2026-09-27) and the export options (2026-09-23). They are in the header because of the
            height: with the deactivation confirmation open, the first screen is already 600px, so not one more row
            fits. The buttons use negative margins so that they do not change the header height (.brand in
            style.scss). The meter button opens a new tab, not a view. It is a way that is always there, also for
            someone who hid the tab in the console's Firestore tab bar. If there is a console tab being viewed, the
            background opens the meter with the session of that tab. */}
        <button
          type="button"
          className="icon-button header-button"
          aria-label={t.popup.readMeter}
          title={t.popup.readMeter}
          onClick={() => {
            requestOpenReadMeter().catch((e) => console.log(e))
          }}
        >
          <ReadMeterIcon />
        </button>
        {showGoogle ? (
          <button
            type="button"
            className={`icon-button header-button${view === 'google' ? ' active' : ''}`}
            aria-label={t.popup.googleAccount}
            title={t.popup.googleAccount}
            onClick={() => setView(view === 'google' ? 'home' : 'google')}
          >
            <AccountIcon />
          </button>
        ) : null}
        <button
          type="button"
          className={`icon-button header-button settings-button${view === 'settings' ? ' active' : ''}`}
          aria-label={t.popup.settings}
          title={t.popup.settings}
          onClick={() => setView(view === 'settings' ? 'home' : 'settings')}
        >
          <SettingsIcon />
        </button>
      </header>

      {view === 'home' ? <NewsLine news={news} onOpen={() => setView('news')} /> : null}

      {view === 'home' ? (
        <HomeView
          license={license}
          onRetry={load}
          onDeactivated={onDeactivated}
          onSeePlans={() => setView('plans')}
          onActivate={() => setView('activate')}
          onSeeFeatures={onSeeFeatures('home')}
        />
      ) : view === 'features' ? (
        <FeaturesView screen={featureScreen} onBack={() => setView(featuresFrom)} />
      ) : view === 'plans' ? (
        <PlansView onBack={() => setView('home')} onActivate={() => setView('activate')} />
      ) : view === 'settings' ? (
        <SettingsView onBack={() => setView('home')} onSeeFeatures={onSeeFeatures('settings')} />
      ) : view === 'feedback' ? (
        <FeedbackView onBack={() => setView('home')} />
      ) : view === 'google' ? (
        <AccountView onBack={() => setView('home')} />
      ) : view === 'news' ? (
        <NewsView news={news} onBack={() => setView('home')} />
      ) : (
        <ActivateView onBack={() => setView('home')} onActivated={onActivated} />
      )}

      {/* The footer is only on the first screen. With it, the pricing view would be 632px high, and the maximum
          height of a Chrome popup is 600px, so it would be cut off there (measured 2026-09-23). A drill-down view
          does one thing and has a back button, so nobody gets lost without the footer. */}
      {view === 'home' ? (
        <footer className="links">
          {/* target="_blank" is required. Without it the page opens **inside** the 400px popup, and the popup closes
              the moment it loses focus, so the user never sees that page. This contract used to exist only in an
              HTML comment in index.html, and that comment shipped all the way to the users' installs. Now
              test/popup.render.test.tsx pins it. */}
          <div className="row">
            {/* News (2026-12-13, NewsView.tsx): the place to open the list **at any time**, even without unseen
                news. The line below the header appears only when there is unseen news, so with that alone there
                would be no way to the list once everything has been seen. Like feedback, it is a button that opens a
                view, so no row is added. */}
            <button type="button" className="text-button" onClick={() => setView('news')}>
              {t.news.title}
            </button>
            <span className="sep" aria-hidden="true">
              ·
            </span>
            <a href="https://firexport.dev/changelog/" target="_blank" rel="noopener">
              {t.popup.changelog}
            </a>
            {/* Feedback (2026-10-06). Before 2026-10-06 there was a line with the email address below this ('Send
                feedback or questions to …'). It was replaced by this button, and the address moved to the last line
                of the feedback view. With one line less, the first screen is that much lower. */}
            <span className="sep" aria-hidden="true">
              ·
            </span>
            {/* Feedback from an unofficial build does not go to Firexport's server; it is sent to the issues of the
                repository. */}
            {IS_OFFICIAL_BUILD ? (
              <button type="button" className="text-button" onClick={() => setView('feedback')}>
                {t.popup.feedback}
              </button>
            ) : (
              <a href="https://github.com/firexport/firexport/issues" target="_blank" rel="noopener">
                {t.popup.feedback}
              </a>
            )}
          </div>
        </footer>
      ) : null}
    </div>
  )
}

export type { LicenseState }
