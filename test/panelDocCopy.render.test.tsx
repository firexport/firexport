/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { PanelDocCopy } from '../entrypoints/app.content/firestore/PanelDocCopy'
import { extendDocumentById, resetDocumentById } from '../entrypoints/app.content/firestore/store'
import { cachedDocuments } from './helpers/cache'
import { flushAsync, stubBackground } from './helpers/firestoreApp'
import type { TrackCall } from './helpers/firestoreApp'

// The copy icon in the document header of Panel view. The gate is covered by checkAndRenderPanelDoc.gate.test.ts, and
// the rules for reading the DOM by panelDoc.test.ts. This file covers the **behavior** with the two joined: which value
// is used (the cache or the screen), what goes into the clipboard, and which events fire.

const PROJECT = 'demo'
const DOC_URL = `https://console.firebase.google.com/project/${PROJECT}/firestore/databases/-default-/data/~2Fusers~2Fu1`
const CACHE_KEY = `projects/${PROJECT}/databases/(default)/documents/users/u1`

const TARGET = { path: 'users/u1', documentId: 'u1' }

/**
 * A document header + field panel. In the values on screen (= those used when there is no cache), the timestamp is the
 * text drawn by the console.
 */
function panelHtml({ documentId = 'u1' }: { documentId?: string } = {}) {
  return (
    `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>drive_document</mat-icon><span class="label">${documentId}</span></div>
      <div class="right-container"><button class="panel-actions-button"></button></div>
    </div></f7e-panel-header></f7e-panel>` +
    `<f7e-panel><div class="scroll-container">
      ${field('name', 'string', '"kim"')}
      ${field('joinedAt', 'timestamp', '2026년 1월 2일 오후 12시 4분 5초 UTC+9')}
    </div></f7e-panel>`
  )
}

/**
 * The collection panel before the document panels. It is needed to read the **path** the screen shows (readShownPath of
 * panelDoc.ts).
 */
function collectionPanelHtml(name: string) {
  return `<f7e-panel><f7e-panel-header><div class="panel-header">
      <div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label">${name}</span></div>
      <div class="right-container"></div>
    </div></f7e-panel-header></f7e-panel>`
}

function field(key: string, kind: string, leaf: string) {
  return `<fs-animate-change-classes><f7e-data-tree>
    <div class="database-node type-${kind}">
      <div class="database-node-click-target">
        <div class="database-key-value"><span class="database-key">${key}</span><span class="database-leaf-value">${leaf}</span></div>
        <div class="database-buttons"><div class="database-type"> (${kind}) </div></div>
      </div>
    </div>
  </f7e-data-tree></fs-animate-change-classes>`
}

let root: Root
let container: HTMLDivElement

function setUrl(href: string) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}

function stubClipboard() {
  const writeText = vi.fn(async (_text: string) => {})

  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

  return writeText
}

/** Records every type of message sent to the background. It is there to see that `getValidatedLicense` is not sent. */
function recordMessages(): string[] {
  const types: string[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any) => {
    types.push(String(message?.type))
    return false
  })

  return types
}

/**
 * The screen the console draws: a document header + field panel after a collection panel. The copy icon is attached
 * when this screen shows `users/u1`.
 */
function screenHtml({ documentId = 'u1' }: { documentId?: string } = {}) {
  return collectionPanelHtml('users') + panelHtml({ documentId })
}

async function renderCopy({ html = screenHtml() }: { html?: string } = {}) {
  document.body.innerHTML = html

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  await act(async () => {
    root.render(<PanelDocCopy target={TARGET} />)
  })
}

async function click() {
  await act(async () => {
    container.querySelector('button.panel-doc-copy')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })

  await flushAsync()
}

function copyEvents(calls: TrackCall[]) {
  return calls.filter((call) => call.event === 'copy')
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())
  setUrl(DOC_URL)
  resetDocumentById()
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  resetDocumentById()
})

