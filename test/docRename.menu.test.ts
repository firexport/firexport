/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import { DATABASE_PANEL, collectionPanel, documentPanels, setUrl } from './helpers/panelView'

// **This is a regression test.** The entry point for changing a document ID (firestore/rename/menu.ts, 2026-10-23): the
// specification of new behavior. It is one item in the menu of the ⋮ that appears on the left when the mouse is over a
// row of the document ID list, and the feature is always visible.
//
// The fake console has the shape measured on 2026-10-23: clicking the ⋮ of a list row (`button.item-actions-button`)
// gives the trigger `aria-expanded` and `aria-controls`, `.mat-mdc-menu-panel > .mat-mdc-menu-content` with that id
// appears in the cdk overlay, and the items are `button.mat-mdc-menu-item`. A click on the menu panel makes the console
// close the menu (the `(click)` of mat-menu; the fake does the same).
//
// What it pins: it inserts one item (with the console's classes) at the very front, only in the row menu of the
// document list. It inserts nothing in the root's collection list, the subcollection list of a document panel, the
// query builder, or where the screen shows a path other than the URL. Opening the same menu again still leaves one
// item. A click opens the dialog for the document of that row (leading and trailing spaces in the label are characters
// of the ID). It does not open when the input is not from the user or when the row has become another document in the
// meantime. In a build without `identity` it hooks up nothing.
//
// Since 2026-11-07 it is also added to the ⋮ in the header of a document panel
// (`f7e-panel-header button.panel-actions-button`): the more menu of the area that shows the document's content has to
// offer 'Change document ID' too. What it pins: the same single item at the very front of the header menu of a document
// panel; a click opens the dialog for the document of that panel (with a deep path, the header of an ancestor document
// is for that ancestor document). It inserts nothing in the headers of collection and database panels, for a document
// on the screen that differs from the URL, or in the query builder. It does not open if at the moment of the click the
// header has become another document or the input is not from the user.
//
// What it cannot see: the console's real mat-menu (a menu opened by keyboard, the hover of an item, the menu closing),
// and the `isTrusted` of a real user.

const mocks = vi.hoisted(() => ({
  openDocRenameDialog: vi.fn(async () => true),
  setDocRenameContext: vi.fn(),
  trusted: { value: true },
}))

vi.mock('../entrypoints/app.content/firestore/rename/dialogHost', () => ({
  openDocRenameDialog: mocks.openDocRenameDialog,
  setDocRenameContext: mocks.setDocRenameContext,
}))
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

const { startDocRenameMenu } = await import('../entrypoints/app.content/firestore/rename/menu')

const PANEL_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers~2Fu1'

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
    version: '1.4.14',
    permissions: granted ? ['storage', 'identity'] : ['storage'],
  } as any)
}

let menuSerial = 0

/** One list row, a reduced version of the measured structure. Clicking the ⋮ opens the fake mat-menu. */
function listItem(label: string): HTMLElement {
  const item = document.createElement('f7e-panel-list-item')

  item.innerHTML =
    '<div class="panel-list-item"><div class="left-container">' +
    '<div class="item-actions-button-container"><button class="mat-mdc-menu-trigger item-actions-button" aria-haspopup="menu" aria-expanded="false"><mat-icon>more_vert</mat-icon></button></div>' +
    '<div class="item-display-container"><button class="item-label-button"></button></div>' +
    '</div></div>'
  ;(item.querySelector('.item-label-button') as HTMLElement).textContent = label

  attachFakeMenu(item.querySelector('button.item-actions-button') as HTMLButtonElement)

  return item
}

