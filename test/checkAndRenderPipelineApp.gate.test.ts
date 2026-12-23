/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// **This is a regression test.** The gate that attaches Export to the query editor of the Firestore Enterprise edition
// (checkAndRenderFirestorePipelineApp, 2026-09-24). What was measured in the real console that day is the premise of
// this file (`firexport-test`, Chrome 153, Korean console; Native mode database `enerprise-mode`, MongoDB-compatible
// database `enter-mongo`).
//
// - The editor is `f7e-single-panel-data-explorer`, and the result title `h2.title` ("Query results") is in the
//   `.fire-canvas-bar-container` inside it. The Standard edition does not have this element: the query builder is
//   `f7e-query-view` (which has an `h2.title` too), and the Panel view is `f7e-multiple-panel-data-viewer`. **So the
//   only anchor is the title scoped to the editor.**
// - **The URL cannot tell.** The Native editor has `?view=editor-view`, but the MongoDB-compatible editor has no view
//   (`…/data`, `…/data/~2Fabc`) or one carried over from switching databases (`view=panel-view`, `editor-view`, and
//   even `view=query-view&scopeName=…&query=…` when coming from the Standard query builder). So the gate looks at the
//   DOM every 500ms while on the Data tab.
// - **When the database changes, the console redraws the whole editor**, and our host is detached with it. The loop
//   must attach again at the new title.
//
// The structure follows checkAndRender.gate.test.ts (for why the mock target is not '#imports', vi.resetModules +
// dynamic import, happyDOM.setURL and fake timers, see the header comment of that file). **One difference:** the fakes
// in the other gate tests create nothing in the DOM, but this gate is a loop that asks the DOM "is our host right after
// the title", so the fake **must insert the host after the title** like the real one. The way it inserts is copied from
// WXT (`mountUi` in node_modules/wxt/dist/utils/content-script-ui/shared.mjs: `append: 'after'` is
// `anchor.parentElement?.insertBefore(root, anchor.nextElementSibling)`; `remove` in shadow-root.mjs is
// `shadowHost.remove()`; the host's tag name is `name`).
//
// **What this does not prove:** whether it attaches in the real console, whether the editor still has this shape, and
// whether Angular inserts something else after the title can only be seen in a browser. The DOM here is a reduced model
// of what was measured.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

type FakeShadow = {
  shadowHost: HTMLElement
  mount: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
}

/** The fake shadows returned by createShadowRootUi, in the order of the calls. */
let shadows: FakeShadow[]

function shadowAt(index: number) {
  const shadow = shadows[index]

  if (!shadow) {
    throw new Error(`no shadow at ${index}`)
  }

  return shadow
}

function optionsAt(index: number) {
  return mocks.createShadowRootUi.mock.calls.at(index)?.[1] as any
}

/** The same resolution as WXT's getAnchor: selector, function, element. */
function resolveAnchor(anchor: unknown): Element | null {
  const resolved = typeof anchor === 'function' ? anchor() : anchor

  if (typeof resolved === 'string') {
    return document.querySelector(resolved)
  }

  return resolved instanceof Element ? resolved : null
}

/**
 * Like the real createShadowRootUi, creates a host with the tag `name` and inserts it right after the anchor on mount.
 */
function fakeShadow(options: any): FakeShadow {
  const shadowHost = document.createElement(options.name)

  const shadow: FakeShadow = {
    shadowHost,
    mount: vi.fn(() => {
      const anchor = resolveAnchor(options.anchor)

      if (anchor === null) {
        throw new Error('Failed to mount content script UI: could not find anchor element')
      }

      if (options.append !== 'after') {
        throw new Error(`this fake only imitates append: 'after' (received: ${String(options.append)})`)
      }

      anchor.parentElement?.insertBefore(shadowHost, anchor.nextElementSibling)
    }),
    remove: vi.fn(() => {
      shadowHost.remove()
    }),
  }

  shadows.push(shadow)

  return shadow
}

/** The gate passes ctx to createShadowRootUi, and the loop reads only `ctx.isInvalid`. */
let ctx: any

const PROJECT = 'https://console.firebase.google.com/project/firexport-test/firestore/databases'
const NATIVE = `${PROJECT}/enerprise-mode/data`
const MONGO = `${PROJECT}/enter-mongo/data`
const STANDARD = `${PROJECT}/-default-/data`