describe('PanelDocCopy', () => {
  it('copies the intercepted network values, **the same values on the free plan too**', async () => {
    // This case is the very decision behind this feature (decided 2026-09-23): for one document in Panel view, the
    // values do not depend on the plan. The screen shows `2026년 1월 2일 …` (a Korean date), but ISO goes out.
    const trackCalls = stubBackground({ license: null })
    const writeText = stubClipboard()

    extendDocumentById(cachedDocuments({ [CACHE_KEY]: { name: 'kim', joinedAt: '2026-01-02T03:04:05Z' } }))

    await renderCopy()
    await click()

    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ name: 'kim', joinedAt: '2026-01-02T03:04:05Z' }, null, 2),
    )
    expect(copyEvents(trackCalls)[0]?.props).toMatchObject({
      plan: 'basic',
      screen: 'firestore_panel',
      format: 'json',
      success: true,
      source: 'cache',
      count_fields: 2,
    })
  })

  it('falls back to the values on screen when the cache is empty, and source measures how often', async () => {
    const trackCalls = stubBackground({ license: null })
    const writeText = stubClipboard()

    await renderCopy()
    await click()

    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ name: 'kim', joinedAt: '2026년 1월 2일 오후 12시 4분 5초 UTC+9' }, null, 2),
    )
    expect(copyEvents(trackCalls)[0]?.props).toMatchObject({ success: true, source: 'dom', count_fields: 2 })
  })

  it('with a license only plan differs; the values are the same', async () => {
    const trackCalls = stubBackground({ license: { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 } })
    const writeText = stubClipboard()

    extendDocumentById(cachedDocuments({ [CACHE_KEY]: { name: 'kim', joinedAt: '2026-01-02T03:04:05Z' } }))

    await renderCopy()
    await click()

    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ name: 'kim', joinedAt: '2026-01-02T03:04:05Z' }, null, 2),
    )
    expect(copyEvents(trackCalls)[0]?.props).toMatchObject({ plan: 'advanced', source: 'cache' })
  })

  it('does not call the LemonSqueezy validation (regression)', async () => {
    // `getValidatedLicense` really sends a request to LemonSqueezy. On this screen the control is mounted again on
    // every press of a document and there are several icons, so if it were called, one click would send several
    // validations. The license here is only an analytics property.
    const types = recordMessages()
    stubBackground({ license: null })
    stubClipboard()

    await renderCopy()
    await click()

    expect(types).toContain('getLicense')
    expect(types).not.toContain('getValidatedLicense')
  })

  it('sends no message on mounting alone, and reads only when pressed', async () => {
    const types = recordMessages()
    stubBackground({ license: null })
    stubClipboard()

    await renderCopy()
    await flushAsync()

    expect(types).toEqual([])
  })

  it('shows the "Copied by Firexport" toast for a moment when pressed, rather than announcing success with an alert', async () => {
    // **It says who did the copying** (since 2026-09-23). On this screen the inverse surface is the console's own way
    // of speaking, so without the name it would read as a notification from Firebase.
    stubBackground({ license: null })
    stubClipboard()
    vi.useFakeTimers()

    await renderCopy()

    const toast = () => container.querySelector('.copied-toast')
    const button = () => container.querySelector('button.panel-doc-copy')

    expect(toast()?.textContent).toBe('Copied byFirexport')
    expect(toast()?.querySelector('.name')?.textContent).toBe('Firexport')
    // The logo is an extension asset. An empty src means it was left out of web_accessible_resources, and the CSS then
    // hides its place (so no broken image icon is shown).
    expect(toast()?.querySelector<HTMLImageElement>('img.logo')?.getAttribute('src')).toMatch(/icon\/128\.png$/)
    // A screen reader reads only 'Copied by Firexport': the logo is decoration, so it is left out.
    expect(toast()?.querySelector('img.logo')?.getAttribute('aria-hidden')).toBe('true')
    // Closed before the press (it is visible only with `.open`).
    expect(toast()?.classList.contains('open')).toBe(false)
    expect(button()?.getAttribute('title')).toBe('Copy this document as JSON')

    await act(async () => {
      button()?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(toast()?.classList.contains('open')).toBe(true)
    // A screen reader reads it once too. Clicks must pass through, so pointer-events is in the CSS.
    expect(toast()?.getAttribute('role')).toBe('status')
    expect(button()?.getAttribute('title')).toBe('Copied by Firexport')
    expect(alert).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_900)
    })

    expect(toast()?.classList.contains('open')).toBe(false)
    expect(button()?.getAttribute('title')).toBe('Copy this document as JSON')

    vi.useRealTimers()
  })

  it('says so and stops when there is neither a field panel nor a cache', async () => {
    const trackCalls = stubBackground({ license: null })
    const writeText = stubClipboard()

    // A screen that has only the header, with the field panel not drawn yet.
    await renderCopy({
      html: `${collectionPanelHtml('users')}<f7e-panel><f7e-panel-header><div class="panel-header">
        <div class="left-container"><mat-icon>drive_document</mat-icon><span class="label">u1</span></div>
        <div class="right-container"></div>
      </div></f7e-panel-header></f7e-panel>`,
    })
    await click()

    expect(writeText).not.toHaveBeenCalled()
    expect(alert).toHaveBeenCalledExactlyOnceWith('Could not read this document — refresh the page and try again')
    expect(copyEvents(trackCalls)[0]?.props).toMatchObject({ success: false, failure_reason: 'no_fields_panel' })
  })

  describe('does not copy when the screen does not show exactly that path at the time of the press (2026-10-06)', () => {
    // The cache is looked up by the path the icon holds (`target.path`). If the screen shows something else and the
    // copy went out anyway, **a document that is not on screen** would end up in the clipboard: a silent data error.
    // Before 2026-10-06 the contract here was "even if the screen has changed to another document in the meantime, copy
    // the document if it is in the cache". It was reversed after measuring that Back in Panel view changes only the URL
    // and leaves the screen as it is.

    it('says so and does not copy, even with a cache, when the screen has changed to another document in the meantime', async () => {
      const trackCalls = stubBackground({ license: null })
      const writeText = stubClipboard()

      extendDocumentById(cachedDocuments({ [CACHE_KEY]: { name: 'kim' } }))

      await renderCopy({ html: screenHtml({ documentId: 'somethingElse' }) })
      await click()

      expect(writeText).not.toHaveBeenCalled()
      expect(alert).toHaveBeenCalledExactlyOnceWith('Could not read this document — refresh the page and try again')
      expect(copyEvents(trackCalls)[0]?.props).toMatchObject({ success: false, failure_reason: 'screen_mismatch' })
    })

    it('does not copy when the same ID of another collection is shown: only the label is the same (regression)', async () => {
      // The URL is users/u1 and the screen is profiles/u1, which happens when Back is pressed in Panel view. The label
      // is the same, so the cache of users/u1 used to be copied.
      const trackCalls = stubBackground({ license: null })
      const writeText = stubClipboard()

      extendDocumentById(cachedDocuments({ [CACHE_KEY]: { name: 'kim' } }))

      await renderCopy({ html: collectionPanelHtml('profiles') + panelHtml({ documentId: 'u1' }) })
      await click()

      expect(writeText).not.toHaveBeenCalled()
      expect(copyEvents(trackCalls)[0]?.props).toMatchObject({ success: false, failure_reason: 'screen_mismatch' })
    })

    it('copies as usual when the screen shows that path', async () => {
      const trackCalls = stubBackground({ license: null })
      const writeText = stubClipboard()

      extendDocumentById(cachedDocuments({ [CACHE_KEY]: { name: 'kim' } }))

      await renderCopy()
      await click()

      expect(writeText).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ name: 'kim' }, null, 2))
      expect(copyEvents(trackCalls)[0]?.props).toMatchObject({ success: true, source: 'cache' })
    })

    it('does not copy when there are console panels of an unknown shape: having nothing to compare is no reason to fall back to the cache', async () => {
      // The first header panel is a document: collections and documents do not alternate, so the path on screen cannot
      // be read. This is different from "there are no panels at all", as it was in the onboarding demo (removed on
      // 2026-11-23).
      const trackCalls = stubBackground({ license: null })
      const writeText = stubClipboard()

      extendDocumentById(cachedDocuments({ [CACHE_KEY]: { name: 'kim' } }))

      await renderCopy({ html: panelHtml() })
      await click()

      expect(writeText).not.toHaveBeenCalled()
      expect(copyEvents(trackCalls)[0]?.props).toMatchObject({ success: false, failure_reason: 'screen_mismatch' })
    })

    it('copies the cache as before when there are no console panels to compare with', async () => {
      const trackCalls = stubBackground({ license: null })
      const writeText = stubClipboard()

      extendDocumentById(cachedDocuments({ [CACHE_KEY]: { name: 'kim' } }))

      await renderCopy({ html: '<div class="mirror"></div>' })
      await click()

      expect(writeText).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ name: 'kim' }, null, 2))
      expect(copyEvents(trackCalls)[0]?.props).toMatchObject({ success: true, source: 'cache' })
    })
  })

  it('the click does not go up to the console header (regression)', async () => {
    // **A bug caught in the real console on 2026-09-23.** The header this icon sits in is itself a click target of the
    // console, so without stopping the bubbling, the console selects that document at the same moment as the copy and
    // changes the URL: the screen moved back one level and the icon was mounted again.
    stubBackground({ license: null })
    stubClipboard()

    await renderCopy()

    // INFO: The listener is on an **ancestor**. React keeps its listener on its own root container, so a listener on
    // the same element would not be blocked by stopPropagation (that takes stopImmediatePropagation). The console's
    // header listener is on an ancestor of our host too.
    const onAncestorClick = vi.fn()
    document.body.addEventListener('click', onAncestorClick)

    await click()

    expect(onAncestorClick).not.toHaveBeenCalled()

    document.body.removeEventListener('click', onAncestorClick)
  })

  it('says it failed when the clipboard is blocked, instead of pretending it was copied', async () => {
    const trackCalls = stubBackground({ license: null })
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          throw new Error('not focused')
        },
      },
      configurable: true,
    })
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await renderCopy()
    await click()

    expect(alert).toHaveBeenCalledExactlyOnceWith('fail to copy')
    expect(copyEvents(trackCalls)[0]?.props).toMatchObject({
      success: false,
      failure_reason: 'Error: clipboard write was rejected',
    })
  })
})
