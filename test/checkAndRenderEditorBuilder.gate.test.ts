/** @vitest-environment happy-dom */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { stubBackground } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// **This is a regression test.** The gate that attaches the builder of the Enterprise query editor
// (checkAndRenderFirestoreEditorBuilder, 2026-09-25, the seventh gate). It rests on the same premises as the editor app
// gate (checkAndRenderPipelineApp.gate.test.ts): the editor in MongoDB compatibility mode cannot be recognized by its
// URL (view is absent or carried over), and when the database changes the console redraws the whole editor (measured
// 2026-09-24). So it looks at the DOM every 500ms while on the Data tab.
//
// Specific to this gate (measured 2026-09-25, see the header comment of consoleEditor.ts; the fifth version of
// 2026-09-26):
//
// - There is **one** place: the button that opens the builder, at the end (`append: 'last'`) of the
//   `fire-explorer-card-left-actions` that holds "Save". The dialog is inside that button's shadow root (in the top
//   layer when open). The scope is narrowed to `f7e-single-panel-data-explorer`. Up to the fourth version there were
//   two places (a toggle, and a form in the editor's area; there was a separate
//   `firexport-firestore-editor-builder-toggle` host).
// - "Already attached" means that our host is **inside that anchor** (`:scope > host`). Asked of the whole document, it
//   would see an old host still left next to a newly drawn editor and skip.
// - A host that the console has detached is taken down along with its React root, so a dialog that was open goes away
//   with it.
// - The button receives its own host. The dialog opens only on a press: it is closed when attached, and also when
//   attached anew because the console redrew the editor (the console's default screen is not changed).
//
// The fake createShadowRootUi copies WXT's (`mountUi` in node_modules/wxt/dist/utils/content-script-ui/shared.mjs:
// `append: 'last'` is `anchor.append(root)`; in shadow-root.mjs `mount` calls onMount after attaching, and `remove`
// calls `shadowHost.remove()` after onRemove). Usually it does not call onMount; what is rendered is covered by
// editorBuilder.render.test.tsx. Only the one test that checks that the dialog does not open by itself goes as far as
// onMount and renders with real React (into a div inside the host instead of a shadow root).
//
// **What this does not prove:** whether it attaches at that place in the real console, whether the console keeps that
// place in this shape, whether the button row is ever really redrawn on its own, and whether a `<dialog>` inside a
// shadow root gets into the top layer. The DOM here is a reduced model of what was measured.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

type FakeShadow = {
  name: string
  shadowHost: HTMLElement
  mount: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
}

const BUILDER = 'firexport-firestore-editor-builder'
/** The toggle host used up to the fourth version. It is no longer attached anywhere. */
const OLD_TOGGLE = 'firexport-firestore-editor-builder-toggle'

let shadows: FakeShadow[]

function shadowsNamed(name: string): FakeShadow[] {
  return shadows.filter((shadow) => shadow.name === name)
}

function lastShadow(name: string): FakeShadow {
  const shadow = shadowsNamed(name).at(-1)

  if (!shadow) {
    throw new Error(`no shadow named ${name}`)
  }

  return shadow
}

function callsNamed(name: string): any[] {
  return mocks.createShadowRootUi.mock.calls.map((call) => call[1]).filter((options) => options.name === name)
}

/**
 * Like the real one, creates a host with the tag `name` and inserts it at the **end** of the anchor on mount. With
 * `live`, it calls onMount after inserting, as WXT does (into a div inside the host, instead of happy-dom's shadow
 * root), and onRemove on remove.
 */
function fakeShadow(options: any, live = false): FakeShadow {
  const shadowHost = document.createElement(options.name)
  let mounted: unknown

  const shadow: FakeShadow = {
    name: options.name,
    shadowHost,
    mount: vi.fn(() => {
      const anchor = options.anchor instanceof Element ? options.anchor : null

      if (anchor === null) {
        throw new Error('Failed to mount content script UI: could not find anchor element')
      }

      if (options.append !== 'last') {
        throw new Error(`this fake only imitates append: 'last' (received: ${String(options.append)})`)
      }

      anchor.append(shadowHost)

      if (live) {
        const container = document.createElement('div')
        shadowHost.append(container)
        mounted = options.onMount(container, null, shadowHost)
      }
    }),
    remove: vi.fn(() => {
      if (live) {
        options.onRemove?.(mounted)
      }

      shadowHost.remove()
    }),
  }

  shadows.push(shadow)

  return shadow
}