/** Makes a click on that ⋮ open the fake mat-menu. The ⋮ of a row and the ⋮ of a panel header have the same shape. */
function attachFakeMenu(trigger: HTMLElement): void {
  trigger.addEventListener('click', () => {
    const id = `mat-menu-panel-${++menuSerial}`
    const popover = document.createElement('div')

    popover.className = 'cdk-overlay-popover'
    popover.innerHTML =
      '<div class="cdk-overlay-backdrop cdk-overlay-transparent-backdrop"></div>' +
      `<div class="cdk-overlay-pane"><div role="menu" class="mat-mdc-menu-panel" id="${id}"><div class="mat-mdc-menu-content">` +
      '<button mat-menu-item class="mat-mdc-menu-item" role="menuitem"><span class="mat-mdc-menu-item-text">Delete document</span></button>' +
      '<button mat-menu-item class="mat-mdc-menu-item" role="menuitem"><span class="mat-mdc-menu-item-text">Delete document fields</span></button>' +
      '</div></div></div>'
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

/**
 * Panel view: the root (collection list), the document list of `users`, and the document `u1` (subcollection list).
 * Adds rows to each list.
 */
function renderPanels({ collection = 'users' }: { collection?: string } = {}) {
  document.body.innerHTML =
    `<f7e-multiple-panel-data-viewer>${DATABASE_PANEL}${collectionPanel(collection)}${documentPanels('u1')}</f7e-multiple-panel-data-viewer>` +
    '<div class="cdk-overlay-container"></div>'

  const scrollers = document.querySelectorAll('f7e-panel .cdk-virtual-scrollable')

  scrollers[0]?.append(listItem(' users '), listItem(' orders '))
  scrollers[1]?.append(listItem(' u1 '), listItem(' u2 '), listItem('  a '))
  scrollers[2]?.append(listItem(' orders '))
  attachHeaderMenus()
}

/**
 * Attaches a fake mat-menu to the button of every panel header (database, collection and document panels). In the real
 * console the header of the database panel has no ⋮ (measured 2026-11-09, see the header comment of
 * rename/collectionMenu.ts); it gets one here so that the tests can check that nothing is inserted there.
 */
function attachHeaderMenus() {
  for (const trigger of document.querySelectorAll<HTMLElement>('f7e-panel-header button.panel-actions-button')) {
    trigger.classList.add('mat-mdc-menu-trigger')
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-expanded', 'false')
    attachFakeMenu(trigger)
  }
}

/** The ⋮ of the panel whose header label is `label`. */
function headerTriggerOf(label: string): HTMLButtonElement {
  const panel = Array.from(document.querySelectorAll('f7e-panel')).find(
    (element) => element.querySelector('f7e-panel-header span.label')?.textContent?.trim() === label,
  )

  return panel?.querySelector('f7e-panel-header button.panel-actions-button') as HTMLButtonElement
}

function triggerOf(label: string, panelIndex: number): HTMLButtonElement {
  const panel = document.querySelectorAll('f7e-panel')[panelIndex] as HTMLElement
  const item = Array.from(panel.querySelectorAll('f7e-panel-list-item')).find(
    (element) => element.querySelector('.item-label-button')?.textContent === label,
  )

  return item?.querySelector('button.item-actions-button') as HTMLButtonElement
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
  return document.querySelector('.cdk-overlay-container [data-firexport-item="doc-rename"]')
}

beforeEach(() => {
  mocks.trusted.value = true
  resetFeatureSwitchesForTest()
  setUrl(PANEL_URL)
})

afterEach(() => {
  for (const remove of listeners.splice(0)) {
    remove()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  mocks.openDocRenameDialog.mockClear()
  mocks.setDocRenameContext.mockClear()
})

describe('the row menu of the document list', () => {
  it('inserts one item at the very front with the console classes, and a click opens the dialog for the document of that row while the console closes the menu', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    const trigger = triggerOf(' u1 ', 1)

    await openMenu(trigger)

    expect(openMenuItems()).toEqual(['Change document ID', 'Delete document', 'Delete document fields'])
    expect(ourItem()?.className).toBe('mat-mdc-menu-item mat-focus-indicator')
    expect(ourItem()?.getAttribute('role')).toBe('menuitem')

    ourItem()?.click()

    expect(mocks.openDocRenameDialog).toHaveBeenCalledWith(
      {
        path: 'users/u1',
        collectionPath: 'users',
        documentId: 'u1',
        databasePrefix: 'projects/demo/databases/(default)',
      },
      trigger,
    )
    expect(document.querySelector('.mat-mdc-menu-panel')).toBeNull()
  })

  it('still one when the same menu is opened again', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    const trigger = triggerOf(' u2 ', 1)

    await openMenu(trigger)
    // Imitates the console reusing the same panel: clicks again without closing.
    trigger.setAttribute('aria-expanded', 'false')
    document.querySelector('.cdk-overlay-popover')?.remove()
    await openMenu(trigger)

    expect(document.querySelectorAll('[data-firexport-item="doc-rename"]')).toHaveLength(1)
  })

  it('strips only one space from each end of the label, since any other space is a character of the ID', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    await openMenu(triggerOf('  a ', 1))
    ourItem()?.click()

    expect(mocks.openDocRenameDialog).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'users/ a', documentId: ' a' }),
      expect.anything(),
    )
  })

  it('does not insert into the root collection list or the subcollection list of a document panel', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    await openMenu(triggerOf(' users ', 0))
    expect(openMenuItems()).toEqual(['Delete document', 'Delete document fields'])
    document.querySelector('.cdk-overlay-popover')?.remove()

    await openMenu(triggerOf(' orders ', 2))
    expect(ourItem()).toBeNull()
  })

  it('does not insert when the screen shows a collection other than the URL (after going back)', async () => {
    grantIdentity()
    renderPanels({ collection: 'other' })
    startDocRenameMenu(fakeContext())

    await openMenu(triggerOf(' u1 ', 1))

    expect(ourItem()).toBeNull()
  })

  it('does not insert on the query builder screen', async () => {
    grantIdentity()
    setUrl(`${PANEL_URL}?view=query-view`)
    renderPanels()
    document.body.append(document.createElement('f7e-query-view'))
    startDocRenameMenu(fakeContext())

    await openMenu(triggerOf(' u1 ', 1))

    expect(ourItem()).toBeNull()
  })

  it('inserts when the screen is Panel view even if the URL is another view: on a database change the console carries view along (measured 2026-10-27)', async () => {
    grantIdentity()

    for (const view of ['query-view', 'editor-view']) {
      setUrl(`${PANEL_URL}?view=${view}`)
      renderPanels()
      startDocRenameMenu(fakeContext())

      await openMenu(triggerOf(' u1 ', 1))

      expect(ourItem(), view).not.toBeNull()
    }
  })

  it('hooks up nothing in a build without identity', async () => {
    grantIdentity(false)
    renderPanels()
    startDocRenameMenu(fakeContext())

    await openMenu(triggerOf(' u1 ', 1))

    expect(listeners).toHaveLength(0)
    expect(mocks.setDocRenameContext).not.toHaveBeenCalled()
    expect(ourItem()).toBeNull()
  })

  it('does not open when the input is not from the user', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    await openMenu(triggerOf(' u1 ', 1))
    mocks.trusted.value = false
    ourItem()?.click()

    expect(mocks.openDocRenameDialog).not.toHaveBeenCalled()
  })

  it('does not open when the row has become another document at the moment of the click (recycled by virtual scrolling)', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    const trigger = triggerOf(' u1 ', 1)

    await openMenu(trigger)
    ;(trigger.closest('f7e-panel-list-item')?.querySelector('.item-label-button') as HTMLElement).textContent = ' u9 '
    ourItem()?.click()

    expect(mocks.openDocRenameDialog).not.toHaveBeenCalled()
  })
})

