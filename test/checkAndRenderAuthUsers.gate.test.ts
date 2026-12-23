/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import userDetailsButtonCss from '../entrypoints/app.content/auth/userDetailsButton.scss?inline'

// **regression test.** The gate that attaches the Export of Authentication > Users (checkAndRenderAuthUsersApp,
// 2026-09-29, the ninth). It has the same shape as the gate of the read meter tab
// (checkAndRenderReadMeterTab.gate.test.ts): while the URL is the users page, it looks at the place every 500ms and
// attaches our host if it is not there. It is the specification of new behavior, so all of it is regression.
//
// What is particular to this gate (measured 2026-09-29, Korean and English console, `firexport-test`):
// - The place is the action row in the header of the users card (`.fire-card-action-bar` inside `user-search-bar`),
//   **before the Refresh button** (`data-test-id="reload-user-button"`, `append: 'before'`). So it appears immediately
//   to the right of the console's `Add user`. The first case attaches to the untouched row of the real fixture
//   (test/fixtures/auth-users/users-page2.ko.html).
// - **The URL is the gate.** The tab bar of Authentication is the same `fire-feature-bar-tabs` as in Firestore, so the
//   last describe lays out the same DOM, changes only the URL, and checks that the two gates do not attach to each
//   other's pages.
// - "Already attached?" is asked on the anchor's parent with `:scope >`: when the console draws a new card, the host is
//   attached to the new row, and the old detached host is taken down together with its React root.
//
// The fake createShadowRootUi is copied from the test of the read meter tab gate, with `append: 'before'` added (WXT's
// `mountUi`: `anchor.parentElement.insertBefore(root, anchor)`). Since 2026-09-30 it uses `'last'` because of the card
// host (at the end of body); the row icon hosts no longer come from createShadowRootUi, so `'first'` is not used now.
// In shadow-root.mjs, `mount` calls onMount after attaching, and `remove` calls `shadowHost.remove()` after onRemove.
// Here onMount and onRemove are always called; instead, `react-dom/client` is replaced with a fake root, so the tests
// only look at what is drawn and whether the old root was taken down (the drawn screen is not this gate's concern).
//
// **What this does not prove:** that in the real console it attaches to that row and looks like a button (height,
// spacing, pill shape: `:host(firexport-auth-users-app)` in style.scss), that the console keeps that row in this shape,
// or that it draws the card anew after a visit to another Authentication tab or a project change (here we only see that
// the host is attached if it does). The DOM here is measured, or a model reduced from it.

const mocks = vi.hoisted(() => ({
  createShadowRootUi: vi.fn(),
  roots: [] as { element: any; render: ReturnType<typeof vi.fn>; unmount: ReturnType<typeof vi.fn> }[],
}))

vi.mock('wxt/utils/content-script-ui/shadow-root', () => ({
  createShadowRootUi: mocks.createShadowRootUi,
}))

vi.mock('react-dom/client', async () => {
  const { vi: hoistedVi } = await import('vitest')

  return {
    createRoot: () => {
      const root = {
        element: undefined as any,
        render: hoistedVi.fn((element: unknown) => {
          root.element = element
        }),
        unmount: hoistedVi.fn(),
      }

      mocks.roots.push(root)

      return root
    },
  }
})

type FakeShadow = {
  name: string
  shadowHost: HTMLElement
  mount: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  mounted: () => { root: (typeof mocks.roots)[number] } | undefined
}

const HOST = 'firexport-auth-users-app'
const ADD_USER = 'firexport-auth-add-user'
const METER_TAB = 'firexport-firestore-read-meter-tab'
const DETAILS = 'firexport-auth-user-details'
const CARD = 'firexport-auth-user-card'

let shadows: FakeShadow[]

function shadowsNamed(name: string): FakeShadow[] {
  return shadows.filter((shadow) => shadow.name === name)
}

function lastShadow(name = HOST): FakeShadow {
  const shadow = shadowsNamed(name).at(-1)

  if (!shadow) {
    throw new Error(`no shadow named ${name}`)
  }

  return shadow
}

function calls(name = HOST): any[] {
  return mocks.createShadowRootUi.mock.calls.map((call) => call[1]).filter((options) => options.name === name)
}

/**
 * Creates a host with the `name` tag like the real one. On mount it is inserted by WXT's placement rules and then
 * onMount is called; on remove, onRemove is called.
 */
function fakeShadow(options: any): FakeShadow {
  const shadowHost = document.createElement(options.name)
  let mounted: any

  const shadow: FakeShadow = {
    name: options.name,
    shadowHost,
    mount: vi.fn(() => {
      const anchor = options.anchor instanceof Element ? options.anchor : null

      if (anchor === null) {
        throw new Error('Failed to mount content script UI: could not find anchor element')
      }

      if (options.append === 'before') {
        anchor.parentElement?.insertBefore(shadowHost, anchor)
      } else if (options.append === 'after') {
        // 2026-10-12: the host of the import icon (right after the element that wraps `Add user`). WXT's `mountUi` does
        // the same as `anchor.after(root)`.
        anchor.after(shadowHost)
      } else if (options.append === 'first') {
        anchor.prepend(shadowHost)
      } else if (options.append === 'last') {
        anchor.append(shadowHost)
      } else {
        throw new Error(
          `this fake only imitates append: 'before' | 'after' | 'first' | 'last' (got: ${String(options.append)})`,
        )
      }

      const container = document.createElement('div')
      shadowHost.append(container)
      mounted = options.onMount(container, null, shadowHost)
    }),
    remove: vi.fn(() => {
      options.onRemove?.(mounted)
      shadowHost.remove()
    }),
    mounted: () => mounted,
  }

  shadows.push(shadow)

  return shadow
}

let ctx: any

const PROJECT = 'https://console.firebase.google.com/project/firexport-test'
const USERS = `${PROJECT}/authentication/users`
const USERS_HL = `${USERS}?hl=en`
const USERS_MULTI_ACCOUNT = 'https://console.firebase.google.com/u/1/project/firexport-test/authentication/users'
const PROVIDERS = `${PROJECT}/authentication/providers`
const SETTINGS = `${PROJECT}/authentication/settings`
const AUTH_ROOT = `${PROJECT}/authentication`
const FIRESTORE_DATA = `${PROJECT}/firestore/databases/-default-/data`
const FIRESTORE_DEEP = `${PROJECT}/firestore/databases/-default-/data/~2Fusers`
const OVERVIEW = `${PROJECT}/overview`

/**
 * The real fixture: the second page of the users page in the Korean console (search row + user table + paginator). Do
 * not edit it.
 */
function fixtureHtml(): string {
  return readFileSync(join(process.cwd(), 'test/fixtures/auth-users/users-page2.ko.html'), 'utf8')
}

/**
 * The action row in the header of the users card (search box · Add user · Refresh · ⋮), reduced from the measured one.
 * Every call gives new elements, so it serves as "a card the console drew anew".
 */
