/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { App } from '../entrypoints/popup/App'
import { CONSOLE_SCREENS, featureKeyOf, screenIcons } from '../entrypoints/popup/consoleFeatures'
import type { ConsoleScreen } from '../entrypoints/popup/consoleFeatures'
import {
  FEATURE_KEYS,
  FEATURE_SWITCHES_KEY,
  NO_OFF_FEATURES,
  readOffFeatures,
  setFeatureOn,
} from '../utils/featureSwitches'
import type { FeatureKey } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest } from '../utils/featureSwitchStore'
import { setLocale } from '../utils/i18n/current'
import type { Locale } from '../utils/i18n/locale'
import { MESSAGES } from '../utils/i18n/messages'
import { flushAsync } from './helpers/firestoreApp'

// The buttons added to the console, in the toolbar popup (2026-11-20): they show at a glance which buttons the console
// gets. The two lines of "how to use" on the first screen (go to the query builder and export) became one row per
// console screen, and clicking a row opens a view that draws the buttons of each place on that screen. The only table
// is entrypoints/popup/consoleFeatures.tsx.
//
// Since 2026-12-20 the buttons of each place are not pills but **rows with a switch**, which turn the features on and
// off one by one. Clicking the name unfolds a preview under that row, and clicking the switch saves right away.
//
// What is pinned here: the order of screens, places and buttons; that the button texts are **exactly the texts shown in
// the console** (nine languages); the view's fixed 600px height, its lack of the first screen's footer, and the new tab
// of the console link; and that nothing is sent to the background. **Appearance and height cannot be seen**: happy-dom
// does not do layout.

type Sent = { type: string; data?: any }

function stubBackground(): Sent[] {
  const sent: Sent[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    sent.push({ type: message?.type, data: message?.data })
    sendResponse({ data: null })

    return true
  })

  return sent
}

function stubPermissions(...permissions: string[]) {
  vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '9.9.9', permissions } as any)
}

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  // The manifest of the official build: it has `identity`, so the whole table is shown.
  stubPermissions('storage', 'identity')
  resetFeatureSwitchesForTest()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
  setLocale('en')
})

