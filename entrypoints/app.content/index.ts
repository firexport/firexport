import type { ContentScriptContext } from '#imports'

import './firestore/style.scss'
import { checkAndRenderAuthUsersApp, saveAuthUsers } from './auth'
import { startEditUserMenu } from './auth/editUser/menu'
import { saveConsoleMiss } from './consoleMiss'
import { isPassingThrough } from './consoleRouter'
import {
  checkAndRenderFirestoreApp,
  checkAndRenderFirestoreEditorBuilder,
  checkAndRenderFirestorePanelDoc,
  checkAndRenderFirestorePanelGoTo,
  checkAndRenderFirestorePanelListFields,
  checkAndRenderFirestorePanelImport,
  checkAndRenderFirestorePipelineApp,
  checkAndRenderFirestoreQueryExplain,
  checkAndRenderFirestoreReadMeterTab,
  saveFirestoreData,
  saveFirestoreDocumentList,
  saveFirestorePipelineRun,
  saveFirestoreRunQuery,
} from './firestore'
import { checkAndRenderFirestoreChart } from './firestore/chart/gate'
import { checkAndRenderFirestoreJsQuery } from './firestore/jsQuery/gate'
import { startScriptReset } from './firestore/jsQuery/reset'
import { checkAndRenderFirestoreQuickQuery } from './firestore/quickQuery/gate'
import { startQuickQueryPanel } from './firestore/quickQuery/panelBar'
import { currentReadMeterSessionId, flushReadMeter, saveReadMeterRead, startReadMeter } from './firestore/readMeter'
import { startCollectionRenameMenu } from './firestore/rename/collectionMenu'
import { saveSchemaCollections } from './firestore/schema/collect'
import { startDocRenameMenu } from './firestore/rename/menu'
import { getMessages } from '../../utils/i18n/current'
import { startConsoleLocale } from './i18n'
import { setImportDialogContext } from './import/dialogHost'
import { checkAndRenderFirestoreIndexesApp, saveFirestoreIndexes } from './indexes'
import { checkAndRenderFirestoreQueryInsightsApp, saveQueryInsights } from './queryInsights'
import { checkAndRenderFirestoreRulesApp } from './rules'
import { trackPageView } from './views'
import { sendCloudBackupVisit, watchCloudSaveSignIn } from './cloudBackupVisit'
import { setCloudBackupToastContext } from './cloudBackupToast'
import { alertFailure } from './reportFailure'
import { setNewsToastContext } from './newsToast'
import { startFeatureSwitches } from '../../utils/featureSwitchStore'
import { startNewsState } from '../../utils/newsStore'
import { startLogoPreference } from './ui/FirexportLogo'
import { setPlanDialogContext } from './plan/PlanDialogHost'
import { projectAccessFor, startProjectPlan, subscribeProjectPlan, syncProjectPlanLocation } from './plan/projectPlan'