function searchBarHtml(): string {
  return (
    '<user-search-bar><fire-card-action-bar><div class="fire-card-action-bar on-grey-theme-container">' +
    '<fire-card-action-bar-primary-action><fire-search-bar><input type="search"></fire-search-bar></fire-card-action-bar-primary-action>' +
    '<div class="add-user"><button data-test-id="add-user-button" aria-label="사용자 추가">사용자 추가</button></div>' +
    '<button data-test-id="reload-user-button" aria-label="새로고침"><mat-icon>refresh</mat-icon></button>' +
    '<div class="menu-action"><button data-test-id="password-hash-button" aria-label="메뉴 열기"></button></div>' +
    '</div></fire-card-action-bar></user-search-bar>'
  )
}

/** The tab bar of the read meter tab gate test: Authentication uses the same `fire-feature-bar-tabs` (measured). */
function barHtml(labels = ['사용자', '로그인 방법', '템플릿', '사용량', '설정']): string {
  return (
    '<fire-feature-bar><h2 class="fire-feature-bar-title">Authentication</h2><fire-feature-bar-tabs><div>' +
    '<nav class="mat-mdc-tab-nav-bar" role="tablist"><div class="mat-mdc-tab-link-container"><div class="mat-mdc-tab-list">' +
    '<div class="mat-mdc-tab-links">' +
    labels.map((label) => `<a class="mat-mdc-tab-link">${label}</a>`).join('') +
    '</div></div></div></nav></div></fire-feature-bar-tabs></fire-feature-bar>'
  )
}

/** The **first** Refresh button in the document (the same selector as the gate). */
function reloadButton(): Element {
  const element = document.querySelector('user-search-bar [data-test-id="reload-user-button"]')

  if (!element) {
    throw new Error('no reload button')
  }

  return element
}

function hostCount(name = HOST): number {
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

  const module = await import('../entrypoints/app.content/auth/checkAndRender')

  return module.checkAndRenderAuthUsersApp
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

/** Holds the next createShadowRootUi: it returns the fake shadow only once the returned function is called. */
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

beforeEach(() => {
  vi.useFakeTimers()

  ctx = { isInvalid: false }
  shadows = []
  mocks.roots.length = 0
  mocks.createShadowRootUi.mockReset()
  mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: unknown) => fakeShadow(options))
})

