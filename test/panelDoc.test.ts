/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from 'vitest'

import {
  fieldsPanelAfter,
  findCollectionPanels,
  findDocumentPanels,
  findPanelShowing,
  isShowingPath,
  readPanelDocumentPaths,
  readShownPath,
  scrapPanelDocument,
} from '../entrypoints/app.content/firestore/panelDoc'

// The part that reads a document in Panel view. The fixtures here are **a reduced form of the DOM measured in the real
// console on 2026-09-23** (firexport-test, Chrome 153, Korean console). Even so, this test passing does not mean it
// works in the real console: all the selectors are Google's strings.
//
// Four facts reproduced here (the header comment of panelDoc.ts):
//  - **One document makes two panels**: a header (+ subcollections) panel and, right after it, a field panel without a
//    header. So with two documents in the path there are also two panels without a header.
//  - Documents and collections are told apart by the header icon (`drive_document` / `collections_bookmark`).
//  - Types are not guessed. The console writes them as text in `.database-type`, as in `(string)`.
//  - The children of a collapsed map or array also stay in the DOM, and a collapsed node gets a summary text such as
//    `{"k": "v"}`.

type Node = {
  key: string
  kind: string
  leaf?: string
  children?: Node[]
  /** A collapsed node. The console leaves its children in the DOM and adds a summary text. */
  collapsed?: boolean
}

function nodeHtml(node: Node): string {
  const leaf = node.leaf === undefined ? '' : `<span class="database-leaf-value">${node.leaf}</span>`
  const children =
    node.children === undefined
      ? ''
      : `<div class="database-children">${node.children
          .map((child) => `<f7e-data-tree>${nodeHtml(child)}</f7e-data-tree>`)
          .join('')}</div>`
  const state =
    node.children === undefined ? '' : node.collapsed ? ' expandable-type' : ' state-expanded expandable-type'

  return `
    <div class="database-node type-${node.kind}${state} ng-star-inserted">
      <div class="database-node-click-target a11y-unstyled">
        <div class="database-key-value">
          ${
            node.children === undefined
              ? ''
              : `<div class="database-expand-collapse-wrapper"><button class="database-expand-collapse-button"><mat-icon class="f7e-expander-icon">${
                  node.collapsed ? 'arrow_right' : 'arrow_drop_down'
                }</mat-icon></button></div>`
          }
          <span class="database-key">${node.key}</span>
          ${leaf}
        </div>
        <div class="database-buttons">
          <div class="container"><div class="database-type"> (${node.kind}) </div></div>
        </div>
      </div>
      ${children}
    </div>
  `
}

/** The database panel at the very front. In the real console its header icon is empty (measured 2026-09-23). */
function databasePanel(name = '(default)') {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><div class="icon-container"><mat-icon></mat-icon></div><span class="label">${name}</span></div>
      <div class="right-container"><button class="panel-actions-button"><mat-icon>info</mat-icon></button></div>
    </div></f7e-panel-header></f7e-panel>`
}

/** A collection panel: its header icon is `collections_bookmark`. */
function collectionPanel(name: string) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><div class="icon-container"><mat-icon>collections_bookmark</mat-icon></div><span class="label">${name}</span></div>
      <div class="right-container"><f7e-document-filter></f7e-document-filter><mat-menu></mat-menu><button class="panel-actions-button"><mat-icon>more_vert</mat-icon></button></div>
    </div></f7e-panel-header><div class="cdk-virtual-scrollable"></div></f7e-panel>`
}

/**
 * The two document panels: the header panel and the field panel after it. If `fields` is null, the field panel is not
 * drawn.
 */
function documentPanels(documentId: string, fields: Node[] | null) {
  const header = `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><div class="icon-container"><mat-icon>drive_document</mat-icon></div><span class="label">${documentId}</span></div>
      <div class="right-container"><mat-menu></mat-menu><button class="panel-actions-button"><mat-icon>more_vert</mat-icon></button></div>
    </div></f7e-panel-header></f7e-panel>`

  const fieldsPanel =
    fields === null
      ? ''
      : `<f7e-panel><f7e-panel-add-data-button></f7e-panel-add-data-button><div class="scroll-container">${fields
          .map(
            (field) =>
              `<fs-animate-change-classes><f7e-data-tree>${nodeHtml(field)}</f7e-data-tree></fs-animate-change-classes>`,
          )
          .join('')}</div></f7e-panel>`

  return header + fieldsPanel
}

