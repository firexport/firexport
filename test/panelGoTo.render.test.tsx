/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PanelGoTo } from '../entrypoints/app.content/firestore/PanelGoTo'
import { resetListingByCollection, saveFirestoreDocumentList } from '../entrypoints/app.content/firestore/documentList'
import { mountFakePathEditor } from './helpers/consolePathEditor'
import { flushAsync, stubBackground } from './helpers/firestoreApp'
import type { TrackCall } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// **Go to document** in the collection header. The gate is covered by checkAndRenderPanelGoTo.gate.test.ts, the rules
// for reading the list by documentList.test.ts, and the way of opening by panelList.test.ts. This file is about the
// **screen** that puts them together.
//
// **This is a regression test.** The contract is the wording this control must keep. It was changed from 'find' to 'go
// to' on 2026-09-23 by design (the header comment of PanelGoTo.tsx), and that decision shows only in three sentences on
// the screen. If those sentences disappear, the UI is back to promising "you can search here".

const PROJECT = 'demo'
const COLLECTION_URL = `https://console.firebase.google.com/project/${PROJECT}/firestore/databases/-default-/data/~2Fusers`
const COLLECTION_KEY = `projects/${PROJECT}/databases/(default)/documents/users`

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

function seedListing(ids: string[], nextPageToken?: string) {
  saveFirestoreDocumentList(
    {
      firestoreListCollection: COLLECTION_KEY,
      firestoreListText: JSON.stringify({
        documents: ids.map((id) => ({ name: `${COLLECTION_KEY}/${id}` })),
        ...(nextPageToken ? { nextPageToken } : {}),
      }),
      firestoreListAppend: false,
    },
    {} as any,
  )
}

function collectionPanel() {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label">users</span></div>
      <div class="right-container"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header><div class="cdk-virtual-scrollable"></div></f7e-panel>`
}

/**
 * The header panel of one document. The console draws this when a document is opened. After going through the path
 * editor, arrival is checked by this panel (isAtDocument in panelList.ts).
 */
function documentPanel(documentId: string) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>drive_document</mat-icon><span class="label"> ${documentId} </span></div>
      <div class="right-container"></div>
    </div></f7e-panel-header></f7e-panel>`
}

let root: Root
let container: HTMLDivElement

/**
 * Mounts the control **where it is attached in the console**: at the very front of `.right-container` in the collection
 * panel header (the gate in checkAndRender.tsx). The control looks for list items only inside the panel it sits in
 * (2026-10-06), so outside a panel it would take a different path than in the console.
 */
function mountPoint(): HTMLDivElement {
  const point = document.createElement('div')
  const actions = document.querySelector('f7e-panel .right-container')

  if (!actions) {
    throw new Error('there is no collection panel header: render collectionPanel() first')
  }

  actions.prepend(point)

  return point
}

async function render() {
  document.body.innerHTML = collectionPanel()

  container = mountPoint()
  root = createRoot(container)

  await act(async () => {
    root.render(<PanelGoTo collectionPath="users" collectionId="users" />)
  })

  await flushAsync()
}

