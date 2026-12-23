/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  buildDocumentUrl,
  closestListPanel,
  documentSegments,
  openDocumentInList,
  readPanelCollectionPaths,
  readPathParts,
} from '../entrypoints/app.content/firestore/panelList'
import { mountFakePathEditor } from './helpers/consolePathEditor'

// The ways from the Panel view list to a document. **This is a regression test.**
//
// Two things decided by the measurement of 2026-09-23:
//  - The list uses virtual scrolling, so **items outside the screen are not in the DOM** (63 in the DOM with 300
//    documents loaded).
//  - One item row is 32px, and `.cdk-virtual-scrollable` does the scrolling.
//
// So there are four ways to open a document, and their order is the contract: if it is drawn, press it (SPA); if not,
// scroll to its place so that the console draws it, then press it; if it is still missing, go through the console's
// "Edit path" field (SPA, 2026-10-06); and if that field is missing or the URL does not change to that document, go by
// URL (a full reload).

const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

/** A stub to observe an assignment to location.href (a full navigation) in happy-dom. Reading it gives `href`. */
function stubLocation(href: string) {
  const assign = vi.fn()

  vi.spyOn(window, 'location', 'get').mockReturnValue({
    get href() {
      return href
    },
    set href(next: string) {
      assign(next)
    },
  } as any)

  return assign
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('readPanelCollectionPaths', () => {
  it('collections and documents alternate, with collections at the even positions', () => {
    expect(readPanelCollectionPaths(new URL(`${BASE}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1`))).toEqual([
      { path: 'fx_parent', collectionId: 'fx_parent' },
      { path: 'fx_parent/pa/fx_group', collectionId: 'fx_group' },
    ])
  })

  it('a URL with only a collection selected is one collection too', () => {
    expect(readPanelCollectionPaths(new URL(`${BASE}/~2Fusers`))).toEqual([{ path: 'users', collectionId: 'users' }])
  })

  it('an empty list when there is nothing after data', () => {
    expect(readPanelCollectionPaths(new URL(BASE))).toEqual([])
  })

  it('percent-encoding inside a name does not turn into a path separator', () => {
    // Cuts at `~2F` first and then decodes each segment. In the other order, `a%2Fb` would become two segments.
    expect(readPanelCollectionPaths(new URL(`${BASE}/~2Fa%2Fb~2Fd1`))).toEqual([{ path: 'a/b', collectionId: 'a/b' }])
  })
})

describe('with data as the database ID (regression, 2026-10-06)', () => {
  // `indexOf('data')` used to look for the `data` segment of the path and picked the database segment instead. In that
  // database the go-to control was not attached (`readPanelCollectionPaths` gave `['data']`), and going by URL lost the
  // `data` segment of the path.
  const DATA_DB = 'https://console.firebase.google.com/project/demo/firestore/databases/data/data'

  it('reads the path from its place', () => {
    expect(readPathParts(new URL(`${DATA_DB}/~2Fusers~2Fu1`))).toEqual(['users', 'u1'])
    expect(readPanelCollectionPaths(new URL(`${DATA_DB}/~2Fusers~2Fu1`))).toEqual([
      { path: 'users', collectionId: 'users' },
    ])
    expect(readPathParts(new URL(DATA_DB))).toEqual([])
  })

  it('rebuilds the URL from its place, without losing the data segment of the path', () => {
    expect(buildDocumentUrl(new URL(`${DATA_DB}/~2Fusers~2Fu1`), 'users', 'u2')).toBe(`${DATA_DB}/~2Fusers~2Fu2`)
  })

  it('the same with the multi-account prefix (/u/1/)', () => {
    const url = new URL(
      'https://console.firebase.google.com/u/1/project/demo/firestore/databases/data/data/~2Fusers~2Fu1',
    )

    expect(readPathParts(url)).toEqual(['users', 'u1'])
    expect(buildDocumentUrl(url, 'users', 'u2')).toBe(
      'https://console.firebase.google.com/u/1/project/demo/firestore/databases/data/data/~2Fusers~2Fu2',
    )
  })

  it('there is no path on the Rules tab of that database', () => {
    const rules = new URL('https://console.firebase.google.com/project/demo/firestore/databases/data/rules')

    expect(readPathParts(rules)).toEqual([])
    expect(buildDocumentUrl(rules, 'users', 'u2')).toBe(rules.href)
  })
})

describe('buildDocumentUrl', () => {
  it('is the inverse of readPanelDocumentPaths', () => {
    expect(buildDocumentUrl(new URL(`${BASE}/~2Fusers`), 'users', 'u9')).toBe(`${BASE}/~2Fusers~2Fu9`)
  })

  it('rebuilds the full path for a subcollection too', () => {
    expect(buildDocumentUrl(new URL(`${BASE}/~2Fp~2Fpa~2Fsub`), 'p/pa/sub', 'x1')).toBe(`${BASE}/~2Fp~2Fpa~2Fsub~2Fx1`)
  })

  it('slashes and spaces in an ID are encoded; otherwise the path would get one level deeper', () => {
    expect(buildDocumentUrl(new URL(`${BASE}/~2Fusers`), 'users', 'a/b c')).toBe(`${BASE}/~2Fusers~2Fa%2Fb%20c`)
  })

  it("leaves the query as it is, since those are the user's parameters", () => {
    expect(buildDocumentUrl(new URL(`${BASE}/~2Fusers?hl=ko`), 'users', 'u1')).toBe(`${BASE}/~2Fusers~2Fu1?hl=ko`)
  })

  it('writes parentheses as %28 and %29; left as they are, the console opens `a(b)` as the document `a` (regression)', () => {
    // Measured 2026-10-06: `(` starts an auxiliary outlet in Angular's URL parser. `encodeURIComponent` does not touch
    // parentheses.
    const href = buildDocumentUrl(new URL(`${BASE}/~2Ffx_idshapes`), 'fx_idshapes', 'a(b)')

    expect(href).toBe(`${BASE}/~2Ffx_idshapes~2Fa%28b%29`)
    // The reading side turns it back as it was.
    expect(readPathParts(new URL(href))).toEqual(['fx_idshapes', 'a(b)'])
  })

  it('the same for parentheses in a collection name', () => {
    expect(buildDocumentUrl(new URL(`${BASE}/~2F(c)`), '(c)', ')x(')).toBe(`${BASE}/~2F%28c%29~2F%29x%28`)
  })
})

describe('documentSegments', () => {
  it('strips the leading and trailing slashes of the collection path and appends the ID: the Edit path field and the URL use the same segments', () => {
    expect(documentSegments('/fx_parent/pa/fx_group/', 'pa_g1')).toEqual(['fx_parent', 'pa', 'fx_group', 'pa_g1'])
    expect(documentSegments('users', ' 186')).toEqual(['users', ' 186'])
  })
})

describe('openDocumentInList', () => {
  function listItem(id: string) {
    const button = document.createElement('button')

    button.className = 'item-label-button'
    // Exactly the shape the console draws: one ASCII space on each side (2026-10-06, measured by character code).
    button.textContent = ` ${id} `
    document.body.append(button)

    return button
  }

  it("presses the console's item when it is drawn: an SPA navigation, so the screen does not flicker", async () => {
    const button = listItem('u1')
    const clicked = vi.fn()
    button.addEventListener('click', clicked)

    const outcome = await openDocumentInList({
      list: document.body,
      scroller: null,
      index: 0,
      collectionPath: 'users',
      documentId: 'u1',
      href: 'about:blank',
    })

    expect(outcome).toBe('click')
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it('IDs that differ only in spaces each press their own row: the label is not trimmed (regression)', async () => {
    // The comparison used to be `textContent.trim()`, which also stripped the leading and trailing spaces and NBSP of
    // the ID itself. Then the four below all become '186' and the row drawn first wins: **another document opens.**
    // '186' is put last on purpose.
    stubLocation('about:blank')
    const ids = ['186 ', ' 186', '\u00a0186', '186']
    const clicks = ids.map((id) => {
      const clicked = vi.fn()
      listItem(id).addEventListener('click', clicked)
      return clicked
    })

    for (const [i, id] of ids.entries()) {
      expect(
        await openDocumentInList({
          list: document.body,
          scroller: null,
          index: -1,
          collectionPath: 'c',
          documentId: id,
          href: 'about:blank',
        }),
      ).toBe('click')
      expect(clicks.map((clicked) => clicked.mock.calls.length)).toEqual(ids.map((_, j) => (j <= i ? 1 : 0)))
    }
  })

  it("' 186' does not press the row of '186', nor the other way around; when not found, it goes by URL (regression)", async () => {
    const assign = stubLocation('about:blank')

    const plain = listItem('186')
    const plainClicked = vi.fn()
    plain.addEventListener('click', plainClicked)

    expect(
      await openDocumentInList({
        list: document.body,
        scroller: null,
        index: -1,
        collectionPath: 'c',
        documentId: ' 186',
        href: `${BASE}/~2Fc~2F%20186`,
      }),
    ).toBe('navigate')
    expect(plainClicked).not.toHaveBeenCalled()
    expect(assign).toHaveBeenLastCalledWith(`${BASE}/~2Fc~2F%20186`)

    plain.remove()
    const spaced = listItem(' 186')
    const spacedClicked = vi.fn()
    spaced.addEventListener('click', spacedClicked)

    expect(
      await openDocumentInList({
        list: document.body,
        scroller: null,
        index: -1,
        collectionPath: 'c',
        documentId: '186',
        href: `${BASE}/~2Fc~2F186`,
      }),
    ).toBe('navigate')
    expect(spacedClicked).not.toHaveBeenCalled()
    expect(assign).toHaveBeenLastCalledWith(`${BASE}/~2Fc~2F186`)
  })

  it('scrolls to the place when it is outside the screen, then presses the row the console drew', async () => {
    const scroller = document.createElement('div')
    scroller.className = 'cdk-virtual-scrollable'
    document.body.append(scroller)

    // Imitates the console: scrolling draws that row.
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => 0,
      set: () => {
        listItem('u42')
      },
    })

    // The Edit path field is there too, but scrolling still comes first: only that way shows the row of the list on
    // screen (Edit path does not scroll the list).
    const editor = mountFakePathEditor()

    const outcome = await openDocumentInList({
      list: document.body,
      scroller,
      index: 41,
      collectionPath: 'users',
      documentId: 'u42',
      href: 'about:blank',
    })

    expect(outcome).toBe('scroll')
    expect(editor.submitted).toEqual([])
  })

  it('goes through the Edit path field for a document the console has not fetched yet, without a reload (2026-10-06)', async () => {
    setUrl(`${BASE}/~2Fusers~2Fu1`)
    // Imitates the console: the store moves the document to the path received through the field, and only then writes
    // to the router (URL).
    const editor = mountFakePathEditor({
      onSubmit: () => {
        history.pushState(null, '', `${BASE}/~2Fusers~2Fu999`)
      },
    })

    const outcome = await openDocumentInList({
      list: document.body,
      scroller: null,
      index: -1,
      collectionPath: 'users',
      documentId: 'u999',
      href: `${BASE}/~2Fusers~2Fu999`,
    })

    expect(outcome).toBe('path')
    expect(editor.submitted).toEqual(['/users/u999'])
  })

  it('decodes the segments to check the arrival: the console writes a few characters differently from encodeURIComponent, such as leaving `:` as is', async () => {
    setUrl(`${BASE}/~2Ffx_idshapes~2F0`)
    // Measured 2026-10-06: the console URL of `{a: 1}` was `%7Ba:%201%7D`.
    mountFakePathEditor({
      onSubmit: () => {
        history.pushState(null, '', `${BASE}/~2Ffx_idshapes~2F%7Ba:%201%7D`)
      },
    })

    const outcome = await openDocumentInList({
      list: document.body,
      scroller: null,
      index: -1,
      collectionPath: 'fx_idshapes',
      documentId: '{a: 1}',
      href: buildDocumentUrl(new URL(`${BASE}/~2Ffx_idshapes`), 'fx_idshapes', '{a: 1}'),
    })

    expect(outcome).toBe('path')
  })

  it('goes by URL when there is no Edit path field (not Panel view, or the console changed): past the 300th is the point of this path', async () => {
    const assign = stubLocation('about:blank')

    const outcome = await openDocumentInList({
      list: document.body,
      scroller: null,
      index: -1,
      collectionPath: 'users',
      documentId: 'u999',
      href: `${BASE}/~2Fusers~2Fu999`,
    })

    expect(outcome).toBe('navigate')
    expect(assign).toHaveBeenCalledWith(`${BASE}/~2Fusers~2Fu999`)
  })

  it('waits and then goes by URL when the URL does not change to that document after submitting, so it does not stay silently on the wrong document', async () => {
    vi.useFakeTimers()

    try {
      const assign = stubLocation(`${BASE}/~2Fusers~2Fu1`)
      const editor = mountFakePathEditor()

      const pending = openDocumentInList({
        list: document.body,
        scroller: null,
        index: -1,
        collectionPath: 'users',
        documentId: 'u999',
        href: `${BASE}/~2Fusers~2Fu999`,
      })

      await vi.advanceTimersByTimeAsync(1_000)
      expect(assign).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1_000)

      expect(await pending).toBe('navigate')
      expect(editor.submitted).toEqual(['/users/u999'])
      expect(assign).toHaveBeenCalledWith(`${BASE}/~2Fusers~2Fu999`)
    } finally {
      vi.useRealTimers()
    }
  })

  it('checks the arrival on screen: goes by URL when the screen does not change, even if the URL is already that document (regression, 2026-10-06)', async () => {
    // After Back, the URL is d0800 while the screen stays on d0005 (a property of the console itself). Typing d0800
    // into the go-to control then goes through the Edit path field. Even if the field did nothing, looking at the URL
    // said "arrived": the screen was unchanged, yet it was counted as `path` and did not fall back to a full
    // navigation.
    vi.useFakeTimers()

    try {
      const target = `${BASE}/~2Ffx_bulk~2Fd0800`
      const assign = stubLocation(target)
      document.body.innerHTML = `<f7e-panel><f7e-panel-header><mat-icon>collections_bookmark</mat-icon><span class="label"> fx_bulk </span></f7e-panel-header></f7e-panel>
        <f7e-panel><f7e-panel-header><mat-icon>drive_document</mat-icon><span class="label"> d0005 </span></f7e-panel-header></f7e-panel>`
      const editor = mountFakePathEditor()

      const pending = openDocumentInList({
        list: null,
        scroller: null,
        index: -1,
        collectionPath: 'fx_bulk',
        documentId: 'd0800',
        href: target,
      })

      await vi.advanceTimersByTimeAsync(2_000)

      expect(await pending).toBe('navigate')
      expect(editor.submitted).toEqual(['/fx_bulk/d0800'])
      expect(assign).toHaveBeenCalledWith(target)
    } finally {
      vi.useRealTimers()
    }
  })

  it('has arrived through Edit path when the screen changes to that document', async () => {
    setUrl(`${BASE}/~2Ffx_bulk~2Fd0005`)
    document.body.innerHTML = `<f7e-panel><f7e-panel-header><mat-icon>collections_bookmark</mat-icon><span class="label"> fx_bulk </span></f7e-panel-header></f7e-panel>
      <f7e-panel id="doc"><f7e-panel-header><mat-icon>drive_document</mat-icon><span class="label"> d0005 </span></f7e-panel-header></f7e-panel>`
    // Imitates the console: the store moves the document to the path received through the field, redraws that panel,
    // and writes to the router.
    mountFakePathEditor({
      onSubmit: () => {
        const label = document.querySelector('#doc span.label')

        if (label) {
          label.textContent = ' d0800 '
        }

        history.pushState(null, '', `${BASE}/~2Ffx_bulk~2Fd0800`)
      },
    })

    expect(
      await openDocumentInList({
        list: null,
        scroller: null,
        index: -1,
        collectionPath: 'fx_bulk',
        documentId: 'd0800',
        href: `${BASE}/~2Ffx_bulk~2Fd0800`,
      }),
    ).toBe('path')
  })

  it('skips Edit path and goes by URL for an ID with a line break: the field removes the line break and would go to another document', async () => {
    const assign = stubLocation('about:blank')
    const editor = mountFakePathEditor()

    const outcome = await openDocumentInList({
      list: document.body,
      scroller: null,
      index: -1,
      collectionPath: 'fx_idshapes',
      documentId: 'a\nb',
      href: `${BASE}/~2Ffx_idshapes~2Fa%0Ab`,
    })

    expect(outcome).toBe('navigate')
    expect(editor.submitted).toEqual([])
    expect(assign).toHaveBeenCalledWith(`${BASE}/~2Ffx_idshapes~2Fa%0Ab`)
  })

  it('presses a drawn item before trying Edit path: only that way shows the row of the list', async () => {
    listItem('u1')
    const editor = mountFakePathEditor()

    expect(
      await openDocumentInList({
        list: document.body,
        scroller: null,
        index: 0,
        collectionPath: 'users',
        documentId: 'u1',
        href: 'about:blank',
      }),
    ).toBe('click')
    expect(editor.submitted).toEqual([])
  })
  describe('presses only inside its own panel (regression, 2026-10-06)', () => {
    // Panel view has several lists on screen: the document list of the parent collection and that of the subcollection
    // are side by side. The label used to be looked up in the whole page, so typing `pb` into the go-to control of
    // `fx_group` **pressed `pb` in the parent list** and opened `/fx_parent/pb` (seen in the real console).
    function panelWith(...ids: string[]) {
      const panel = document.createElement('f7e-panel')

      for (const id of ids) {
        const button = document.createElement('button')
        button.className = 'item-label-button'
        button.textContent = ` ${id} `
        panel.append(button)
      }

      document.body.append(panel)

      return panel
    }

    it('presses the row of its own panel even when another panel has the same ID', async () => {
      const parent = panelWith('pa', 'pb')
      const own = panelWith('pa_g1', 'pb')
      const parentClicked = vi.fn()
      const ownClicked = vi.fn()
      parent.querySelectorAll('button')[1]?.addEventListener('click', parentClicked)
      own.querySelectorAll('button')[1]?.addEventListener('click', ownClicked)

      expect(
        await openDocumentInList({
          list: own,
          scroller: null,
          index: -1,
          collectionPath: 'fx_parent/pa/fx_group',
          documentId: 'pb',
          href: 'about:blank',
        }),
      ).toBe('click')
      expect(ownClicked).toHaveBeenCalledTimes(1)
      expect(parentClicked).not.toHaveBeenCalled()
    })

    it('when its own panel does not have it, does not press the same label in another panel but goes through Edit path, under that collection', async () => {
      setUrl(`${BASE}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1`)
      const parent = panelWith('pa', 'pb')
      const parentClicked = vi.fn()
      parent.querySelectorAll('button')[1]?.addEventListener('click', parentClicked)
      const own = panelWith('pa_g1')
      const editor = mountFakePathEditor({
        onSubmit: () => {
          history.pushState(null, '', `${BASE}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpb`)
        },
      })

      expect(
        await openDocumentInList({
          list: own,
          scroller: null,
          index: -1,
          collectionPath: 'fx_parent/pa/fx_group',
          documentId: 'pb',
          href: `${BASE}/~2Ffx_parent~2Fpa~2Ffx_group~2Fpb`,
        }),
      ).toBe('path')
      expect(parentClicked).not.toHaveBeenCalled()
      expect(editor.submitted).toEqual(['/fx_parent/pa/fx_group/pb'])
    })

    it('neither presses nor scrolls when the panel is unknown (null): Edit path and the URL go by the collection path, so they reach the right document', async () => {
      const assign = stubLocation('about:blank')
      const elsewhere = panelWith('u1')
      const clicked = vi.fn()
      elsewhere.querySelector('button')?.addEventListener('click', clicked)
      const scroller = document.createElement('div')
      const scrolled = vi.fn()
      Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => 0, set: scrolled })

      expect(
        await openDocumentInList({
          list: null,
          scroller,
          index: 0,
          collectionPath: 'users',
          documentId: 'u1',
          href: `${BASE}/~2Fusers~2Fu1`,
        }),
      ).toBe('navigate')
      expect(clicked).not.toHaveBeenCalled()
      expect(scrolled).not.toHaveBeenCalled()
      expect(assign).toHaveBeenCalledWith(`${BASE}/~2Fusers~2Fu1`)
    })
  })
})

describe('closestListPanel', () => {
  it('in the console it is the f7e-panel the host sits in, even when its list is still empty', () => {
    document.body.innerHTML = `<f7e-panel id="parent"><button class="item-label-button"> pa </button></f7e-panel>
      <f7e-panel id="own"><f7e-panel-header><div class="right-container"><span id="host"></span></div></f7e-panel-header>
      <div class="cdk-virtual-scrollable"></div></f7e-panel>`

    expect(closestListPanel(document.getElementById('host'))?.id).toBe('own')
  })

  it('without an f7e-panel it is the first ancestor that contains list items', () => {
    document.body.innerHTML = `<div class="panels"><div id="other"><button class="item-label-button"> x </button></div>
      <div id="own"><div class="head"><span id="host"></span></div><ul><li><button class="item-label-button"> o1 </button></li></ul></div></div>`

    expect(closestListPanel(document.getElementById('host'))?.id).toBe('own')
  })

  it('null when nothing is found', () => {
    document.body.innerHTML = '<span id="host"></span>'

    expect(closestListPanel(document.getElementById('host'))).toBeNull()
    expect(closestListPanel(null)).toBeNull()
  })
})
