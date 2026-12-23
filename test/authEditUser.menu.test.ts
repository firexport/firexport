/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import { authUsersFixtureRows, setAuthConsoleUrl } from './helpers/authApp'

// **This is a regression test.** The way into editing a user (auth/editUser/menu.ts, 2026-10-26): a specification of
// new behavior. Editing is not in the user details dialog but an item in the menu that appears when hovering a row of
// the table (the same way as changing a document ID in Firestore). The way in from 2026-10-24 to 10-26 (the claims
// pencil on the user details card, test/authClaims.entry.test.tsx) was removed.
//
// The fake console is the real thing: the rows of the user table are the `<tr>` of `users-page2.ko.html` captured on
// 2026-09-29, unchanged (they contain `edit-account-menu > button.edit-account-button` and a ` ${UID} ` cell), and
// pressing ⋮ shows a mat-menu in the shape measured on 2026-10-26 in the cdk overlay (Reset password, Disable account,
// Delete account). Pressing the menu panel makes the console close the menu (the fake does the same).
//
// What it pins: one item (with the console's classes) is inserted at the very top, only in the row menus of the user
// table on the users page. Opening again still gives one, and nothing is inserted into the ⋮ of the header (the
// password hash menu) or on a URL that is not the users page. Pressing it opens the dialog with the project of the URL
// at that moment and the row's UID cell (the text with just one space stripped from each end) and identifier (after
// closing, focus goes to that ⋮). It does not open unless a person made the input, or if the row has become a different
// user in the meantime. In a build without `identity`, nothing is attached.
//
// What it cannot see: the mat-menu of the real console (a menu opened from the keyboard, hover on items, the menu
// closing), and the `isTrusted` of a real person. The dialog is covered by test/authEditUser.render.test.tsx.

const mocks = vi.hoisted(() => ({
  openEditUserDialog: vi.fn(async (_request: unknown, _opener?: unknown) => true),
  setEditUserContext: vi.fn(),
  trusted: { value: true },
}))

vi.mock('../entrypoints/app.content/auth/editUser/dialogHost', () => ({
  openEditUserDialog: mocks.openEditUserDialog,
  setEditUserContext: mocks.setEditUserContext,
}))
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

const { startEditUserMenu } = await import('../entrypoints/app.content/auth/editUser/menu')

const PROJECT = 'firexport-test'

/** The attached listeners, removed when the test ends (as WXT's ctx does when it becomes invalid). */
const listeners: Array<() => void> = []

function fakeContext() {
  return {
    isInvalid: false,
    addEventListener(target: EventTarget, type: string, handler: EventListener, options?: AddEventListenerOptions) {
      target.addEventListener(type, handler, options)
      listeners.push(() => target.removeEventListener(type, handler, options))
    },
  } as any
}

function grantIdentity(granted = true) {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
    version: '1.4.15',
    permissions: granted ? ['storage', 'identity'] : ['storage'],
  } as any)
}

let menuSerial = 0

/** Pressing that ⋮ shows a mat-menu of the measured shape in the cdk overlay. */
function attachFakeMenu(trigger: HTMLElement): void {
  trigger.addEventListener('click', () => {
    const id = `mat-menu-panel-${++menuSerial}`
    const popover = document.createElement('div')

    popover.className = 'cdk-overlay-pane default-theme-container'
    popover.innerHTML =
      `<div class="mat-mdc-menu-panel mat-menu-before" id="${id}" role="menu"><div class="mat-mdc-menu-content">` +
      '<button mat-menu-item class="mat-mdc-menu-item mat-focus-indicator" role="menuitem" tabindex="0"><span class="mat-mdc-menu-item-text">비밀번호 재설정</span></button>' +
      '<button mat-menu-item class="mat-mdc-menu-item mat-focus-indicator" role="menuitem" tabindex="0"><span class="mat-mdc-menu-item-text">계정 사용 중지</span></button>' +
      '<button mat-menu-item class="mat-mdc-menu-item mat-focus-indicator" role="menuitem" tabindex="0"><span class="mat-mdc-menu-item-text">계정 삭제</span></button>' +
      '</div></div>'
    document.querySelector('.cdk-overlay-container')?.append(popover)
    trigger.setAttribute('aria-expanded', 'true')
    trigger.setAttribute('aria-controls', id)
    // The console's mat-menu closes on a press anywhere in the panel.
    popover.querySelector('.mat-mdc-menu-panel')?.addEventListener('click', () => {
      popover.remove()
      trigger.setAttribute('aria-expanded', 'false')
    })
  })
}