let ctx: any

const PROJECT = 'https://console.firebase.google.com/project/firexport-test/firestore/databases'
const NATIVE_EDITOR = `${PROJECT}/enerprise-mode/data?view=editor-view`
const NATIVE_EDITOR_DEEP = `${PROJECT}/enerprise-mode/data/~2Ffx_basic?view=editor-view`
const MONGO = `${PROJECT}/enter-mongo/data`
const STANDARD_PANEL = `${PROJECT}/-default-/data/~2Fusers`
const RULES_TAB = `${PROJECT}/-default-/rules`

/**
 * The editor, reduced from what was measured. Every call gives new elements, so it acts as "an editor newly drawn by
 * the console".
 */
function editorHtml() {
  return (
    '<f7e-single-panel-data-explorer><mat-drawer-content><div class="content">' +
    '<fire-card-action-bar><div class="fire-card-action-bar">' +
    '<fire-explorer-card-left-actions><button>저장</button><fire-cdk-popover></fire-cdk-popover></fire-explorer-card-left-actions>' +
    '<fire-card-action-bar-primary-action><fire-explorer-card-actions><button class="mat-mdc-raised-button"><mat-icon>play_circle</mat-icon>실행</button></fire-explorer-card-actions></fire-card-action-bar-primary-action>' +
    '</div></fire-card-action-bar>' +
    '<fire-explorer-card-editor><fs-pipelines-evaluator></fs-pipelines-evaluator>' +
    '<fire-code-mirror><div class="cm-content"><div class="cm-line">db.pipeline().database().limit(100)</div></div></fire-code-mirror>' +
    '</fire-explorer-card-editor>' +
    '</div></mat-drawer-content>' +
    '<f7e-data-table><h2 class="title">쿼리 결과</h2></f7e-data-table>' +
    '</f7e-single-panel-data-explorer>'
  )
}

/** The Standard Panel view. It has no editor: even the same tag name does not count outside the editor. */
const STANDARD_PANEL_HTML =
  '<f7e-multiple-panel-data-viewer><fire-explorer-card-left-actions></fire-explorer-card-left-actions>' +
  '<fire-explorer-card-editor></fire-explorer-card-editor></f7e-multiple-panel-data-viewer>'

function leftActions(): Element {
  const element = document.querySelector('f7e-single-panel-data-explorer fire-explorer-card-left-actions')

  if (!element) {
    throw new Error('no left actions')
  }

  return element
}

function editorArea(): Element {
  const element = document.querySelector('f7e-single-panel-data-explorer fire-explorer-card-editor')

  if (!element) {
    throw new Error('no editor area')
  }

  return element
}

function hostCount(name: string) {
  return document.querySelectorAll(name).length
}

function url(href: string) {
  return new URL(href)
}

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

async function loadIsolated() {
  vi.resetModules()

  const { checkAndRenderFirestoreEditorBuilder } = await import('../entrypoints/app.content/firestore/checkAndRender')

  return checkAndRenderFirestoreEditorBuilder
}

type Gate = Awaited<ReturnType<typeof loadIsolated>>

/**
 * Moves the URL and calls the gate. The gate does not wait for the loop, so this lets the first tick (including
 * createShadowRootUi) run.
 */
async function visit(gate: Gate, href: string, from: string | null = null) {
  setUrl(href)
  await gate(from === null ? null : url(from), url(href), ctx)
  await vi.advanceTimersByTimeAsync(0)
}

async function tick(times = 1) {
  await vi.advanceTimersByTimeAsync(500 * times)
}

beforeEach(() => {
  vi.useFakeTimers()

  ctx = { isInvalid: false }
  shadows = []
  mocks.createShadowRootUi.mockReset()
  mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: unknown) => fakeShadow(options))
})