describe('the menu of a document panel header', () => {
  it('inserts the same single item at the very front, and a click opens the dialog for the document of that panel while the console closes the menu', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    const trigger = headerTriggerOf('u1')

    await openMenu(trigger)

    expect(openMenuItems()).toEqual(['Change document ID', 'Delete document', 'Delete document fields'])
    expect(ourItem()?.className).toBe('mat-mdc-menu-item mat-focus-indicator')

    ourItem()?.click()

    expect(mocks.openDocRenameDialog).toHaveBeenCalledWith(
      {
        path: 'users/u1',
        collectionPath: 'users',
        documentId: 'u1',
        databasePrefix: 'projects/demo/databases/(default)',
      },
      trigger,
    )
    expect(document.querySelector('.mat-mdc-menu-panel')).toBeNull()
  })

  it('with a deep path the headers of ancestor documents each have it for their own document', async () => {
    grantIdentity()
    setUrl(`${PANEL_URL}~2Forders~2Fo1`)
    document.body.innerHTML =
      `<f7e-multiple-panel-data-viewer>${DATABASE_PANEL}${collectionPanel('users')}${documentPanels('u1')}` +
      `${collectionPanel('orders')}${documentPanels('o1')}</f7e-multiple-panel-data-viewer>` +
      '<div class="cdk-overlay-container"></div>'
    attachHeaderMenus()
    startDocRenameMenu(fakeContext())

    await openMenu(headerTriggerOf('u1'))
    ourItem()?.click()
    await openMenu(headerTriggerOf('o1'))
    ourItem()?.click()

    expect((mocks.openDocRenameDialog.mock.calls as unknown[][]).map((call) => call[0])).toEqual([
      expect.objectContaining({ path: 'users/u1', collectionPath: 'users', documentId: 'u1' }),
      expect.objectContaining({ path: 'users/u1/orders/o1', collectionPath: 'users/u1/orders', documentId: 'o1' }),
    ])
  })

  it('does not insert into the header menus of collection and database panels', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    await openMenu(headerTriggerOf('users'))
    expect(openMenuItems()).toEqual(['Delete document', 'Delete document fields'])
    document.querySelector('.cdk-overlay-popover')?.remove()

    await openMenu(headerTriggerOf('(default)'))
    expect(ourItem()).toBeNull()
  })

  it('does not insert when the screen shows a document other than the URL (after going back)', async () => {
    grantIdentity()
    document.body.innerHTML =
      `<f7e-multiple-panel-data-viewer>${DATABASE_PANEL}${collectionPanel('users')}${documentPanels('u2')}</f7e-multiple-panel-data-viewer>` +
      '<div class="cdk-overlay-container"></div>'
    attachHeaderMenus()
    startDocRenameMenu(fakeContext())

    await openMenu(headerTriggerOf('u2'))

    expect(ourItem()).toBeNull()
  })

  it('does not insert on the query builder screen', async () => {
    grantIdentity()
    setUrl(`${PANEL_URL}?view=query-view`)
    renderPanels()
    document.body.append(document.createElement('f7e-query-view'))
    startDocRenameMenu(fakeContext())

    await openMenu(headerTriggerOf('u1'))

    expect(ourItem()).toBeNull()
  })

  it('inserts the item in the very microtask in which the menu appears, without waiting for a timer (before the first paint)', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    headerTriggerOf('u1').click()
    // The MutationObserver callback and the continuation of the await after it are both microtasks. Not a single timer
    // has run.
    for (let i = 0; i < 5; i++) {
      await Promise.resolve()
    }

    expect(openMenuItems()).toEqual(['Change document ID', 'Delete document', 'Delete document fields'])
  })

  it('when the menu is squeezed at the right edge and the item wraps, hides the menu and has the console reposition it with a single resize, then shows it', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    // Measured 2026-11-07: at the header ⋮ on the right edge of the screen our item was 47px (two lines) and the
    // console's item 32px. happy-dom does no layout, so the heights are given.
    let ourHeight = 47
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { height: this.hasAttribute('data-firexport-item') ? ourHeight : 32 } as DOMRect
    })
    // Like the console's cdk: collects resizes for 20ms and rewrites the style of the box (the parent of
    // `.cdk-overlay-pane`).
    const resizes = vi.fn(() => {
      setTimeout(() => {
        document.querySelector('.cdk-overlay-pane')?.parentElement?.setAttribute('style', 'inset: 0 91px auto auto;')
      }, 20)
    })
    window.addEventListener('resize', resizes)

    try {
      const trigger = headerTriggerOf('u1')
      const pane = () => document.querySelector<HTMLElement>('.cdk-overlay-pane')

      trigger.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(ourItem()).not.toBeNull()
      expect(resizes).toHaveBeenCalledTimes(1)
      expect(pane()?.style.opacity).toBe('0')

      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(pane()?.style.opacity).toBe('')

      // If it does not wrap, it neither hides nor dispatches anything.
      document.querySelector('.cdk-overlay-popover')?.remove()
      trigger.setAttribute('aria-expanded', 'false')
      ourHeight = 32
      await openMenu(trigger)
      expect(ourItem()).not.toBeNull()
      expect(resizes).toHaveBeenCalledTimes(1)
      expect(pane()?.style.opacity).toBe('')
    } finally {
      window.removeEventListener('resize', resizes)
    }
  })

  it('becomes visible after a moment even if the console cannot reposition it', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { height: this.hasAttribute('data-firexport-item') ? 47 : 32 } as DOMRect
    })

    headerTriggerOf('u1').click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector<HTMLElement>('.cdk-overlay-pane')?.style.opacity).toBe('0')

    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(document.querySelector<HTMLElement>('.cdk-overlay-pane')?.style.opacity).toBe('')
  })

  it('does not open when at the moment of the click the header has become another document or the input is not from the user', async () => {
    grantIdentity()
    renderPanels()
    startDocRenameMenu(fakeContext())

    const trigger = headerTriggerOf('u1')

    await openMenu(trigger)
    mocks.trusted.value = false
    ourItem()?.click()
    expect(mocks.openDocRenameDialog).not.toHaveBeenCalled()

    // The console closed the menu, so open it again.
    mocks.trusted.value = true
    await openMenu(trigger)
    expect(ourItem()).not.toBeNull()
    ;(trigger.closest('f7e-panel')?.querySelector('f7e-panel-header span.label') as HTMLElement).textContent = 'u9'
    ourItem()?.click()
    expect(mocks.openDocRenameDialog).not.toHaveBeenCalled()
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts). The menu is drawn anew each time it opens,
// so this applies from the next opening.
it('does not insert the item while turned off, and brings it back on the next opening once turned on', async () => {
  grantIdentity()
  renderPanels()
  startDocRenameMenu(fakeContext())
  await startFeatureSwitches()
  await setFeatureOn('firestore/document/doc-rename', false)

  await openMenu(triggerOf(' u1 ', 1))
  expect(openMenuItems()).toEqual(['Delete document', 'Delete document fields'])
  expect(ourItem()).toBeNull()
  document.querySelector('.cdk-overlay-popover')?.remove()

  await setFeatureOn('firestore/document/doc-rename', true)
  await openMenu(triggerOf(' u1 ', 1))
  expect(ourItem()).not.toBeNull()
})