afterEach(async () => {
  setUrl(OVERVIEW)
  await vi.advanceTimersByTimeAsync(1_000)

  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('isAuthUsersPage', () => {
  it.each([USERS, USERS_HL, USERS_MULTI_ACCOUNT])('is the users page of Authentication: %s', async (href) => {
    const { isAuthUsersPage } = await import('../entrypoints/app.content/auth/checkAndRender')

    expect(isAuthUsersPage(url(href))).toBe(true)
  })

  it.each([
    PROVIDERS,
    SETTINGS,
    AUTH_ROOT,
    FIRESTORE_DATA,
    FIRESTORE_DEEP,
    OVERVIEW,
    `${PROJECT}/authentication/usersX`,
    'https://example.com/project/p/authentication/users',
    'https://console.cloud.google.com/project/p/authentication/users',
    'https://console.firebase.google.com/project//authentication/users',
    'https://console.firebase.google.com/authentication/users',
  ])('is not: %s', async (href) => {
    const { isAuthUsersPage } = await import('../entrypoints/app.content/auth/checkAndRender')

    expect(isAuthUsersPage(url(href))).toBe(false)
  })
})

describe('checkAndRenderAuthUsersApp', () => {
  describe('on the users page, attaches right before the Refresh button of the action row', () => {
    it('in the row of the real fixture: immediately to the right of Add user and to the left of Refresh', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()

      await visit(gate, USERS)

      // Changed on purpose on 2026-09-30: the same gate now also attaches the user details card host with
      // createShadowRootUi (one, when there are rows). So the calls are counted by host name: there is still one Export
      // host. The icon hosts on the rows do not come from createShadowRootUi (see the describe below).
      expect(calls(HOST)).toHaveLength(1)
      expect(calls(DETAILS)).toHaveLength(0)
      expect(calls()[0]).toMatchObject({ name: HOST, position: 'inline', append: 'before' })
      // The anchor is not a selector but **the element of that moment**.
      expect(calls()[0].anchor).toBe(reloadButton())

      const host = lastShadow().shadowHost

      expect(host.nextElementSibling).toBe(reloadButton())
      expect(host.previousElementSibling?.querySelector('[data-test-id="add-user-button"]')).not.toBeNull()
      expect(host.parentElement?.classList.contains('fire-card-action-bar')).toBe(true)
      expect(host.closest('user-search-bar')).not.toBeNull()
      expect(hostCount()).toBe(1)
    })

    it.each([
      ['the language parameter (?hl=en)', USERS_HL],
      ['the multi-account prefix (/u/1/)', USERS_MULTI_ACCOUNT],
    ])('the page is the users page with %s too', async (_label, href) => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, href)

      expect(calls()).toHaveLength(1)
      expect(lastShadow().shadowHost.nextElementSibling).toBe(reloadButton())
      expect(hostCount()).toBe(1)
    })

    it('attaches on the next tick even when the row is drawn after the gate was called', async () => {
      const gate = await loadIsolated()

      await visit(gate, USERS)
      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      // The loop is running.
      expect(vi.getTimerCount()).toBe(1)

      document.body.innerHTML = searchBarHtml()
      await tick()

      expect(hostCount()).toBe(1)
      expect(lastShadow().shadowHost.nextElementSibling).toBe(reloadButton())
    })

    it('onMount draws AuthUsersApp and onRemove takes that root down', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)

      expect(mocks.roots).toHaveLength(1)
      // When everything is turned off in the popup, the whole host is hidden (2026-12-20, ui/Feature.tsx).
      expect(mocks.roots[0]?.element.type.name).toBe('FeatureHost')
      expect(mocks.roots[0]?.element.props.features).toEqual([
        'auth/users/export',
        'auth/users/auth-columns',
        'auth/users/auth-expand',
      ])
      expect(mocks.roots[0]?.element.props.children.type.name).toBe('AuthUsersApp')
      // It is drawn in `#root` inside the host.
      expect(mocks.roots[0]?.render).toHaveBeenCalledTimes(1)
      expect(lastShadow().shadowHost.querySelector('#root')).not.toBeNull()

      await visit(gate, PROVIDERS, USERS)

      expect(mocks.roots[0]?.unmount).toHaveBeenCalledTimes(1)
    })
  })

  describe('does not attach when the place is missing', () => {
    it.each([
      ['no action row (only the user table)', '<user-table><table><tbody></tbody></table></user-table>'],
      [
        'no Refresh button in the action row',
        '<user-search-bar><div class="fire-card-action-bar"><button data-test-id="add-user-button"></button></div></user-search-bar>',
      ],
      [
        'the Refresh button is outside the action row',
        '<div class="fire-card-action-bar"><button data-test-id="reload-user-button"></button></div>',
      ],
    ])('%s', async (_label, html) => {
      const gate = await loadIsolated()
      document.body.innerHTML = html

      await visit(gate, USERS)
      await tick(3)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(hostCount()).toBe(0)
      // The loop keeps running, waiting for the place.
      expect(vi.getTimerCount()).toBe(1)
    })
  })

  describe('does not attach again once attached', () => {
    it('there is one host and it stays the first one, through ticks and through URL changes within the users page', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)
      await tick(4)
      await visit(gate, USERS_HL, USERS)
      await tick(4)
      await visit(gate, USERS, USERS_HL)
      await tick(4)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(lastShadow().remove).not.toHaveBeenCalled()
      expect(mocks.roots[0]?.unmount).not.toHaveBeenCalled()
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('runs one loop and does not attach twice when the gate is called repeatedly', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      setUrl(USERS)
      await gate(null, url(USERS), ctx)
      await gate(url(USERS), url(USERS), ctx)
      await gate(url(USERS), url(USERS), ctx)
      await vi.advanceTimersByTimeAsync(0)
      await tick(3)

      expect(mocks.createShadowRootUi).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('the gate does not wait for the loop', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()
      setUrl(USERS)

      let settled = false
      const promise = gate(null, url(USERS), ctx).then(() => {
        settled = true
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)

      await promise
    })
  })

  describe('attaches again to the new row when the console redraws the card', () => {
    it('when the whole row is drawn anew, removes the old host (React root included) and attaches before Refresh in the new row', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)
      const old = lastShadow()

      document.body.innerHTML = searchBarHtml()
      expect(old.shadowHost.isConnected).toBe(false)

      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(reloadButton())
      expect(lastShadow().shadowHost.nextElementSibling).toBe(reloadButton())
      expect(lastShadow().mounted()?.root.unmount).not.toHaveBeenCalled()
      expect(hostCount()).toBe(1)
    })

    it("'already attached?' is asked on the anchor's parent: with an old host left next to the new row, it attaches to the new row and there is one host", async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)
      const old = lastShadow()

      // The console drew the new card in front and has not removed the old one yet: the old host is still in the
      // document.
      document.body.insertAdjacentHTML('afterbegin', searchBarHtml())
      expect(old.shadowHost.isConnected).toBe(true)
      await tick()

      expect(calls()).toHaveLength(2)
      expect(calls()[1].anchor).toBe(reloadButton())
      expect(lastShadow().shadowHost.nextElementSibling).toBe(reloadButton())
      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })

    it('removes the host when the row is gone and the host is detached, even before a new row comes, and the loop keeps running', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)
      const old = lastShadow()

      document.body.innerHTML = ''
      await tick()

      expect(old.remove).toHaveBeenCalledTimes(1)
      expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      document.body.innerHTML = searchBarHtml()
      await tick()

      expect(calls()).toHaveLength(2)
      expect(hostCount()).toBe(1)
    })
  })

  describe('removes the host and stops when the users page is left', () => {
    it('when the gate is called with the URL being moved to, removes the host at once and the loop exits on the next tick, even if the row is still there', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)
      await visit(gate, PROVIDERS, USERS)

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)

      await tick()
      expect(vi.getTimerCount()).toBe(0)
      expect(hostCount()).toBe(0)
      expect(calls()).toHaveLength(1)
    })

    it('the loop removes it and stops by itself when only the URL changes before the gate is called', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)

      setUrl(SETTINGS)
      await tick()

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop stops and removes it when the content script context is invalidated', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)

      ctx.isInvalid = true
      await tick()

      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('the loop starts again and attaches after leaving and coming back', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      await visit(gate, USERS)
      await visit(gate, PROVIDERS, USERS)
      await tick()

      await visit(gate, USERS, PROVIDERS)

      expect(calls()).toHaveLength(2)
      expect(hostCount()).toBe(1)
      expect(lastShadow().shadowHost.nextElementSibling).toBe(reloadButton())
      expect(vi.getTimerCount()).toBe(1)
    })
  })

  describe('the check again right before mounting', () => {
    it('if the users page was left while waiting for createShadowRootUi, removes instead of mounting', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()
      const release = holdNextShadow()

      await visit(gate, USERS)

      setUrl(PROVIDERS)
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(lastShadow().mount).not.toHaveBeenCalled()
      expect(lastShadow().remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(0)

      await tick()
      expect(vi.getTimerCount()).toBe(0)
      expect(hostCount()).toBe(0)
    })

    it('does not mount when that row was thrown away while waiting for createShadowRootUi, and attaches to the new row on the next tick', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()
      const release = holdNextShadow()

      await visit(gate, USERS)

      document.body.innerHTML = searchBarHtml()
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadows[0]?.mount).not.toHaveBeenCalled()
      expect(shadows[0]?.remove).toHaveBeenCalledTimes(1)

      await tick()

      expect(lastShadow().shadowHost.nextElementSibling).toBe(reloadButton())
      expect(hostCount()).toBe(1)
    })

    it('does not mount when a host appeared in that row while waiting for createShadowRootUi', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()
      const release = holdNextShadow()

      await visit(gate, USERS)

      reloadButton().before(document.createElement(HOST))
      release()
      await vi.advanceTimersByTimeAsync(0)

      expect(shadows[0]?.mount).not.toHaveBeenCalled()
      expect(shadows[0]?.remove).toHaveBeenCalledTimes(1)
      expect(hostCount()).toBe(1)
    })
  })

  describe('failure', () => {
    it('the gate does not throw when createShadowRootUi throws, and it attaches on the next URL change', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const gate = await loadIsolated()
      document.body.innerHTML = searchBarHtml()

      mocks.createShadowRootUi.mockImplementationOnce(async () => {
        throw new Error('boom')
      })

      setUrl(USERS)
      await expect(gate(null, url(USERS), ctx)).resolves.toBeUndefined()
      await vi.advanceTimersByTimeAsync(0)

      expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))
      expect(hostCount()).toBe(0)

      await visit(gate, USERS_HL, USERS)
      await tick()

      expect(hostCount()).toBe(1)
    })
  })
})

