import { createShadowRootUi } from '#imports'
import type { ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { isFeatureOn } from '../../../utils/featureSwitchStore'
import { hasGoogleApiPermission } from '../../../utils/googleApi'
import type { CheckAndRender } from '../type'
import { FeatureHost } from '../ui/Feature'
import { AddUserButton } from './addUser/AddUserButton'
import { CONSOLE_ADD_USER_BUTTON, readConsoleAddUser, setConsoleAddUser } from './addUser/consoleButton'
import { setAddUserContext } from './addUser/dialogHost'
import { AuthUsersApp } from './App'
import { ensureAuthTable, removeAuthTable } from './table/draw'
import { AuthUserCard } from './UserDetails'
import { AUTH_USER_DETAILS_NAME, createUserDetailsHost } from './userDetailsHost'
import { isAuthUsersPage } from './usersPage'

/**
 * @internal Tests read it from this module (it moved to usersPage.ts on 2026-10-12, so that the entry points of dialogs
 * that write do not import this gate).
 */
export { isAuthUsersPage }

/**
 * The host name. It differs from the Firestore app (`firexport-firestore-app`): if they were the same, each one's
 * "already attached?" check would see the other and skip.
 */
export const AUTH_USERS_APP_NAME = 'firexport-auth-users-app'

/**
 * Where Export is attached: in the action row in the header of the users card (search box · Add user · Refresh · ⋮),
 * **before the Refresh button**. So it appears immediately to the right of the console's `Add user`. It is found by the
 * console's `data-test-id`, because the text changes with the console language (measured 2026-09-29, Korean and
 * English). It does not change how the buttons look; it only adds one item to the row.
 */
const AUTH_USERS_ANCHOR = 'user-search-bar [data-test-id="reload-user-button"]'

/**
 * The same tick interval as the gates of the editors and the read meter (PIPELINE_WATCH_INTERVAL_MS in
 * firestore/checkAndRender.tsx).
 */
const WATCH_INTERVAL_MS = 500

/**
 * The host name of the "Add user" split button (addUser/AddUserButton.tsx, 2026-10-26). It is attached right before the
 * console's "Add user" slot, and that slot is hidden (`ensureAuthAddUser`). It differs from the Export host: the Tier 1
 * auth probe counts only Export's.
 */
export const AUTH_ADD_USER_NAME = 'firexport-auth-add-user'

/**
 * The host name of the user details icon on each row (AuthUserDetailsButton in UserDetails.tsx). userDetailsHost.tsx
 * creates it (not WXT's createShadowRootUi; see the header comment there). There is one card per page
 * (AUTH_USER_CARD_NAME below).
 */
export { AUTH_USER_DETAILS_NAME }

/**
 * The host name of the user details card (AuthUserCard in UserDetails.tsx): one per page, attached at the end of body.
 */
export const AUTH_USER_CARD_NAME = 'firexport-auth-user-card'

/**
 * The cell the icon is attached to: the actions cell on each row of the user table (`Copy UID`, `View more options`).
 */
const ACTIONS_CELLS = 'user-table table > tbody > tr > td.cdk-column-actions'

/**
 * The header of the actions cell. The console fixes this column at the width of two icons (80px,
 * `table-layout: fixed`), so the column has to be widened for a third icon to fit (measured 2026-09-30: an inline 120px
 * on the header cell makes the whole column 120px and the other columns shrink a little). It is widened only while the
 * icons are attached and restored when they are removed.
 */
const ACTIONS_HEADER = 'user-table table > thead th.cdk-column-actions'
const ACTIONS_WIDTH = '120px'

let authUsersShadow: ShadowRootContentScriptUi<any> | undefined
let addUserShadow: ShadowRootContentScriptUi<any> | undefined
/** The console's "Add user" slot we hid, and its inline `display` from before. Restored on removal. */
let hiddenAddUser: { element: HTMLElement; display: string } | null = null
let isWatchingAuthUsers = false

let cardShadow: ShadowRootContentScriptUi<any> | undefined
/** The attached row hosts and their React roots. */
const detailHosts = new Map<Element, Root>()
let rowsObserver: MutationObserver | null = null
let observedTbody: Element | null = null
let widenedHeader: HTMLElement | null = null

/**
 * The Export of Authentication > Users (2026-09-29): the ninth gate. Neither its anchor nor its host collides with the
 * Firestore gates.
 *
 * It has the same shape as the gate of the read meter tab: while the URL is the users page, it looks at the place every
 * 500ms and attaches our host if it is not there. It is not enough to attach once when the URL changes, because the
 * user table is drawn **separately** from the URL notification (the notification of the first load can come before the
 * table, and the card is drawn anew after a visit to another Authentication tab). "Already attached?" is asked on the
 * anchor's parent with `:scope >`, and an old host the console detached is taken down together with its React root. The
 * watching is not awaited (the `Promise.all` of the entry point).
 *
 * **The URL is the gate.** The tab bar of this page (`fire-feature-bar-tabs`) is the same element as in Firestore, so a
 * selector alone must not decide (the read meter tab ran into this). When the user leaves the users page, it removes
 * everything and stops.
 *
 * Since 2026-10-26 the same tick also attaches the **"Add user" split button** (`ensureAuthAddUser`, which stands in
 * for the console's "Add user"). The list of gates (the `Promise.all` of the entry point) does not grow. From
 * 2026-10-12 to 10-26 it also attached the **import icon** of the Authentication import right after Export
 * (`firexport-auth-users-import`); it was removed on 10-26. Import opens from "Several at once" in the split button.
 */
export const checkAndRenderAuthUsersApp: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!isAuthUsersPage(newUrl)) {
    removeAuthUsersShadow()
    removeAuthAddUser()
    removeUserDetails()
    removeAuthTable()
    return
  }

  if (isWatchingAuthUsers) {
    return
  }

  isWatchingAuthUsers = true

  watchAuthUsers(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingAuthUsers = false
    })
}