const NATIVE_EDITOR = `${NATIVE}?view=editor-view`
const NATIVE_EDITOR_DEEP = `${NATIVE}/~2Ffx_basic?view=editor-view`
const STANDARD_PANEL = `${STANDARD}/~2Fusers`
const STANDARD_QUERY = `${STANDARD}/~2Fbigcoll?view=query-view&scopeType=collection&scopeName=%2Fbigcoll&query=1%7CLIM%7C3%2F100`
const RULES_TAB = `${PROJECT}/-default-/rules`

/**
 * One editor (reduced from what was measured). Every call gives **new elements**, so it acts as "an editor newly drawn
 * by the console".
 */
function editorHtml(identity = ' 문서 이름 ') {
  return (
    '<f7e-single-panel-data-explorer>' +
    '<fire-canvas-bar><div class="fire-canvas-bar-container">' +
    '<h2 class="title">쿼리 결과</h2>' +
    '<span fire-canvas-bar-right=""><button type="button">열</button></span>' +
    '</div></fire-canvas-bar>' +
    '<f7e-data-table><table class="mat-mdc-table"><thead><tr>' +
    `<th class="mat-column-fbc_6">${identity}</th><th class="mat-column-field_name"> name </th>` +
    '<th class="mat-column-action"><span class="cdk-visually-hidden">작업</span></th>' +
    '</tr></thead><tbody></tbody></table></f7e-data-table>' +
    '<mat-paginator><div class="mat-mdc-paginator-range-label">1~50/120</div></mat-paginator>' +
    '</f7e-single-panel-data-explorer>'
  )
}

const FEATURE_BAR = '<h2 class="fire-feature-bar-title">Cloud Firestore</h2>'

/** The Standard Panel view. Measured (2026-09-01): it has no `h2.title`, only the view toggle row. */
const STANDARD_PANEL_HTML =
  `${FEATURE_BAR}<f7e-multiple-panel-data-viewer>` +
  '<div class="fire-canvas-bar-container"><div class="fire-canvas-bar-right">' +
  '<mat-button-toggle-group><mat-button-toggle>패널 뷰</mat-button-toggle><mat-button-toggle>쿼리 빌더</mat-button-toggle></mat-button-toggle-group>' +
  '</div></div>' +
  '<f7e-panel></f7e-panel></f7e-multiple-panel-data-viewer>'

/**
 * The Standard query builder. **It has its own `h2.title`**: without narrowing the scope, the gate would attach here.
 */
const STANDARD_QUERY_HTML =
  `${FEATURE_BAR}<f7e-query-view><f7e-query-builder><div class="query-form-actions"></div></f7e-query-builder>` +
  '<div class="fire-canvas-bar-container"><h2 class="title">쿼리 결과</h2></div></f7e-query-view>'

function editorTitle(): Element {
  const title = document.querySelector('f7e-single-panel-data-explorer h2.title')

  if (!title) {
    throw new Error('the editor title is not in the DOM')
  }

  return title
}

function hostCount() {
  return document.querySelectorAll('firexport-firestore-pipeline-app').length
}

function url(href: string) {
  return new URL(href)
}

/** Moves happy-dom's location. The loop reads location.href, not an argument. */
function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

async function loadIsolated() {
  vi.resetModules()

  const { checkAndRenderFirestorePipelineApp } = await import('../entrypoints/app.content/firestore/checkAndRender')

  return checkAndRenderFirestorePipelineApp
}

type Gate = Awaited<ReturnType<typeof loadIsolated>>

/**
 * Moves the URL and calls the gate with it. The gate **does not wait** for its loop and finishes at once, so the loop's
 * first pass (including the await of createShadowRootUi) is completed by flushing the microtasks once.
 */
async function visit(gate: Gate, href: string, from: string | null = null) {
  setUrl(href)
  await gate(from === null ? null : url(from), url(href), ctx)
  await vi.advanceTimersByTimeAsync(0)
}