// **regression test.** The user details icon on each row (2026-09-30). The same gate also calls `ensureUserDetails` on
// every tick, which attaches one host, `firexport-auth-user-details`, at the **very front** of the actions cell
// (`td.cdk-column-actions`: `Copy UID`, `View more options`) of every row of the user table that has a uid cell
// (`position: 'inline'`, the anchor is that cell element, `append: 'first'`). While there are rows, the header cell
// (`thead th.cdk-column-actions`) gets an inline width of 120px, which is restored on leaving. When the console draws
// all the rows anew (a page change), the MutationObserver of the tbody attaches right away without waiting for the
// tick, and the old detached hosts are taken down together with their React roots. It is the specification of new
// behavior, so all of it is regression. The MutationObserver is happy-dom's own.
//
// **What this does not prove:** that in the real console the icon sits in the cell at its proper size, that 120px
// really widens the column (`table-layout: fixed`), that the console really swaps only the children of the tbody on a
// page change (if it replaced the whole tbody, all we know is from the code here: the tick starts observing the new
// tbody), and the content of the card (that belongs to UserDetails; here `react-dom/client` is a fake, so we only see
// what is drawn and for which row).
describe('the user details icon on each row and the card host', () => {
  const ROWS = 17
  const CELLS = 'user-table table > tbody > tr > td.cdk-column-actions'

  function actionCells(): Element[] {
    return [...document.querySelectorAll(CELLS)]
  }

  function tbody(): Element {
    const element = document.querySelector('user-table table > tbody')

    if (!element) {
      throw new Error('no tbody')
    }

    return element
  }

  function actionsHeader(): HTMLElement {
    const element = document.querySelector<HTMLElement>('user-table table > thead th.cdk-column-actions')

    if (!element) {
      throw new Error('no actions header')
    }

    return element
  }

  /**
   * The console's "next page": new elements cloned from the fixture rows (before our hosts are attached) with changed
   * uids. It must be called **before** attaching.
   */
  function nextPageRows(count = 5, prefix = 'q'): Element[] {
    return [...tbody().children].slice(0, count).map((row, index) => {
      const clone = row.cloneNode(true) as Element
      const uid = clone.querySelector('.cdk-column-uid .mat-cell-wrapper')

      if (uid) {
        uid.textContent = ` fx-seed-${prefix}${index} `
      }

      return clone
    })
  }

  function hostsIn(cell: Element): Element[] {
    return [...cell.querySelectorAll(`:scope > ${DETAILS}`)]
  }

  function detailHosts(): Element[] {
    return [...document.querySelectorAll(DETAILS)]
  }

  function detailRoots() {
    return mocks.roots.filter((root) => root.element?.type?.name === 'AuthUserDetailsButton')
  }

  function cardRoots() {
    return mocks.roots.filter((root) => root.element?.type?.name === 'AuthUserCard')
  }

  /**
   * Holds only the createShadowRootUi of the card host (the Export host goes through as usual). The returned function
   * releases it and lets one round run.
   */
  function holdCardShadow() {
    const releases: (() => void)[] = []

    mocks.createShadowRootUi.mockImplementation(async (_ctx: unknown, options: any) => {
      if (options.name === CARD) {
        await new Promise<void>((resolve) => {
          releases.push(resolve)
        })
      }

      return fakeShadow(options)
    })

    return async () => {
      for (const release of releases.splice(0)) {
        release()
      }

      await vi.advanceTimersByTimeAsync(0)
    }
  }

  it('the real fixture: one host in each of the 17 rows with a uid cell, as the first child of the actions cell, before the Copy UID button', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()
    const cells = actionCells()

    expect(cells).toHaveLength(ROWS)

    await visit(gate, USERS)

    for (const cell of cells) {
      expect(hostsIn(cell)).toHaveLength(1)
      expect(cell.firstElementChild?.tagName.toLowerCase()).toBe(DETAILS)
      expect(cell.firstElementChild?.nextElementSibling?.classList.contains('copy-button')).toBe(true)
    }

    expect(hostCount(DETAILS)).toBe(ROWS)
    // It is not attached to the actions column of the header.
    expect(actionsHeader().querySelector(DETAILS)).toBeNull()
  })

  it('the row hosts are not created with createShadowRootUi: the shadow has only the small sheet of the icon (<style>) and div.root', async () => {
    // Review of the same day, 2026-09-30: every call of createShadowRootUi fetches and includes the whole content
    // script stylesheet, and holds on to the host in order to remove it when the context ends. Called for each row,
    // that piles up with every page change.
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()

    await visit(gate, USERS)

    expect(calls(DETAILS)).toHaveLength(0)
    expect(detailHosts()).toHaveLength(ROWS)

    for (const host of detailHosts()) {
      const shadow = host.shadowRoot

      expect(shadow).not.toBeNull()
      expect(shadow?.mode).toBe('open')
      expect([...(shadow?.children ?? [])].map((child) => `${child.tagName.toLowerCase()}.${child.className}`)).toEqual(
        ['style.', 'div.root'],
      )
      expect(shadow?.querySelector('style')?.textContent).toBe(userDetailsButtonCss)
    }
  })

  it('draws AuthUserDetailsButton for each row (tr) in div.root, and on leaving takes that root down and removes the host', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()
    const rows = actionCells().map((cell) => cell.parentElement)

    await visit(gate, USERS)

    expect(detailRoots()).toHaveLength(ROWS)
    expect(detailRoots().map((root) => root.element.props.row)).toEqual(rows)

    for (const root of detailRoots()) {
      expect(root.render).toHaveBeenCalledTimes(1)
    }

    await visit(gate, PROVIDERS, USERS)

    for (const root of detailRoots()) {
      expect(root.unmount).toHaveBeenCalledTimes(1)
    }

    expect(hostCount(DETAILS)).toBe(0)
  })

  it('there is one card host: createShadowRootUi (inline, at the end of body) draws AuthUserCard, and leaving removes it', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()

    await visit(gate, USERS)
    await tick(3)

    expect(calls(CARD)).toHaveLength(1)
    expect(calls(CARD)[0]).toMatchObject({ name: CARD, position: 'inline', append: 'last' })
    expect(calls(CARD)[0].anchor).toBe(document.body)
    expect(hostCount(CARD)).toBe(1)
    expect(document.body.lastElementChild?.tagName.toLowerCase()).toBe(CARD)
    expect(cardRoots()).toHaveLength(1)
    expect(cardRoots()[0]?.render).toHaveBeenCalledTimes(1)

    await visit(gate, PROVIDERS, USERS)

    expect(hostCount(CARD)).toBe(0)
    expect(lastShadow(CARD).remove).toHaveBeenCalledTimes(1)
    expect(cardRoots()[0]?.unmount).toHaveBeenCalledTimes(1)
  })

  it('without rows the card host is not attached either, and when rows come in (observer) it is attached without waiting for the tick', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML =
      '<user-table><table><thead><tr><th class="cdk-column-actions"></th></tr></thead><tbody></tbody></table></user-table>'

    await visit(gate, USERS)
    await tick(2)

    expect(calls(CARD)).toHaveLength(0)

    tbody().innerHTML = '<tr><td class="cdk-column-uid">u1</td><td class="cdk-column-actions"></td></tr>'
    await vi.advanceTimersByTimeAsync(0)

    expect(hostCount(DETAILS)).toBe(1)
    expect(calls(CARD)).toHaveLength(1)
    expect(hostCount(CARD)).toBe(1)
  })

  it('attaches the card host again on the next tick if it came off, and there is only one while it is attached', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()

    await visit(gate, USERS)
    await tick(2)

    const first = lastShadow(CARD)

    first.shadowHost.remove()
    await tick()

    expect(calls(CARD)).toHaveLength(2)
    expect(first.remove).toHaveBeenCalledTimes(1)
    expect(hostCount(CARD)).toBe(1)
  })

  it('does not attach to a row without a uid cell', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML =
      '<user-table><table><thead><tr><th class="cdk-column-uid"></th><th class="cdk-column-actions"></th></tr></thead><tbody>' +
      '<tr id="with-uid"><td class="cdk-column-uid">u1</td><td class="cdk-column-actions"><button class="copy-button"></button></td></tr>' +
      '<tr id="without-uid"><td class="cdk-column-identifier">x</td><td class="cdk-column-actions"></td></tr>' +
      '</tbody></table></user-table>'

    await visit(gate, USERS)
    await tick(2)

    expect(document.querySelector(`#with-uid > td.cdk-column-actions > ${DETAILS}`)).not.toBeNull()
    expect(document.querySelector('#without-uid')?.querySelector(DETAILS)).toBeNull()
    expect(hostCount(DETAILS)).toBe(1)
    expect(detailRoots()).toHaveLength(1)
  })

  describe('does not attach again', () => {
    it('through ticks and URL changes within the users page, each row has one host and it stays the first one, and there is one card host too', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()

      await visit(gate, USERS)
      const first = detailHosts()

      await tick(4)
      await visit(gate, USERS_HL, USERS)
      await tick(4)
      await visit(gate, USERS, USERS_HL)
      await tick(4)

      expect(detailHosts()).toEqual(first)
      expect(detailRoots()).toHaveLength(ROWS)

      for (const root of detailRoots()) {
        expect(root.unmount).not.toHaveBeenCalled()
      }

      for (const cell of actionCells()) {
        expect(hostsIn(cell)).toHaveLength(1)
      }

      expect(calls(CARD)).toHaveLength(1)
      expect(hostCount(CARD)).toBe(1)
    })

    it('one host per cell even when the observer and the tick see the same row: nothing is awaited, so it finishes in one go', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()

      await visit(gate, USERS)

      // A child of the tbody changes, so the observer runs the attaching once more.
      tbody().append(document.createComment('console re-render'))
      await vi.advanceTimersByTimeAsync(0)
      await tick(2)

      expect(detailRoots()).toHaveLength(ROWS)
      expect(hostCount(DETAILS)).toBe(ROWS)

      for (const cell of actionCells()) {
        expect(hostsIn(cell)).toHaveLength(1)
      }
    })
  })

  describe('the width of the actions column', () => {
    it('gives the header cell an inline width and max-width of 120px while there are rows, and clears them when the users page is left', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()

      expect(actionsHeader().style.width).toBe('')

      await visit(gate, USERS)

      expect(actionsHeader().style.width).toBe('120px')
      expect(actionsHeader().style.maxWidth).toBe('120px')

      await visit(gate, PROVIDERS, USERS)

      expect(actionsHeader().style.width).toBe('')
      expect(actionsHeader().style.maxWidth).toBe('')
    })

    it('when only the URL changes before the gate is called, the loop restores the width on its way out, and removes the row hosts and the card host too', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()

      await visit(gate, USERS)
      await tick()
      expect(actionsHeader().style.width).toBe('120px')
      expect(hostCount(CARD)).toBe(1)

      setUrl(SETTINGS)
      await tick()

      expect(actionsHeader().style.width).toBe('')
      expect(actionsHeader().style.maxWidth).toBe('')
      expect(hostCount(DETAILS)).toBe(0)
      expect(hostCount(CARD)).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('does not widen without rows, and widens when rows come in', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML =
        '<user-table><table><thead><tr><th class="cdk-column-actions"></th></tr></thead><tbody></tbody></table></user-table>'

      await visit(gate, USERS)
      await tick()

      expect(actionsHeader().style.width).toBe('')

      tbody().innerHTML = '<tr><td class="cdk-column-uid">u1</td><td class="cdk-column-actions"></td></tr>'
      await vi.advanceTimersByTimeAsync(0)

      expect(actionsHeader().style.width).toBe('120px')
      expect(hostCount(DETAILS)).toBe(1)
    })
  })

  describe('when the console draws the rows anew (page change)', () => {
    it('the observer attaches to the new rows without waiting for the tick (500ms), and the old detached hosts are taken down with their React roots', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()
      const nextPage = nextPageRows()

      await visit(gate, USERS)
      const old = detailRoots()
      expect(old).toHaveLength(ROWS)

      const start = Date.now()
      tbody().replaceChildren(...nextPage)
      await vi.advanceTimersByTimeAsync(0)

      // The tick has not run yet: the fake clock has not moved at all.
      expect(Date.now() - start).toBeLessThan(500)
      expect(detailRoots()).toHaveLength(ROWS + nextPage.length)
      expect(
        detailRoots()
          .slice(ROWS)
          .map((root) => root.element.props.row),
      ).toEqual(nextPage)

      for (const cell of actionCells()) {
        expect(hostsIn(cell)).toHaveLength(1)
        expect(cell.firstElementChild?.tagName.toLowerCase()).toBe(DETAILS)
      }

      expect(hostCount(DETAILS)).toBe(nextPage.length)

      for (const root of old) {
        expect(root.unmount).toHaveBeenCalledTimes(1)
      }

      // The next tick does not attach any more either. The width is unchanged.
      await tick(2)
      expect(detailRoots()).toHaveLength(ROWS + nextPage.length)
      expect(actionsHeader().style.width).toBe('120px')
    })

    it('createShadowRootUi calls do not grow over several page changes: still the one card host, and every root of the old rows is taken down', async () => {
      // Guards against a regression found in the review of the same day: when each row used createShadowRootUi, it was
      // called as many times as there were rows on every page, and the removed hosts were still held.
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()
      const pages = Array.from({ length: 10 }, (_, page) => nextPageRows(5, `p${page}-`))

      await visit(gate, USERS)
      await tick()

      const before = mocks.createShadowRootUi.mock.calls.length

      for (const page of pages) {
        tbody().replaceChildren(...page)
        await vi.advanceTimersByTimeAsync(0)
      }

      await tick(2)

      expect(mocks.createShadowRootUi.mock.calls.length).toBe(before)
      expect(calls(CARD)).toHaveLength(1)
      expect(hostCount(DETAILS)).toBe(5)
      expect(detailRoots()).toHaveLength(ROWS + 50)
      expect(detailRoots().filter((root) => root.unmount.mock.calls.length === 0)).toHaveLength(5)
    })

    it('when all rows disappear, removes the old hosts and the loop keeps running, and the card host stays', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()

      await visit(gate, USERS)
      await tick()
      const old = detailRoots()

      tbody().replaceChildren()
      await vi.advanceTimersByTimeAsync(0)

      for (const root of old) {
        expect(root.unmount).toHaveBeenCalledTimes(1)
      }

      expect(hostCount(DETAILS)).toBe(0)
      expect(hostCount(CARD)).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('does not attach on row changes after the context has ended, and the loop removes everything on its way out', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()
      const nextPage = nextPageRows()

      await visit(gate, USERS)
      await tick()

      ctx.isInvalid = true
      tbody().replaceChildren(...nextPage)
      await vi.advanceTimersByTimeAsync(0)

      expect(detailRoots()).toHaveLength(ROWS)
      expect(hostCount(DETAILS)).toBe(0)

      await tick()

      expect(hostCount(CARD)).toBe(0)
      expect(actionsHeader().style.width).toBe('')
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('when the users page is left', () => {
    it('removes all row hosts (React roots included) and disconnects the observer: back on the URL, a row change attaches nothing until the gate is called', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()
      const nextPage = nextPageRows()

      await visit(gate, USERS)
      const old = detailRoots()

      await visit(gate, PROVIDERS, USERS)

      expect(hostCount(DETAILS)).toBe(0)

      for (const root of old) {
        expect(root.unmount).toHaveBeenCalledTimes(1)
      }

      await tick()
      expect(vi.getTimerCount()).toBe(0)

      // If the observer were still there, it would have attached right now, because the URL is the users page.
      setUrl(USERS)
      tbody().replaceChildren(...nextPage)
      await vi.advanceTimersByTimeAsync(0)

      expect(detailRoots()).toHaveLength(ROWS)
      expect(hostCount(DETAILS)).toBe(0)
    })
  })

  describe('checks again right before mounting the card host', () => {
    it('if the users page was left while waiting for createShadowRootUi, removes instead of mounting', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()
      const release = holdCardShadow()

      await visit(gate, USERS)
      expect(calls(CARD)).toHaveLength(1)

      setUrl(PROVIDERS)
      await release()

      expect(lastShadow(CARD).mount).not.toHaveBeenCalled()
      expect(lastShadow(CARD).remove).toHaveBeenCalledTimes(1)
      expect(hostCount(CARD)).toBe(0)
    })

    it('attaches only one even if the observer calls again while waiting', async () => {
      const gate = await loadIsolated()
      document.body.innerHTML = fixtureHtml()
      const release = holdCardShadow()
      const nextPage = nextPageRows()

      await visit(gate, USERS)

      tbody().replaceChildren(...nextPage)
      await vi.advanceTimersByTimeAsync(0)

      expect(calls(CARD)).toHaveLength(2)

      await release()
      await tick()

      expect(hostCount(CARD)).toBe(1)
      expect(shadowsNamed(CARD).filter((shadow) => shadow.mount.mock.calls.length === 1)).toHaveLength(1)
    })
  })
})

