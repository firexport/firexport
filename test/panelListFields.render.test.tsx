/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { setCloudSaveConsent } from '../entrypoints/app.content/cloudSaveConsent'
import { PanelListFields } from '../entrypoints/app.content/firestore/listFields/PanelListFields'
import { LINE_CLASS } from '../entrypoints/app.content/firestore/listFields/rows'
import { resetListFieldsForTest } from '../entrypoints/app.content/firestore/listFields/selection'
import { extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import type { CachedDocument } from '../entrypoints/app.content/firestore/store'
import { LIST_FIELDS_KEY } from '../utils/listFields'
import { flushAsync, stubBackground } from './helpers/firestoreApp'
import type { TrackCall } from './helpers/firestoreApp'

// The **fields shown in the list**, in the collection header (2026-12-10). The text is covered by
// listFields.format.test.ts, drawing the rows by listFields.rows.test.ts, storage by listFields.selection.test.ts, and
// the gate by checkAndRenderPanelListFields.gate.test.ts. This file covers the **screen** with all of them joined.
// Three things fixed by design are the contract: it does not appear when real-time is off, at most 3, and the order of
// choosing is the order in the row.

// INFO: The button of the sign-in row accepts only the user's clicks (ui/userGesture.ts). A happy-dom click has
// isTrusted false, so here it is treated as the user's.
vi.mock('../entrypoints/app.content/ui/userGesture', () => ({ isUserGesture: () => true }))

const DATABASE = 'projects/demo/databases/(default)'
const COLLECTION_KEY = `${DATABASE}/documents/users`
const COLLECTION_URL = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data/~2Fusers'

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

function row(id: string) {
  return `<f7e-panel-list-item><div class="panel-list-item"><div class="left-container"><div class="item-display-container"><button class="item-label-button"> ${id} </button></div></div></div></f7e-panel-list-item>`
}

/** The real-time status dot in the bottom bar of the Data tab (realtime.ts). */
function footer(state: 'fresh' | 'stale') {
  return `<div class="firestore-data-footer"><div class="realtime-status-container"><fire-refresh-pulse><div class="refresh-pulse"><div class="dot ${state}"></div></div></fire-refresh-pulse></div></div>`
}

function page(state: 'fresh' | 'stale' | null) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label">users</span></div>
      <div class="right-container"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header><div class="cdk-virtual-scrollable">${row('u1')}${row('u2')}</div></f7e-panel>${state ? footer(state) : ''}`
}

function cache(id: string, fields: CachedDocument['fields']) {
  extendDocumentById({ [`${COLLECTION_KEY}/${id}`]: { createTime: null, updateTime: null, fields } })
}

let root: Root
let container: HTMLDivElement
let calls: TrackCall[]

async function render(state: 'fresh' | 'stale' | null = 'fresh') {
  document.body.innerHTML = page(state)

  // INFO: Where the gate attaches it: `.right-container` of the collection header. Drawing the rows goes up from here
  // to find the panel.
  container = document.createElement('div')
  document.querySelector('f7e-panel .right-container')?.prepend(container)
  root = createRoot(container)

  await act(async () => {
    root.render(<PanelListFields collectionPath="users" collectionId="users" />)
  })

  await flushAsync()
}

async function click(element: Element | null | undefined) {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })

  await flushAsync()
}

const button = () => container.querySelector('button.panel-goto-button')
const isOpen = () => container.querySelector('.list-fields-pop')?.classList.contains('open') ?? false
const names = () => [...container.querySelectorAll('.field .name')].map((name) => name.textContent)
const fieldRow = (name: string) =>
  [...container.querySelectorAll('label.field')].find((label) => label.querySelector('.name')?.textContent === name)
const orderOf = (name: string) => fieldRow(name)?.querySelector('.box')?.textContent ?? ''
const lineText = (id: string) =>
  [...document.querySelectorAll('.item-label-button')]
    .find((label) => label.textContent === ` ${id} `)
    ?.parentElement?.querySelector(`.${LINE_CLASS}`)?.textContent ?? null

async function frames(ms = 60) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  setUrl(COLLECTION_URL)
  resetDocumentById()
  resetListFieldsForTest()
  calls = stubBackground()
})

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  document.body.innerHTML = ''
  resetDocumentById()
  setCloudSaveConsent({ account: null, needed: false })
})

describe('PanelListFields', () => {
  it('opening shows the cached fields of this collection in character order, and writes the order of choosing in the box of each', async () => {
    cache('u1', { name: { stringValue: 'Kim' }, age: { integerValue: '30' } })
    cache('u2', { name: { stringValue: 'Lee' }, email: { stringValue: 'lee@x' } })
    await render()

    await click(button())
    expect(isOpen()).toBe(true)
    expect(names()).toEqual(['age', 'email', 'name'])
    expect(container.querySelector('.count')?.textContent).toBe('0/3')

    await click(fieldRow('name')?.querySelector('input'))
    await click(fieldRow('age')?.querySelector('input'))

    expect(orderOf('name')).toBe('1')
    expect(orderOf('age')).toBe('2')
    expect(container.querySelector('.count')?.textContent).toBe('2/3')
    expect(button()?.classList.contains('active')).toBe(true)
    expect((await fakeBrowser.storage.local.get(LIST_FIELDS_KEY))[LIST_FIELDS_KEY]).toEqual({
      [`${DATABASE}/users`]: ['name', 'age'],
    })

    // The values in the row are in the order chosen.
    await frames()
    expect(lineText('u1')).toBe('"Kim" · 30')
    expect(lineText('u2')).toBe('"Lee" · —')

    // Field names are not sent, only how many there are now.
    const tools = calls.filter((call) => call.event === 'console_tool' && call.props.tool === 'list_fields')
    expect(tools.map((call) => call.props.count_fields)).toEqual([1, 2])
    expect(JSON.stringify(tools)).not.toContain('name')
    expect(calls.some((call) => call.event === 'ui_view' && call.props.ui === 'panel_list_fields')).toBe(true)
  })

  it('with three chosen the rest cannot be pressed, and removing one moves the order up', async () => {
    cache('u1', {
      a: { integerValue: '1' },
      b: { integerValue: '2' },
      c: { integerValue: '3' },
      d: { integerValue: '4' },
    })
    await render()
    await click(button())

    for (const name of ['c', 'a', 'b']) {
      await click(fieldRow(name)?.querySelector('input'))
    }

    expect(fieldRow('d')?.classList.contains('disabled')).toBe(true)
    expect(fieldRow('d')?.querySelector('input')?.disabled).toBe(true)

    await click(fieldRow('c')?.querySelector('input'))

    expect(orderOf('a')).toBe('1')
    expect(orderOf('b')).toBe('2')
    expect(fieldRow('d')?.classList.contains('disabled')).toBe(false)
  })

  it('a field already chosen is shown so that it can be removed, even when the documents loaded now do not have it', async () => {
    await fakeBrowser.storage.local.set({ [LIST_FIELDS_KEY]: { [`${DATABASE}/users`]: ['legacy'] } })
    cache('u1', { name: { stringValue: 'Kim' } })
    await render()
    await click(button())

    expect(names()).toEqual(['legacy', 'name'])
    expect(orderOf('legacy')).toBe('1')
  })

  it('filters with the search field, and says so when nothing matches', async () => {
    cache('u1', { name: { stringValue: 'Kim' }, nickname: { stringValue: 'K' }, age: { integerValue: '30' } })
    await render()
    await click(button())

    const input = container.querySelector<HTMLInputElement>('input.term')

    await act(async () => {
      if (input) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'NAME')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    expect(names()).toEqual(['name', 'nickname'])

    await act(async () => {
      if (input) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'zzz')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    expect(container.querySelector('.fields .empty')?.textContent).toBe('No matching fields')
  })

  it('says so when the cache has no documents of this collection', async () => {
    await render()
    await click(button())

    expect(container.querySelector('.fields .empty')?.textContent).toBe('No fields loaded')
  })

  it('shows neither the icon nor the lines in a database with real-time off, and shows them when it is turned on', async () => {
    await fakeBrowser.storage.local.set({ [LIST_FIELDS_KEY]: { [`${DATABASE}/users`]: ['name'] } })
    cache('u1', { name: { stringValue: 'Kim' } })
    await render('stale')
    await frames()

    expect(button()).toBeNull()
    expect(document.querySelectorAll(`.${LINE_CLASS}`)).toHaveLength(0)

    document.querySelector('.dot')?.classList.replace('stale', 'fresh')
    await frames(700)

    expect(button()).not.toBeNull()
    expect(lineText('u1')).toBe('"Kim"')
  })

  it('counts as on when there is no bottom bar at all: that console always draws the list with Listen', async () => {
    await render(null)

    expect(button()).not.toBeNull()
  })

  it('closes on a press outside', async () => {
    cache('u1', { name: { stringValue: 'Kim' } })
    await render()
    await click(button())
    expect(isOpen()).toBe(true)

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })

    expect(isOpen()).toBe(false)
  })

  it('when the console account of this tab is not signed in, a sign-in row appears at the end of the box, and pressing it asks for access with list_fields (2026-12-10, the same as the quick query list)', async () => {
    const allowed: unknown[] = []
    fakeBrowser.runtime.onMessage.addListener((message: any) => {
      if (message?.type === 'cloudBackupAllow') {
        allowed.push(message.data)
      }

      return undefined
    })
    cache('u1', { name: { stringValue: 'Kim' } })
    await render()
    await click(button())
    expect(container.querySelector('.list-fields-pop .cloud-save-line')).toBeNull()

    await act(async () => setCloudSaveConsent({ account: 'a@example.com', needed: true }))
    const allow = container.querySelector('.list-fields-pop .cloud-save-line .allow')
    expect(allow?.textContent).toBe('Sign in and remember settings')

    await click(allow)
    expect(allowed).toEqual([{ account: 'a@example.com', from: 'list_fields' }])
    // The box stays open: pressing the sign-in row is a click inside the box too.
    expect(isOpen()).toBe(true)
  })
})