/** One pass of the loop (500ms). */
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
  // Ends the loop: outside the Data tab it exits on the next pass. Each case has a new module, so no state leaks, but
  // the timers are cleaned up.
  setUrl(RULES_TAB)
  await vi.advanceTimersByTimeAsync(1_000)

  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('checkAndRenderFirestorePipelineApp', () => {
  describe('attaches right after the editor title, whatever view the URL has', () => {
    it.each([
      ['Native editor (view=editor-view)', NATIVE_EDITOR],
      ['path with a collection selected in the Native editor', NATIVE_EDITOR_DEEP],
      ['MongoDB-compatible editor (no view)', MONGO],
      ['MongoDB-compatible editor (with a path and no view)', `${MONGO}/~2Fabc`],
      ['editor with view=panel-view left over from switching databases in the Panel view', `${MONGO}?view=panel-view`],
      [
        'editor with view=query-view&scopeName=…&query=… left over from switching in the Standard query builder',
        `${NATIVE}/~2Fbigcoll?view=query-view&scopeType=collection&scopeName=%2Fbigcoll&query=1%7CLIM%7C3%2F100`,
      ],
    ])('%s', async (_label, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = FEATURE_BAR + editorHtml()

      await visit(gate, href)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(mocks.createShadowRootUi).toHaveBeenCalledWith(
        ctx,
        expect.objectContaining({
          name: 'firexport-firestore-pipeline-app',
          position: 'inline',
          append: 'after',
        }),
      )
      // The anchor is not a selector but **the title element of that moment**, the very one the loop found.
      expect(optionsAt(0).anchor).toBe(editorTitle())
      expect(shadowAt(0).mount).toHaveBeenCalledTimes(1)

      expect(editorTitle().nextElementSibling?.tagName.toLowerCase()).toBe('firexport-firestore-pipeline-app')
      expect(hostCount()).toBe(1)
    })

    it('does not attach again once attached, as passes go by or the URL changes within the editor', async () => {
      // When moving around within the editor (clicking a collection in the explorer, running the query again) the title
      // stays the same (measured: a mark put on it remained).
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      await tick(4)
      await visit(gate, NATIVE_EDITOR_DEEP, NATIVE_EDITOR)
      await tick(4)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(shadowAt(0).remove).not.toHaveBeenCalled()
      expect(hostCount()).toBe(1)
    })

    it('attaches on the next pass when the editor is drawn after the gate was called (without a URL notification)', async () => {
      // When the database changes, the URL notification can come before the new editor (measured). The loop picks up an
      // editor that did not exist at the time of the notification.
      const gate = await loadIsolated()
      document.body.innerHTML = STANDARD_QUERY_HTML

      await visit(gate, STANDARD_QUERY)
      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()

      document.body.innerHTML = FEATURE_BAR + editorHtml()
      await tick()

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(optionsAt(0).anchor).toBe(editorTitle())
      expect(editorTitle().nextElementSibling).toBe(shadowAt(0).shadowHost)
    })
  })

  describe('does not attach on Standard screens: only a title scoped to the editor counts', () => {
    it.each([
      ['Standard Panel view (f7e-multiple-panel-data-viewer)', STANDARD_PANEL, STANDARD_PANEL_HTML],
      ['Standard query builder (f7e-query-view, with its own h2.title)', STANDARD_QUERY, STANDARD_QUERY_HTML],
    ])('%s', async (_label, href, html) => {
      const gate = await loadIsolated()
      document.body.innerHTML = html

      await visit(gate, href)
      await tick(4)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(hostCount()).toBe(0)
      // This is the Data tab, so the loop keeps watching: it must attach when an editor appears.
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

  describe('attaches again at the new title when the console redraws the editor on a database change', () => {
    it('removes the old shadow and attaches after the new title when the editor is swapped within one pass', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      const oldTitle = editorTitle()

      // The whole editor is new. The old host is detached from the document with the old editor.
      document.body.innerHTML = editorHtml(' __id ')
      expect(shadowAt(0).shadowHost.isConnected).toBe(false)

      setUrl(MONGO)
      await tick()

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(optionsAt(1).anchor).toBe(editorTitle())
      expect(optionsAt(1).anchor).not.toBe(oldTitle)
      // The old React root is taken down too (removePipelineShadow).
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(shadowAt(1).mount).toHaveBeenCalledTimes(1)
      expect(editorTitle().nextElementSibling).toBe(shadowAt(1).shadowHost)
      expect(hostCount()).toBe(1)
    })

    it('handles an editor that is briefly empty and drawn again: removed while empty, attached once drawn', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)

      document.body.innerHTML = FEATURE_BAR
      await tick()
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)

      document.body.innerHTML = FEATURE_BAR + editorHtml(' __id ')
      await tick()

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadowAt(1).mount).toHaveBeenCalledTimes(1)
      // An old shadow that was already removed is not removed again.
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })
  })

  describe('detached host', () => {
    it('is removed when there is no title and the host is detached from the document, and the loop keeps running because this is the Data tab', async () => {
      // Moved from the editor to the Panel view of a Standard database (the URL may still have view=editor-view, as
      // measured).
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)

      document.body.innerHTML = STANDARD_PANEL_HTML
      setUrl(`${STANDARD}?view=editor-view`)
      await tick()

      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      await tick(3)
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    })

    it('is left alone when only the title is gone and the host is still attached', async () => {
      // The condition for removing is that the console has already detached it (shadowHost.isConnected === false). We
      // do not detach something that is still attached.
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)

      editorTitle().remove()
      expect(shadowAt(0).shadowHost.isConnected).toBe(true)
      await tick(2)

      expect(shadowAt(0).remove).not.toHaveBeenCalled()
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    })
  })

  describe('is removed and stops when the Data tab is left', () => {
    it('removes it at once when the gate is called with the URL being navigated to, and the loop exits on the next tick', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)

      await visit(gate, RULES_TAB, NATIVE_EDITOR)
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)

      await tick()
      expect(vi.getTimerCount()).toBe(0)

      // The loop has stopped: it no longer attaches, even though the editor DOM is still there.
      await tick(4)
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
    })

    it('the loop looks at location by itself, removes the host and stops, even if the gate is not called', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)

      setUrl(RULES_TAB)
      await tick()

      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop starts again and attaches on returning to the Data tab after stopping', async () => {
      // isWatchingPipeline is released when it stops (finally). Otherwise it would never attach again in a tab that was
      // left once.
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)
      await visit(gate, RULES_TAB, NATIVE_EDITOR)
      await tick()
      expect(vi.getTimerCount()).toBe(0)

      await visit(gate, NATIVE_EDITOR, RULES_TAB)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadowAt(1).mount).toHaveBeenCalledTimes(1)
      expect(editorTitle().nextElementSibling).toBe(shadowAt(1).shadowHost)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('the loop stops and removes it when the content script context is invalidated', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      await visit(gate, NATIVE_EDITOR)

      ctx.isInvalid = true
      await tick()

      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('there is one loop (isWatchingPipeline)', () => {
    it('does not start a second loop when the gate is called repeatedly within the Data tab', async () => {
      // With two loops, both would see "no host yet" (createShadowRootUi of the first pass is still being awaited) and
      // attach twice.
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()

      setUrl(NATIVE_EDITOR)
      await gate(null, url(NATIVE_EDITOR), ctx)
      await gate(url(NATIVE_EDITOR), url(NATIVE_EDITOR), ctx)
      setUrl(NATIVE_EDITOR_DEEP)
      await gate(url(NATIVE_EDITOR), url(NATIVE_EDITOR_DEEP), ctx)
      await vi.advanceTimersByTimeAsync(0)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      await tick(3)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)
      expect(hostCount()).toBe(1)
    })

    it('the gate does not wait for the loop: it resolves without delay however long the Data tab stays open', async () => {
      // It sits with the other gates in the entry point's Promise.all. If it waited here, the handling of each URL
      // change would never finish.
      const gate = await loadIsolated()
      document.body.innerHTML = STANDARD_PANEL_HTML
      setUrl(STANDARD_PANEL)

      let settled = false
      const promise = gate(null, url(STANDARD_PANEL), ctx).then(() => {
        settled = true
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)
      expect(vi.getTimerCount()).toBe(1)

      await promise
    })
  })

  describe('the check again right before mounting (regression)', () => {
    // createShadowRootUi is awaited too. If the tab was left or the console discarded that title in the meantime,
    // nothing is attached: the same place and the same reason as "checks the URL again right before mounting" in the
    // other gates.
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
      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)

      setUrl(RULES_TAB)
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadowAt(0).mount).not.toHaveBeenCalled()
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
    })

    it('does not mount when the title was discarded while waiting for createShadowRootUi, and attaches at the new title on the next pass', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = editorHtml()
      const release = holdNextShadow()

      await visit(gate, NATIVE_EDITOR)

      document.body.innerHTML = editorHtml(' __id ')
      setUrl(MONGO)
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadowAt(0).mount).not.toHaveBeenCalled()
      expect(shadowAt(0).remove).toHaveBeenCalledTimes(1)

      await tick()

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(optionsAt(1).anchor).toBe(editorTitle())
      expect(shadowAt(1).mount).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })
  })

  describe('failure', () => {
    it('the gate does not throw when createShadowRootUi throws but swallows it with console.log, and attaches on the next URL change', async () => {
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
      expect(hostCount()).toBe(0)

      await visit(gate, NATIVE_EDITOR_DEEP, NATIVE_EDITOR)
      await tick()

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(2)
      expect(shadowAt(0).mount).toHaveBeenCalledTimes(1)
      expect(editorTitle().nextElementSibling).toBe(shadowAt(0).shadowHost)
    })
  })
})
