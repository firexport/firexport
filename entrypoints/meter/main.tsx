import React from 'react'
import ReactDOM from 'react-dom/client'
import { followPopupTheme } from '../../utils/displayOptions'
import { setLocale } from '../../utils/i18n/current'
import { resolveUiLocale } from '../../utils/i18n/uiLanguage'
import type { ViewedUi } from '../background/analytics/views'
import { App } from './App'
// INFO: **The popup's stylesheet is loaded first.** The color tokens (`--fx-*`), dark mode and one class of the popup
// that this page uses as it is (`.skeleton`, the placeholder while the records are being read) are there. On top of it,
// `./style.scss` lifts the popup's fixed width (400px) and spreads it out as a page. So **changing the popup's token
// names or `.skeleton` changes this page too.** The classes of this page itself start with `meter-` and do not collide
// with the popup's (until the locked screen was removed on 2026-09-28, the popup's pricing and activation views were
// drawn here too).
import '../popup/style.scss'
import './style.scss'

// The extension page of the read meter (2026-09-26). The `Console usage` tab in the console (`Read meter` until
// 2026-12-11) opens it as `meter.html?session=<session ID>`. **Do not put comments in `index.html`**: vite does not
// strip HTML comments, so they ship in the installed copy (popup/main.tsx).
//
// **The language is decided before drawing** (2026-09-27, utils/i18n/uiLanguage.ts, the same rule as the popup): the
// language of the console seen last, or the browser's UI language if there is none. The console tab that opens this
// page has just written that value, so it is usually the same language as that console. If it cannot be decided, the
// page is drawn in English.

const root = document.getElementById('root')

if (!root) {
  throw new Error('no root element in meter.html')
}

const sessionId = new URLSearchParams(location.search).get('session') || null

// **The theme follows the popup's** (2026-11-20, the popup theme in the display settings; utils/displayOptions.ts). It
// uses the same stylesheet and tokens, so it has to have the same colors as the popup. It is read alongside the
// language, and the page is drawn once both are decided. When it is saved in the popup, this page follows if it is
// open.
Promise.all([
  resolveUiLocale().catch((e) => {
    console.log(e)
    return 'en' as const
  }),
  followPopupTheme(document.documentElement).catch((e) => console.log(e)),
]).then(([locale]) => {
  setLocale(locale)

  // INFO: One `ui_view` (`read_meter`) each time the page opens. It is sent here and not in an effect for the same
  // reason as in the popup: StrictMode runs effects twice in dev. This is after the language is decided, so `ui_lang`
  // is sent (the language this page is drawn in; there is no `console_lang`, since this is outside the console).
  // **`plan` is not sent** (2026-09-28): everyone sees the same screen, and the plan is in the profile
  // (analytics/profile.ts). Counts, databases, paths and the session ID are not sent either.
  requestTrack('ui_view', { ui: 'read_meter' satisfies ViewedUi, ui_lang: locale }).catch((e) => console.log(e))

  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App sessionId={sessionId} />
    </React.StrictMode>,
  )
})