async function openGoTo() {
  await act(async () => {
    container.querySelector('button.panel-goto-button')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function isOpen() {
  return container.querySelector('.goto-pop')?.classList.contains('open') ?? false
}

async function type(text: string) {
  const input = container.querySelector<HTMLInputElement>('input.term')

  await act(async () => {
    if (!input) {
      return
    }

    // INFO: `input.value = text` alone does not trigger React's onChange. React puts its own tracker on the value
    // property, and a value set through that setter updates the tracker too, so it reads as 'nothing changed'. The
    // value has to go in through the prototype's original setter, so that the tracker is out of step and a change
    // fires.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function pressEnter() {
  await act(async () => {
    container.querySelector('input.term')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })

  await flushAsync()
}

function preview() {
  return [...container.querySelectorAll('button.result')].map((button) => button.textContent)
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  setUrl(COLLECTION_URL)
  resetListingByCollection()
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })

  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('it is a go-to control, not a search', () => {
  it('the icon and the label say "go": neither a magnifier nor "find"', async () => {
    stubBackground()

    await render()

    expect(container.querySelector('button.panel-goto-button')?.getAttribute('aria-label')).toBe(
      'Go to a document in users by ID',
    )
  })

  it('**does not say there is none** even when the preview is empty: it says that Enter goes there', async () => {
    stubBackground()
    seedListing(['u1'])

    await render()
    await openGoTo()
    await type('zzz')

    expect(preview()).toEqual([])
    expect(container.querySelector('.empty')?.textContent).toBe('Nothing loaded matches — Enter still goes there.')
  })

  it('Enter also goes to an ID that is not in the preview (regression)', async () => {
    // This is the point of the control. Typing a document that the console has not loaded yet (past the 300th) does not
    // show it in the list, but going there works. That mismatch is why the name 'find' was dropped.
    const calls: TrackCall[] = stubBackground()
    const assign = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      get href() {
        return COLLECTION_URL
      },
      set href(next: string) {
        assign(next)
      },
    } as any)

    seedListing(['u1'])

    await render()
    await openGoTo()
    await type('u999')
    await pressEnter()

    expect(assign).toHaveBeenCalledWith(`${COLLECTION_URL}~2Fu999`)
    expect(calls.filter((call) => call.event === 'console_tool')).toEqual([
      expect.objectContaining({ props: { tool: 'doc_jump', outcome: 'navigate', screen: 'firestore_panel', ...LANG } }),
    ])
  })

  it('goes **without a refresh** even to an ID that is not in the preview when the console has its path editor (2026-10-06)', async () => {
    const calls: TrackCall[] = stubBackground()
    seedListing(['u1'])

    await render()
    // The path line is outside the panel (the action row of the card). A console imitation: it moves to the document at
    // the path it receives, draws the panel of that document, and writes the URL.
    const editor = mountFakePathEditor({
      onSubmit: (path) => {
        const id = path.split('/').pop() ?? ''
        document.querySelector('f7e-panel')?.insertAdjacentHTML('afterend', documentPanel(id))
        history.pushState(null, '', `${COLLECTION_URL}~2F${encodeURIComponent(id)}`)
      },
    })

    await openGoTo()
    await type('u999')
    await pressEnter()

    expect(editor.submitted).toEqual(['/users/u999'])
    expect(location.href).toBe(`${COLLECTION_URL}~2Fu999`)
    expect(isOpen()).toBe(false)
    expect(calls.filter((call) => call.event === 'console_tool')).toEqual([
      expect.objectContaining({ props: { tool: 'doc_jump', outcome: 'path', screen: 'firestore_panel', ...LANG } }),
    ])
  })

  it('says next to the input what Enter will do, before it is pressed', async () => {
    stubBackground()

    await render()
    await openGoTo()

    expect(container.querySelector('.go-hint')?.textContent).toBe('Press Enter to go to that ID, listed below or not.')
  })

  it('names the list below a preview of what is loaded, not "search results"', async () => {
    stubBackground()
    seedListing(['u1', 'u2'], 'AFTOeJw')

    await render()
    await openGoTo()

    expect(container.querySelector('.preview-title')?.textContent).toBe('Loaded in this collection (2+)')
  })

  it('says **how many of how many** while filtering: otherwise it is unclear what the number counts', async () => {
    stubBackground()
    seedListing(['u1', 'u2', 'x9'], 'AFTOeJw')

    await render()
    await openGoTo()
    await type('u')

    expect(container.querySelector('.preview-title')?.textContent).toBe('Loaded in this collection (2 of 3+)')
  })
})

describe('makes clear that the box comes from Firexport', () => {
  it('the box has the logo and the name in it', async () => {
    stubBackground()

    await render()
    await openGoTo()

    // It opens in the same place and shape as the console's own menus, so without a mark it reads as part of Firebase
    // (the same reason as for the copy notice).
    expect(container.querySelector('.goto-pop .brand .name')?.textContent).toBe('Firexport')
    expect(container.querySelector('.goto-pop .brand .logo')).not.toBeNull()
    expect(container.querySelector('.goto-pop .brand .title')?.textContent).toBe('Go to document')
  })
})

describe('closes on a press outside', () => {
  it('closes when the console side is pressed (regression)', async () => {
    // The console's own filter menu works this way. Closing only when the icon is pressed again would be the odd one
    // out on this screen (since 2026-09-23).
    stubBackground()

    await render()
    await openGoTo()
    expect(isOpen()).toBe(true)

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }))
    })

    expect(isOpen()).toBe(false)
  })

  it('does not close when the inside of the box is pressed', async () => {
    stubBackground()
    seedListing(['u1'])

    await render()
    await openGoTo()

    await act(async () => {
      container.querySelector('input.term')?.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }))
    })

    expect(isOpen()).toBe(true)
  })

  it('closes with Escape too', async () => {
    stubBackground()

    await render()
    await openGoTo()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    expect(isOpen()).toBe(false)
  })

  it('closes when the icon is pressed again too', async () => {
    stubBackground()

    await render()
    await openGoTo()
    await openGoTo()

    expect(isOpen()).toBe(false)
  })
})