// **regression test.** From 2026-10-12 to 10-26 the same tick attached the import icon of the Authentication import
// (`firexport-auth-users-import`, a closed shadow root) right after Export. It was removed on 2026-10-26: the entry is
// now "Several at once". Import opens from the menu of the "Add user" split button. Even in a build with `identity`
// that host does not come back, and the row is
// `search → [Add user | ⋮] → (the hidden console slot) → Export → Refresh → ⋮`.
describe('there is no import icon (removed on 2026-10-26)', () => {
  it('does not create an import host even with identity: the row is the split button, the hidden slot, Export and Refresh', async () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
      version: '1.4.15',
      permissions: ['storage', 'identity'],
    } as any)
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()

    await visit(gate, USERS)
    await tick(2)

    expect(calls('firexport-auth-users-import')).toHaveLength(0)
    expect(hostCount('firexport-auth-users-import')).toBe(0)

    const bar = reloadButton().parentElement

    expect(
      [...(bar?.children ?? [])].map(
        (child) =>
          child.getAttribute('data-test-id') ??
          child.querySelector('[data-test-id]')?.getAttribute('data-test-id') ??
          child.localName,
      ),
    ).toEqual([
      'fire-card-action-bar-primary-action',
      ADD_USER,
      'add-user-button',
      HOST,
      'reload-user-button',
      'password-hash-button',
    ])
    expect(lastShadow(HOST).shadowHost.nextElementSibling).toBe(reloadButton())
  })
})

