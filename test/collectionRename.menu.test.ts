/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import { DATABASE_PANEL, collectionPanel, documentPanels, setUrl } from './helpers/panelView'

// **This is a regression test.** The entry point for changing a collection ID (firestore/rename/collectionMenu.ts,
// 2026-11-09): the specification of new behavior.
//
// The fake console has the shape measured on 2026-11-09 (the same fake mat-menu as in the menu test for changing a
// document ID). Three ⋮ point at a collection: a row in the database panel (the root list), a row in a document panel
// (the subcollection list), and the header of a collection panel. In the real console the menu of all three is the
// single item `Delete collection`.
//
// What it pins: in all three it inserts one item at the very front (with the console's classes), and clicking it opens
// the dialog for that collection (`users` for a root one, `users/u1/orders` for a subcollection). It inserts nothing
// for the rows of the document list, the header of a document panel (the place for changing a document ID), a panel
// whose screen differs from the URL, a database that differs from the URL, or the query builder. It strips only one
// space from each end of the label. It does not open when the input is not from the user or when the row has become
// another collection in the meantime. In a build without `identity` it hooks up nothing.
//
// What it cannot see: the console's real mat-menu, and the `isTrusted` of a real user.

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

const { startCollectionRenameMenu } = await import('../entrypoints/app.content/firestore/rename/collectionMenu')

const PREFIX = 'projects/demo/databases/(default)'
const PANEL_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers~2Fu1'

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

function attachFakeMenu(trigger: HTMLElement): void {
  trigger.addEventListener('click', () => {
    const id = `mat-menu-panel-${++menuSerial}`
    const popover = document.createElement('div')

    popover.className = 'cdk-overlay-popover'
    popover.innerHTML =
      '<div class="cdk-overlay-backdrop cdk-overlay-transparent-backdrop"></div>' +
      `<div class="cdk-overlay-pane"><div role="menu" class="mat-mdc-menu-panel" id="${id}"><div class="mat-mdc-menu-content">` +
      '<button mat-menu-item class="mat-mdc-menu-item" role="menuitem"><span class="mat-mdc-menu-item-text">Delete collection</span></button>' +
      '</div></div></div>'
    document.querySelector('.cdk-overlay-container')?.append(popover)
    trigger.setAttribute('aria-expanded', 'true')
    trigger.setAttribute('aria-controls', id)
    popover.querySelector('.mat-mdc-menu-panel')?.addEventListener('click', () => {
      popover.remove()
      trigger.setAttribute('aria-expanded', 'false')
    })
  })
}

/** Panel view: the root (collection list), the document list of `users`, and the document `u1` (subcollection list). */
function renderPanels({ collection = 'users', documentId = 'u1' }: { collection?: string; documentId?: string } = {}) {
  document.body.innerHTML =
    `<f7e-multiple-panel-data-viewer>${DATABASE_PANEL}${collectionPanel(collection)}${documentPanels(documentId)}</f7e-multiple-panel-data-viewer>` +
    '<div class="cdk-overlay-container"></div>'

  const scrollers = document.querySelectorAll('f7e-panel .cdk-virtual-scrollable')

  scrollers[0]?.append(listItem(' users '), listItem(' orders '), listItem('  a '))
  scrollers[1]?.append(listItem(' u1 '), listItem(' u2 '))
  scrollers[2]?.append(listItem(' orders '))

  for (const trigger of document.querySelectorAll<HTMLElement>('f7e-panel-header button.panel-actions-button')) {
    trigger.classList.add('mat-mdc-menu-trigger')
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-expanded', 'false')
    attachFakeMenu(trigger)
  }
}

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

function closeMenus() {
  for (const popover of document.querySelectorAll('.cdk-overlay-popover')) {
    popover.remove()
  }
}

function openMenuItems(): string[] {
  return Array.from(document.querySelectorAll('.cdk-overlay-container .mat-mdc-menu-content > button')).map(
    (button) => button.textContent ?? '',
  )
}

