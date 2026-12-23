/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'

// **This is a regression test.** The 'Add user' split button of Authentication > Users (auth/addUser/AddUserButton.tsx,
// 2026-10-26): a specification of new behavior. It replaces the console's 'Add user' button with our split button. The
// text is the same, and simply clicking the button does what the console does. The menu has three items: Basic (the
// console's action), Advanced (the advanced add user dialog) and Several at once (import).
//
// What it pins: the text of the left half is the text of the console's button (our own wording if it cannot be read);
// the left half and 'Basic' in the menu press the console's button (both are disabled if it is disabled); 'Advanced'
// opens the advanced dialog and 'Several at once' the Authentication import dialog, with the project of the URL at that
// moment (only when a person clicked); the three menu items with their order and `data-item`; clicks do not bubble to
// the row; analytics (the menu once per mount, `choose` for each choice). It does not use Export's harness classes
// (`button.primary.export`).
//
// What it cannot see: whether pressing the hidden button opens the inline form in the real console (that has to be
// checked there), and the position of the hover menu (ui/useHoverMenu.ts, covered by the ExportButton tests).

const mocks = vi.hoisted(() => ({
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
  trusted: { value: true },
  openAddUserDialog: vi.fn(async () => true),
  openImportDialog: vi.fn(async () => true),
}))

vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))
vi.mock('../entrypoints/app.content/auth/addUser/dialogHost', () => ({
  openAddUserDialog: mocks.openAddUserDialog,
}))
vi.mock('../entrypoints/app.content/import/dialogHost', () => ({
  openImportDialog: mocks.openImportDialog,
}))

const { AddUserButton } = await import('../entrypoints/app.content/auth/addUser/AddUserButton')
const { setConsoleAddUser } = await import('../entrypoints/app.content/auth/addUser/consoleButton')

const USERS = 'https://console.firebase.google.com/project/firexport-test/authentication/users'

let root: Root
let container: HTMLDivElement
let consoleClicks: number
let rowClicks: EventTarget[]

function setUrl(href: string) {
  ;(window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(href)
}

function render() {
  act(() => {
    root.render(<AddUserButton />)
  })
}

function main(): HTMLButtonElement {
  return container.querySelector('button.primary.add-user') as HTMLButtonElement
}

function item(key: string): HTMLButtonElement {
  return container.querySelector(`.dropdown button.secondary[data-item="${key}"]`) as HTMLButtonElement
}

async function click(element: Element) {
  await act(async () => {
    ;(element as HTMLElement).click()
  })
}

function hover() {
  act(() => {
    container.querySelector('div.primary.more')?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
}

function toolCalls(): any[] {
  return mocks.trackConsoleTool.mock.calls.map(([tool, props]) => ({ tool, ...props }))
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  mocks.trusted.value = true
  resetFeatureSwitchesForTest()
  consoleClicks = 0
  rowClicks = []
  setUrl(USERS)
  // The console's action row: the hidden 'Add user' slot and the place of our host before it.
  document.body.innerHTML =
    '<user-search-bar><div class="fire-card-action-bar"><div id="host"></div>' +
    '<div style="display: none"><button data-test-id="add-user-button"><span class="mdc-button__label">사용자 추가</span></button></div>' +
    '</div></user-search-bar>'
  document.querySelector('[data-test-id="add-user-button"]')?.addEventListener('click', () => {
    consoleClicks += 1
  })
  document.querySelector('.fire-card-action-bar')?.addEventListener('click', (event) => {
    rowClicks.push(event.target as EventTarget)
  })
  setConsoleAddUser({ label: '사용자 추가', disabled: false })
  container = document.querySelector('#host') as HTMLDivElement
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  document.body.innerHTML = ''
  setConsoleAddUser({ label: null, disabled: false })
  vi.clearAllMocks()
})

describe('left half: the console action', () => {
  it('the text is that of the console button: it follows changes, and falls back to our own wording if it cannot be read', () => {
    render()
    expect(main().textContent).toBe('사용자 추가')

    act(() => {
      setConsoleAddUser({ label: 'Add user', disabled: false })
    })
    expect(main().textContent).toBe('Add user')

    act(() => {
      setConsoleAddUser({ label: null, disabled: false })
    })
    expect(main().textContent).toBe('Add user')
  })

  it('a click presses the hidden console button once; our click does not bubble to the row (only the click of the console button does)', async () => {
    render()

    await click(main())

    expect(consoleClicks).toBe(1)
    expect(rowClicks).toEqual([document.querySelector('[data-test-id="add-user-button"]')])
    expect(toolCalls()).toEqual([
      { tool: 'auth_add_user', screen: 'auth_users', stage: 'choose', choice: 'basic', from: 'button' },
    ])
  })

  it('if the console disabled its button, the left half and Basic in the menu are disabled with the reason as tooltip, while Advanced and Several at once stay enabled', () => {
    setConsoleAddUser({ label: '사용자 추가', disabled: true })
    render()

    // There is a single reason for the console to disable it: Email/Password sign-in is off (the console's template,
    // see the header comment of consoleButton.ts). The tooltip gives that reason and says where to turn it on.
    expect(main().disabled).toBe(true)
    expect(main().title).toBe(
      'Email/Password sign-in is off, so the console’s Add user form isn’t available. Turn it on in Authentication > Sign-in method.',
    )
    expect(item('basic').disabled).toBe(true)
    expect(item('basic').title).toBe(main().title)
    expect(item('advanced').disabled).toBe(false)
    expect(item('bulk').disabled).toBe(false)
  })

  // 2026-11-07: the same hook as Export (ui/useHoverMenu.ts). Moving to the left half while the menu is open does not
  // close it; it closes only on leaving both halves.
  it('the menu stays open when the mouse moves to the left half, and closes only on leaving both', () => {
    render()

    const more = container.querySelector('div.primary.more') as HTMLElement
    const menu = container.querySelector('.dropdown-wrapper') as HTMLElement

    hover()
    act(() => {
      more.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: main() }))
      main().dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: more }))
    })

    expect(menu.classList.contains('open')).toBe(true)
    expect(more.classList.contains('open')).toBe(true)

    act(() => {
      main().dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })

    expect(menu.classList.contains('open')).toBe(false)
    expect(more.classList.contains('open')).toBe(false)
  })

  it('does not use the harness classes of Export', () => {
    render()

    expect(container.querySelector('button.primary.export')).toBeNull()
    expect(container.querySelector('.wrapper.add-user > button.primary.add-user + div.primary.more')).not.toBeNull()
  })
})