async function watchAuthUsers(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // The advanced "Add user" dialog (2026-10-26) is opened by the "Add user" split button, and its host is created with
  // this context at the end of `<body>` (addUser/dialogHost.tsx). The context of the "Edit user" dialog (2026-10-26;
  // from 2026-10-24 to 10-26 it was the claims dialog) is passed not by this gate but by the entry point of the row
  // menu (editUser/menu.ts, which index.ts calls once).
  setAddUserContext(ctx)

  // INFO: Removes everything however this ends, even on a throw. Otherwise the observer keeps running, the widened
  // header stays with nothing in it, and the console's hidden "Add user" does not come back.
  try {
    while (!ctx.isInvalid && isAuthUsersPage(new URL(location.href))) {
      ensureUserDetails(ctx)
      drawAuthTable()
      await ensureAuthUsersApp(ctx)
      await ensureAuthAddUser(ctx)
      await ensureUserCard(ctx)

      await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS))
    }
  } finally {
    removeAuthUsersShadow()
    removeAuthAddUser()
    removeUserDetails()
    removeAuthTable()
  }
}

/**
 * Brings the added columns and the wide view of the table (2026-12-10, table/draw.ts) in line with the current state.
 * The tick and the row observer call it. **It does not throw**: a throw here would end the loop and take Export and
 * "Add user" down with it.
 */
function drawAuthTable(): void {
  try {
    ensureAuthTable()
  } catch (e) {
    console.log(e)
  }
}

async function ensureAuthUsersApp(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: When the console drew the card anew and detached the host, it is taken down first, React root included, even
  // if the new place is not there yet.
  if (authUsersShadow?.shadowHost?.isConnected === false) {
    removeAuthUsersShadow()
  }

  const anchor = document.querySelector(AUTH_USERS_ANCHOR)

  if (anchor === null || hasAuthUsersHost(anchor)) {
    return
  }

  removeAuthUsersShadow()
  await mountAuthUsersApp(ctx, anchor)
}