export default defineContentScript({
  matches: ['https://console.firebase.google.com/*'],
  runAt: 'document_start',
  cssInjectionMode: 'ui',
  async main(ctx) {
    // INFO: The language of the text the extension draws follows the console's `<html lang>` (2026-09-27, i18n.ts).
    // `<html>` already exists at document_start, so the language is set before the mount gates run, and changes are
    // followed. Does not throw.
    startConsoleLocale()

    // INFO: Starts reading the logo hiding of the display settings (2026-11-20, ui/FirexportLogo.tsx) before the mount
    // gates, so that the logo does not flash and vanish for someone who hid it. A save in the popup is followed without
    // a reload. Does not throw.
    startLogoPreference()

    // INFO: The features that can be turned on and off (2026-12-20, utils/featureSwitchStore.ts) also start being read
    // first, for the same reason: a button that was turned off must not appear briefly and vanish. Turning one on or
    // off in the popup is followed without a reload. Does not throw.
    startFeatureSwitches()

    // INFO: The import dialog (2026-10-12, import/dialogHost.tsx) lives not in the icon's host but in its own host at
    // the end of `<body>`. This hands over the context to use when that host is created. It draws nothing (the host is
    // created on the first open).
    setImportDialogContext(ctx)

    // INFO: The toast of the cloud backup (2026-11-03, cloudBackupToast.tsx) also lives in its own host at the end of
    // `<body>`, created when it is first shown.
    setCloudBackupToastContext(ctx)

    // INFO: News (2026-12-13, utils/news.ts): reads the seen state in advance (the moment a notice appears and the dot
    // on the button ask for it). The news notice after an export also appears in body.
    startNewsState()
    setNewsToastContext(ctx)

    // INFO: The active project check (2026-12-13, plan/projectPlan.ts; the only limit of the free plan is 1 active
    // project). It starts being read before the mount gates, because the entry points ask synchronously at the moment
    // of the press. The pricing dialog opened by a blocked feature also lives in its own host at the end of `<body>`
    // (plan/PlanDialogHost.tsx, created on the first open). Does not throw.
    startProjectPlan()
    setPlanDialogContext(ctx)

    // INFO: Inserts "Change document ID" into the row menu (the console's ⋮) of the Panel view's document list
    // (2026-10-23, firestore/rename/menu.ts). It is not a URL gate: a ⋮ click listener is set up once, because the menu
    // is created only when pressed. In a build without `identity` in the manifest, nothing is set up. Since 2026-11-09,
    // "Change collection ID" is inserted the same way into the three ⋮ that point to a collection (a row of the root
    // list, a subcollection row, the collection header) (firestore/rename/collectionMenu.ts).
    startDocRenameMenu(ctx)
    startCollectionRenameMenu(ctx)

    // INFO: Inserts "Edit user" into the row menu (the console's ⋮) of Authentication > Users (2026-10-26,
    // auth/editUser/menu.ts), the same way as changing a document ID. A click listener is set up once. In a build
    // without `identity` in the manifest, nothing is set up.
    startEditUserMenu(ctx)

    // INFO: Quick queries (2026-10-23, firestore/quickQuery/). When the filter icon of a collection in the Panel view
    // is pressed, two rows are inserted at the top of the console's filter card. The card is created only when pressed,
    // so a click listener is set up once, as for changing a document ID. The buttons in the query builder and the
    // editor are gates below.
    startQuickQueryPanel(ctx)

    document.addEventListener('DOMContentLoaded', async () => {
      const initUrl = new URL(location.href)
      await onUrlChanged(null, initUrl, ctx)
    })

    ctx.addEventListener(window, 'wxt:locationchange', async ({ oldUrl, newUrl }) => {
      await onUrlChanged(oldUrl, newUrl, ctx)
    })

    window.addEventListener('message', async (e) => {
      onMessage(e.data, ctx)
    })

    // INFO: Console usage (2026-09-26, firestore/readMeter.ts). Counts this tab's reads, writes and deletes and writes
    // them only to this device. Here it deletes old sessions and sets up the last write when leaving the tab. Since
    // 2026-12-13 only the active project is counted for free users, so the check started above is passed in. Does not
    // throw.
    startReadMeter({ accessOf: projectAccessFor, subscribe: subscribeProjectPlan })

    // INFO: When a free user changes the active project and the script's last code and structure are deleted
    // (2026-12-16, utils/scriptStorage.ts), what is in this tab's memory is dropped too (firestore/jsQuery/reset.ts).
    // Does not throw.
    startScriptReset()

    // INFO: What the toolbar popup asks this tab through the background (`readMeterSession`, 2026-09-27, see
    // onRuntimeMessage below).
    browser.runtime.onMessage.addListener(onRuntimeMessage)
    // INFO: The sign-in row (2026-11-06, cloudBackupVisit.ts) follows sign-ins and sign-outs made elsewhere, without a
    // visit.
    watchCloudSaveSignIn()

    try {
      await injectScript('/interceptor.js', { keepInDom: true })
    } catch (e) {
      console.log(e)
      alertFailure(getMessages().alert.initFailed, 'Other', 'Start', e)
    }
  },
})