async function mount() {
  act(() => {
    root.render(<App />)
  })
  await flushAsync()
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

const rows = () => [...container.querySelectorAll<HTMLButtonElement>('.feature-row')]
const row = (screen: string) => container.querySelector<HTMLButtonElement>(`.feature-row[data-screen="${screen}"]`)
const item = (spot: string, feature: string) =>
  container.querySelector<HTMLElement>(
    `.feature-spot[data-spot="${spot}"] .feature-item[data-feature="${feature}"]`,
  ) as HTMLElement
const nameOf = (spot: string, feature: string) =>
  item(spot, feature).querySelector<HTMLButtonElement>('.feature-name') as HTMLButtonElement
const switchOf = (spot: string, feature: string) =>
  item(spot, feature).querySelector<HTMLButtonElement>('button[role="switch"]') as HTMLButtonElement

/** The buttons view as screen → place → button text. */
function drawn() {
  return [...container.querySelectorAll<HTMLElement>('.feature-screen')].map((screen) => ({
    screen: screen.dataset.screen,
    title: screen.querySelector('.feature-screen-title')?.textContent,
    spots: [...screen.querySelectorAll<HTMLElement>('.feature-spot')].map((spot) => ({
      spot: spot.dataset.spot,
      label: spot.querySelector('.feature-spot-label')?.textContent,
      features: [...spot.querySelectorAll<HTMLElement>('.feature-item .feature-name')].map((name) => name.textContent),
    })),
  }))
}

describe('popup first screen: the console screen rows', () => {
  it("has a title and the two rows Firestore and Authentication instead of the two 'how to use' lines: each row has every icon of that screen once, with the console link below", async () => {
    stubBackground()
    await mount()

    expect(container.querySelector('.steps')).toBeNull()
    expect(container.querySelector('.section-title')?.textContent).toBe('Added to the Firebase console')
    expect(rows().map((item) => item.querySelector('.name')?.textContent)).toEqual(['Firestore', 'Authentication'])
    // The icons are decoration: a row's name is just the product name.
    expect(rows().map((item) => item.querySelector('.icons')?.getAttribute('aria-hidden'))).toEqual(['true', 'true'])
    expect(rows().map((item) => item.querySelectorAll('.icons .icon').length)).toEqual(
      CONSOLE_SCREENS.map((screen) => screenIcons(screen, NO_OFF_FEATURES).length),
    )
    // The logo (the items inserted in the console's ⋮ menus, the editor's query builder, the read meter tab, the script
    // slot of the view switcher) appears once on each of the two screens.
    expect(rows().map((item) => item.querySelectorAll('.icons img.logo').length)).toEqual([1, 1])
    expect(container.querySelector<HTMLAnchorElement>('main > section a.primary')?.href).toBe(
      'https://console.firebase.google.com/',
    )
  })

  it('icons appear once each, in the order they first occur', () => {
    expect(screenIcons(CONSOLE_SCREENS[0] as ConsoleScreen, NO_OFF_FEATURES)).toEqual([
      'export',
      'spark',
      'barChart',
      'chart',
      'bolt',
      'logo',
      'visibility',
      'goto',
      'import',
      'copy',
      'edit',
      'history',
    ])
    expect(screenIcons(CONSOLE_SCREENS[1] as ConsoleScreen, NO_OFF_FEATURES)).toEqual([
      'info',
      'logo',
      'columns',
      'widen',
      'export',
      'add',
      'import',
    ])
  })
})

describe('popup: the view of the buttons added to the console', () => {
  // Places and buttons are in order of how much they are used (2026-12-13, see the header comment of
  // consoleFeatures.tsx).
  it('clicking a row opens it: fixed at 600px, no first-screen footer, in the order screen → place → button, and back goes to the first screen', async () => {
    stubBackground()
    await mount()

    click(row('firestore') as HTMLButtonElement)

    expect(container.querySelector('.popup')?.classList.contains('fixed-height')).toBe(true)
    expect(container.querySelector('.features-view .view-header .title')?.textContent).toBe(
      'Added to the Firebase console',
    )
    expect(container.querySelector('.links')).toBeNull()
    expect(drawn()).toEqual([
      {
        screen: 'firestore',
        title: 'Firestore',
        spots: [
          {
            spot: 'query',
            label: 'Query builder · Query editor',
            features: [
              'Export',
              'Ask Gemini about a query explain',
              'Chart',
              'Query explain summary',
              'Quick queries',
              'Query builder',
            ],
          },
          { spot: 'view-switch', label: 'View switch', features: ['Script'] },
          {
            spot: 'collection',
            label: 'Collection',
            features: [
              'Query in plain words',
              'Fields in list',
              'Go to document',
              'Quick queries',
              'Change collection ID',
              'Import',
            ],
          },
          { spot: 'tabs', label: 'Tabs', features: ['Console usage'] },
          {
            spot: 'document',
            label: 'Document',
            features: ['Copy as JSON', 'Change document ID', 'Edit document', 'Document history'],
          },
          { spot: 'rules-indexes', label: 'Rules · Indexes · Query insights', features: ['Export'] },
        ],
      },
      {
        screen: 'auth',
        title: 'Authentication',
        spots: [
          { spot: 'user', label: 'User', features: ['User details', 'Edit user'] },
          {
            spot: 'users',
            label: 'User list',
            features: ['Columns', 'Widen table', 'Export', 'Add user › Advanced', 'Add user › Several at once'],
          },
        ],
      },
    ])

    click(container.querySelector('button[aria-label="Back"]') as HTMLButtonElement)

    expect(container.querySelector('.features-view')).toBeNull()
    expect(container.querySelector('.popup')?.classList.contains('fixed-height')).toBe(false)
    expect(container.querySelector('.links')).not.toBeNull()
  })

  it('a build without Google sign-in leaves out the buttons that need it, and a place with none left is left out entirely', async () => {
    stubPermissions('storage')
    stubBackground()
    await mount()
    click(row('firestore') as HTMLButtonElement)
    await flushAsync()

    const shown = drawn().flatMap((screen) => screen.spots.map((spot) => spot.spot))
    const ids = [...container.querySelectorAll<HTMLElement>('.feature-item')].map((el) => el.dataset.feature)

    expect(shown).not.toContain('view-switch')
    expect(shown).toContain('collection')
    for (const id of [
      'script',
      'collection-rename',
      'import',
      'doc-rename',
      'history',
      'edit-user',
      'add-user-advanced',
      'add-user-bulk',
    ]) {
      expect(ids, id).not.toContain(id)
    }
    expect(ids).toHaveLength(FEATURE_KEYS.length - 8)
  })

  it('the only link of the view is the console link in the footer, in a new tab', async () => {
    stubBackground()
    await mount()

    click(row('firestore') as HTMLButtonElement)

    const links = [
      ...(container.querySelector('.features-view') as HTMLElement).querySelectorAll<HTMLAnchorElement>('a'),
    ]

    expect(links.map((link) => link.href)).toEqual(['https://console.firebase.google.com/'])
    expect(links[0]?.target).toBe('_blank')
    expect(links[0]?.rel).toContain('noopener')
    expect(links[0]?.textContent).toBe('Open Firebase Console')
  })

  // The same day: clicking a name shows, as it really looks, on which page and in which place that button is added.
  it('clicking a name unfolds a console preview under that row: one at a time, clicking again folds it, and another name switches to it', async () => {
    stubBackground()
    await mount()

    click(row('firestore') as HTMLButtonElement)

    const copy = nameOf('document', 'copy')
    const edit = nameOf('document', 'edit')

    expect(copy.tagName).toBe('BUTTON')
    expect(copy.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.feature-preview')).toBeNull()

    click(copy)

    const spot = container.querySelector('.feature-spot[data-spot="document"]') as HTMLElement

    expect(copy.getAttribute('aria-expanded')).toBe('true')
    expect(item('document', 'copy').classList.contains('open')).toBe(true)
    expect(container.querySelectorAll('.feature-preview')).toHaveLength(1)
    // Inside that row, right after the name and the switch. The name points to its preview.
    expect(item('document', 'copy').querySelector('.feature-line')?.nextElementSibling?.id).toBe(
      copy.getAttribute('aria-controls'),
    )
    // The preview is read as a single picture whose name is the row's text. There are two console pictures (the whole
    // screen and the close-up), and both are decoration.
    expect(spot.querySelector('.feature-preview-frames')?.getAttribute('role')).toBe('img')
    expect(spot.querySelector('.feature-preview-frames')?.getAttribute('aria-label')).toBe('Copy as JSON')
    expect([...spot.querySelectorAll('.cm')].map((mock) => mock.getAttribute('aria-hidden'))).toEqual(['true', 'true'])
    expect([...spot.querySelectorAll('.cm')].map((mock) => mock.getAttribute('data-page'))).toEqual(['panel', 'panel'])

    click(edit)

    expect(copy.getAttribute('aria-expanded')).toBe('false')
    expect(edit.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('.feature-preview')).toHaveLength(1)
    expect(spot.querySelector('.feature-preview-frames')?.getAttribute('aria-label')).toBe('Edit document')

    // For a row in another place it moves to that row.
    click(nameOf('users', 'export'))

    expect(spot.querySelector('.feature-preview')).toBeNull()
    expect(container.querySelector('.feature-spot[data-spot="users"] .feature-preview')).not.toBeNull()
    expect(container.querySelector('.feature-preview .cm')?.getAttribute('data-page')).toBe('auth')

    click(nameOf('users', 'export'))

    expect(container.querySelector('.feature-preview')).toBeNull()
  })

  it('the export of rules, indexes and query insights has a toggle that picks the screen, and picking one shows its picture', async () => {
    stubBackground()
    await mount()

    click(row('firestore') as HTMLButtonElement)
    click(nameOf('rules-indexes', 'export'))

    const toggles = [...container.querySelectorAll<HTMLButtonElement>('.feature-preview-variants button')]

    expect(toggles.map((button) => button.textContent)).toEqual(['Rules', 'Indexes', 'Query insights'])
    expect(toggles.map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
    expect(container.querySelector('.feature-preview .cm')?.getAttribute('data-page')).toBe('rules')

    click(toggles[2] as HTMLButtonElement)

    expect(toggles.map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true'])
    expect(container.querySelector('.feature-preview .cm')?.getAttribute('data-page')).toBe('insights')
    // A row with one scene has no toggle.
    click(nameOf('query', 'export'))

    expect(container.querySelector('.feature-preview-variants')).toBeNull()
  })

  // compile does not catch a renamed place in the picture. The preview would then not find what to highlight and would
  // highlight nothing.
  it('every scene has the button to highlight and the place to zoom to in its picture, and the button belongs to Firexport', async () => {
    stubBackground()
    await mount()

    click(row('firestore') as HTMLButtonElement)

    for (const screen of CONSOLE_SCREENS) {
      for (const spot of screen.spots) {
        for (const feature of spot.features) {
          click(nameOf(spot.id, feature.id))

          for (const [index, item] of feature.scenes.entries()) {
            if (index > 0) {
              click(
                container.querySelectorAll<HTMLButtonElement>('.feature-preview-variants button')[
                  index
                ] as HTMLButtonElement,
              )
            }

            const mock = container.querySelector('.feature-preview-thumb .cm') as HTMLElement
            const where = `${spot.id}/${feature.id}#${index}`

            expect(mock.getAttribute('data-page'), where).toBe(item.scene.page)
            expect(mock.querySelectorAll(`[data-mock="${item.scene.target}"]`), where).toHaveLength(1)
            expect(mock.querySelector(`[data-mock="${item.scene.target}"]`)?.closest('.cm-ours'), where).not.toBeNull()

            for (const focus of typeof item.scene.focus === 'string' ? [item.scene.focus] : item.scene.focus) {
              expect(mock.querySelectorAll(`[data-mock="${focus}"]`), `${where} ${focus}`).toHaveLength(1)
            }
          }

          click(nameOf(spot.id, feature.id))
        }
      }
    }
  })

  it('with layout, the top picture highlights the button, and the bottom picture zooms in to it and outlines it', async () => {
    stubBackground()
    await mount()

    click(row('firestore') as HTMLButtonElement)

    // Places in px of the picture: the document panel's header (x 777, width 423) and the copy button in it. The top
    // box is 366 wide, the bottom box 366×136.
    const RECTS: Record<string, [number, number, number, number]> = {
      copy: [1000, 300, 32, 32],
      'document-head': [777, 293, 423, 45],
    }
    const stageScale = (element: Element) => {
      const match = /scale\(([\d.]+)\)/.exec(
        (element.closest('.feature-preview-stage') as HTMLElement | null)?.style.transform ?? '',
      )

      return match ? Number(match[1]) : 1
    }

    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('feature-preview-thumb') || this.classList.contains('feature-preview-zoom')
        ? 366
        : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('feature-preview-zoom') ? 136 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const rect = RECTS[this.dataset.mock ?? '']
      const scale = stageScale(this)

      if (this.classList.contains('feature-preview-stage')) {
        return { left: 0, top: 0, width: 1280 * scale, height: 800 * scale } as DOMRect
      }

      return rect
        ? ({ left: rect[0] * scale, top: rect[1] * scale, width: rect[2] * scale, height: rect[3] * scale } as DOMRect)
        : ({ left: 0, top: 0, width: 0, height: 0 } as DOMRect)
    })

    click(nameOf('document', 'copy'))

    const scale = 366 / 1280
    const spot = container.querySelector<HTMLElement>('.feature-preview-spot') as HTMLElement

    expect(container.querySelector<HTMLElement>('.feature-preview-thumb .feature-preview-stage')?.style.transform).toBe(
      `scale(${scale})`,
    )
    // 5px on each side.
    expect(Number.parseFloat(spot.style.left)).toBeCloseTo(1000 * scale - 5, 3)
    expect(Number.parseFloat(spot.style.width)).toBeCloseTo(32 * scale + 10, 3)

    // The header (423px) does not fit in the box (366px) at 0.6 to 1×, so the scale is the 366/463 that fits the
    // header, the horizontal center is the button's and the vertical center is the header's.
    const zoom = 366 / (423 + 40)
    const dx = (1000 + 16) * zoom - 183
    const dy = (293 + 22.5) * zoom - 68
    const ring = container.querySelector<HTMLElement>('.feature-preview-ring') as HTMLElement

    expect(container.querySelector<HTMLElement>('.feature-preview-zoom .feature-preview-stage')?.style.transform).toBe(
      `translate(${-dx}px, ${-dy}px) scale(${zoom})`,
    )
    expect(Number.parseFloat(ring.style.left)).toBeCloseTo(1000 * zoom - dx - 4, 3)
    expect(Number.parseFloat(ring.style.top)).toBeCloseTo(300 * zoom - dy - 4, 3)
  })

  // 2026-12-20: features are turned on and off one by one.
  describe('switches', () => {
    const allButton = () => container.querySelector<HTMLButtonElement>('.features-all')
    const iconsOf = (screen: string) => row(screen)?.querySelectorAll('.icons .icon').length ?? 0

    async function press(el: Element) {
      click(el)
      await flushAsync()
    }

    it('one row of the list is one switch: the stored name is exactly the place in the list, in the same order', () => {
      const keys = CONSOLE_SCREENS.flatMap((screen) =>
        screen.spots.flatMap((spot) => spot.features.map((feature) => featureKeyOf(screen, spot, feature))),
      )

      expect(keys).toEqual([...FEATURE_KEYS])
      expect(new Set(keys).size).toBe(26)
    })

    it('everything is on at first: the name of a switch is the name of its button, and there is no Turn all on', async () => {
      stubBackground()
      await mount()
      click(row('firestore') as HTMLButtonElement)

      const switches = [...container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')]

      expect(switches).toHaveLength(26)
      expect(switches.every((button) => button.getAttribute('aria-checked') === 'true')).toBe(true)
      expect(switchOf('document', 'copy').getAttribute('aria-label')).toBe('Copy as JSON')
      expect(container.querySelectorAll('.feature-item.off')).toHaveLength(0)
      expect(allButton()).toBeNull()
    })

    it('saves the moment it is clicked and dims only that row, which stays in place, and clicking again turns it on and removes the key', async () => {
      stubBackground()
      await mount()
      click(row('firestore') as HTMLButtonElement)

      const before = drawn()

      await press(switchOf('document', 'edit'))

      expect(await fakeBrowser.storage.local.get(FEATURE_SWITCHES_KEY)).toEqual({
        [FEATURE_SWITCHES_KEY]: { off: ['firestore/document/edit'] },
      })
      expect(switchOf('document', 'edit').getAttribute('aria-checked')).toBe('false')
      expect([...container.querySelectorAll('.feature-item.off')]).toEqual([item('document', 'edit')])
      expect(drawn()).toEqual(before)
      // The switch does not unfold the preview.
      expect(container.querySelector('.feature-preview')).toBeNull()

      await press(switchOf('document', 'edit'))

      expect(await fakeBrowser.storage.local.get(FEATURE_SWITCHES_KEY)).toEqual({})
      expect(container.querySelectorAll('.feature-item.off')).toHaveLength(0)
    })

    it('a row that is off still unfolds its preview', async () => {
      await setFeatureOn('firestore/document/copy', false)
      stubBackground()
      await mount()
      click(row('firestore') as HTMLButtonElement)
      click(nameOf('document', 'copy'))

      expect(item('document', 'copy').className).toBe('feature-item open off')
      expect(item('document', 'copy').querySelector('.feature-preview')).not.toBeNull()
    })

    it('with anything off the header has Turn all on: clicking it turns everything on, Console usage included, and the button disappears', async () => {
      stubBackground()
      await mount()
      click(row('firestore') as HTMLButtonElement)

      await press(switchOf('query', 'result-chart'))
      await press(switchOf('tabs', 'read-meter'))

      // Console usage is the hide setting that existed before, so it is not written separately.
      expect(await fakeBrowser.storage.local.get(null)).toMatchObject({
        featureSwitches: { off: ['firestore/query/result-chart'] },
        readMeterTabHidden: true,
      })
      expect(allButton()?.textContent).toBe('Turn all on')

      await press(allButton() as HTMLButtonElement)

      expect((await readOffFeatures()).size).toBe(0)
      expect(container.querySelectorAll('.feature-item.off')).toHaveLength(0)
      expect(allButton()).toBeNull()
    })

    it('the first screen rows have only the icons of what is on, and Off when the whole screen is off', async () => {
      stubBackground()
      await mount()

      const firestoreIcons = iconsOf('firestore')
      const authIcons = iconsOf('auth')

      await act(async () => {
        await setFeatureOn('auth/users/auth-columns', false)
      })
      await flushAsync()

      expect(iconsOf('auth')).toBe(authIcons - 1)
      expect(iconsOf('firestore')).toBe(firestoreIcons)

      await act(async () => {
        for (const key of FEATURE_KEYS.filter((name) => name.startsWith('auth/')) as FeatureKey[]) {
          await setFeatureOn(key, false)
        }
      })
      await flushAsync()

      expect(iconsOf('auth')).toBe(0)
      expect(row('auth')?.querySelector('.off')?.textContent).toBe('Off')
      expect(row('firestore')?.querySelector('.off')).toBeNull()
    })

    it('the top of the settings view has the same two rows, and opening from there makes back go to settings', async () => {
      stubBackground()
      await mount()

      click(container.querySelector('button[aria-label="Settings"]') as HTMLButtonElement)
      await flushAsync()

      const section = container.querySelector('.settings > :first-child') as HTMLElement

      expect(section.className).toBe('settings-features')
      expect([...section.querySelectorAll('.feature-row')].map((el) => (el as HTMLElement).dataset.screen)).toEqual([
        'firestore',
        'auth',
      ])

      click(section.querySelector('.feature-row[data-screen="firestore"]') as HTMLButtonElement)
      expect(container.querySelector('.features-view')).not.toBeNull()

      click(container.querySelector('button[aria-label="Back"]') as HTMLButtonElement)
      await flushAsync()

      expect(container.querySelector('.settings-features')).not.toBeNull()

      click(container.querySelector('button[aria-label="Back"]') as HTMLButtonElement)
      await flushAsync()

      // Opened from the first screen, back goes to the first screen.
      click(row('auth') as HTMLButtonElement)
      click(container.querySelector('button[aria-label="Back"]') as HTMLButtonElement)

      expect(container.querySelector('.settings-features')).toBeNull()
      expect(container.querySelector('.links')).not.toBeNull()
    })

    it.each(Object.keys(MESSAGES) as Locale[])('%s: the text of Turn all on and Off', async (locale) => {
      const t = MESSAGES[locale].popup.features

      for (const key of FEATURE_KEYS) {
        await setFeatureOn(key, false)
      }

      setLocale(locale)
      stubBackground()
      await mount()

      expect(rows().map((el) => el.querySelector('.off')?.textContent)).toEqual([t.off, t.off])

      click(row('firestore') as HTMLButtonElement)

      expect(allButton()?.textContent).toBe(t.turnAllOn)
    })
  })

  it('sends nothing to the background, analytics events included (the only one the popup sends is the ui_view of main.tsx)', async () => {
    const sent = stubBackground()
    await mount()

    const before = sent.length

    click(row('auth') as HTMLButtonElement)
    await flushAsync()
    click(nameOf('user', 'edit-user'))
    click(nameOf('rules-indexes', 'export'))
    click(container.querySelectorAll<HTMLButtonElement>('.feature-preview-variants button')[1] as HTMLButtonElement)
    await flushAsync()
    click(container.querySelector('button[aria-label="Back"]') as HTMLButtonElement)
    await flushAsync()

    expect(sent.slice(before)).toEqual([])
  })

  it('clicking the Authentication row opens it scrolled so that Authentication is at the top of the body, and the Firestore row opens at the very top', async () => {
    stubBackground()
    await mount()

    // happy-dom does not do layout, so positions are seeded: the top of the body is at 100, and Authentication is at
    // 420 inside the body's content.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const body = this.closest<HTMLElement>('.features-body')

      if (this.classList.contains('features-body')) {
        return { top: 100 } as DOMRect
      }

      if (body && this.dataset.screen === 'auth') {
        return { top: 100 + 420 - body.scrollTop } as DOMRect
      }

      return { top: 100 - (body?.scrollTop ?? 0) } as DOMRect
    })

    click(row('auth') as HTMLButtonElement)

    expect(container.querySelector<HTMLElement>('.features-body')?.scrollTop).toBe(420)

    click(container.querySelector('button[aria-label="Back"]') as HTMLButtonElement)
    click(row('firestore') as HTMLButtonElement)

    expect(container.querySelector<HTMLElement>('.features-body')?.scrollTop).toBe(0)
  })

  // Button texts use the same keys as the text shown in the console, so that the name seen in the console and the name
  // in the popup do not drift apart. The only new texts are the names of the places and of the copy buttons.
  it.each(Object.keys(MESSAGES) as Locale[])(
    '%s: buttons have the text of the console, and places have the text of popup.features',
    async (locale) => {
      const t = MESSAGES[locale]

      setLocale(locale)
      stubBackground()
      await mount()

      expect(container.querySelector('.section-title')?.textContent).toBe(t.popup.features.title)

      click(row('firestore') as HTMLButtonElement)

      const addUser = (option: string) => `${t.authAddUser.button} › ${option}`

      expect(drawn().map((screen) => screen.spots)).toEqual([
        [
          {
            spot: 'query',
            label: t.popup.features.spots.query,
            features: [
              t.export.label,
              t.news.items.explainGemini,
              t.resultChart.button,
              t.queryExplain.title,
              t.quickQuery.title,
              t.builder.open,
            ],
          },
          { spot: 'view-switch', label: t.popup.features.spots.viewSwitch, features: [t.jsQuery.entry] },
          {
            spot: 'collection',
            label: t.common.collection,
            features: [
              t.news.items.queryInWords,
              t.panelListFields.title,
              t.panelGoTo.title,
              t.quickQuery.title,
              t.collectionRename.menuItem,
              t.importDialog.runTitle,
            ],
          },
          { spot: 'tabs', label: t.popup.features.spots.tabs, features: [t.readMeterTab.text] },
          {
            spot: 'document',
            label: t.common.document,
            features: [t.popup.features.copyJson, t.docRename.menuItem, t.docEdit.title, t.docHistory.title],
          },
          {
            spot: 'rules-indexes',
            label: [t.popup.features.pages.rules, t.popup.features.pages.indexes, t.popup.features.pages.insights].join(
              ' · ',
            ),
            features: [t.export.label],
          },
        ],
        [
          { spot: 'user', label: t.authEditUser.user, features: [t.authUserDetails.open, t.authEditUser.menuItem] },
          {
            spot: 'users',
            label: t.popup.features.spots.users,
            features: [
              t.authTable.columns,
              t.authTable.expand,
              t.export.label,
              addUser(t.authAddUser.options.advanced.title),
              addUser(t.authAddUser.options.bulk.title),
            ],
          },
        ],
      ])

      for (const text of [
        t.popup.features.title,
        t.popup.features.copyJson,
        ...Object.values(t.popup.features.spots),
        ...Object.values(t.popup.features.pages),
      ]) {
        expect(text.trim().length, locale).toBeGreaterThan(0)
      }
    },
  )
})