// The tab bar of Authentication is the same element as in Firestore: if a selector decided, the read meter tab would
// appear on the users page. Both gates are loaded from the same module registry, the DOM of both pages is laid out at
// once, and only the URL changes.
describe("this gate and the Firestore gate do not attach to each other's pages", () => {
  async function loadBoth() {
    vi.resetModules()

    const auth = await import('../entrypoints/app.content/auth/checkAndRender')
    const firestore = await import('../entrypoints/app.content/firestore/checkAndRender')

    return { authGate: auth.checkAndRenderAuthUsersApp, meterGate: firestore.checkAndRenderFirestoreReadMeterTab }
  }

  async function visitBoth(gates: Awaited<ReturnType<typeof loadBoth>>, href: string, from: string | null = null) {
    setUrl(href)
    const oldUrl = from === null ? null : url(from)
    await Promise.all([gates.meterGate(oldUrl, url(href), ctx), gates.authGate(oldUrl, url(href), ctx)])
    await vi.advanceTimersByTimeAsync(0)
  }

  it('the users page: the read meter tab does not attach even though the same tab bar is there, and Export does', async () => {
    const gates = await loadBoth()
    document.body.innerHTML = barHtml() + searchBarHtml()

    await visitBoth(gates, USERS)
    await tick(2)

    expect(calls(METER_TAB)).toHaveLength(0)
    expect(hostCount(METER_TAB)).toBe(0)
    expect(calls(HOST)).toHaveLength(1)
    expect(hostCount(HOST)).toBe(1)
    // The only loop running is that of the users gate.
    expect(vi.getTimerCount()).toBe(1)
  })

  it('the Firestore data page: Export does not attach even though the action row of the users page is there, and the read meter tab does', async () => {
    const gates = await loadBoth()
    document.body.innerHTML = barHtml(['데이터', '규칙', '색인', '재해 복구', '사용량', '쿼리 통계']) + searchBarHtml()

    await visitBoth(gates, FIRESTORE_DATA)
    await tick(2)

    expect(calls(HOST)).toHaveLength(0)
    expect(hostCount(HOST)).toBe(0)
    expect(calls(METER_TAB)).toHaveLength(1)
    expect(hostCount(METER_TAB)).toBe(1)
    // The only loop running is that of the read meter gate.
    expect(vi.getTimerCount()).toBe(1)
  })

  it('going users → Firestore → users leaves only what belongs to the current page each time', async () => {
    const gates = await loadBoth()
    document.body.innerHTML = barHtml() + searchBarHtml()

    await visitBoth(gates, USERS)
    expect(hostCount(HOST)).toBe(1)
    expect(hostCount(METER_TAB)).toBe(0)

    await visitBoth(gates, FIRESTORE_DEEP, USERS)
    await tick()
    expect(hostCount(HOST)).toBe(0)
    expect(hostCount(METER_TAB)).toBe(1)

    await visitBoth(gates, USERS, FIRESTORE_DEEP)
    await tick()
    expect(hostCount(HOST)).toBe(1)
    expect(hostCount(METER_TAB)).toBe(0)
    expect(vi.getTimerCount()).toBe(1)
  })

  it.each([
    ['Sign-in method', PROVIDERS],
    ['Settings', SETTINGS],
  ])(
    'another tab of Authentication (%s): neither attaches even if the DOM of the action row is still there, and no loop runs',
    async (_label, href) => {
      const gates = await loadBoth()
      document.body.innerHTML = barHtml() + searchBarHtml()

      await visitBoth(gates, href)
      await tick(2)

      expect(mocks.createShadowRootUi).not.toHaveBeenCalled()
      expect(hostCount(HOST)).toBe(0)
      expect(hostCount(METER_TAB)).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    },
  )
})