/** The user table (real rows), the ⋮ of the header and the cdk overlay. */
function renderUsers() {
  document.body.innerHTML =
    '<user-search-bar><div class="menu-action"><button class="mat-mdc-menu-trigger overflow-menu" data-test-id="password-hash-button" aria-haspopup="menu" aria-expanded="false">more_vert</button></div></user-search-bar>' +
    `<user-table><table><tbody>${authUsersFixtureRows().join('')}</tbody></table></user-table>` +
    '<div class="cdk-overlay-container"></div>'

  for (const trigger of document.querySelectorAll<HTMLElement>('button.mat-mdc-menu-trigger')) {
    attachFakeMenu(trigger)
  }
}

function rowOf(uid: string): HTMLTableRowElement {
  const row = Array.from(document.querySelectorAll<HTMLTableRowElement>('user-table tbody > tr')).find(
    (tr) => tr.querySelector(':scope > .cdk-column-uid')?.textContent?.trim() === uid,
  )

  if (row === undefined) {
    throw new Error(`no fixture row for ${uid}`)
  }

  return row
}

function triggerOf(uid: string): HTMLButtonElement {
  return rowOf(uid).querySelector('button.edit-account-button') as HTMLButtonElement
}

async function openMenu(trigger: HTMLElement) {
  trigger.click()
  await new Promise((resolve) => setTimeout(resolve, 80))
}

function openMenuItems(): string[] {
  return Array.from(document.querySelectorAll('.cdk-overlay-container .mat-mdc-menu-content > button')).map(
    (button) => button.textContent ?? '',
  )
}

function ourItem(): HTMLButtonElement | null {
  return document.querySelector('.cdk-overlay-container [data-firexport-item="auth-edit-user"]')
}

beforeEach(() => {
  mocks.trusted.value = true
  resetFeatureSwitchesForTest()
  setAuthConsoleUrl({ project: PROJECT })
})

