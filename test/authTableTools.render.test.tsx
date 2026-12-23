/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { AuthTableTools } from '../entrypoints/app.content/auth/table/AuthTableTools'
import { isAuthTableExpanded, resetAuthTableForTest } from '../entrypoints/app.content/auth/table/store'
import { setCloudSaveConsent } from '../entrypoints/app.content/cloudSaveConsent'
import { AUTH_USERS_TABLE_KEY } from '../utils/authUsersTable'
import { setFeatureOn } from '../utils/featureSwitches'
import { resetFeatureSwitchesForTest, startFeatureSwitches } from '../utils/featureSwitchStore'
import { resetLocale } from '../utils/i18n/current'
import { flushAsync, stubBackground } from './helpers/firestoreApp'
import type { TrackCall } from './helpers/firestoreApp'

// The two buttons of the action row in Authentication > Users (2026-12-10, auth/table/AuthTableTools.tsx): the
// 'Columns' box and the wide view toggle. Inserting cells into the table is covered by authTable.draw.test.ts and the
// gate by checkAndRenderAuthUsers.gate.test.ts. This is **the screen**: the three points that were decided are the
// contract (it offers the fields that were only on the card; they are saved locally and in the account's cloud; the
// sign-in row is at the end of the box).

// INFO: The button of the sign-in row accepts only the user's clicks (ui/userGesture.ts). A happy-dom click has
// isTrusted false, so here it is treated as the user's.
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({ isUserGesture: () => true }))

let root: Root
let container: HTMLDivElement
let calls: TrackCall[]

async function render() {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  await act(async () => {
    root.render(<AuthTableTools />)
  })

  await flushAsync()
}

async function click(element: Element | null | undefined) {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })

  await flushAsync()
}

const columnsButton = () => container.querySelector<HTMLButtonElement>('button.auth-table-button.columns')
const expandButton = () => container.querySelector<HTMLButtonElement>('button.auth-table-button.expand')
const isOpen = () => container.querySelector('.auth-columns-pop')?.classList.contains('open') ?? false
const names = () => [...container.querySelectorAll('.auth-columns-pop .field .name')].map((name) => name.textContent)
const fieldOf = (column: string) => container.querySelector(`.auth-columns-pop label.field[data-column="${column}"]`)
const stored = async () => (await fakeBrowser.storage.local.get(AUTH_USERS_TABLE_KEY))[AUTH_USERS_TABLE_KEY]

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  resetLocale()
  resetAuthTableForTest()
  resetFeatureSwitchesForTest()
  calls = stubBackground()
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  document.body.innerHTML = ''
  resetAuthTableForTest()
  setCloudSaveConsent({ account: null, needed: false })
})