/** The screen with one document selected. As measured, there are four `f7e-panel` elements. */
function renderOneDocument(fields: Node[] | null) {
  document.body.innerHTML = databasePanel() + collectionPanel('fx_types') + documentPanels('t23_all_in_one', fields)
}

function fieldsPanelOf(index: number) {
  return findDocumentPanels()[index]?.fieldsPanel ?? null
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('readPanelDocumentPaths', () => {
  const at = (path: string) =>
    readPanelDocumentPaths(
      new URL(`https://console.firebase.google.com/u/0/project/demo/firestore/databases/-default-/data/${path}`),
    )

  it('one document', () => {
    expect(at('~2Ffx_types~2Ft23_all_in_one')).toEqual([
      { path: 'fx_types/t23_all_in_one', documentId: 't23_all_in_one' },
    ])
  })

  it('a deep path gives all the ancestor documents too, since their panels are on screen as well', () => {
    expect(at('~2Ffx_parent~2Fpa~2Ffx_group~2Fpa_g1')).toEqual([
      { path: 'fx_parent/pa', documentId: 'pa' },
      { path: 'fx_parent/pa/fx_group/pa_g1', documentId: 'pa_g1' },
    ])
  })

  it('empty when only a collection is selected', () => {
    expect(at('~2Ffx_types')).toEqual([])
    expect(at('~2Ffx_parent~2Fpa~2Ffx_group')).toEqual([{ path: 'fx_parent/pa', documentId: 'pa' }])
  })

  it('cuts at `~2F` first and then decodes each segment, so that a %2F inside a name does not become a path separator', () => {
    expect(at('~2Fusers~2Fa%2Fb')).toEqual([{ path: 'users/a/b', documentId: 'a/b' }])
  })

  it('empty when there is no path at all', () => {
    expect(
      readPanelDocumentPaths(
        new URL('https://console.firebase.google.com/u/0/project/demo/firestore/databases/-default-/data'),
      ),
    ).toEqual([])
    expect(readPanelDocumentPaths(new URL('https://console.firebase.google.com/project/demo/firestore'))).toEqual([])
  })
})

describe('readPanelDocumentPaths with data as the database ID (regression, 2026-10-06)', () => {
  // `indexOf('data')` used to pick the database segment, so not a single document came out, and no copy icon was
  // attached in that database.
  it('reads the path from its place', () => {
    expect(
      readPanelDocumentPaths(
        new URL(
          'https://console.firebase.google.com/project/demo/firestore/databases/data/data/~2Fusers~2Fu1~2Ffriends~2Fu2',
        ),
      ),
    ).toEqual([
      { path: 'users/u1', documentId: 'u1' },
      { path: 'users/u1/friends/u2', documentId: 'u2' },
    ])
  })

  it('there is no document on the Rules tab of that database', () => {
    expect(
      readPanelDocumentPaths(
        new URL('https://console.firebase.google.com/project/demo/firestore/databases/data/rules'),
      ),
    ).toEqual([])
  })
})

describe('findDocumentPanels', () => {
  it('picks only document panels, and the field panel is the one **right after**', () => {
    document.body.innerHTML =
      databasePanel() +
      collectionPanel('fx_parent') +
      documentPanels('pa', [{ key: 'label', kind: 'string', leaf: '"parent A"' }]) +
      collectionPanel('fx_group') +
      documentPanels('pa_g1', [{ key: 'n', kind: 'int64', leaf: '1' }])

    const panels = findDocumentPanels()

    expect(panels.map((p) => p.label)).toEqual(['pa', 'pa_g1'])
    // There are two panels without a header, so "the one panel without a header" cannot pick the right one. That is why
    // this function exists.
    expect(scrapPanelDocument(panels[0]?.fieldsPanel ?? null)).toEqual({ label: 'parent A' })
    expect(scrapPanelDocument(panels[1]?.fieldsPanel ?? null)).toEqual({ n: 1 })
  })

  it('the anchor is the ⋮ box of the header, and our icon goes before it', () => {
    renderOneDocument([])

    const [panel] = findDocumentPanels()

    expect(panel?.actions).toBe(document.querySelectorAll('.right-container')[2])
  })

  it('null when there is no field panel yet: having no panel and having 0 fields are different things', () => {
    renderOneDocument(null)

    const [panel] = findDocumentPanels()

    expect(panel?.label).toBe('t23_all_in_one')
    expect(panel?.fieldsPanel).toBeNull()
    expect(scrapPanelDocument(panel?.fieldsPanel ?? null)).toBeNull()
  })

  it('an empty list when there is no document', () => {
    document.body.innerHTML = databasePanel() + collectionPanel('fx_types')

    expect(findDocumentPanels()).toEqual([])
  })
})

describe('readShownPath: the path the screen shows (2026-10-06)', () => {
  // In Panel view, Back changes only the URL and leaves the screen as it is. So a control that takes its target from
  // the URL compares it with this path before it is attached.

  it('the labels of collection and document panels in DOM order, without the database panel and the field panels', () => {
    document.body.innerHTML =
      databasePanel() +
      collectionPanel('fx_parent') +
      documentPanels('pa', []) +
      collectionPanel('fx_group') +
      documentPanels('pa_g1', [])

    expect(readShownPath()).toEqual(['fx_parent', 'pa', 'fx_group', 'pa_g1'])
  })

  it("strips only that one pair of spaces from the ' ' + ID + ' ' the console draws, and keeps the spaces of the ID itself", () => {
    document.body.innerHTML = databasePanel() + collectionPanel(' c ') + documentPanels('  186 ', [])

    expect(readShownPath()).toEqual(['c', ' 186'])
    expect(findDocumentPanels()[0]?.label).toBe(' 186')
    expect(findCollectionPanels()[0]?.label).toBe('c')
  })

  it('null when there is no collection or document panel at all: there is nothing to compare', () => {
    document.body.innerHTML = databasePanel()

    expect(readShownPath()).toBeNull()

    document.body.innerHTML = '<div class="mirror"></div>'

    expect(readShownPath()).toBeNull()
  })

  it('stops where collections and documents do not alternate, and trusts only what comes before', () => {
    document.body.innerHTML = databasePanel() + collectionPanel('a') + collectionPanel('b') + documentPanels('b1', [])

    expect(readShownPath()).toEqual(['a'])
  })

  it('null when the very first header panel already has an unknown shape', () => {
    document.body.innerHTML = databasePanel() + documentPanels('u1', [])

    expect(readShownPath()).toBeNull()
  })
})

describe('findPanelShowing: the panel that shows exactly that path', () => {
  function deep() {
    document.body.innerHTML =
      databasePanel() +
      collectionPanel('fx_parent') +
      documentPanels('pa', [{ key: 'label', kind: 'string', leaf: '"parent A"' }]) +
      collectionPanel('fx_group') +
      documentPanels('pa_g1', [{ key: 'n', kind: 'int64', leaf: '1' }])
  }

  function labelOf(panel: HTMLElement | null) {
    return panel?.querySelector('span.label')?.textContent ?? null
  }

  it('a collection path gives the panel of that collection, a document path the header panel of that document', () => {
    deep()

    expect(labelOf(findPanelShowing('fx_parent'))).toBe('fx_parent')
    expect(labelOf(findPanelShowing('fx_parent/pa'))).toBe('pa')
    expect(labelOf(findPanelShowing('fx_parent/pa/fx_group'))).toBe('fx_group')
    expect(labelOf(findPanelShowing('fx_parent/pa/fx_group/pa_g1'))).toBe('pa_g1')
  })

  it('nothing when only the last ID is the same, since that is another branch', () => {
    deep()

    expect(findPanelShowing('fx_parent/pb/fx_group/pa_g1')).toBeNull()
    expect(findPanelShowing('other/pa')).toBeNull()
    expect(findPanelShowing('fx_parent/pa/fx_group/pa_g1/sub')).toBeNull()
  })

  it('gives the panel at that depth even when an ancestor has the same ID: users/u1/friends/u1', () => {
    document.body.innerHTML =
      databasePanel() +
      collectionPanel('users') +
      documentPanels('u1', [{ key: 'who', kind: 'string', leaf: '"user"' }]) +
      collectionPanel('friends') +
      documentPanels('u1', [{ key: 'who', kind: 'string', leaf: '"friend"' }])

    const friend = findPanelShowing('users/u1/friends/u1')

    expect(friend).not.toBeNull()
    expect(scrapPanelDocument(friend ? fieldsPanelAfter(friend) : null)).toEqual({ who: 'friend' })
    expect(scrapPanelDocument(fieldsPanelAfter(findPanelShowing('users/u1') as HTMLElement))).toEqual({ who: 'user' })
  })

  it('fieldsPanelAfter is null when there is no field panel yet', () => {
    document.body.innerHTML = databasePanel() + collectionPanel('users') + documentPanels('u1', null)

    const panel = findPanelShowing('users/u1')

    expect(panel).not.toBeNull()
    expect(panel ? fieldsPanelAfter(panel) : 'missing').toBeNull()
  })
})

describe('isShowingPath', () => {
  const shown = ['fx_parent', 'pa', 'fx_group', 'pa_g1']

  it('true when the start of the shown path is exactly it: ancestor documents are on screen too', () => {
    expect(isShowingPath(shown, 'fx_parent')).toBe(true)
    expect(isShowingPath(shown, 'fx_parent/pa')).toBe(true)
    expect(isShowingPath(shown, 'fx_parent/pa/fx_group/pa_g1')).toBe(true)
  })

  it('false when only the last segment is the same: it is the same ID in another collection', () => {
    expect(isShowingPath(['profiles', 'u1'], 'users/u1')).toBe(false)
    expect(isShowingPath(shown, 'fx_parent/pb/fx_group/pa_g1')).toBe(false)
  })

  it('false for a path deeper than the screen', () => {
    expect(isShowingPath(['users', 'u1'], 'users/u1/friends')).toBe(false)
  })

  it('false when there is nothing to compare (null)', () => {
    expect(isShowingPath(null, 'users/u1')).toBe(false)
  })
})

describe('scrapPanelDocument', () => {
  it('a document without any fields is `{}`', () => {
    renderOneDocument([])

    expect(scrapPanelDocument(fieldsPanelOf(0))).toEqual({})
  })

  it('reads the measured t23_all_in_one as it is, trusting the type text the console wrote', () => {
    renderOneDocument([
      {
        key: 'f_array',
        kind: 'array',
        children: [
          { key: '0', kind: 'int64', leaf: '1' },
          { key: '1', kind: 'int64', leaf: '2' },
        ],
      },
      { key: 'f_bool', kind: 'boolean', leaf: 'false' },
      { key: 'f_bytes', kind: 'blob', leaf: 'AAEC' },
      { key: 'f_double', kind: 'double', leaf: '1.5' },
      { key: 'f_geo', kind: 'geopoint', leaf: '[0° N, 0° E]' },
      { key: 'f_int', kind: 'int64', leaf: '1' },
      { key: 'f_map', kind: 'map', children: [{ key: 'k', kind: 'string', leaf: '"v"' }] },
      { key: 'f_null', kind: 'null', leaf: 'null' },
      { key: 'f_ref', kind: 'reference', leaf: '.../fx_basic/b2' },
      { key: 'f_string', kind: 'string', leaf: '"all"' },
      { key: 'f_ts', kind: 'timestamp', leaf: '2026년 1월 2일 오후 12시 4분 5초 UTC+9' },
    ])

    expect(scrapPanelDocument(fieldsPanelOf(0))).toEqual({
      f_array: [1, 2],
      f_bool: false,
      f_bytes: 'AAEC',
      f_double: 1.5,
      // **The three that differ from when there is a cache stay here as they are.** geopoint is the text on screen,
      // reference is what the console shortened, and timestamp is drawn in the browser's language.
      f_geo: '[0° N, 0° E]',
      f_int: 1,
      f_map: { k: 'v' },
      f_null: null,
      f_ref: '.../fx_basic/b2',
      f_string: 'all',
      f_ts: '2026년 1월 2일 오후 12시 4분 5초 UTC+9',
    })
  })

  it('reads a collapsed map from its children too, and does not use the summary text (`{"k": "v"}`) as the value', () => {
    // Collapsed fields are read too. The console leaves the children in the DOM when collapsed (measured 2026-09-23),
    // so there is not even a need to check whether it is collapsed.
    renderOneDocument([
      {
        key: 'f_map',
        kind: 'map',
        leaf: '{"k": "v"}',
        collapsed: true,
        children: [{ key: 'k', kind: 'string', leaf: '"v"' }],
      },
    ])

    expect(scrapPanelDocument(fieldsPanelOf(0))).toEqual({ f_map: { k: 'v' } })
  })

  it('goes down three levels of nesting to the end', () => {
    renderOneDocument([
      {
        key: 'v',
        kind: 'map',
        children: [
          {
            key: 'a',
            kind: 'map',
            children: [{ key: 'b', kind: 'map', children: [{ key: 'c', kind: 'string', leaf: '"deep"' }] }],
          },
        ],
      },
    ])

    expect(scrapPanelDocument(fieldsPanelOf(0))).toEqual({ v: { a: { b: { c: 'deep' } } } })
  })

  it('keeps the shape of a map inside an array and of the array inside that', () => {
    renderOneDocument([
      {
        key: 'v',
        kind: 'array',
        children: [
          {
            key: '0',
            kind: 'map',
            children: [
              { key: 'k', kind: 'string', leaf: '"nested"' },
              { key: 'n', kind: 'array', children: [{ key: '0', kind: 'int64', leaf: '1' }] },
            ],
          },
        ],
      },
    ])

    expect(scrapPanelDocument(fieldsPanelOf(0))).toEqual({ v: [{ k: 'nested', n: [1] }] })
  })

  it('strips only the outer quotes of a string, since the console does not escape the inner ones', () => {
    renderOneDocument([
      { key: 'quoted', kind: 'string', leaf: '"she said "hi""' },
      { key: 'empty', kind: 'string', leaf: '""' },
      { key: 'looksNumeric', kind: 'string', leaf: '"0123"' },
    ])

    // On the table path (detect/parse) there is a trap where `0123` is read as a number. Here the console states the
    // type as text, so the trap does not exist at all.
    expect(scrapPanelDocument(fieldsPanelOf(0))).toEqual({
      quoted: 'she said "hi"',
      empty: '',
      looksNumeric: '0123',
    })
  })

  it('uses the text on screen as is for an unknown type, instead of dropping it silently', () => {
    renderOneDocument([{ key: 'newThing', kind: 'vector', leaf: '[1, 2, 3]' }])

    expect(scrapPanelDocument(fieldsPanelOf(0))).toEqual({ newThing: '[1, 2, 3]' })
  })

  it('an int64 over 2^53 is the original text as is, the **same** value as the table path and the network path (regression)', () => {
    // Before 2026-10-09 this pinned 9007199254740992. Fixing only one of the three would send out the same document
    // with a different value per path, so all three places were fixed together. For a double, the console gives the
    // type, so no check is made.
    renderOneDocument([
      { key: 'big', kind: 'int64', leaf: '9007199254740993' },
      { key: 'max', kind: 'int64', leaf: '9223372036854775807' },
      { key: 'small', kind: 'int64', leaf: '42' },
      { key: 'huge', kind: 'double', leaf: '9007199254740993' },
    ])

    expect(JSON.stringify(scrapPanelDocument(fieldsPanelOf(0)))).toBe(
      '{"big":9007199254740993,"max":9223372036854775807,"small":42,"huge":9007199254740992}',
    )
  })
})

// Added 2026-09-23. Unlike the describes above, which are characterization tests, **this is a regression test**: it
// asserts that collection panels are told apart by the same rule as document panels (the header icon), and that the
// element that actually scrolls the list is given along with them.
describe('findCollectionPanels', () => {
  it('picks only collection panels, not document panels or the database list panel', () => {
    renderOneDocument([{ key: 'v', kind: 'string', leaf: '"x"' }])

    // The header icon of the database list panel is empty, so it drops out by itself (measured 2026-09-23). Until
    // 2026-10-06 the fixture put collections_bookmark on that panel, so that it was caught here; when comparing with
    // the path on screen (readShownPath) was added, it was corrected to what was measured.
    expect(findCollectionPanels().map((panel) => panel.label)).toEqual(['fx_types'])
  })
})