// **regression test.** The host of the "Add user" split button (2026-10-26: the console's Add user button is replaced
// with our button, which has options). It is the specification of new behavior: only in builds with `identity`, it is
// attached with a closed shadow **right before** the console's "Add user" slot (the div that wraps the button and its
// popover, measured) and hides that slot (inline display). When the user leaves or the console button disappears, it is
// removed and the hidden slot is restored to its previous value, so that the console's button does not stay gone
// because of us. Every tick reads the text and the disabled state of the console button. **What this does not prove:**
// that `click()` on the hidden button opens the inline form in the real console, how a disabled console button looks
// (not seen in the real console), and the look and spacing of the pill.
describe("the host of the 'Add user' split button", () => {
  function withIdentity(permissions: string[] = ['storage', 'identity']) {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '1.4.15', permissions } as any)
  }

  function addUserButton(): HTMLElement {
    const element = document.querySelector<HTMLElement>('user-search-bar [data-test-id="add-user-button"]')

    if (!element) {
      throw new Error('no add user button')
    }

    return element
  }

  /** The console's "Add user" slot: the parent of the button (measured: one slot of the action row). */
  function addUserSlot(): HTMLElement {
    const slot = addUserButton().parentElement

    if (!slot) {
      throw new Error('no add user slot')
    }

    return slot
  }

  it("attaches with a closed shadow right before the console's Add user slot and hides that slot, and draws AddUserButton", async () => {
    withIdentity()
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()

    await visit(gate, USERS)

    expect(calls(ADD_USER)).toHaveLength(1)
    expect(calls(ADD_USER)[0]).toMatchObject({ name: ADD_USER, mode: 'closed', position: 'inline', append: 'before' })
    expect(calls(ADD_USER)[0].anchor).toBe(addUserSlot())
    expect(lastShadow(ADD_USER).shadowHost.nextElementSibling).toBe(addUserSlot())
    expect(addUserSlot().style.display).toBe('none')
    expect(lastShadow(ADD_USER).mounted()?.root.element.type.name).toBe('AddUserButton')
    // The place of Export is unchanged: after the hidden slot, before Refresh.
    expect(lastShadow(HOST).shadowHost.previousElementSibling).toBe(addUserSlot())
  })

  it('in the row of the real fixture too, attaches before the slot that wraps the button', async () => {
    withIdentity()
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()

    await visit(gate, USERS)

    const host = lastShadow(ADD_USER).shadowHost

    expect(host.nextElementSibling?.querySelector(':scope > [data-test-id="add-user-button"]')).not.toBeNull()
    expect(addUserSlot().style.display).toBe('none')
  })

  it('reads the text and the disabled state of the console button on every tick', async () => {
    withIdentity()
    const gate = await loadIsolated()
    const { getConsoleAddUser } = await import('../entrypoints/app.content/auth/addUser/consoleButton')
    document.body.innerHTML = searchBarHtml()

    await visit(gate, USERS)
    expect(getConsoleAddUser()).toEqual({ label: '사용자 추가', disabled: false })

    addUserButton().setAttribute('aria-disabled', 'true')
    await tick()
    expect(getConsoleAddUser()).toEqual({ label: '사용자 추가', disabled: true })

    addUserButton().removeAttribute('aria-disabled')
    addUserButton().textContent = 'Add user'
    await tick()
    expect(getConsoleAddUser()).toEqual({ label: 'Add user', disabled: false })
    // It is not created again.
    expect(calls(ADD_USER)).toHaveLength(1)
  })

  it('on leaving, removes it and restores the inline display the hidden slot had before', async () => {
    withIdentity()
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()
    addUserSlot().style.display = 'inline-flex'

    await visit(gate, USERS)
    const first = lastShadow(ADD_USER)

    expect(addUserSlot().style.display).toBe('none')

    await visit(gate, PROVIDERS, USERS)

    expect(first.remove).toHaveBeenCalledTimes(1)
    expect(first.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
    expect(hostCount(ADD_USER)).toBe(0)
    expect(addUserSlot().style.display).toBe('inline-flex')
  })

  it('when the console button disappears, removes it and restores the slot, and attaches again when the button is back', async () => {
    withIdentity()
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()

    await visit(gate, USERS)
    const slot = addUserSlot()
    const button = addUserButton()

    button.remove()
    await tick()

    expect(hostCount(ADD_USER)).toBe(0)
    expect(slot.style.display).toBe('')

    slot.append(button)
    await tick()

    expect(calls(ADD_USER)).toHaveLength(2)
    expect(lastShadow(ADD_USER).shadowHost.nextElementSibling).toBe(slot)
    expect(slot.style.display).toBe('none')
  })

  it('when the console draws the row anew, removes the old host, attaches again before the new slot and hides the new slot', async () => {
    withIdentity()
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()

    await visit(gate, USERS)
    const old = lastShadow(ADD_USER)

    document.body.innerHTML = searchBarHtml()
    await tick()

    expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
    expect(calls(ADD_USER)).toHaveLength(2)
    expect(lastShadow(ADD_USER).shadowHost.nextElementSibling).toBe(addUserSlot())
    expect(addUserSlot().style.display).toBe('none')
    expect(hostCount(ADD_USER)).toBe(1)
  })

  it('when only our host comes off, attaches again on the next tick, and the slot stays hidden', async () => {
    withIdentity()
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()

    await visit(gate, USERS)
    const old = lastShadow(ADD_USER)

    old.shadowHost.remove()
    await tick()

    expect(old.mounted()?.root.unmount).toHaveBeenCalledTimes(1)
    expect(calls(ADD_USER)).toHaveLength(2)
    expect(hostCount(ADD_USER)).toBe(1)
    expect(addUserSlot().style.display).toBe('none')
  })

  it('when the console restores the display of the slot, hides it again on the next tick without creating the host again', async () => {
    withIdentity()
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()

    await visit(gate, USERS)
    addUserSlot().style.display = ''
    await tick()

    expect(addUserSlot().style.display).toBe('none')
    expect(calls(ADD_USER)).toHaveLength(1)
  })

  it.each([
    ['no identity in the manifest (prod)', () => withIdentity(['storage'])],
    [
      'getManifest throws',
      () => {
        vi.spyOn(fakeBrowser.runtime, 'getManifest').mockImplementation(() => {
          throw new Error('no manifest')
        })
      },
    ],
  ])("%s: does not attach, and the console's Add user stays visible", async (_label, setup) => {
    setup()
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()

    await visit(gate, USERS)
    await tick(2)

    expect(calls(ADD_USER)).toHaveLength(0)
    expect(addUserSlot().style.display).toBe('')
    expect(calls(HOST)).toHaveLength(1)
  })

  it('if the page was left while waiting for createShadowRootUi, does not mount and does not hide the slot', async () => {
    withIdentity()
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()

    // Holds the second of the two in the first tick (Export and Add user).
    mocks.createShadowRootUi.mockImplementationOnce(async (_ctx: unknown, options: unknown) => fakeShadow(options))
    const release = holdNextShadow()

    setUrl(USERS)
    await gate(null, url(USERS), ctx)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls(ADD_USER)).toHaveLength(1)

    setUrl(PROVIDERS)
    release()
    await vi.advanceTimersByTimeAsync(0)

    expect(lastShadow(ADD_USER).mount).not.toHaveBeenCalled()
    expect(lastShadow(ADD_USER).remove).toHaveBeenCalledTimes(1)
    expect(addUserSlot().style.display).toBe('')
  })
})