describe('AuthTableTools', () => {
  it('two buttons: Columns and the wide view. The name is both the tooltip and the aria-label', async () => {
    await render()

    expect(columnsButton()?.title).toBe('Columns')
    expect(columnsButton()?.getAttribute('aria-label')).toBe('Columns')
    expect(columnsButton()?.getAttribute('aria-expanded')).toBe('false')
    expect(expandButton()?.title).toBe('Widen table')
    expect(expandButton()?.getAttribute('aria-label')).toBe('Widen table')
    expect(isOpen()).toBe(false)
  })

  it('clicking the columns button opens the box with the eleven fields that were only on the card, in the names and order of the card; one ui_view per opening', async () => {
    await render()

    await click(columnsButton())

    expect(isOpen()).toBe(true)
    expect(columnsButton()?.classList.contains('on')).toBe(true)
    expect(columnsButton()?.getAttribute('aria-expanded')).toBe('true')
    expect(names()).toEqual([
      'Display name',
      'Email',
      'Email verified',
      'Phone number',
      'Photo URL',
      'Last token refresh',
      'Tokens valid after',
      'Password changed',
      'Expires',
      'Custom claims',
      'Second factors',
    ])
    expect(container.querySelector('.auth-columns-pop .brand .title')?.textContent).toBe('Columns')

    await click(columnsButton())
    expect(isOpen()).toBe(false)
    await click(columnsButton())

    const views = calls.filter((call) => call.event === 'ui_view' && call.props.ui === 'auth_columns')
    expect(views).toHaveLength(2)
  })

  it('checking saves to this device in the order of the list and draws a check in the box; removing all deletes the key itself', async () => {
    await render()
    await click(columnsButton())

    await click(fieldOf('customClaims')?.querySelector('input'))
    await click(fieldOf('email')?.querySelector('input'))

    expect(await stored()).toEqual({ columns: ['email', 'customClaims'] })
    expect(fieldOf('email')?.classList.contains('checked')).toBe(true)
    expect(fieldOf('email')?.querySelector('.box svg')).not.toBeNull()
    expect(fieldOf('displayName')?.querySelector('.box svg')).toBeNull()
    expect(columnsButton()?.classList.contains('active')).toBe(true)

    const tools = calls.filter((call) => call.event === 'console_tool' && call.props.tool === 'auth_columns')
    expect(tools.map(({ props }) => [props.screen, props.column, props.shown, props.count_columns])).toEqual([
      ['auth_users', 'customClaims', true, 1],
      ['auth_users', 'email', true, 2],
    ])

    await click(fieldOf('email')?.querySelector('input'))
    await click(fieldOf('customClaims')?.querySelector('input'))

    expect(await stored()).toBeUndefined()
    expect(columnsButton()?.classList.contains('active')).toBe(false)
  })

  it('reads what is saved and follows changes from another tab (loaded on sign-in)', async () => {
    await fakeBrowser.storage.local.set({ [AUTH_USERS_TABLE_KEY]: { columns: ['phoneNumber'] } })
    await render()
    await click(columnsButton())

    expect(fieldOf('phoneNumber')?.classList.contains('checked')).toBe(true)

    await act(async () => {
      await fakeBrowser.storage.local.set({ [AUTH_USERS_TABLE_KEY]: { columns: ['photoURL', 'nope'] } })
    })
    await flushAsync()

    expect(fieldOf('phoneNumber')?.classList.contains('checked')).toBe(false)
    expect(fieldOf('photoURL')?.classList.contains('checked')).toBe(true)
  })

  it('keeps unknown fields in the saved value: they are fields a later version will add', async () => {
    await fakeBrowser.storage.local.set({ [AUTH_USERS_TABLE_KEY]: { columns: ['email'], widths: { email: 300 } } })
    await render()
    await click(columnsButton())

    await click(fieldOf('email')?.querySelector('input'))

    expect(await stored()).toEqual({ columns: [], widths: { email: 300 } })
  })

  it('the wide view button is a toggle: its name and icon change to what it will do now, with one console_tool per click', async () => {
    await render()
    await click(columnsButton())

    await click(expandButton())

    expect(isAuthTableExpanded()).toBe(true)
    expect(expandButton()?.title).toBe('Restore table width')
    expect(expandButton()?.classList.contains('on')).toBe(true)
    // The button moves along with the screen, so an open box is closed.
    expect(isOpen()).toBe(false)

    await click(expandButton())

    expect(isAuthTableExpanded()).toBe(false)
    expect(expandButton()?.title).toBe('Widen table')

    const tools = calls.filter((call) => call.event === 'console_tool' && call.props.tool === 'auth_table_expand')
    expect(tools.map(({ props }) => [props.screen, props.expanded])).toEqual([
      ['auth_users', true],
      ['auth_users', false],
    ])
  })

  it('an outside press or Esc closes the box; a press inside the box leaves it open', async () => {
    await render()
    await click(columnsButton())

    await act(async () => {
      container
        .querySelector('.auth-columns-pop .brand')
        ?.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }))
    })
    expect(isOpen()).toBe(true)

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(isOpen()).toBe(false)

    await click(columnsButton())
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(isOpen()).toBe(false)
  })

  it('if the console account of this tab is not signed in, the sign-in row appears at the end of the box, and clicking it requests access as auth_columns', async () => {
    const allowed: unknown[] = []
    fakeBrowser.runtime.onMessage.addListener((message: any) => {
      if (message?.type === 'cloudBackupAllow') {
        allowed.push(message.data)
      }

      return undefined
    })
    await render()
    await click(columnsButton())
    expect(container.querySelector('.auth-columns-pop .cloud-save-line')).toBeNull()

    await act(async () => setCloudSaveConsent({ account: 'a@example.com', needed: true }))
    const allow = container.querySelector('.auth-columns-pop .cloud-save-line .allow')
    expect(allow?.textContent).toBe('Sign in and remember settings')
    // The sign-in row comes after the column list, at the end of the box.
    expect(container.querySelector('.auth-columns-pop')?.lastElementChild?.classList.contains('cloud-save-line')).toBe(
      true,
    )

    await click(allow)
    expect(allowed).toEqual([{ account: 'a@example.com', from: 'auth_columns' }])
    expect(isOpen()).toBe(true)
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts) is removed without a reload, and comes back
// when turned on.
describe('features turned off', () => {
  it('each is removed on its own: an open box is closed, and it comes back closed when turned on', async () => {
    await startFeatureSwitches()
    await render()
    await click(columnsButton())
    expect(isOpen()).toBe(true)

    await act(async () => {
      await setFeatureOn('auth/users/auth-columns', false)
    })
    expect(columnsButton()).toBeNull()
    expect(expandButton()).not.toBeNull()
    expect(isOpen()).toBe(false)

    await act(async () => {
      await setFeatureOn('auth/users/auth-columns', true)
      await setFeatureOn('auth/users/auth-expand', false)
    })
    expect(columnsButton()?.getAttribute('aria-expanded')).toBe('false')
    expect(expandButton()).toBeNull()
    expect(isOpen()).toBe(false)
  })
})