async function onUrlChanged(oldUrl: URL | null, newUrl: URL, ctx: ContentScriptContext): Promise<void> {
  // INFO: The user may have gone to another project, so the check used for drawing the screen (the things that attach
  // by themselves) is brought up to date first (plan/projectPlan.ts). The gatekeeper looks at the address again on
  // every press.
  syncProjectPlanLocation()

  // INFO: The first load and every SPA navigation are one page_view each. This covers every page of the console
  // regardless of the gates, because the event is meant to show whether the console was opened after the install and
  // how far the user went. The background counts the daily cap. URLs that the console's router passes through briefly
  // on the way to its target (`isPassingThrough` in consoleRouter.ts, 2026-10-27) are not places the user went to, so
  // they are not counted. The gates still run.
  if (!isPassingThrough()) {
    trackPageView()
    // INFO: The visit of the cloud backup (2026-11-03, cloudBackupVisit.ts) reads the account meta at the same place as
    // `page_view`. If the build has no cloud backup, this does nothing.
    sendCloudBackupVisit(newUrl)
  }

  await Promise.all([
    checkAndRenderFirestoreApp(oldUrl, newUrl, ctx),
    checkAndRenderFirestorePanelDoc(oldUrl, newUrl, ctx),
    checkAndRenderFirestorePanelGoTo(oldUrl, newUrl, ctx),
    // INFO: The fields to show in the Panel view list (2026-12-10). It attaches to the same collection header as go-to,
    // right after it. On a database with real-time updates turned off, the icon is not drawn.
    checkAndRenderFirestorePanelListFields(oldUrl, newUrl, ctx),
    // INFO: The quick query buttons (2026-10-23): next to run and clear in the query builder box (where recent queries
    // used to be) and next to our `Query builder` in the Enterprise editor. Like the editor builder, it starts a watch
    // loop and does not wait for it.
    checkAndRenderFirestoreQuickQuery(oldUrl, newUrl, ctx),
    checkAndRenderFirestorePipelineApp(oldUrl, newUrl, ctx),
    // INFO: The builder of the Enterprise query editor (2026-09-25). It attaches to the same screen as the editor app,
    // only in a different place (a button next to save that opens a dialog).
    checkAndRenderFirestoreEditorBuilder(oldUrl, newUrl, ctx),
    // INFO: The tab of the read meter (2026-09-26). It attaches to the end of the tab bar on every subpage of a
    // Firestore database (not only the data tab). Like the editor builder, it starts a watch loop and does not wait for
    // it.
    checkAndRenderFirestoreReadMeterTab(oldUrl, newUrl, ctx),
    // INFO: Export of Authentication > Users (2026-09-29), the ninth gate. It attaches to the action row of the users
    // card. Like the meter tab, it starts a watch loop and does not wait for it.
    checkAndRenderAuthUsersApp(oldUrl, newUrl, ctx),
    // INFO: Export of Firestore > Rules (2026-09-30), the tenth gate. It attaches to the end of the action row of the
    // rules card (the same page as the read meter tab, in a different place). Like the meter tab, it starts a watch
    // loop and does not wait for it.
    checkAndRenderFirestoreRulesApp(oldUrl, newUrl, ctx),
    // INFO: Export of Firestore > Indexes (2026-09-30), the eleventh gate. It attaches to the end of the action row of
    // the card of the table being viewed (after "Add index" or "Add exemption"; the same page as the read meter tab, in
    // a different place). Like the meter tab, it starts a watch loop and does not wait for it.
    checkAndRenderFirestoreIndexesApp(oldUrl, newUrl, ctx),
    // INFO: The import icon of a collection in the Panel view (2026-10-12), the twelfth gate. It attaches to the right
    // end of the "Add document" row, and pressing it opens the dialog at the end of `<body>`. It appears only in builds
    // with `identity` in the manifest. Like the meter tab, it starts a watch loop and does not wait for it.
    checkAndRenderFirestorePanelImport(oldUrl, newUrl, ctx),
    // INFO: The summary card at the top of the query builder's "Query explain" tab (2026-10-22), the thirteenth gate.
    // The body is created anew every time that tab is selected, so like the meter tab, it starts a watch loop and does
    // not wait for it. The numbers are those of the last run, kept by the runQuery receiver
    // (firestore/queryExplain.ts).
    checkAndRenderFirestoreQueryExplain(oldUrl, newUrl, ctx),
    // INFO: Export of Firestore > Query insights (2026-11-09), the fourteenth gate. It attaches to the right of the
    // period picker in the top row of the screen (the same page as the read meter tab, in a different place). Like the
    // meter tab, it starts a watch loop and does not wait for it.
    checkAndRenderFirestoreQueryInsightsApp(oldUrl, newUrl, ctx),
    // INFO: The chart of query results (2026-12-15), the fifteenth gate. A chart button appears in the results header
    // of the query builder and the Enterprise query editor, and pressing it puts the chart area in place of the table
    // (firestore/chart/gate.tsx). Like the query explain card, it starts a watch loop and does not wait for it.
    checkAndRenderFirestoreChart(oldUrl, newUrl, ctx),
    // INFO: Script (2026-12-16), the sixteenth gate. A `Script` item appears at the end of the data tab's view switch,
    // and with `view=script` the editor and the result card appear in the data area the console leaves empty
    // (firestore/jsQuery/gate.tsx). Like the chart, it starts a watch loop and does not wait for it.
    checkAndRenderFirestoreJsQuery(oldUrl, newUrl, ctx),
  ])
}

