import React from 'react'
import ReactDOM from 'react-dom/client'
import { followPopupTheme } from '../../utils/displayOptions'
import { startFeatureSwitches } from '../../utils/featureSwitchStore'
import { setLocale } from '../../utils/i18n/current'
import { resolveUiLocale } from '../../utils/i18n/uiLanguage'
import type { ViewedUi } from '../background/analytics/views'
import { App } from './App.tsx'
import './style.scss'

const root = document.getElementById('root')

if (!root) {
  throw new Error('no root element in popup.html')
}

// INFO: One `ui_view` (`popup`) every time the popup opens (2026-09-17). It is sent here rather than in an effect
// because StrictMode runs effects twice in dev. The popup is outside the console, so there is neither an account email
// nor a URL: it goes as a message without a tab, and the background sends it with only the tab properties left out
// (analytics.message.ts).
//
// **This is the only event the popup sends.** What is clicked inside is not counted. Whether the popup sent the user to
// the console is told by the `page_view` that follows (no new contract).
requestTrack('ui_view', { ui: 'popup' satisfies ViewedUi }).catch((e) => console.log(e))

// INFO: `index.html` keeps a **static fallback** inside `#root`: the brand header, two lines on how to use it, and one
// feedback link. It is visible only until the JS runs and is cleared here.
//
// Why it exists: when the popup UI moved into one React tree on 2026-09-23, the "how to use" and "feedback" cards,
// static in `index.html` until then, came to share React's fate. If the bundle did not load, at least those two used to
// be visible; now the screen would be blank. The fallback fills that gap. The stylesheet is a separate <link>, so it is
// drawn properly even if the JS dies.
//
// **Do not put comments in `index.html`.** vite does not strip HTML comments, so they ship as they are to users'
// installs (measured 2026-09-23: two comments were still in the built `popup.html`). That is why the explanation is
// here: comments in this file are removed from the bundle.
//
// We clear the container ourselves instead of relying on React's first commit to empty it. If it were not cleared, the
// fallback and the app would be shown on top of each other. `test/popup.view.test.tsx` pins this.
//
// **The language is decided before drawing** (2026-09-27, utils/i18n/uiLanguage.ts): the language of the console last
// seen, or the browser UI language without one. It is a single `storage.local` read, so it takes a few ms. Drawing
// before it is decided would visibly show English first and then change. If it cannot be decided, the popup is drawn in
// English.
//
// **The theme is set along with it** (2026-11-20, the popup theme of the display settings, utils/displayOptions.ts): it
// is `<html data-theme>`, and style.scss picks the colors by that attribute. It is read in parallel with the language,
// and the popup is drawn once both are decided. When the settings view saves, this popup follows right away. The static
// fallback before the JS runs uses the device's scheme.
//
// **The features turned off are read along with them** (2026-12-20, utils/featureSwitchStore.ts), so that the first
// screen is not seen drawn with everything on and then losing icons.
Promise.all([
  resolveUiLocale().catch((e) => {
    console.log(e)
    return 'en' as const
  }),
  followPopupTheme(document.documentElement).catch((e) => console.log(e)),
  startFeatureSwitches(),
]).then(([locale]) => {
  setLocale(locale)
  root.replaceChildren()

  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
})