afterEach(() => {
  for (const remove of listeners.splice(0)) {
    remove()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  mocks.openEditUserDialog.mockClear()
  mocks.setEditUserContext.mockClear()
})

describe('row menu of the user table', () => {
  it('inserts one item with the classes of the console at the very top, and pressing it opens the dialog with the user of that row; the console closes the menu', async () => {
    grantIdentity()
    renderUsers()

    const ctx = fakeContext()

    startEditUserMenu(ctx)

    expect(mocks.setEditUserContext).toHaveBeenCalledWith(ctx)

    const trigger = triggerOf('fx-seed-p49')

    await openMenu(trigger)

    expect(openMenuItems()).toEqual(['Edit user', '비밀번호 재설정', '계정 사용 중지', '계정 삭제'])
    expect(ourItem()?.className).toBe('mat-mdc-menu-item mat-focus-indicator')
    expect(ourItem()?.getAttribute('role')).toBe('menuitem')

    ourItem()?.click()

    expect(mocks.openEditUserDialog).toHaveBeenCalledWith(
      { projectId: PROJECT, uid: 'fx-seed-p49', identifier: 'p49@fx-seed.invalid' },
      trigger,
    )
    expect(document.querySelector('.mat-mdc-menu-panel')).toBeNull()
  })

  it('still one when the same menu is opened again', async () => {
    grantIdentity()
    renderUsers()
    startEditUserMenu(fakeContext())

    const trigger = triggerOf('fx-seed-p49')

    await openMenu(trigger)
    trigger.setAttribute('aria-expanded', 'false')
    document.querySelector('.cdk-overlay-pane')?.remove()
    await openMenu(trigger)

    expect(document.querySelectorAll('[data-firexport-item="auth-edit-user"]')).toHaveLength(1)
  })

  it('the UID is the text with one space stripped from each end of the cell; other spaces are part of the UID', async () => {
    grantIdentity()
    renderUsers()
    startEditUserMenu(fakeContext())

    const trigger = triggerOf('fx-seed-p49')
    const uidCell = rowOf('fx-seed-p49').querySelector(':scope > .cdk-column-uid .mat-cell-wrapper') as HTMLElement

    uidCell.textContent = '  spaced uid '
    await openMenu(trigger)
    ourItem()?.click()

    expect(mocks.openEditUserDialog).toHaveBeenCalledWith(expect.objectContaining({ uid: ' spaced uid' }), trigger)
  })

  it('inserts nothing if the UID cell does not have the shape of the console (one space at each end)', async () => {
    grantIdentity()
    renderUsers()
    startEditUserMenu(fakeContext())

    const trigger = triggerOf('fx-seed-p49')
    const uidCell = rowOf('fx-seed-p49').querySelector(':scope > .cdk-column-uid .mat-cell-wrapper') as HTMLElement

    uidCell.textContent = 'fx-seed-p49'
    await openMenu(trigger)

    expect(openMenuItems()).toEqual(['비밀번호 재설정', '계정 사용 중지', '계정 삭제'])
  })

  it('inserts nothing into the ⋮ of the header (password hash menu) or on a URL that is not the users page', async () => {
    grantIdentity()
    renderUsers()
    startEditUserMenu(fakeContext())

    await openMenu(document.querySelector('[data-test-id="password-hash-button"]') as HTMLElement)
    expect(ourItem()).toBeNull()

    document.querySelector('.cdk-overlay-pane')?.remove()
    setAuthConsoleUrl({ project: PROJECT, path: 'authentication/providers' })
    await openMenu(triggerOf('fx-seed-p49'))

    expect(ourItem()).toBeNull()
  })

  it('does not open when the input is not from the user', async () => {
    grantIdentity()
    renderUsers()
    startEditUserMenu(fakeContext())

    await openMenu(triggerOf('fx-seed-p49'))
    mocks.trusted.value = false
    ourItem()?.click()

    expect(mocks.openEditUserDialog).not.toHaveBeenCalled()
  })

  it('does not open if the row is a different user at the moment of the press (the page was changed)', async () => {
    grantIdentity()
    renderUsers()
    startEditUserMenu(fakeContext())

    await openMenu(triggerOf('fx-seed-p49'))
    ;(rowOf('fx-seed-p49').querySelector(':scope > .cdk-column-uid .mat-cell-wrapper') as HTMLElement).textContent =
      ' someone-else '
    ourItem()?.click()

    expect(mocks.openEditUserDialog).not.toHaveBeenCalled()
  })

  it('does not open if the user has moved to another project at the moment of the press', async () => {
    grantIdentity()
    renderUsers()
    startEditUserMenu(fakeContext())

    await openMenu(triggerOf('fx-seed-p49'))
    setAuthConsoleUrl({ project: 'another-project' })
    ourItem()?.click()

    expect(mocks.openEditUserDialog).not.toHaveBeenCalled()
  })

  it('attaches nothing if the manifest has no identity', async () => {
    grantIdentity(false)
    renderUsers()
    startEditUserMenu(fakeContext())

    await openMenu(triggerOf('fx-seed-p49'))

    expect(mocks.setEditUserContext).not.toHaveBeenCalled()
    expect(listeners).toHaveLength(0)
    expect(ourItem()).toBeNull()
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts). The menu is drawn anew each time it opens,
// so this applies from the next opening.
it('does not insert the item while turned off, and brings it back on the next opening once turned on', async () => {
  grantIdentity()
  renderUsers()
  startEditUserMenu(fakeContext())
  await startFeatureSwitches()
  await setFeatureOn('auth/user/edit-user', false)

  await openMenu(triggerOf('fx-seed-p49'))
  expect(openMenuItems()).toEqual(['비밀번호 재설정', '계정 사용 중지', '계정 삭제'])
  document.querySelector<HTMLElement>('.mat-mdc-menu-panel')?.click()

  await setFeatureOn('auth/user/edit-user', true)
  await openMenu(triggerOf('fx-seed-p49'))
  expect(ourItem()).not.toBeNull()
})