/** @internal Called directly by tests. */
export function onRuntimeMessage(
  message: unknown,
  _sender: unknown,
  sendResponse: (response?: unknown) => void,
): boolean | undefined {
  const request = message as { type?: unknown } | null

  // INFO: The read meter button of the toolbar popup (2026-09-27) asks through the background for the metering session
  // ID of this tab, in order to open the same page as pressing the tab in the console (with this tab's counts first).
  // It **writes the collected counts first** and then answers, so that the opened page reads the latest counts (the
  // same as when the tab is pressed). `flushReadMeter` does not throw. The answer is asynchronous, so this returns
  // true.
  if (request?.type === 'readMeterSession') {
    flushReadMeter().then(() => {
      sendResponse({ data: { session: currentReadMeterSessionId() } })
    })

    return true
  }

  return undefined
}

function onMessage(data: MessageEvent<any>['data'], ctx: ContentScriptContext): void {
  try {
    saveFirestoreData(data, ctx)
  } catch (e) {
    // INFO: This listener receives every message of the window without an origin check. A single message of an
    // unexpected shape must not throw out of the listener and stop all later cache collection.
    console.log(e)
  }

  // INFO: The try is separate. The two read different messages and know nothing of each other, so one throwing must not
  // keep the other from seeing its message: if the cache stops, exports silently come out empty, and if the list stops,
  // the document count and find do.
  try {
    saveFirestoreDocumentList(data, ctx)
  } catch (e) {
    console.log(e)
  }

  // INFO: The results of runs in the Enterprise query editor (2026-09-24, firestore/pipeline.ts). The third receiver
  // has its own try as well: it reads different messages from the two above, and one throwing must not stop another.
  try {
    saveFirestorePipelineRun(data, ctx)
  } catch (e) {
    console.log(e)
  }

  // INFO: The requests counted by the read meter (`:listCollectionIds` and the Datastore `__kind__` query, 2026-09-26,
  // firestore/readMeter.ts). The fourth has its own try too.
  try {
    saveReadMeterRead(data, ctx)
  } catch (e) {
    console.log(e)
  }

  // INFO: The lookup responses of the Authentication users table (2026-09-29, auth/capture.ts). The fifth has its own
  // try too; its message key differs from the four above.
  try {
    saveAuthUsers(data, ctx)
  } catch (e) {
    console.log(e)
  }

  // INFO: The two lists of the Firestore indexes page (2026-09-30, indexes/capture.ts). The sixth has its own try too;
  // its message key differs from the five above.
  try {
    saveFirestoreIndexes(data, ctx)
  } catch (e) {
    console.log(e)
  }

  // INFO: The full results of the query builder (2026-10-20, firestore/runQuery.ts, the `:runQuery` response). The
  // seventh has its own try too: it writes to the same cache as Listen but its message key is different, and this path
  // must keep working even if Listen throws (everything after the first 50 comes only this way).
  try {
    saveFirestoreRunQuery(data, ctx)
  } catch (e) {
    console.log(e)
  }

  // INFO: The list of top queries of Firestore query insights (2026-11-09, queryInsights/capture.ts). The eighth has
  // its own try too; its message key differs from the seven above.
  try {
    saveQueryInsights(data, ctx)
  } catch (e) {
    console.log(e)
  }

  // INFO: The collection IDs the console received (`:listCollectionIds`, `__kind__`; 2026-12-16,
  // firestore/schema/collect.ts). This is the structure that the script's Gemini field includes in its question. The
  // ninth has its own try too: it comes from the same requests as the meter (the fourth), but the message is separate.
  try {
    saveSchemaCollections(data, ctx)
  } catch (e) {
    console.log(e)
  }

  // INFO: Console changes detected by the interceptor (2026-12-21, consoleMiss.ts). The tenth has its own try too; its
  // message key is separate.
  try {
    saveConsoleMiss(data, ctx)
  } catch (e) {
    console.log(e)
  }
}