async function mountAuthUsersApp(ctx: Parameters<CheckAndRender>[2], anchor: Element): Promise<void> {
  const shadow = await createShadowRootUi(ctx, {
    name: AUTH_USERS_APP_NAME,
    // INFO: 'inline' gives the host no styles: the action row (flex) simply gets one more item. What aligns the host in
    // the row is `:host(firexport-auth-users-app)` in style.scss (`:host{all:initial}` makes its display inline).
    position: 'inline',
    anchor,
    append: 'before',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(
        <FeatureHost features={['auth/users/export', 'auth/users/auth-columns', 'auth/users/auth-expand']}>
          <AuthUsersApp />
        </FeatureHost>,
      )

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is awaited too. If the users page was left or the console discarded that row in the
  // meantime, nothing is attached (the same second check as in the gate of the read meter tab).
  if (!isAuthUsersPage(new URL(location.href)) || !anchor.isConnected || hasAuthUsersHost(anchor)) {
    shadow.remove()
    return
  }

  shadow.mount()

  authUsersShadow = shadow
}

/**
 * Puts the "Add user" split button (2026-10-26, addUser/AddUserButton.tsx) **right before** the console's "Add user"
 * slot (the `div` that wraps the button and its popover, one slot of the action row) and hides that slot (inline
 * `display: none`, restored to the previous value on removal). The default action of the split button presses the
 * hidden console button, so the console's inline form is still used.
 *
 * - **Only in builds whose manifest has `identity`** (`hasGoogleApiPermission`), because "Advanced" and "Several at
 *   once" write with a Google account. Without it the console button is left alone.
 * - **If the console button cannot be found, nothing is attached, and what was attached is removed.** The console's
 *   slot then shows again (so that it never disappears while hidden by us). If the console draws the slot anew, the old
 *   host is removed and a new one is attached before the new slot. Every tick reads the text and the disabled state of
 *   the console button and passes them to the split button (addUser/consoleButton.ts).
 * - **It is a closed shadow root**: two of the menu items open dialogs that write with the user's IAM permissions
 *   (2026-10-12: the entry points of UI that writes are closed).
 */
async function ensureAuthAddUser(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  if (!hasGoogleApiPermission()) {
    return
  }

  // When both of the added choices are turned off (2026-12-20, utils/featureSwitches.ts), the console's button stays as
  // it is: there is no reason to replace it.
  if (!isFeatureOn('auth/users/add-user-advanced') && !isFeatureOn('auth/users/add-user-bulk')) {
    removeAuthAddUser()
    return
  }

  if (addUserShadow?.shadowHost?.isConnected === false) {
    removeAuthAddUser()
  }

  const button = document.querySelector(CONSOLE_ADD_USER_BUTTON)
  const slot = button?.parentElement ?? null

  if (button === null || slot === null || slot.parentElement === null) {
    removeAuthAddUser()
    return
  }

  setConsoleAddUser(readConsoleAddUser(button))

  if (addUserShadow !== undefined && addUserShadow.shadowHost.nextElementSibling === slot) {
    hideConsoleAddUser(slot)
    return
  }

  // The place is there but what is right before it is not our host: the old one (left in another place, or unknown to
  // this loop) is removed and a new one is attached.
  removeAuthAddUser()

  if (slot.previousElementSibling?.localName === AUTH_ADD_USER_NAME) {
    slot.previousElementSibling.remove()
  }

  const shadow = await createShadowRootUi(ctx, {
    name: AUTH_ADD_USER_NAME,
    mode: 'closed',
    // INFO: 'inline' gives the host no styles: the row (flex) simply gets one more item. What aligns it is
    // `:host(firexport-auth-add-user)` in style.scss.
    position: 'inline',
    anchor: slot,
    append: 'before',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(<AddUserButton />)

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is awaited too. If the users page was left, the console discarded that slot, or something
  // else already attached one in the meantime, nothing is attached.
  if (
    ctx.isInvalid ||
    !isAuthUsersPage(new URL(location.href)) ||
    !slot.isConnected ||
    document.querySelector(CONSOLE_ADD_USER_BUTTON)?.parentElement !== slot ||
    slot.previousElementSibling?.localName === AUTH_ADD_USER_NAME ||
    addUserShadow?.shadowHost?.isConnected
  ) {
    shadow.remove()
    return
  }

  shadow.mount()

  addUserShadow = shadow
  hideConsoleAddUser(slot)
}

/**
 * Hides the console's "Add user" slot. If it is the slot already hidden, it is hidden again only when the console
 * restored it; if it is another slot, the earlier one is restored first.
 */
function hideConsoleAddUser(slot: HTMLElement): void {
  if (hiddenAddUser?.element !== slot) {
    restoreConsoleAddUser()
    hiddenAddUser = { element: slot, display: slot.style.display }
  }

  if (slot.style.display !== 'none') {
    slot.style.display = 'none'
  }
}

function restoreConsoleAddUser(): void {
  if (hiddenAddUser !== null) {
    hiddenAddUser.element.style.display = hiddenAddUser.display
    hiddenAddUser = null
  }
}

function removeAuthAddUser(): void {
  addUserShadow?.remove()
  addUserShadow = undefined
  restoreConsoleAddUser()
}

/**
 * Puts one card host at the end of body, once at least one row icon is attached (without an icon there is nothing to
 * open the card). If the console touched body and the host came off, it is attached again. Even when the tick and the
 * observer both call this, there is only one (the check after the await).
 */
async function ensureUserCard(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  if (cardShadow?.shadowHost?.isConnected || detailHosts.size === 0) {
    return
  }

  removeUserCard()

  const shadow = await createShadowRootUi(ctx, {
    name: AUTH_USER_CARD_NAME,
    position: 'inline',
    anchor: document.body,
    append: 'last',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(<AuthUserCard />)

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is awaited too. If the page was left or the other caller attached it first in the
  // meantime, nothing is attached.
  if (ctx.isInvalid || !isAuthUsersPage(new URL(location.href)) || cardShadow?.shadowHost?.isConnected) {
    shadow.remove()
    return
  }

  shadow.mount()

  cardShadow = shadow
}

function removeUserCard(): void {
  cardShadow?.remove()
  cardShadow = undefined
}

/**
 * Attaches the user details icon to each row (2026-09-30). The tick (500ms) calls it, and it is **also called right
 * away when the rows of the table change**: the console draws all the rows anew when the page changes or on a search
 * (measured), so with the tick alone the icons would appear on the new rows up to half a second late. The hosts of rows
 * the console detached are taken down together with their React roots. "Already attached?" is asked on the cell with
 * `:scope >`. Nothing is awaited, so it finishes in one go.
 */
function ensureUserDetails(ctx: Parameters<CheckAndRender>[2]): void {
  for (const [host, root] of detailHosts) {
    if (!host.isConnected) {
      root.unmount()
      detailHosts.delete(host)
    }
  }

  observeRows(ctx)

  // When turned off (2026-12-20, utils/featureSwitches.ts), only the icons are removed. The row observer also draws the
  // added columns, so it keeps running.
  if (!isFeatureOn('auth/user/user-details')) {
    removeUserDetailIcons()
    return
  }

  const cells = [...document.querySelectorAll(ACTIONS_CELLS)]

  if (cells.length > 0) {
    widenActionsColumn()
  }

  for (const cell of cells) {
    mountUserDetails(cell)
  }
}

function mountUserDetails(cell: Element): void {
  const row = cell.parentElement

  if (hasUserDetailsHost(cell) || !row?.querySelector(':scope > .cdk-column-uid')) {
    return
  }

  const { host, root } = createUserDetailsHost(row)

  cell.prepend(host)
  detailHosts.set(host, root)
}

/**
 * Attaches everything again right away whenever the tbody of the table changes (the rows are drawn anew): the row icons
 * and the cells of the added columns. If the tbody itself is a new element, it starts observing that one.
 */
function observeRows(ctx: Parameters<CheckAndRender>[2]): void {
  const tbody = document.querySelector('user-table table > tbody')

  if (tbody === observedTbody) {
    return
  }

  rowsObserver?.disconnect()
  rowsObserver = null
  observedTbody = tbody

  if (!tbody) {
    return
  }

  rowsObserver = new MutationObserver(() => {
    // INFO: If the context has ended (extension update or reload), nothing is attached. Removing is done by the loop on
    // its way out.
    if (!ctx.isInvalid && isAuthUsersPage(new URL(location.href))) {
      ensureUserDetails(ctx)
      drawAuthTable()
      ensureUserCard(ctx).catch((e) => console.log(e))
    }
  })
  rowsObserver.observe(tbody, { childList: true })
}

function widenActionsColumn(): void {
  const header = document.querySelector<HTMLElement>(ACTIONS_HEADER)

  if (!header || header.style.width === ACTIONS_WIDTH) {
    return
  }

  header.style.width = ACTIONS_WIDTH
  header.style.maxWidth = ACTIONS_WIDTH
  widenedHeader = header
}

function removeUserDetails(): void {
  rowsObserver?.disconnect()
  rowsObserver = null
  observedTbody = null
  removeUserDetailIcons()
}

/** Removes the icons on the rows and the card, and restores the widened header. */
function removeUserDetailIcons(): void {
  for (const [host, root] of detailHosts) {
    root.unmount()
    host.remove()
  }

  detailHosts.clear()
  removeUserCard()

  if (widenedHeader) {
    widenedHeader.style.width = ''
    widenedHeader.style.maxWidth = ''
    widenedHeader = null
  }
}

function hasUserDetailsHost(cell: Element): boolean {
  return cell.querySelector(`:scope > ${AUTH_USER_DETAILS_NAME}`) !== null
}

function hasAuthUsersHost(anchor: Element): boolean {
  return anchor.parentElement?.querySelector(`:scope > ${AUTH_USERS_APP_NAME}`) != null
}

function removeAuthUsersShadow(): void {
  authUsersShadow?.remove()
  authUsersShadow = undefined
}