afterEach(async () => {
  setUrl(RULES_TAB)
  await vi.advanceTimersByTimeAsync(1_000)

  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('checkAndRenderFirestoreEditorBuilder', () => {
  describe('attaches in one place next to Save, whatever view the URL has', () => {
    it.each([
      ['Native editor (view=editor-view)', NATIVE_EDITOR],
      ['MongoDB-compatible editor (no view)', MONGO],
      ['editor with view=panel-view left over from switching databases in the Panel view', `${MONGO}?view=panel-view`],
    ])('%s', async (_label, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, href)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(callsNamed(BUILDER)[0]).toMatchObject({ position: 'inline', append: 'last' })
      // The anchor is not a selector but **the element of that moment**.
      expect(callsNamed(BUILDER)[0].anchor).toBe(leftActions())

      // The button comes after Save (at the end of the button box). Nothing is attached in the editor's area (where
      // CodeMirror is): the dialog is inside the button's shadow.
      expect(leftActions().lastElementChild).toBe(lastShadow(BUILDER).shadowHost)
      expect(editorArea().querySelector(BUILDER)).toBeNull()
      expect(hostCount(BUILDER)).toBe(1)
      expect(hostCount(OLD_TOGGLE)).toBe(0)
    })

    it('does not attach again once attached, as passes go by or the URL changes within the editor', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      await tick(4)
      await visit(gate, NATIVE_EDITOR_DEEP, NATIVE_EDITOR)
      await tick(4)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(lastShadow(BUILDER).remove).not.toHaveBeenCalled()
    })

    it('attaches on the next pass when the editor is drawn after the gate was called', async () => {
      const gate = await loadIsolated()

      await visit(gate, MONGO)
      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()

      document.body.innerHTML = editorHtml()
      await tick()

      expect(hostCount(BUILDER)).toBe(1)
    })

    it('onMount passes its own host, by which the button (EditorBuilderButton) knows when its loop ends, and the quick query button comes after it', async () => {
      // The third argument of onMount is the shadow host (WXT: `options.onMount(uiContainer, shadow, shadowHost)`). The
      // React root is replaced with a fake, and only what is rendered (the element's type and props) is checked.
      const created: { render: ReturnType<typeof vi.fn> }[] = []

      vi.doMock('react-dom/client', () => ({
        createRoot: () => {
          const root = { render: vi.fn(), unmount: vi.fn() }
          created.push(root)
          return root
        },
      }))

      try {
        const gate = await loadIsolated()
        document.body.innerHTML = editorHtml()

        await visit(gate, NATIVE_EDITOR)

        const hostElement = document.createElement(BUILDER)
        callsNamed(BUILDER)[0].onMount(document.createElement('div'), null, hostElement)

        // One row (`.editor-actions`) with the builder button and then the quick query button (2026-10-23: attached
        // separately, the two hosts came in a different order each time and the buttons swapped places). Each is turned
        // off in the popup, and with both off the whole host is hidden (2026-12-20, ui/Feature.tsx).
        const host = created[0]?.render.mock.calls[0]?.[0]
        const row = host.props.children
        const [builderFeature, quickQueryFeature] = row.props.children
        const builder = builderFeature.props.children
        const quickQuery = quickQueryFeature.props.children

        expect(host.type.name).toBe('FeatureHost')
        expect(host.props.features).toEqual(['firestore/query/editor-builder', 'firestore/query/quick-query'])
        expect(builderFeature.props.id).toBe('firestore/query/editor-builder')
        expect(quickQueryFeature.props.id).toBe('firestore/query/quick-query')
        expect(created).toHaveLength(1)
        expect(row.props.className).toBe('editor-actions')
        expect(builder.type.name).toBe('EditorBuilderButton')
        expect(builder.props.host).toBe(hostElement)
        expect(quickQuery.type.name).toBe('QuickQueryButton')
        expect(quickQuery.props.surface).toBe('editor')
      } finally {
        vi.doUnmock('react-dom/client')
      }
    })
  })

  describe('does not attach without the button box', () => {
    it('does not attach without the button box (it was renamed), even if the editor area exists', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml().replaceAll(
        'fire-explorer-card-left-actions',
        'fire-explorer-card-start-actions',
      )

      await visit(gate, NATIVE_EDITOR)
      await tick(2)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(hostCount(BUILDER)).toBe(0)
    })

    it('is removed when the button box disappears after attaching, and attaches again when it returns', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      const first = lastShadow(BUILDER)

      leftActions().remove()
      await tick()

      expect(first.remove).toHaveBeenCalledTimes(1)
      expect(hostCount(BUILDER)).toBe(0)

      document
        .querySelector('f7e-single-panel-data-explorer .fire-card-action-bar')
        ?.prepend(document.createElement('fire-explorer-card-left-actions'))
      await tick()

      expect(hostCount(BUILDER)).toBe(1)
      expect(leftActions().lastElementChild).toBe(lastShadow(BUILDER).shadowHost)
    })
  })

  describe('the dialog opens only on a press, with real React (the default screen of the console is not changed)', () => {
    it('is closed when attached and opens on a press, and the dialog of a newly attached button is closed after the console redraws the editor', async () => {
      ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
      mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: unknown) => fakeShadow(options, true))

      const tracks = stubBackground()
      const gate = await loadIsolated()
      const flush = async (ms = 0) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms)
        })
      }
      const host = () => lastShadow(BUILDER).shadowHost
      const openButton = () => host().querySelector<HTMLButtonElement>('button.editor-builder-open')
      const dialog = () => host().querySelector<HTMLDialogElement>('dialog')
      const codeMirror = () => document.querySelector<HTMLElement>('fire-explorer-card-editor fire-code-mirror')

      try {
        // The view toggle of the Native Data tab. The dialect is decided by this (and the last run), not by the
        // editor's text (fourth version).
        document.body.innerHTML = `<mat-button-toggle-group></mat-button-toggle-group>${editorHtml()}`
        setUrl(NATIVE_EDITOR)
        await act(async () => {
          await gate(null, url(NATIVE_EDITOR), ctx)
        })
        await flush()

        expect(openButton()?.textContent).toBe('Query builder')
        expect(openButton()?.getAttribute('aria-expanded')).toBe('false')
        expect(dialog()?.open).toBe(false)
        expect(host().querySelector('.editor-builder')).toBeNull()

        // It does not open by itself as passes go by, and it does not cover the editor.
        await flush(1_500)
        expect(dialog()?.open).toBe(false)
        expect(codeMirror()?.style.display).toBe('')

        await act(async () => {
          openButton()?.click()
        })
        await flush()

        expect(openButton()?.getAttribute('aria-expanded')).toBe('true')
        expect(dialog()?.open).toBe(true)
        expect(host().querySelector('.editor-builder')).not.toBeNull()
        expect(codeMirror()?.style.display).toBe('')

        // The database changed: the console redraws the whole editor (new elements). The dialog that was open goes away
        // with the old host.
        document.body.innerHTML = editorHtml()
        setUrl(MONGO)
        await flush(500)

        expect(callsNamed(BUILDER)).toHaveLength(2)
        expect(hostCount(BUILDER)).toBe(1)
        expect(openButton()?.getAttribute('aria-expanded')).toBe('false')
        expect(dialog()?.open).toBe(false)
        expect(host().querySelector('.editor-builder')).toBeNull()
        expect(await fakeBrowser.storage.local.get()).toEqual({})
        // It was opened only by the one press.
        const views = tracks.filter((track) => track.event === 'ui_view' && track.props.ui === 'editor_builder')
        expect(views.map((track) => track.props)).toEqual([
          { ui: 'editor_builder', screen: 'firestore_editor', ...LANG },
        ])
      } finally {
        setUrl(RULES_TAB)
        await flush(1_000)
      }
    })
  })

  describe('does not attach outside the editor', () => {
    it('Standard Panel view: the same tag name outside the editor does not count, and it keeps watching because this is the Data tab', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = STANDARD_PANEL_HTML

      await visit(gate, STANDARD_PANEL)
      await tick(4)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(1)
    })

    it('neither attaches nor starts the loop outside the Data tab, even if the editor DOM exists', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, RULES_TAB)
      await tick(2)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('attaches again in the new place when the console redraws', () => {
    it('removes the old one and attaches in the new place when the whole editor is redrawn (database switch)', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      const old = lastShadow(BUILDER)

      document.body.innerHTML = editorHtml()
      expect(old.shadowHost.isConnected).toBe(false)

      setUrl(MONGO)
      await tick()

      // The old React root is taken down too: the button's loop stops and a dialog that was open goes away.
      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(callsNamed(BUILDER)).toHaveLength(2)
      expect(callsNamed(BUILDER)[1].anchor).toBe(leftActions())
      expect(leftActions().lastElementChild).toBe(lastShadow(BUILDER).shadowHost)
      expect(hostCount(BUILDER)).toBe(1)
    })

    it('attaches again in the new box when only the button row is redrawn', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      const old = lastShadow(BUILDER)

      leftActions().replaceWith(document.createElement('fire-explorer-card-left-actions'))
      await tick()

      expect(callsNamed(BUILDER)).toHaveLength(2)
      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(leftActions().lastElementChild).toBe(lastShadow(BUILDER).shadowHost)
    })

    it('is removed when the editor is gone and the host is detached, even before a new editor arrives', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      const old = lastShadow(BUILDER)

      document.body.innerHTML = STANDARD_PANEL_HTML
      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      await tick(3)
      expect(old.remove).toHaveBeenCalledTimes(1)
    })

    it('asks the anchor whether it is already attached, so it attaches in the new place even if the old host remains next to a new editor', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      const old = lastShadow(BUILDER)

      // The console drew the new editor in front and has not removed the old one yet, so the old host is still in the
      // document.
      document.body.insertAdjacentHTML('afterbegin', editorHtml())
      expect(old.shadowHost.isConnected).toBe(true)
      await tick()

      expect(callsNamed(BUILDER)).toHaveLength(2)
      expect(callsNamed(BUILDER)[1].anchor).toBe(leftActions())
      expect(leftActions().lastElementChild).toBe(lastShadow(BUILDER).shadowHost)
      // There is only one button. With two, two dialogs would edit the same session.
      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(hostCount(BUILDER)).toBe(1)
    })
  })

  describe('is removed and stops when the Data tab is left', () => {
    it('removes it at once when the gate is called with the URL being navigated to, and the loop exits on the next tick', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      await visit(gate, RULES_TAB, NATIVE_EDITOR)

      expect(lastShadow(BUILDER).remove).toHaveBeenCalledTimes(1)
      expect(hostCount(BUILDER)).toBe(0)

      await tick()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop stops and removes it when the content script context is invalidated', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)

      ctx.isInvalid = true
      await tick()

      expect(lastShadow(BUILDER).remove).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop starts again and attaches on returning to the Data tab after stopping', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      await visit(gate, RULES_TAB, NATIVE_EDITOR)
      await tick()

      await visit(gate, NATIVE_EDITOR, RULES_TAB)

      expect(callsNamed(BUILDER)).toHaveLength(2)
      expect(hostCount(BUILDER)).toBe(1)
    })
  })

  describe('there is one loop', () => {
    it('does not attach twice when the gate is called repeatedly within the Data tab', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      setUrl(NATIVE_EDITOR)
      await gate(null, url(NATIVE_EDITOR), ctx)
      await gate(url(NATIVE_EDITOR), url(NATIVE_EDITOR), ctx)
      await vi.advanceTimersByTimeAsync(0)
      await tick(3)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('the gate does not wait for the loop', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = STANDARD_PANEL_HTML
      setUrl(STANDARD_PANEL)

      let settled = false
      const promise = gate(null, url(STANDARD_PANEL), ctx).then(() => {
        settled = true
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)

      await promise
    })
  })

  describe('the check again right before mounting (regression)', () => {
    function holdNextShadow() {
      let release!: () => void

      mocks.createShadowRootUi.mockImplementationOnce(async (_ctx: unknown, options: unknown) => {
        await new Promise<void>((resolve) => {
          release = resolve
        })

        return fakeShadow(options)
      })

      return () => release()
    }

    it('calls remove instead of mount when the Data tab was left while waiting for createShadowRootUi', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()
      const release = holdNextShadow()

      await visit(gate, NATIVE_EDITOR)

      setUrl(RULES_TAB)
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(lastShadow(BUILDER).mount).not.toHaveBeenCalled()
      expect(lastShadow(BUILDER).remove).toHaveBeenCalledTimes(1)
      expect(hostCount(BUILDER)).toBe(0)
    })

    it('does not mount when the place was discarded while waiting for createShadowRootUi, and attaches in the new place on the next pass', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()
      const release = holdNextShadow()

      await visit(gate, NATIVE_EDITOR)

      document.body.innerHTML = editorHtml()
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadowsNamed(BUILDER)[0]?.mount).not.toHaveBeenCalled()
      expect(shadowsNamed(BUILDER)[0]?.remove).toHaveBeenCalledTimes(1)

      await tick()

      expect(leftActions().lastElementChild).toBe(lastShadow(BUILDER).shadowHost)
      expect(hostCount(BUILDER)).toBe(1)
    })
  })

  describe('failure', () => {
    it('the gate does not throw when createShadowRootUi throws, and it attaches on the next URL change', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      mocks.createShadowRootUi.mockImplementationOnce(async () => {
        throw new Error('boom')
      })

      setUrl(NATIVE_EDITOR)
      await expect(gate(null, url(NATIVE_EDITOR), ctx)).resolves.toBeUndefined()
      await vi.advanceTimersByTimeAsync(0)

      expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))

      await visit(gate, NATIVE_EDITOR_DEEP, NATIVE_EDITOR)
      await tick()

      expect(hostCount(BUILDER)).toBe(1)
    })
  })
})
