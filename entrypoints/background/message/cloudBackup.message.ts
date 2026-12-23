import type { Browser } from 'wxt/browser'

import { CLOUD_BACKUP_ENABLE_FROM, assertCloudBackupAvailable } from '../../../utils/cloudBackup'
import type { CloudBackupEnableFrom, CloudBackupMessages } from '../../../utils/cloudBackup'
import { GOOGLE_API_ERRORS, GoogleApiError } from '../../../utils/googleApi'
import { enableCloudBackup, getCloudBackupStatus, handleConsoleVisit, recordPulled } from '../cloudBackup/engine'
import type { MessageHandler } from './type'

// The messages of cloud save (2026-11-03).
//  - `cloudBackupStatus` and `Enable` are accepted **only from an extension page (the popup, or the top frame of an
//    extension page opened in a tab)**. Even if a script of the console page operates our UI, it cannot sign the user
//    in. `cloudBackupEnable` opens a window. Together with `googleConnect` of the connection flow and
//    `cloudBackupAllow` below, **these three are the only messages that open a window.** On 2026-11-06
//    `cloudBackupDisable` and `Delete` (turning off, deleting) were removed: signing out (`googleDisconnect`) is what
//    stops saving.
//  - `cloudBackupAllow` (2026-11-04: the allow row of being on by default; the sign-in row since 11-06) is only sent by
//    the content script in the top frame of the console. It opens a window, so the button there checks with
//    `isUserGesture` that it is a click by the user (the same as the connect button of the import, `googleConnect`). If
//    the page presses that button, the most that happens is that a Google window appears for the user; enabling it
//    takes the user's consent in that window.
//  - `cloudBackupDecline` (same day: "Don't save" on the allow row) was removed on 2026-11-06. When not signed in, the
//    sign-in row always appears.
//  - `cloudBackupVisit` and `cloudBackupPulled` are sent **only by the content script in the top frame of the
//    console**. They carry only the project and the console account email, which the content script read from its own
//    `location` and the meta tag; messages received from the window bridge are not passed on. The most a forged visit
//    can do is send that project's upload to the path of **another enabled account** of the same user (it never goes to
//    an account that is not enabled). The email in the path always comes from the token (remote.ts).
//  - The token is never returned. The result is only the status (`CloudBackupStatus`).

/** The console's origin (`matches` in app.content/index.ts). */
const CONSOLE_ORIGIN = 'https://console.firebase.google.com'

export const cloudBackupHandler: MessageHandler = {
  async cloudBackupStatus(_data, sender): Promise<CloudBackupMessages['cloudBackupStatus']['res']> {
    assertExtensionPage(sender)

    return getCloudBackupStatus()
  },

  async cloudBackupEnable(data, sender): Promise<CloudBackupMessages['cloudBackupEnable']['res']> {
    assertExtensionPage(sender)
    assertCloudBackupAvailable()

    return enableCloudBackup(parseAccount(data?.account), parseFrom(data?.from) ?? 'popup')
  },

  async cloudBackupVisit(data, sender): Promise<CloudBackupMessages['cloudBackupVisit']['res']> {
    assertConsoleTopFrame(sender)
    assertCloudBackupAvailable()

    const account = parseAccount(data?.account)
    const project = typeof data?.project === 'string' ? data.project : ''

    if (account === undefined) {
      throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'no account')
    }

    return handleConsoleVisit(project, account, data?.firestore === true)
  },

  async cloudBackupAllow(data, sender): Promise<CloudBackupMessages['cloudBackupAllow']['res']> {
    assertConsoleTopFrame(sender)
    assertCloudBackupAvailable()

    const account = parseAccount(data?.account)
    const from = parseFrom(data?.from)

    if (account === undefined || from === undefined || from === 'popup') {
      throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad allow')
    }

    const status = await enableCloudBackup(account, from)

    return { enabled: status.accounts.some((item) => item.account === account) }
  },

  async cloudBackupPulled(data, sender): Promise<CloudBackupMessages['cloudBackupPulled']['res']> {
    assertConsoleTopFrame(sender)
    assertCloudBackupAvailable()

    const account = parseAccount(data?.account)
    const project = typeof data?.project === 'string' ? data.project : ''
    const ids: unknown = data?.ids

    if (
      account === undefined ||
      !Array.isArray(ids) ||
      ids.length > 10_000 ||
      !ids.every((id) => typeof id === 'string' && id !== '' && id.length <= 200)
    ) {
      throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad pull')
    }

    return { recorded: await recordPulled(project, account, ids) }
  },
}

/**
 * It came from a page of our extension (below `runtime.getURL('/')`: the popup, or an extension page opened in a tab).
 * Inside a tab it has to be the top frame. Anything from a console tab (content script) is rejected because its URL is
 * the console's. None of the extension's HTML is web-accessible (wxt.config.ts), so a web page cannot open or embed
 * those pages.
 */
function assertExtensionPage(sender: Browser.runtime.MessageSender | undefined) {
  const url = typeof sender?.url === 'string' ? sender.url : ''

  if (
    sender?.id !== browser.runtime.id ||
    !url.startsWith(browser.runtime.getURL('/')) ||
    (sender.tab !== undefined && sender.frameId !== 0)
  ) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad sender')
  }
}

/** The content script of our extension sent it from the top frame of a console tab. */
function assertConsoleTopFrame(sender: Browser.runtime.MessageSender | undefined) {
  const url = typeof sender?.url === 'string' ? sender.url : ''
  let origin: string | null = null

  try {
    origin = new URL(url).origin
  } catch {
    origin = null
  }

  if (
    sender?.id !== browser.runtime.id ||
    sender.tab === undefined ||
    sender.frameId !== 0 ||
    origin !== CONSOLE_ORIGIN
  ) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad sender')
  }
}

/** Where it was enabled (`from` in analytics). undefined if missing or unknown. */
function parseFrom(value: unknown): CloudBackupEnableFrom | undefined {
  return CLOUD_BACKUP_ENABLE_FROM.find((item) => item === value)
}

/** The account email. undefined if missing. Normalized to lowercase. */
function parseAccount(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined
  }

  const account = typeof value === 'string' ? value.trim().toLowerCase() : ''

  if (!account || account.length > 320 || !account.includes('@') || account.includes('/')) {
    throw new GoogleApiError(GOOGLE_API_ERRORS.invalidRequest, 'bad account')
  }

  return account
}
