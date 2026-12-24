import { defineBackground } from '#imports'

import { scheduleProfileSync, syncProfile, touchesProfile } from './analytics/profile'
import {
  onCloudBackupInstalled,
  onCloudBackupStartup,
  scheduleCloudBackupSync,
  touchesCloudBackup,
} from './cloudBackup/engine'
import { flushIfPending } from './analytics/queue'
import type { RecordedInstall } from './identity'
import { getInstallRecord, recordInstall } from './identity'
import { messageHandler } from './message'
import { onNewsInstalled, onNewsStartup, syncNewsBadge, touchesNews } from './news'
import { openWelcomePage } from './onboarding'
import { registerUninstallUrl } from './uninstall'

export default defineBackground(() => {
  browser.runtime.onMessage.addListener(messageHandler)

  // INFO: The install record is seeded here.
  // On install, the record and the `installed` event are written in a single set and sent (recordInstall in
  // identity.ts). For any other reason, including update, a legacy record is created only if there is none; that is not
  // an install, so `installed` is not sent. Either way the uninstall page URL is registered with that record
  // (uninstall.ts), and the rest of the queue is sent at the end. On install, if `onboarding` is tour, the welcome tab
  // is opened too (onboarding.ts). `onboarding` is present only when recordInstall wrote a new record, so no tab opens
  // on an update or a second install.
  // The uninstall page and the tab are set up as soon as the record is known (`onRecorded`): on install that is right
  // after recordInstall wrote the record and before sending (flush, `$set_once`). Sending has no timeout, so waiting
  // for it would mean the tab never opens on a network that does not respond (identity.ts). The three do not wait for
  // each other: even if the tab does not open, the uninstall page and the queue are unaffected.
  browser.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
    const onRecorded = ({ record, onboarding, consoleTabs }: RecordedInstall) => {
      registerUninstallUrl(record).catch((e) => console.log(e))

      if (onboarding === 'tour') {
        openWelcomePage(record, consoleTabs).catch((e) => console.log(e))
      }
    }

    const settle =
      reason === 'install'
        ? recordInstall(onRecorded)
        : getInstallRecord().then((record) => onRecorded({ record, onboarding: null, consoleTabs: null }))

    settle.then(() => flushIfPending()).catch((e) => console.log(e))
    // The user state on the profile (analytics/profile.ts). On install the defaults go out once; on update, installs
    // from before this release are filled in here for the first time. This runs after the record is known; even if it
    // overlaps with `$set_once`, the keys differ, so the order does not matter.
    settle.then(() => syncProfile()).catch((e) => console.log(e))

    // INFO: The query history was removed on 2026-10-23, by design. The `storage.local.queryHistory` that feature used
    // holds query builder URLs, collection paths and filter values, which are the user's data, and nobody reads it any
    // more, so it is deleted once on update. If it does not exist, nothing happens; if deleting fails, the next update
    // deletes it again. Nothing else waits for it. `feedbackDraft` is the same: the unsent text of the feedback form that
    // the popup had until 2.1.0.
    if (reason === 'update') {
      browser.storage.local.remove(['queryHistory', 'feedbackDraft']).catch((e) => console.log(e))
    }

    // INFO: Cloud save (2026-11-03, cloudBackup/engine.ts). On an update it clears the pause "backup made by a newer
    // version" and signs out the accounts that an old build left paused with `reconnect`. On a new install there is
    // nothing to do: without a state it is `unset` (on by default). Does nothing if this build does not have it.
    onCloudBackupInstalled(reason).catch((e) => console.log(e))

    // The news baseline and the toolbar badge (2026-12-13, news.ts): a new install gets no past news, an update only
    // the news after its previous version.
    onNewsInstalled(reason, previousVersion).catch((e) => console.log(e))
  })

  // INFO: When the browser starts again, the queue that could not be sent in the last session goes first. This also
  // exists in an MV2 background page.
  // The uninstall page URL is registered again too: whether Firefox keeps it across a restart has not been checked
  // (uninstall.ts).
  browser.runtime.onStartup.addListener(() => {
    flushIfPending().catch((e) => console.log(e))
    getInstallRecord()
      .then(registerUninstallUrl)
      .catch((e) => console.log(e))
    // State changes that could not be sent in the last session (offline and so on) are made up for here. If nothing
    // changed, no request is made.
    syncProfile().catch((e) => console.log(e))
    // The same goes for cloud save: it compares the hashes of the synced scopes with the current local values and sends
    // only what differs.
    onCloudBackupStartup().catch((e) => console.log(e))
    onNewsStartup().catch((e) => console.log(e))
  })

  // INFO: The state a user has set up (hiding the read meter tab, export settings, the license …) is written to storage
  // directly by the console tab, the popup and the read meter page. When those keys change, the changes are collected
  // briefly and then synced to the profile (analytics/profile.ts). Other keys that are written often, such as the read
  // meter session and the analytics queue, are filtered out.
  browser.storage.onChanged.addListener((changes, areaName) => {
    if (touchesProfile(changes, areaName)) {
      scheduleProfileSync()
    }

    // When the quick queries or the settings change, the changes are collected for 2 seconds and synced to cloud save
    // (sent only when it is on, cloudBackup/engine.ts).
    if (touchesCloudBackup(changes, areaName)) {
      scheduleCloudBackupSync()
    }

    if (touchesNews(changes, areaName)) {
      syncNewsBadge().catch((e) => console.log(e))
    }
  })
})