describe('menu: Basic, Advanced, Several at once', () => {
  it('the three in that order, each with a name and a one-line description', () => {
    render()

    const items = [...container.querySelectorAll('.dropdown.add-user-menu button.secondary')]

    expect(items.map((button) => button.getAttribute('data-item'))).toEqual(['basic', 'advanced', 'bulk'])
    expect(items.map((button) => button.querySelector('.add-user-option')?.textContent)).toEqual([
      'Basic',
      'Advanced',
      'Several at once',
    ])
    expect(items.every((button) => (button.querySelector('.add-user-option-hint')?.textContent ?? '') !== '')).toBe(
      true,
    )
  })

  it('Basic presses the console button', async () => {
    render()

    await click(item('basic'))

    expect(consoleClicks).toBe(1)
    expect(toolCalls()).toEqual([
      { tool: 'auth_add_user', screen: 'auth_users', stage: 'choose', choice: 'basic', from: 'menu' },
    ])
  })

  it('Advanced opens the advanced dialog with the project of the URL at that moment; focus returns to the left half', async () => {
    render()

    await click(item('advanced'))

    expect(mocks.openAddUserDialog).toHaveBeenCalledWith({ projectId: 'firexport-test' }, main())
    expect(mocks.openImportDialog).not.toHaveBeenCalled()
    expect(consoleClicks).toBe(0)
    expect(toolCalls()).toEqual([
      { tool: 'auth_add_user', screen: 'auth_users', stage: 'choose', choice: 'advanced', from: 'menu' },
    ])
  })

  it('Several at once opens the existing Authentication import dialog', async () => {
    render()

    await click(item('bulk'))

    expect(mocks.openImportDialog).toHaveBeenCalledWith({ kind: 'auth', projectId: 'firexport-test' }, main())
    expect(mocks.openAddUserDialog).not.toHaveBeenCalled()
    expect(toolCalls()).toEqual([
      { tool: 'auth_add_user', screen: 'auth_users', stage: 'choose', choice: 'bulk', from: 'menu' },
    ])
  })

  it('does not open a dialog unless a person clicked', async () => {
    mocks.trusted.value = false
    render()

    await click(item('advanced'))
    await click(item('bulk'))

    expect(mocks.openAddUserDialog).not.toHaveBeenCalled()
    expect(mocks.openImportDialog).not.toHaveBeenCalled()
    expect(toolCalls()).toEqual([])
  })

  it.each([
    [
      'not the users page (left in the meantime)',
      'https://console.firebase.google.com/project/firexport-test/authentication/providers',
    ],
    ['not the shape of a project ID', 'https://console.firebase.google.com/project/%2Fbad/authentication/users'],
  ])('%s: neither Advanced nor Several at once opens', async (_label, href) => {
    render()
    setUrl(href)

    await click(item('advanced'))
    await click(item('bulk'))

    expect(mocks.openAddUserDialog).not.toHaveBeenCalled()
    expect(mocks.openImportDialog).not.toHaveBeenCalled()
  })

  it('Several at once opens with the project of a multi-account path (/u/1/)', async () => {
    render()
    setUrl('https://console.firebase.google.com/u/1/project/other-proj/authentication/users?hl=en')

    await click(item('bulk'))

    expect(mocks.openImportDialog).toHaveBeenCalledWith({ kind: 'auth', projectId: 'other-proj' }, main())
  })

  it('does not count the choice if the dialog did not open (it is already open)', async () => {
    mocks.openAddUserDialog.mockResolvedValueOnce(false)
    render()

    await click(item('advanced'))

    expect(toolCalls()).toEqual([])
  })

  it('one ui_view when the menu first opens; opening it again in the same mount sends no more', () => {
    render()

    hover()
    act(() => {
      container.querySelector('div.primary.more')?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    hover()

    expect(mocks.trackUiView.mock.calls).toEqual([['auth_add_user_menu']])
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts) is removed without a reload, and comes back
// when turned on.
describe('features turned off', () => {
  it('only that item is missing from the menu', async () => {
    await startFeatureSwitches()
    render()

    await act(async () => {
      await setFeatureOn('auth/users/add-user-bulk', false)
    })
    expect(item('basic')).not.toBeNull()
    expect(item('advanced')).not.toBeNull()
    expect(item('bulk')).toBeNull()

    await act(async () => {
      await setFeatureOn('auth/users/add-user-bulk', true)
      await setFeatureOn('auth/users/add-user-advanced', false)
    })
    expect(item('advanced')).toBeNull()
    expect(item('bulk')).not.toBeNull()
  })
})
