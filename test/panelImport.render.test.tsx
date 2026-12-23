/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PanelImport } from '../entrypoints/app.content/firestore/import/PanelImport'
import { DATABASE_PANEL, collectionPanel, documentPanels, setUrl } from './helpers/panelView'

// **This is a regression test** for the import icon of a collection in Panel view
// (entrypoints/app.content/firestore/import/PanelImport.tsx, 2026-10-12). It specifies new behavior. What it checks:
// the name (title and aria, containing the collection ID) and `aria-haspopup="dialog"`; the dialog opens **only when
// the user presses it** (`isUserGesture`, mocked because happy-dom events are always `isTrusted: false`); on press it
// looks at the screen again and does not open if no panel shows exactly that path; the destination is the URL at that
// moment (project, database) plus **the path of the panel that holds this icon**; click and auxclick do not reach the
// ancestors. To reproduce that last one the listener must be **on an ancestor** (the lesson of
// panelDocCopy.render.test.tsx; measured, the listener of "Add document" is on that row's host).
//
// Opening the dialog (`openImportDialog` of dialogHost) is faked. The dialog itself is covered by
// test/firestoreImport.render.test.tsx.

const mocks = vi.hoisted(() => ({
  openImportDialog: vi.fn(),
  trusted: { value: true },
}))

vi.mock('../entrypoints/app.content/import/dialogHost', () => ({
  openImportDialog: mocks.openImportDialog,
}))

vi.mock('../entrypoints/app.content/ui/userGesture', () => ({
  isUserGesture: () => mocks.trusted.value,
}))

const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  mocks.trusted.value = true
  mocks.openImportDialog.mockReset()
  mocks.openImportDialog.mockResolvedValue(true)
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })

  document.body.innerHTML = ''
})

/**
 * Lays out the screen and renders the icon **inside** the "Add document" host of that collection panel (where the
 * ancestor listener is).
 */
async function render(
  html: string,
  href: string,
  props: { collectionPath: string; collectionId: string },
): Promise<HTMLButtonElement> {
  setUrl(href)
  document.body.innerHTML = html

  const row = document.querySelector(
    `f7e-panel[data-collection="${props.collectionId}"] f7e-panel-add-data-button[data-test-id="add-document-button"]`,
  )

  container = document.createElement('div')
  ;(row ?? document.body).append(container)
  root = createRoot(container)

  await act(async () => {
    root.render(<PanelImport {...props} />)
  })

  const button = container.querySelector<HTMLButtonElement>('button.panel-import-button')

  if (!button) {
    throw new Error('no panel import button')
  }

  return button
}

async function dispatch(button: HTMLButtonElement, type: 'click' | 'auxclick') {
  await act(async () => {
    button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: type === 'auxclick' ? 1 : 0 }))
  })
}

const USERS = DATABASE_PANEL + collectionPanel('users') + documentPanels('u1')

describe('PanelImport', () => {
  it('has the collection ID in its name and announces that it opens a dialog', async () => {
    const button = await render(USERS, `${BASE}/~2Fusers~2Fu1`, { collectionPath: 'users', collectionId: 'users' })

    expect(button.title).toBe('Import a file into users')
    expect(button.getAttribute('aria-label')).toBe('Import a file into users')
    expect(button.getAttribute('aria-haspopup')).toBe('dialog')
    expect(button.querySelector('svg')).not.toBeNull()
  })

  it('on press, freezes the destination from the URL at that moment and the path of this panel, and opens the dialog with the button that gets the focus back on close', async () => {
    const button = await render(USERS, `${BASE}/~2Fusers~2Fu1`, { collectionPath: 'users', collectionId: 'users' })

    await dispatch(button, 'click')

    expect(mocks.openImportDialog).toHaveBeenCalledTimes(1)
    expect(mocks.openImportDialog).toHaveBeenCalledWith(
      {
        kind: 'firestore',
        destination: { projectId: 'demo', databaseId: '(default)', collectionPath: 'users' },
      },
      button,
    )
  })

  it('on a deep path, the icon of an ancestor collection panel opens for that collection, not the deepest collection in the URL', async () => {
    const html =
      DATABASE_PANEL +
      collectionPanel('fx_parent') +
      documentPanels('pa') +
      collectionPanel('fx_group') +
      documentPanels('pa_g1')
    const button = await render(
      html,
      `${BASE.replace('-default-', 'orders-db')}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1`,
      {
        collectionPath: 'fx_parent',
        collectionId: 'fx_parent',
      },
    )

    await dispatch(button, 'click')

    // This is the only destination: another collection cannot be picked in the dialog (2026-10-23).
    expect(mocks.openImportDialog.mock.calls[0]?.[0]).toEqual({
      kind: 'firestore',
      destination: { projectId: 'demo', databaseId: 'orders-db', collectionPath: 'fx_parent' },
    })
  })

  it('does not open unless the user pressed it (isUserGesture)', async () => {
    const button = await render(USERS, `${BASE}/~2Fusers~2Fu1`, { collectionPath: 'users', collectionId: 'users' })

    mocks.trusted.value = false
    await dispatch(button, 'click')

    expect(mocks.openImportDialog).not.toHaveBeenCalled()
  })

  it('does not open if the screen does not show exactly that path on press (Back only changes the URL)', async () => {
    // The screen shows profiles/u1, while the icon left over belongs to users.
    const button = await render(
      DATABASE_PANEL + collectionPanel('profiles') + documentPanels('u1'),
      `${BASE}/~2Fusers~2Fu1`,
      { collectionPath: 'users', collectionId: 'users' },
    )

    await dispatch(button, 'click')

    expect(mocks.openImportDialog).not.toHaveBeenCalled()
  })

  it('does not open if the URL is not a Firestore database screen', async () => {
    const button = await render(USERS, 'https://console.firebase.google.com/project/demo/overview', {
      collectionPath: 'users',
      collectionId: 'users',
    })

    await dispatch(button, 'click')

    expect(mocks.openImportDialog).not.toHaveBeenCalled()
  })

  describe('does not let click and auxclick reach the ancestors', () => {
    it.each([true, false])('whether or not the user pressed it (%s)', async (trusted) => {
      const button = await render(USERS, `${BASE}/~2Fusers~2Fu1`, { collectionPath: 'users', collectionId: 'users' })
      const row = document.querySelector('f7e-panel-add-data-button[data-test-id="add-document-button"]')
      const onRowClick = vi.fn()
      const onRowAuxClick = vi.fn()
      const onBodyClick = vi.fn()

      row?.addEventListener('click', onRowClick)
      row?.addEventListener('auxclick', onRowAuxClick)
      document.body.addEventListener('click', onBodyClick)

      mocks.trusted.value = trusted
      await dispatch(button, 'click')
      await dispatch(button, 'auxclick')

      document.body.removeEventListener('click', onBodyClick)

      expect(onRowClick).not.toHaveBeenCalled()
      expect(onRowAuxClick).not.toHaveBeenCalled()
      expect(onBodyClick).not.toHaveBeenCalled()
    })
  })
})