describe('the added columns and the wide view of the table (2026-12-10, table/draw.ts)', () => {
  const COL = 'td.firexport-auth-col'

  function userRows(): Element[] {
    return [...document.querySelectorAll('user-table table > tbody > tr')].filter((row) =>
      row.querySelector(':scope > .cdk-column-uid'),
    )
  }

  it('with chosen columns, the first tick inserts cells before the actions cell of each row, the observer inserts them right away when the console draws the rows anew, and leaving removes them', async () => {
    await fakeBrowser.storage.local.set({ authUsersTable: { columns: ['email', 'customClaims'] } })
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()

    await visit(gate, USERS)
    // Reading the stored columns is asynchronous: once they are read, drawing runs once more (without waiting for the
    // tick).
    await vi.advanceTimersByTimeAsync(0)

    for (const row of userRows()) {
      expect(row.querySelectorAll(`:scope > ${COL}`)).toHaveLength(2)
      expect(
        [...row.querySelectorAll(`:scope > ${COL}`)].at(-1)?.nextElementSibling?.matches('.cdk-column-actions'),
      ).toBe(true)
    }

    expect(document.querySelector('user-table')?.getAttribute('data-firexport-cols')).toBe('2')
    expect(document.getElementById('firexport-auth-table')).not.toBeNull()

    // The console's "next page": new row elements. The observer inserts the cells without waiting for the tick.
    const tbody = document.querySelector('user-table table > tbody')
    const fresh = [...(tbody?.children ?? [])].slice(0, 3).map((row) => {
      const clone = row.cloneNode(true) as Element
      for (const element of clone.querySelectorAll('.firexport-auth-col, firexport-auth-user-details')) {
        element.remove()
      }

      return clone
    })
    tbody?.replaceChildren(...fresh)
    await vi.advanceTimersByTimeAsync(0)

    for (const row of userRows()) {
      expect(row.querySelectorAll(`:scope > ${COL}`)).toHaveLength(2)
    }

    await visit(gate, PROVIDERS, USERS)

    expect(document.querySelectorAll('.firexport-auth-col')).toHaveLength(0)
    expect(document.querySelector('[data-firexport-cols]')).toBeNull()
    expect(document.getElementById('firexport-auth-table')).toBeNull()
  })

  it('does not touch the table when no column is chosen', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()

    await visit(gate, USERS)
    await tick()

    expect(document.querySelectorAll('.firexport-auth-col')).toHaveLength(0)
    expect(document.querySelector('[data-firexport-cols]')).toBeNull()
    expect(document.getElementById('firexport-auth-table')).toBeNull()
  })
})

// 2026-12-20: a feature turned off in the popup (utils/featureSwitches.ts) is removed without a reload, and comes back
// when turned on.
describe('features turned off', () => {
  async function setOff(...off: string[]) {
    await fakeBrowser.storage.local.set({ featureSwitches: { off } })
  }

  it('turning off user details removes the row icons and the card and restores the widened header: Export is unchanged, and turning it on brings them back', async () => {
    const gate = await loadIsolated()
    document.body.innerHTML = fixtureHtml()
    const header = document.querySelector<HTMLElement>('user-table table > thead th.cdk-column-actions')

    await visit(gate, USERS)
    expect(hostCount(DETAILS)).toBeGreaterThan(0)
    expect(header?.style.width).toBe('120px')

    await setOff('auth/user/user-details')
    await tick()

    expect(hostCount(DETAILS)).toBe(0)
    expect(hostCount(CARD)).toBe(0)
    expect(header?.style.width).toBe('')
    expect(hostCount(HOST)).toBe(1)

    await setOff()
    await tick()

    expect(hostCount(DETAILS)).toBeGreaterThan(0)
    expect(hostCount(CARD)).toBe(1)
    expect(header?.style.width).toBe('120px')
  })

  it("turning off both Advanced and Several at once brings back the console's 'Add user' as it was: with either one on, it is the split button", async () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
      version: '2.0.8',
      permissions: ['storage', 'identity'],
    } as any)
    const gate = await loadIsolated()
    document.body.innerHTML = searchBarHtml()
    const slot = document.querySelector('[data-test-id="add-user-button"]')?.parentElement as HTMLElement

    await visit(gate, USERS)
    expect(hostCount(ADD_USER)).toBe(1)

    await setOff('auth/users/add-user-advanced')
    await tick()
    expect(hostCount(ADD_USER)).toBe(1)
    expect(slot.style.display).toBe('none')

    await setOff('auth/users/add-user-advanced', 'auth/users/add-user-bulk')
    await tick()
    expect(hostCount(ADD_USER)).toBe(0)
    expect(slot.style.display).toBe('')

    await setOff('auth/users/add-user-advanced')
    await tick()
    expect(hostCount(ADD_USER)).toBe(1)
    expect(slot.style.display).toBe('none')
  })
})