describe('the preview', () => {
  it('shows the loaded IDs when opened', async () => {
    stubBackground()
    seedListing(['u1', 'u2'])

    await render()
    await openGoTo()

    expect(preview()).toEqual(['u1', 'u2'])
  })

  it('**draws everything that was loaded**, without cutting it off (regression)', async () => {
    // Before 2026-09-23 it was cut off at eight (removed by design). When it is cut off, the user cannot tell whether
    // something missing is 'a document the console has not loaded yet' (a real limit) or 'a document we did not draw'
    // (our own doing). What overflows scrolls inside the list.
    stubBackground()
    seedListing(Array.from({ length: 120 }, (_, i) => `d${String(i).padStart(3, '0')}`))

    await render()
    await openGoTo()

    expect(preview()).toHaveLength(120)
    expect(preview().at(-1)).toBe('d119')
  })

  it('does not cut off the filtered result either', async () => {
    stubBackground()
    seedListing(Array.from({ length: 60 }, (_, i) => `u${i}`))

    await render()
    await openGoTo()
    await type('u1')

    // u1 and u10 to u19: eleven.
    expect(preview()).toHaveLength(11)
  })

  it('the height limit is on the **box**, not on the list (regression)', async () => {
    // At first the list was given a computed 'remaining height − the other parts', with 'the other parts' estimated at
    // 105px. **It was really 124px, so the box went 3px past the viewport** (2026-09-23, seen in the real console).
    // With the limit on the box, that number is not needed: the list takes the space left over as a flex item.
    stubBackground()
    seedListing(Array.from({ length: 300 }, (_, i) => `d${i}`))

    await render()
    await openGoTo()

    const pop = container.querySelector<HTMLElement>('.goto-pop')
    const list = container.querySelector<HTMLElement>('.preview')

    expect(Number.parseInt(pop?.style.maxHeight ?? '0', 10)).toBeGreaterThan(0)
    expect(Number.parseInt(pop?.style.maxHeight ?? '0', 10)).toBeLessThanOrEqual(560)
    // The list has no inline height. If it has one, code that estimates has come back.
    expect(list?.style.maxHeight).toBe('')
  })

  it('the box does not go past the left edge of the window: when the button is close to the left edge, it moves right (regression)', async () => {
    // With only the right edge aligned to the button, the left 147px of the box were cut off in a narrow window where
    // the button is close to the left edge (375px in the onboarding demo of 2026-09-29). It is kept inside the margin
    // (16px) by the same rule as the old recent queries box.
    stubBackground()
    seedListing(['a'])
    vi.stubGlobal('innerWidth', 375)

    await render()

    const button = container.querySelector<HTMLButtonElement>('button.panel-goto-button')
    vi.spyOn(button as HTMLButtonElement, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 108, y: 330, width: 28, height: 28 }),
    )
    await openGoTo()

    // The box is 268 wide, so the `right` that puts its left edge at 16 is 375 − 268 − 16 = 91 (aligned to the button
    // it would be 239, with the left edge at −132).
    expect(container.querySelector<HTMLElement>('.goto-pop')?.style.right).toBe('91px')
  })

  it('aligns the right edge to the button in a wide window', async () => {
    stubBackground()
    seedListing(['a'])
    vi.stubGlobal('innerWidth', 1280)

    await render()

    const button = container.querySelector<HTMLButtonElement>('button.panel-goto-button')
    vi.spyOn(button as HTMLButtonElement, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 684, y: 319, width: 28, height: 28 }),
    )
    await openGoTo()

    expect(container.querySelector<HTMLElement>('.goto-pop')?.style.right).toBe(`${1280 - 712}px`)
  })

  it('narrows by partial match, ignoring case', async () => {
    stubBackground()
    seedListing(['Alpha', 'beta', 'gamma', 'zz'])

    await render()
    await openGoTo()
    await type('A')

    // 'beta' and 'gamma' contain an a too: it is a partial match, not a prefix match.
    expect(preview()).toEqual(['Alpha', 'beta', 'gamma'])
  })

  it('pressing one presses the item in the console list: it moves within the SPA, so there is no refresh', async () => {
    const calls: TrackCall[] = stubBackground()
    seedListing(['u1'])

    await render()
    await openGoTo()

    const item = document.createElement('button')
    item.className = 'item-label-button'
    item.textContent = ' u1 '
    const clicked = vi.fn()
    item.addEventListener('click', clicked)
    document.querySelector('f7e-panel .cdk-virtual-scrollable')?.append(item)

    await act(async () => {
      container.querySelector('button.result')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushAsync()

    expect(clicked).toHaveBeenCalledTimes(1)

    const jump = calls.filter((call) => call.event === 'console_tool' && call.props.tool === 'doc_jump')
    expect(jump).toHaveLength(1)
    // **What was typed is not sent**: a document ID is user data.
    expect(jump.at(0)?.props).toEqual({ tool: 'doc_jump', outcome: 'click', screen: 'firestore_panel', ...LANG })
    expect(JSON.stringify(jump.at(0)?.props)).not.toContain('u1')
  })

  it('does not press the same ID in another panel: it goes under its own collection (regression, 2026-10-06)', async () => {
    // Seen in the real console. At `/fx_parent/pa/fx_group/pa_g1`, typing `pb` into the go-to control of `fx_group`
    // pressed **`pb` in the parent list** and opened `/fx_parent/pb`, because the label was looked up in the whole
    // page. The parent panel is drawn **first** here (the old code would find it first).
    const calls: TrackCall[] = stubBackground()
    const parentPanel = `<f7e-panel><f7e-panel-header><div class="panel-header">
        <div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label">fx_parent</span></div>
        <div class="right-container"></div>
      </div></f7e-panel-header><div class="cdk-virtual-scrollable"><button class="item-label-button"> pa </button><button class="item-label-button" id="parent-pb"> pb </button></div></f7e-panel>`
    const ownPanel = `<f7e-panel><f7e-panel-header><div class="panel-header">
        <div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label">fx_group</span></div>
        <div class="right-container" id="own-actions"></div>
      </div></f7e-panel-header><div class="cdk-virtual-scrollable"><button class="item-label-button"> pa_g1 </button></div></f7e-panel>`
    const groupUrl =
      'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Ffx_parent~2Fpa~2Ffx_group'
    setUrl(`${groupUrl}~2Fpa_g1`)

    document.body.innerHTML = parentPanel + documentPanel('pa') + ownPanel + documentPanel('pa_g1')
    container = document.createElement('div')
    document.getElementById('own-actions')?.prepend(container)
    root = createRoot(container)
    await act(async () => {
      root.render(<PanelGoTo collectionPath="fx_parent/pa/fx_group" collectionId="fx_group" />)
    })
    await flushAsync()

    const parentClicked = vi.fn()
    document.getElementById('parent-pb')?.addEventListener('click', parentClicked)
    const editor = mountFakePathEditor({
      onSubmit: () => {
        // A console imitation: the last document panel is drawn again as that document, and the URL is written.
        const labels = document.querySelectorAll('f7e-panel span.label')
        const last = labels[labels.length - 1]

        if (last) {
          last.textContent = ' pb '
        }

        history.pushState(null, '', `${groupUrl}~2Fpb`)
      },
    })

    await openGoTo()
    await type('pb')
    await pressEnter()

    expect(parentClicked).not.toHaveBeenCalled()
    expect(editor.submitted).toEqual(['/fx_parent/pa/fx_group/pb'])
    expect(calls.filter((call) => call.event === 'console_tool')).toEqual([
      expect.objectContaining({ props: { tool: 'doc_jump', outcome: 'path', screen: 'firestore_panel', ...LANG } }),
    ])
  })

  it('finds its own panel when attached inside a shadow root as in the console: it goes up from the host to f7e-panel', async () => {
    // The gate puts the host at the very front of `.right-container` in the collection panel header and draws this
    // control inside its shadow root (checkAndRender.tsx). The tests above mount without a shadow root. The branch
    // taken in the console (ShadowRoot → host → closest('f7e-panel')) is checked here.
    const calls: TrackCall[] = stubBackground()
    seedListing(['u1'])

    document.body.innerHTML = `<f7e-panel><f7e-panel-header><div class="panel-header"><div class="right-container"></div></div></f7e-panel-header>
      <div class="cdk-virtual-scrollable"><button class="item-label-button" id="elsewhere"> u1 </button></div></f7e-panel>${collectionPanel()}`
    const host = document.createElement('firexport-firestore-panel-goto')
    document.querySelectorAll('f7e-panel .right-container')[1]?.prepend(host)
    const shadow = host.attachShadow({ mode: 'open' })
    container = document.createElement('div')
    shadow.append(container)
    root = createRoot(container)
    await act(async () => {
      root.render(<PanelGoTo collectionPath="users" collectionId="users" />)
    })
    await flushAsync()

    const own = document.createElement('button')
    own.className = 'item-label-button'
    own.textContent = ' u1 '
    const ownClicked = vi.fn()
    own.addEventListener('click', ownClicked)
    document.querySelectorAll('f7e-panel .cdk-virtual-scrollable')[1]?.append(own)
    const elsewhereClicked = vi.fn()
    document.getElementById('elsewhere')?.addEventListener('click', elsewhereClicked)

    await openGoTo()
    await act(async () => {
      container.querySelector('button.result')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flushAsync()

    expect(ownClicked).toHaveBeenCalledTimes(1)
    expect(elsewhereClicked).not.toHaveBeenCalled()
    expect(calls.filter((call) => call.event === 'console_tool').at(0)?.props).toMatchObject({ outcome: 'click' })
  })

  it('says what to do when there is no list yet', async () => {
    stubBackground()

    await render()
    await openGoTo()

    expect(container.querySelector('.empty')?.textContent).toBe('Open this collection to preview its IDs.')
  })

  it('fills the preview even when the list arrives **after** the mount (regression)', async () => {
    // On 2026-09-23 this was seen failing in the real console. The console draws the panel header before the list
    // response arrives, so our control mounts first. It read the list only once at that point, so it stayed empty
    // forever (the interceptor was sending its message correctly).
    stubBackground()

    await render()
    await openGoTo()
    expect(preview()).toEqual([])

    await act(async () => {
      seedListing(['u1', 'u2'])
    })

    expect(preview()).toEqual(['u1', 'u2'])
  })
})

describe('ui_view', () => {
  it('once per tab, because it is mounted again every time a collection is pressed', async () => {
    // To see that it fires only once, **the module has to be fresh**. The latch is a top-level variable of the module,
    // and earlier cases in this file have already set it (trackPanelGoToView in PanelGoTo.tsx).
    vi.resetModules()

    const { PanelGoTo: Fresh } = await import('../entrypoints/app.content/firestore/PanelGoTo')
    const calls: TrackCall[] = stubBackground()

    document.body.innerHTML = collectionPanel()
    container = mountPoint()
    root = createRoot(container)

    for (let mounted = 0; mounted < 2; mounted += 1) {
      await act(async () => {
        root.render(<Fresh collectionPath="users" collectionId="users" />)
      })
      await flushAsync()
    }

    expect(calls.filter((call) => call.event === 'ui_view' && call.props.ui === 'panel_goto')).toHaveLength(1)
  })
})
