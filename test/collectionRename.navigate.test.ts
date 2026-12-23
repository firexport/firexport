/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DATABASE_PANEL, collectionPanel, documentPanels } from './helpers/panelView'

// **This is a regression test.** Navigation after a collection ID was changed (`showRenamedCollection` in
// firestore/rename/navigate.ts, 2026-11-09): the specification of new behavior. The screen does not flash after the
// change (the first version reloaded with the URL of the new ID).
//
// The fake console moves as measured: clicking an open document again does not fetch its subcollection list again;
// after the selection is cleared through the collection's header label, a click does fetch it again (a little later).
//
// What it pins: for a subcollection, the collection's header label and the parent document's row are clicked in the
// same task, and when the new ID appears in the refetched list, that row is clicked (without a reload, and the list is
// right). If the parent's row is not drawn, it goes through the path edit field, and only if that fails too through the
// URL (a reload). A root collection reloads with the URL of the new ID (there is no way to fetch the root list again:
// measured, and by design). If the parent is not on the screen, it does not navigate.

const mocks = vi.hoisted(() => ({
  href: { value: '' },
  loadConsoleHref: vi.fn(),
  submitConsolePath: vi.fn((_segments: string[]) => false),
}))

vi.mock('../entrypoints/app.content/consoleLocation', () => ({
  consoleHref: () => mocks.href.value,
  loadConsoleHref: mocks.loadConsoleHref,
}))
vi.mock('../entrypoints/app.content/firestore/pathEditor', () => ({
  submitConsolePath: mocks.submitConsolePath,
}))

const { showRenamedCollection } = await import('../entrypoints/app.content/firestore/rename/navigate')

const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'
const PREFIX = 'projects/demo/databases/(default)'
const SUB = { kind: 'collection' as const, path: 'users/u1/orders', collectionId: 'orders', databasePrefix: PREFIX }

/** One list row; clicking the label calls `onClick`. */
function row(label: string, onClick: () => void = () => {}): HTMLElement {
  const item = document.createElement('f7e-panel-list-item')
  const button = document.createElement('button')

  button.className = 'item-label-button'
  button.textContent = label
  button.addEventListener('click', onClick)
  item.append(button)

  return item
}

const opened: string[] = []

/**
 * Panel view: the document list of `users` (`u1`, `u2`) and the subcollection list of the document `u1`, which is open
 * (at first the old `orders`). It moves as measured in the console: **clicking the open document again does not fetch
 * the list again**, clicking the collection's header label clears the document selection, and clicking `u1` after that
 * fetches the list again (a little later) and draws it with `refreshed`.
 */
function renderPanels({ refreshed = [' purchases '], parentRow = true } = {}) {
  document.body.innerHTML = `${DATABASE_PANEL}${collectionPanel('users')}${documentPanels('u1')}`

  const [, users, u1] = Array.from(document.querySelectorAll('f7e-panel .cdk-virtual-scrollable'))
  let selected: string | null = 'u1'
  const drawSubcollections = (labels: string[]) => {
    u1?.replaceChildren(...labels.map((label) => row(label, () => opened.push(label.trim()))))
  }

  document
    .querySelectorAll('f7e-panel')[1]
    ?.querySelector('f7e-panel-header span.label')
    ?.addEventListener('click', () => {
      opened.push('(users)')
      selected = null
    })
  users?.append(
    ...(parentRow
      ? [
          row(' u1 ', () => {
            opened.push('u1')

            if (selected !== 'u1') {
              selected = 'u1'
              setTimeout(() => drawSubcollections(refreshed), 40)
            }
          }),
        ]
      : []),
    row(' u2 '),
  )
  drawSubcollections([' orders '])
}

beforeEach(() => {
  mocks.href.value = `${BASE}/~2Fusers~2Fu1~2Forders?hl=ko`
  opened.length = 0
})

afterEach(() => {
  document.body.innerHTML = ''
  mocks.loadConsoleHref.mockClear()
  mocks.submitConsolePath.mockReset()
  mocks.submitConsolePath.mockReturnValue(false)
})

describe('subcollection', () => {
  it('clicks the collection header label and the parent document row in the same task so that the list is fetched again, then clicks the row of the new ID once it appears, with no reload and no path edit', async () => {
    renderPanels()

    expect(await showRenamedCollection(SUB, 'purchases')).toBe('list')
    expect(opened).toEqual(['(users)', 'u1', 'purchases'])
    expect(mocks.submitConsolePath).not.toHaveBeenCalled()
    expect(mocks.loadConsoleHref).not.toHaveBeenCalled()
  })

  it('goes to the path edit field without clicking the header label when the parent document row is not drawn', async () => {
    renderPanels({ parentRow: false })
    mocks.submitConsolePath.mockImplementation(() => {
      // The screen after the console went to that path: the collection panel `purchases` appears.
      document.body.insertAdjacentHTML('beforeend', collectionPanel('purchases'))
      return true
    })

    expect(await showRenamedCollection(SUB, 'purchases')).toBe('path')
    expect(opened).toEqual([])
    expect(mocks.submitConsolePath).toHaveBeenCalledWith(['users', 'u1', 'purchases'])
    expect(mocks.loadConsoleHref).not.toHaveBeenCalled()
  })

  it('uses the path edit field when the new ID never appears in the refetched list, and only if that fails too the URL (a reload), keeping the query', async () => {
    vi.useFakeTimers()

    try {
      renderPanels({ refreshed: [' orders '] })

      const going = showRenamedCollection(SUB, 'a(b)')

      await vi.advanceTimersByTimeAsync(5_000)

      expect(await going).toBe('navigate')
      expect(mocks.submitConsolePath).toHaveBeenCalledWith(['users', 'u1', 'a(b)'])
      expect(mocks.loadConsoleHref).toHaveBeenCalledWith(`${BASE}/~2Fusers~2Fu1~2Fa%28b%29?hl=ko`)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not navigate when the panel of the parent document is not on the screen', async () => {
    document.body.innerHTML = `${DATABASE_PANEL}${collectionPanel('other')}`

    expect(await showRenamedCollection(SUB, 'purchases')).toBe('none')
    expect(mocks.submitConsolePath).not.toHaveBeenCalled()
    expect(mocks.loadConsoleHref).not.toHaveBeenCalled()
  })
})

describe('root collection', () => {
  it('reloads with the URL of the new ID, keeping the query: only a reload fetches the root list again (by design, only a root collection reloads)', async () => {
    mocks.href.value = `${BASE}/~2Fusers~2Fu1?hl=ko`
    document.body.innerHTML = `${DATABASE_PANEL}${collectionPanel('users')}`

    expect(
      await showRenamedCollection(
        { kind: 'collection', path: 'users', collectionId: 'users', databasePrefix: PREFIX },
        'a(b)',
      ),
    ).toBe('navigate')
    expect(mocks.loadConsoleHref).toHaveBeenCalledWith(`${BASE}/~2Fa%28b%29?hl=ko`)
    expect(mocks.submitConsolePath).not.toHaveBeenCalled()
  })
})