function ourItem(): HTMLButtonElement | null {
  return document.querySelector('.cdk-overlay-container [data-firexport-item="collection-rename"]')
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

describe('the three ⋮ that point at a collection', () => {
  it('a row in the root list: one item at the very front with the console classes, and clicking it opens the dialog for that root collection', async () => {
    grantIdentity()
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    const trigger = triggerOf(' orders ', 0)

    await openMenu(trigger)

    expect(openMenuItems()).toEqual(['Change collection ID', 'Delete collection'])
    expect(ourItem()?.className).toBe('mat-mdc-menu-item mat-focus-indicator')

    ourItem()?.click()

    expect(mocks.openDocRenameDialog).toHaveBeenCalledWith(
      { kind: 'collection', path: 'orders', collectionId: 'orders', databasePrefix: PREFIX },
      trigger,
    )
    expect(document.querySelector('.mat-mdc-menu-panel')).toBeNull()
  })

  it('a subcollection row in a document panel: the collection under that document', async () => {
    grantIdentity()
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    await openMenu(triggerOf(' orders ', 2))
    ourItem()?.click()

    expect(mocks.openDocRenameDialog).toHaveBeenCalledWith(
      { kind: 'collection', path: 'users/u1/orders', collectionId: 'orders', databasePrefix: PREFIX },
      expect.anything(),
    )
  })

  it('the header of a collection panel: that collection', async () => {
    grantIdentity()
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    await openMenu(headerTriggerOf('users'))
    ourItem()?.click()

    expect(mocks.openDocRenameDialog).toHaveBeenCalledWith(
      { kind: 'collection', path: 'users', collectionId: 'users', databasePrefix: PREFIX },
      expect.anything(),
    )
  })

  it('strips only one space from each end of the label, and opening the same menu again still leaves one item', async () => {
    grantIdentity()
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    const trigger = triggerOf('  a ', 0)

    await openMenu(trigger)
    trigger.setAttribute('aria-expanded', 'false')
    closeMenus()
    await openMenu(trigger)

    expect(document.querySelectorAll('[data-firexport-item="collection-rename"]')).toHaveLength(1)

    ourItem()?.click()

    expect(mocks.openDocRenameDialog).toHaveBeenCalledWith(
      expect.objectContaining({ path: ' a', collectionId: ' a' }),
      expect.anything(),
    )
  })
})

describe('places where nothing is inserted', () => {
  it('the rows of the document list and the headers of the document and database panels', async () => {
    grantIdentity()
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    await openMenu(triggerOf(' u1 ', 1))
    expect(openMenuItems()).toEqual(['Delete collection'])
    closeMenus()

    await openMenu(headerTriggerOf('u1'))
    expect(ourItem()).toBeNull()
    closeMenus()

    await openMenu(headerTriggerOf('(default)'))
    expect(ourItem()).toBeNull()
  })

  it('does not insert into a panel that shows a path other than the URL (after going back)', async () => {
    grantIdentity()
    renderPanels({ collection: 'other', documentId: 'x1' })
    startCollectionRenameMenu(fakeContext())

    await openMenu(headerTriggerOf('other'))
    expect(ourItem()).toBeNull()
    closeMenus()

    await openMenu(triggerOf(' orders ', 2))
    expect(ourItem()).toBeNull()
  })

  it('does not insert into the root list when the URL is for another database', async () => {
    grantIdentity()
    setUrl('https://console.firebase.google.com/project/demo/firestore/databases/other-db/data/~2Fusers~2Fu1')
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    await openMenu(triggerOf(' users ', 0))

    expect(ourItem()).toBeNull()
  })

  it('does not insert on the query builder screen', async () => {
    grantIdentity()
    setUrl(`${PANEL_URL}?view=query-view`)
    renderPanels()
    document.body.append(document.createElement('f7e-query-view'))
    startCollectionRenameMenu(fakeContext())

    await openMenu(headerTriggerOf('users'))

    expect(ourItem()).toBeNull()
  })

  it('hooks up nothing in a build without identity', async () => {
    grantIdentity(false)
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    await openMenu(triggerOf(' users ', 0))

    expect(ourItem()).toBeNull()
    expect(listeners).toHaveLength(0)
    expect(mocks.setDocRenameContext).not.toHaveBeenCalled()
  })
})

describe('on click', () => {
  it('does not open when the input is not from the user', async () => {
    grantIdentity()
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    await openMenu(triggerOf(' users ', 0))
    mocks.trusted.value = false
    ourItem()?.click()

    expect(mocks.openDocRenameDialog).not.toHaveBeenCalled()
  })

  it('does not open when the row has become another collection in the meantime (recycled by virtual scrolling)', async () => {
    grantIdentity()
    renderPanels()
    startCollectionRenameMenu(fakeContext())

    const trigger = triggerOf(' users ', 0)

    await openMenu(trigger)
    ;(trigger.closest('f7e-panel-list-item')?.querySelector('.item-label-button') as HTMLElement).textContent =
      ' orders '
    ourItem()?.click()

    expect(mocks.openDocRenameDialog).not.toHaveBeenCalled()
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts). The menu is drawn anew each time it opens,
// so this applies from the next opening.
it('does not insert the item while turned off, and brings it back on the next opening once turned on', async () => {
  grantIdentity()
  renderPanels()
  startCollectionRenameMenu(fakeContext())
  await startFeatureSwitches()
  await setFeatureOn('firestore/collection/collection-rename', false)

  await openMenu(triggerOf(' users ', 0))
  expect(openMenuItems()).toEqual(['Delete collection'])
  expect(ourItem()).toBeNull()
  document.querySelector('.cdk-overlay-popover')?.remove()

  await setFeatureOn('firestore/collection/collection-rename', true)
  await openMenu(triggerOf(' users ', 0))
  expect(ourItem()).not.toBeNull()
})
