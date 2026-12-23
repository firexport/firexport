/** @vitest-environment happy-dom */
import { DEFAULT_EXPORT_OPTIONS } from '../utils/exportOptions'
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { App } from '../entrypoints/popup/App'
import { THROTTLED_MS } from '../entrypoints/popup/VersionButton'
import { LIST_PRICE_USD, TEAM_PRICE_USD } from '../entrypoints/background/analytics/pricing'
import { resetLocale, setLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import { flushAsync } from './helpers/firestoreApp'
import { fakeSettingsLayout, scrollSettingsBody } from './helpers/settingsLayout'

// What the toolbar popup draws. The popup used to have no tests at all (the old popup.analytics.test.tsx was deleted on
// 2026-08-31 together with the opt-out toggle).
//
// **Appearance cannot be seen** here: happy-dom does not compute styles, so colors, dark mode and spacing are visible
// only in a browser. What is pinned here is what is drawn in each state, which background messages are sent, and the
// `target` of the links.

type Sent = { type: string; data?: any }

/** Answers in place of the background. A type that is not in `answers` gets `{ data: null }`. */
function stubBackground(answers: Record<string, (data: any) => any> = {}): Sent[] {
  const sent: Sent[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    sent.push({ type: message?.type, data: message?.data })

    const answer = answers[message?.type]

    try {
      sendResponse(answer ? answer(message?.data) : { data: null })
    } catch (e) {
      sendResponse({ error: { name: 'Error', message: String(e) } })
    }

    return true
  })

  return sent
}

const ACTIVATION = {
  activatedAt: '2026-09-01T00:00:00.000Z',
  activationLimit: 3,
  activationUsage: 1,
  expiresAt: null,
  instanceId: 'instance-1',
  licenseKey: 'FIREXPORT-1234-5678-ABCD',
}

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
})

function render(element: ReactElement) {
  act(() => {
    root.render(element)
  })
}

function query<T extends Element = HTMLElement>(selector: string): T {
  const found = container.querySelector<T>(selector)

  if (!found) {
    throw new Error(`no element for ${selector}`)
  }

  return found
}

function byText<T extends Element = HTMLElement>(selector: string, text: string): T {
  const found = [...container.querySelectorAll<T>(selector)].find((el) => el.textContent?.trim() === text)

  if (!found) {
    throw new Error(`no ${selector} with text ${text}`)
  }

  return found
}

/**
 * Because of React's value tracker, `input.value = …` alone does not let onChange see the new value. This writes with
 * the prototype's setter directly and dispatches an input event (the same way as test/ui.upgrade.test.tsx). It accepts
 * a textarea too (the feedback view).
 */
function typeInto(selector: string, value: string) {
  const input = query<HTMLInputElement | HTMLTextAreaElement>(selector)
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set

  if (!setter) {
    throw new Error(`${selector} has no value setter`)
  }

  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

async function mount() {
  render(<App />)
  await flushAsync()
}

describe('popup: license status', () => {
  it('shows a skeleton while reading', () => {
    stubBackground({ getActivationInfo: () => new Promise(() => {}) })

    render(<App />)

    expect(container.querySelector('.skeleton')).not.toBeNull()
  })

  it('without a license shows the button to the console and the two ways forward', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    // This is the point: this screen used to be the single line 'License is not activated.'.
    expect(query<HTMLAnchorElement>('a.primary').href).toBe('https://console.firebase.google.com/')
    expect(container.textContent).toContain('Free')
    expect(byText('button', 'See plans')).toBeTruthy()
    expect(byText('button', 'Activate a key')).toBeTruthy()
  })

  it('with a license draws the details and keeps only the first 8 characters', async () => {
    stubBackground({ getActivationInfo: () => ({ data: ACTIVATION }) })
    await mount()

    // The first 8 characters are the value the dev license stub uses as the mark that tells it apart from a real one.
    expect(query('.facts .key').textContent).toBe(`FIREXPOR${'*'.repeat(ACTIVATION.licenseKey.length - 8)}`)
    expect(container.textContent).toContain('1 of 3')
    // With expiresAt null it is Lifetime and the expiry is 'Never'.
    expect(container.textContent).toContain('Lifetime')
    expect(container.textContent).toContain('Never')
    // The two ways forward of the free screen are not shown here.
    expect(container.querySelector('.plan-badge.advanced')).not.toBeNull()
  })

  it('draws the details of a key without a limit too (activationLimit: null), without the whole popup going blank (regression 2026-11-07)', async () => {
    // LS gives `activation_limit: null` for a key without a limit (measured on a lifetime license bought in 2024-12).
    // `n(null)` in `activationsOf(used, null)` used to throw and take the React tree down: the key was activated, but
    // the popup stayed blank, and opening it again did not help.
    stubBackground({
      getActivationInfo: () => ({ data: { ...ACTIVATION, activationLimit: null, activationUsage: 2 } }),
    })
    await mount()

    expect(query('.facts .key').textContent).toContain('FIREXPOR')
    expect(container.textContent).toContain('2 (unlimited)')
    expect(container.textContent).not.toContain('null')
    expect(container.querySelector('.plan-badge.advanced')).not.toBeNull()
  })

  it('leaves a key of 8 characters or fewer as it is', async () => {
    stubBackground({ getActivationInfo: () => ({ data: { ...ACTIVATION, licenseKey: 'SHORT' } }) })
    await mount()

    expect(query('.facts .key').textContent).toBe('SHORT')
  })

  it('on failure draws the reason and Try again', async () => {
    let calls = 0

    stubBackground({
      getActivationInfo: () => {
        calls += 1
        return calls === 1 ? { error: { name: 'Error', message: 'network down' } } : { data: null }
      },
    })
    await mount()

    // The background's envelope is `{ name, message }`. This path unwraps it properly; the earlier
    // `new Error(response.error)` produced '[object Object]'.
    expect(query('.error-row').textContent).toContain('network down')

    click(byText('button', 'Try again'))
    await flushAsync()

    expect(calls).toBe(2)
    expect(container.querySelector('.error-row')).toBeNull()
  })
})

describe('popup: deactivation', () => {
  it('does not deactivate right away but asks once in the same card', async () => {
    const sent = stubBackground({ getActivationInfo: () => ({ data: ACTIVATION }) })
    const alertSpy = vi.fn()
    ;(globalThis as any).alert = alertSpy

    await mount()
    click(byText('button', 'Deactivate'))

    expect(container.querySelector('.confirm')).not.toBeNull()
    expect(sent.filter((s) => s.type === 'deactivateLicense')).toHaveLength(0)

    click(byText('.confirm button', 'Deactivate'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'deactivateLicense')).toHaveLength(1)
    // After deactivation it goes back to the free screen.
    expect(byText('button', 'See plans')).toBeTruthy()
    // This used to be reported with an alert. In the popup an alert blocks the browser UI.
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it('clicking Keep it sends nothing', async () => {
    const sent = stubBackground({ getActivationInfo: () => ({ data: ACTIVATION }) })
    await mount()

    click(byText('button', 'Deactivate'))
    click(byText('button', 'Keep it'))

    expect(container.querySelector('.confirm')).toBeNull()
    expect(sent.filter((s) => s.type === 'deactivateLicense')).toHaveLength(0)
  })
})

describe('popup: pricing view', () => {
  // Since 2026-11-20 the popup shows everything about the plans. Before that it had only three lines for Advanced
  // (original values, indexes, lifetime refund). It now draws the same lists as the console's pricing dialog
  // (utils/planFeatures.ts) on two cards, Pro and Free (named Free and Pro since 2026-11-23; `data-plan` has the names
  // used in code, `advanced` and `basic`). The same day the view header got a Personal / Team toggle (the 'Personal /
  // Team toggle' group below).
  const featureLines = (plan: 'advanced' | 'basic') =>
    [...container.querySelectorAll(`.plan-card[data-plan="${plan}"] .features li`)].map((li) => li.textContent)

  // Passes are not sold since 2026-11-23, so the personal price list is the single lifetime row (from 2026-10-06 to
  // 11-23 it had three rows, 3-day pass, 5-pass pack and lifetime, with the meaning of each pass under the two pass
  // rows).
  it('the price list is the single lifetime row, with the activation limit and the 7-day refund under it, and no passes', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    click(byText('button', 'See plans'))

    // The number is LIST_PRICE_USD in pricing.ts, the same constant as the table the purchased event uses to compute
    // revenue. The table is inside the Pro card. The two lines below are what the console's pricing dialog adds when
    // lifetime is chosen: the activation limit (LIFETIME_ACTIVATION_LIMIT in pricing.ts) and the 7-day refund (lifetime
    // only, 2026-10-06).
    const rows = [...container.querySelectorAll('.plan-card[data-plan="advanced"] .plans li')].map((li) => [
      li.querySelector('.term > span:first-child')?.textContent,
      [...li.querySelectorAll('.note')].map((n) => n.textContent),
      li.querySelector('.price')?.textContent,
    ])
    expect(rows).toEqual([
      [
        'Lifetime',
        ['Activate up to 1 browser-linked account(s) across devices', '7-day refund policy'],
        `$${LIST_PRICE_USD.lifetime}`,
      ],
    ])
    expect(query('.plans-view').textContent).not.toMatch(/3-day pass|5 passes|72 hours/)

    // From 2026-09-03 to 10-06 there was a notice of the price change above the table. It was removed when the change
    // took effect.
    expect(container.querySelector('.notice')).toBeNull()
  })

  // 2026-11-23: the names are Free and Pro, the order of the lines is that of the landing site's pricing section (by
  // decision), and the roadmap line at the end of Free was removed. The English lists are written out as text: they
  // have the same text in the same order as the landing site's two lists (`home.pricing.free/pro.features` in the
  // landing site).
  it('with identity in the manifest the two cards have the same lists as the pricing dialog of the console: Pro first, in the order of the landing site, without a roadmap line', async () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
      version: '1.5.0',
      permissions: ['storage', 'identity'],
    } as any)
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    click(byText('button', 'See plans'))

    expect(query('.plans-view .view-header .title').textContent).toBe('Plan')
    expect([...container.querySelectorAll<HTMLElement>('.plan-card')].map((card) => card.dataset.plan)).toEqual([
      'advanced',
      'basic',
    ])
    expect(query('.plan-card[data-plan="advanced"]').dataset.audience).toBe('personal')
    expect(query('.plan-card[data-plan="advanced"] .plan-badge').textContent).toBe('Pro')
    expect(query('.plan-card[data-plan="basic"] .plan-badge').textContent).toBe('Free')

    // 2026-12-13: the free plan has a single limit, 1 active project (the first line of Free). Pro has only two lines.
    expect(featureLines('advanced')).toEqual(['Everything in Free', 'All projects'])
    expect(featureLines('basic')).toEqual([
      '1 active project',
      'Import CSV & JSON into Firestore & Auth',
      'Export Firestore & Auth to CSV & JSON',
      'Export rules to firestore.rules',
      'Export indexes to firestore.indexes.json',
      'Go to a document by ID',
      'Copy a document as JSON',
      'History, ID changes & user edits',
      'Quick queries',
      'Query builder for Enterprise databases',
      'Auth user details',
      'Console usage for Firestore',
      'Console-aligned design',
    ])
    expect(query('.plan-card[data-plan="basic"] .plan-price').textContent).toBe('$0')

    // The roadmap line of 2026-10-06 to 11-23 (a plus icon, the landing site's /roadmap/) is gone.
    expect(container.querySelector('.features li.more')).toBeNull()
    expect(container.querySelector('a[href*="/roadmap/"]')).toBeNull()

    // The refund line is under the lifetime row, not in the feature list: the feature list is always drawn whatever the
    // term is.
    expect(featureLines('advanced').join(' | ')).not.toContain('refund')
  })

  // Since 2026-11-23 the popup is also split by a Personal / Team toggle, like the Personal / Team switch in the
  // landing site's pricing section. It is at the right end of the view header, and only the Pro card changes. Team is
  // Team Pro (not sold yet) and has the license management line.
  describe('Personal / Team toggle', () => {
    const toggle = () => [...container.querySelectorAll<HTMLButtonElement>('.plans-view .view-header [role="radio"]')]

    it('the view header has Personal and Team, starting on personal', async () => {
      stubBackground({ getActivationInfo: () => ({ data: null }) })
      await mount()

      click(byText('button', 'See plans'))

      expect(query('.plans-view .view-header [role="radiogroup"]')).toBeTruthy()
      expect(toggle().map((button) => button.textContent)).toEqual(['Personal', 'Team'])
      expect(toggle().map((button) => button.getAttribute('aria-checked'))).toEqual(['true', 'false'])
      expect(toggle()[0]?.classList.contains('active')).toBe(true)
      expect(query('.plan-card[data-plan="advanced"] .plan-head').textContent).toBe('Pro')
    })

    it('choosing team turns the Pro card into Team Pro: Coming soon, the price per member per month, the license management line, with Free unchanged', async () => {
      stubBackground({ getActivationInfo: () => ({ data: null }) })
      await mount()

      click(byText('button', 'See plans'))

      const freeBefore = featureLines('basic')

      click(byText('button', 'Team'))

      const pro = query('.plan-card[data-plan="advanced"]')

      expect(pro.dataset.audience).toBe('team')
      expect(toggle().map((button) => button.getAttribute('aria-checked'))).toEqual(['false', 'true'])
      expect(pro.querySelector('.plan-badge')?.textContent).toBe('Pro')
      expect(pro.querySelector('.plan-price')?.textContent).toBe('Coming soon')
      expect(
        [...pro.querySelectorAll('.plans li')].map((li) => [
          li.querySelector('.term > span:first-child')?.textContent,
          li.querySelector('.price')?.textContent,
        ]),
      ).toEqual([['per member / month', `$${TEAM_PRICE_USD}`]])
      expect(featureLines('advanced')).toEqual([
        'Everything in Pro, for each member',
        'License management for your team',
        'Billed monthly, per member',
      ])
      expect(pro.textContent).not.toMatch(/refund|browser-linked/)
      // It is not sold, so there is no way to buy inside the card. The footer buttons are unchanged.
      expect(pro.querySelector('a, button')).toBeNull()
      expect(featureLines('basic')).toEqual(freeBefore)
      expect(container.querySelectorAll('.plan-card')).toHaveLength(2)

      click(byText('button', 'Personal'))

      expect(query('.plan-card[data-plan="advanced"]').dataset.audience).toBe('personal')
      expect(featureLines('advanced')[0]).toBe('Everything in Free')
    })

    it('uses the Korean labels for Personal and Team when the popup is in Korean', async () => {
      stubBackground({ getActivationInfo: () => ({ data: null }) })
      setLocale('ko')

      try {
        await mount()

        click(byText('button', MESSAGES.ko.popup.seePlans))

        expect(toggle().map((button) => button.textContent)).toEqual(['개인', '팀'])
      } finally {
        resetLocale()
      }
    })
  })

  it('without identity in the manifest there are no lines that use the Google account', async () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '1.4.12', permissions: ['storage'] } as any)
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    click(byText('button', 'See plans'))

    expect(featureLines('advanced')).toEqual(['Everything in Free', 'All projects'])
    // Free is only `upgrade.basicFeatures`: there are no import or document history lines.
    expect(featureLines('basic')).toEqual(MESSAGES.en.upgrade.basicFeatures)
    expect(featureLines('basic').join(' | ')).not.toMatch(/Import|History/)
  })

  // 2026-11-20: the content is taller than 600px, so like the settings and buttons views the popup height is fixed and
  // only the body (the two cards) scrolls. The two buttons for buying are outside the body (in the footer), so they are
  // always visible. happy-dom does not do layout, so only the classes and places are checked.
  it('fixes the popup height and scrolls only the cards: the buttons for buying are outside the body, and going back releases the fixed height', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    expect(query('.popup').classList.contains('fixed-height')).toBe(false)

    click(byText('button', 'See plans'))

    expect(query('.popup').classList.contains('fixed-height')).toBe(true)
    expect(container.querySelectorAll('.plans-view > .plans-body > .plan-card')).toHaveLength(2)
    expect(query('.plans-view > .plans-actions').textContent).toContain('Get a license')
    expect(query('.plans-view > .plans-actions').textContent).toContain('I have a key')

    click(query('button[aria-label="Back"]'))

    expect(query('.popup').classList.contains('fixed-height')).toBe(false)
  })

  it('the back button returns to the first screen', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    click(byText('button', 'See plans'))
    click(query('button[aria-label="Back"]'))

    expect(byText('button', 'See plans')).toBeTruthy()
  })
})

describe('popup: activation', () => {
  it('validates first, and does not activate an invalid key', async () => {
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      validateLicenseKey: () => ({ data: { error: 'License key not found', valid: false } }),
    })
    await mount()

    click(byText('button', 'Activate a key'))

    typeInto('#licenseKey', 'BAD-KEY')

    click(byText('button', 'Activate'))
    await flushAsync()

    expect(query('.error-row').textContent).toContain('License key not found')
    // `/activate` uses up an activation irreversibly. It must not be spent on an invalid key.
    expect(sent.filter((s) => s.type === 'activateLicenseKey')).toHaveLength(0)
  })

  it('activates a valid key and reads the details again', async () => {
    let activated = false

    const sent = stubBackground({
      getActivationInfo: () => ({ data: activated ? ACTIVATION : null }),
      validateLicenseKey: () => ({ data: { error: null, valid: true } }),
      activateLicenseKey: () => {
        activated = true
        return { data: { licenseKey: ACTIVATION.licenseKey, instanceId: ACTIVATION.instanceId } }
      },
    })
    await mount()

    click(byText('button', 'Activate a key'))

    typeInto('#licenseKey', '  FIREXPORT-1234-5678-ABCD  ')

    click(byText('button', 'Activate'))
    await flushAsync()

    // Leading and trailing spaces are dropped before sending: they come along with pasting.
    expect(sent.find((s) => s.type === 'activateLicenseKey')?.data.licenseKey).toBe(ACTIVATION.licenseKey)
    // Only LemonSqueezy knows the limit, usage and expiry, so they are read again after activation.
    expect(sent.filter((s) => s.type === 'getActivationInfo')).toHaveLength(2)
    expect(query('.facts .key').textContent).toContain('FIREXPOR')
  })

  it('Activate cannot be clicked while the key is empty', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    click(byText('button', 'Activate a key'))

    expect(byText<HTMLButtonElement>('button', 'Activate').disabled).toBe(true)
  })
})

describe('popup: links that lead outside', () => {
  // This is a regression test. Without `target="_blank"` the page opens **inside** the 400px popup, and the popup
  // closes the moment it loses focus, so the user never sees the page. This contract used to exist only in an HTML
  // comment in index.html, and that comment shipped as it was to users' installs.
  it('opens every http link in a new tab', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    for (const view of ['home', 'plans', 'activate', 'features'] as const) {
      if (view === 'plans') {
        click(byText('button', 'See plans'))
      }

      if (view === 'activate') {
        click(query('button[aria-label="Back"]'))
        click(byText('button', 'Activate a key'))
      }

      // The view of the buttons added to the console (2026-11-20): `Open Firebase console` in the footer.
      if (view === 'features') {
        click(query('button[aria-label="Back"]'))
        click(query('.feature-row[data-screen="firestore"]'))
      }

      const links = [...container.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')]
      expect(links.length).toBeGreaterThan(0)

      for (const link of links) {
        expect(link.target, `${view}: ${link.href}`).toBe('_blank')
        expect(link.rel, `${view}: ${link.href}`).toContain('noopener')
      }
    }
  })

  // This decision came from a measurement (2026-09-23). With the footer, the pricing view would be 632px, but the
  // maximum height of a Chrome popup is 600px, so it would be cut off there. Now, without the footer, it is 392.5px
  // (measured 2026-10-06, after the four notice lines were removed when the price change took effect; before that it
  // was 562px). Even with the footer (70px) it would now fit in 600, but the decision to keep the footer on the first
  // screen only still stands.
  it('the footer is only on the first screen', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    expect(container.querySelector('.links')).not.toBeNull()

    click(byText('button', 'See plans'))
    expect(container.querySelector('.links')).toBeNull()

    click(query('button[aria-label="Back"]'))
    click(byText('button', 'Activate a key'))
    expect(container.querySelector('.links')).toBeNull()

    click(query('button[aria-label="Back"]'))
    expect(container.querySelector('.links')).not.toBeNull()
  })

  // Decided 2026-09-28: the UserJot board was removed. The landing site draws the changelog itself. Its path
  // `/changelog/` is a contract that matches changelogPath in the landing site's metadata.js. On 2026-10-06 the landing
  // site got a roadmap, but that link was on the Basic card, not in the footer, and it was removed on 2026-11-23 (see
  // 'popup: the Free card on the first screen (2026-11-23)' below). Also on 2026-10-06 the email line in the footer
  // became the feedback button ('feedback' below), and the address moved to the last line of the feedback view. On
  // 2026-12-13 the news button was added at the front, as the place to open the news list at any time
  // (test/news.render.test.tsx checks that it opens).
  it('the footer has only the News button, the changelog link of the landing site and the feedback button', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    const hrefs = [...container.querySelectorAll<HTMLAnchorElement>('.links a')].map((a) => a.getAttribute('href'))

    expect(hrefs).toEqual(['https://firexport.dev/changelog/'])
    expect([...container.querySelectorAll('.links button')].map((b) => b.textContent)).toEqual([
      'News',
      'Send feedback',
    ])
    expect(query('.links .row').textContent).toBe('News·Changelog·Send feedback')
  })
})

// 2026-10-08: tells users that they can manage their license on LS's page for buyers (My Orders) and sends them there.
// On active cards that are not passes it is at the end of the `License` row, and in the activation view, where a key is
// entered, at the end of the key field's label row. Both sit on rows that already existed, so they add no height (the
// 600px contract). Decided the same day: it is hidden on the cards of the 5-pass pack, because deleting an activation
// on that page lowers LS's usage and revives a used pass.
describe('popup: the Lemon Squeezy page for buyers (2026-10-08)', () => {
  const MY_ORDERS = 'https://app.lemonsqueezy.com/my-orders/login'

  function ordersLinks() {
    return [...container.querySelectorAll<HTMLAnchorElement>('a')].filter((a) => a.getAttribute('href') === MY_ORDERS)
  }

  const PASS = {
    number: 1,
    total: 5,
    used: 1,
    left: 4,
    startedAt: '2026-10-07T12:00:00.000Z',
    endsAt: Date.UTC(2026, 9, 10, 12, 0, 0),
    ended: false,
    keyExpiresAt: '2027-10-07T12:00:00.000Z',
  }

  it.each([
    ['lifetime', { ...ACTIVATION, variantId: 621271, pass: null }],
    // A 3-day pass is a key with 1 activation, and LS counts its time from the purchase. It is not a card of the 5-pass
    // pack, and deleting its activation revives nothing.
    ['3-day pass', { ...ACTIVATION, variantId: 2178320, expiresAt: '2026-10-10T00:00:00.000Z', pass: null }],
  ])(
    '%s card: has one at the end of the License row, in a new tab, with a title that says what it is for',
    async (_, activation) => {
      stubBackground({ getActivationInfo: () => ({ data: activation }) })
      await mount()

      const links = ordersLinks()

      expect(links).toHaveLength(1)
      expect(links[0]?.closest('dt')?.firstChild?.textContent).toBe('License')
      expect(links[0]?.textContent).toBe('Manage on Lemon Squeezy')
      expect(links[0]?.target).toBe('_blank')
      expect(links[0]?.rel).toContain('noopener')
      expect(links[0]?.title).toBe(
        'Sign in with the email you bought with to see your license key, receipts and activations.',
      )
    },
  )

  it.each([
    ['running pass', PASS],
    ['ended pass with passes left', { ...PASS, ended: true }],
    ['used-up pass', { ...PASS, number: 5, used: 5, left: 0, ended: true }],
  ])('is not on the 5-pass pack card (%s): the License row is only the label', async (_, pass) => {
    stubBackground({ getActivationInfo: () => ({ data: { ...ACTIVATION, variantId: 2178354, pass } }) })
    await mount()

    expect(ordersLinks()).toHaveLength(0)
    expect(query('.facts dt').textContent).toBe('License')
  })

  it('without a license it is not on the first screen, but at the end of the key field label row in the activation view', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    expect(ordersLinks()).toHaveLength(0)

    click(byText('button', 'Activate a key'))

    const links = ordersLinks()

    expect(links).toHaveLength(1)
    expect(links[0]?.closest('.label-row')?.querySelector('label')?.htmlFor).toBe('licenseKey')
    expect(links[0]?.textContent).toBe('Find your key on Lemon Squeezy')
    expect(links[0]?.target).toBe('_blank')
  })
})

// About the Console usage button, tested after the Free card below: since 2026-09-27 the console's `Console usage` tab
// (`Read meter` until 2026-12-11) can be hidden from the meter page. That makes the console less cluttered; it does not
// close the way to the meter, which can always be reached from the popup. So this button does not look at that setting
// and is always there.
describe('popup: the Free card on the first screen (2026-11-23)', () => {
  // From 2026-10-06 to 11-23 the second line of this card (named Basic at the time) led to the landing site's roadmap
  // ('More free features are on the way. See the roadmap.'). It was removed when the landing site dropped every line
  // saying that more features are coming. The name is Free.
  it('without a license the Free card is the name and one line, with no roadmap link', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    const badge = [...container.querySelectorAll('.card .plan-badge')].find((el) => el.textContent === 'Free')
    const card = badge?.closest('.card')

    expect(card?.querySelectorAll('.blurb')).toHaveLength(1)
    expect(card?.querySelector('.blurb')?.textContent).toBe(MESSAGES.en.popup.basicBlurb)
    expect(container.querySelector('a[href*="/roadmap/"]')).toBeNull()
  })

  it('with a license there is no Free card', async () => {
    stubBackground({ getActivationInfo: () => ({ data: ACTIVATION }) })
    await mount()

    expect([...container.querySelectorAll('.plan-badge')].map((el) => el.textContent)).not.toContain('Free')
    expect(container.querySelector('a[href*="/roadmap/"]')).toBeNull()
  })
})

// Since 2026-12-11 the name is `Console usage`. The button and the storage key are unchanged.
describe('popup: the Console usage button (formerly the read meter) (regression)', () => {
  const meterButton = () => query<HTMLButtonElement>('button.header-button[aria-label="Console usage"]')

  it('is always in the header, even when the console tab is hidden', async () => {
    await fakeBrowser.storage.local.set({ readMeterTabHidden: true })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    expect(meterButton().title).toBe('Console usage')
    expect([...container.querySelectorAll('.header-button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Console usage',
      'Settings',
    ])
  })

  it('a click sends openReadMeter to the background without a session: the background finds which console tab it belongs to, and the view does not change', async () => {
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      openReadMeter: () => ({ data: { opened: true } }),
    })
    await mount()

    click(meterButton())
    await flushAsync(2)

    expect(sent.filter((s) => s.type === 'openReadMeter')).toEqual([{ type: 'openReadMeter', data: {} }])
    expect(container.querySelector('.links')).not.toBeNull()
  })
})

describe('popup: export settings (2026-09-23)', () => {
  // This is a regression test. The settings are written to **the same place** as in the console's settings dialog
  // (exportOptions in storage.local) and saved only when Save is clicked. The popup sends no events to the background:
  // the only `ui_view` is the `popup` one of main.tsx (popup.view.test.tsx). From the evening of 2026-10-14 to 12-13
  // the settings view read the plan (`getLicense`) and hid the four advanced-only settings from basic; settings no
  // longer depend on the plan ('settings do not depend on the plan' below).

  function setting(name: string) {
    return query<HTMLInputElement>(`.settings input[name="${name}"]`)
  }

  function layout() {
    return query<HTMLSelectElement>('.settings select[name="jsonLayout"]')
  }

  function chooseLayout(value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

    act(() => {
      setter?.call(layout(), value)
      layout().dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  async function openSettings() {
    click(query('button[aria-label="Settings"]'))
    await flushAsync()
  }

  it('the gear in the header opens the settings view: no footer, and the back button returns to the first screen', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    expect(query('.view-header .title').textContent).toBe('Settings')
    expect(container.querySelector('.links')).toBeNull()
    expect(container.querySelectorAll('a[href^="http"]')).toHaveLength(0)

    click(query('button[aria-label="Back"]'))

    expect(container.querySelector('.links')).not.toBeNull()
  })

  it('the settings view fixes the popup height and scrolls only the list: a shortcut scrolls to its group, the group in view lights up and follows the scroll, and going back releases the fixed height (2026-10-14)', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    expect(query('.popup').classList.contains('fixed-height')).toBe(false)

    await openSettings()

    // The height (600px) and the scrolling are `.popup.fixed-height` and `.settings-body` in style.scss. happy-dom does
    // not do layout, so only the classes and places are checked.
    expect(query('.popup').classList.contains('fixed-height')).toBe(true)

    const body = query('.settings-view > .settings-body')

    // The three groups (plus a fourth for display settings since 2026-11-20, a fifth for Gemini since 2026-12-11 and a
    // sixth for cut values since 2026-12-14) are in one scroll box, and the view header (shortcuts) and the Save row
    // are outside it (always visible). The Gemini and cut value groups have no shortcut. They have no `data-section`
    // either, so Display stays lit even when scrolled to the end.
    expect(
      Array.from(body.querySelectorAll('.settings-section')).map((section) => section.getAttribute('data-section')),
    ).toEqual(['file', 'columns', 'values', 'display', null, null])
    expect(body.contains(query('.view-header'))).toBe(false)
    expect(body.contains(byText('button', 'Save'))).toBe(false)

    // A shortcut scrolls so that the title of its group is at the top of the box, and lights up right away. The group
    // in view follows the scroll. The rule is the same hook as in the console's dialog, so the detailed cases are in
    // 'keeping the shortcuts in sync with the scroll' in test/firestoreApp.render.test.tsx. There is no layout, so
    // positions are seeded (box 378px, content 1240px; since 2026-11-20 the last group is Display).
    fakeSettingsLayout(
      body,
      { file: 0, columns: 464, values: 760, display: 1000 },
      { top: 90, clientHeight: 378, scrollHeight: 1240 },
    )

    const scrollTo = vi.spyOn(body, 'scrollTo').mockImplementation(() => {})
    const activeJumps = () =>
      Array.from(container.querySelectorAll('.view-header .settings-jump.active')).map((jump) =>
        jump.getAttribute('data-section'),
      )

    expect(activeJumps()).toEqual(['file'])

    click(query('.view-header .settings-jump[data-section="columns"]'))

    expect(scrollTo).toHaveBeenCalledWith({ top: 464, behavior: 'smooth' })
    expect(activeJumps()).toEqual(['columns'])

    scrollSettingsBody(body, 464)
    scrollSettingsBody(body, 760)

    expect(activeJumps()).toEqual(['values'])

    // Scrolled to the end of the box, it is the last group.
    scrollSettingsBody(body, 862)

    expect(activeJumps()).toEqual(['display'])

    scrollSettingsBody(body, 0)

    expect(activeJumps()).toEqual(['file'])

    click(query('button[aria-label="Back"]'))

    expect(query('.popup').classList.contains('fixed-height')).toBe(false)
  })

  it('starts from the stored values, and Save cannot be clicked before a change', async () => {
    await fakeBrowser.storage.local.set({ exportOptions: { flattenCsv: true, documentPath: false } })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    expect(setting('flattenCsv').checked).toBe(true)
    expect(setting('documentPath').checked).toBe(false)
    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)
  })

  it('choosing and clicking Save stores it and says Saved, and sends nothing to the background except the cloud save status', async () => {
    const sent = stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()
    const sentBefore = sent.length

    await openSettings()
    // The only thing the settings view sends when it opens is the cloud save status (the allow row, 2026-11-04). Before
    // 2026-12-13 it also sent a plan read (`getLicense`); settings no longer depend on the plan ('settings do not
    // depend on the plan' below).
    expect(sent.slice(sentBefore).map((message) => message.type)).toEqual(['cloudBackupStatus'])

    const sentAfterOpen = sent.length

    click(setting('documentPath'))

    await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({})

    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
      exportOptions: { ...DEFAULT_EXPORT_OPTIONS, flattenCsv: false, documentPath: true, jsonLayout: 'array' },
    })
    expect(query('.saved-row').textContent).toContain('Saved')
    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)
    expect(sent.slice(sentAfterOpen)).toEqual([])
  })

  it('the JSON format is a dropdown: it starts from the stored lines, and the chosen value is stored as jsonLayout (2026-10-08)', async () => {
    await fakeBrowser.storage.local.set({
      exportOptions: { flattenCsv: true, documentPath: false, jsonLayout: 'lines' },
    })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    expect(
      Array.from(container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.settings [name]')).map(
        (control) => `${control.tagName.toLowerCase()}:${control.name}`,
      ),
      // Since 2026-10-10 there are three groups: file (flatten, delimiter, JSON format, and since 2026-10-14 the
      // type-preserving JSON checkbox under it), columns (path, times) and values (two dropdowns). Since 2026-10-14
      // they are one list (before that they were tabs, and the panels of hidden tabs stayed in the DOM). From the
      // evening of 2026-10-14 to 12-13 basic did not have the four advanced-only ones; the popup's settings no longer
      // depend on the plan ('settings do not depend on the plan' below). The two at the end are the Display group of
      // 2026-11-20, the one after them is the Gemini group of 2026-12-11, and the very last is the cut value group of
      // 2026-12-14.
    ).toEqual([
      'input:flattenCsv',
      'select:csvDelimiter',
      'select:jsonLayout',
      'input:jsonTypes',
      'input:documentPath',
      'input:documentTimes',
      'select:timestampFormat',
      'select:referenceFormat',
      'select:popupTheme',
      'input:hideLogo',
      'input:autoSend',
      'select:originals',
    ])
    expect(layout().value).toBe('lines')
    expect(Array.from(layout().options).map((option) => option.value)).toEqual(['array', 'map', 'lines', 'yaml'])
    expect(container.querySelector(`.settings label[for="${layout().id}"]`)?.textContent).toBe('JSON format')

    chooseLayout('array')
    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
      exportOptions: { ...DEFAULT_EXPORT_OPTIONS, flattenCsv: true, documentPath: false, jsonLayout: 'array' },
    })
  })

  it('when saving fails it says so and does not say Saved', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await mount()

    await openSettings()
    click(setting('flattenCsv'))
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    click(byText('button', 'Save'))
    await flushAsync()

    expect(query('.error-row').textContent).toContain('Couldn’t save')
    expect(container.querySelector('.saved-row')).toBeNull()
  })

  it('three shortcuts in the header row and three groups in one list (2026-10-14, tabs before that): a single Save also stores what was chosen in another group', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    // The shortcuts are in the header row, where the tabs of 2026-10-10 were. The group titles use the same texts in
    // the same order.
    expect(Array.from(container.querySelectorAll('.view-header .settings-jump')).map((t) => t.textContent)).toEqual([
      'File',
      'Columns',
      'Values',
      'Display',
    ])
    // The Gemini group (2026-12-11) and the cut value group (2026-12-14) have no shortcut: the header row has no room
    // for a fifth.
    expect(
      Array.from(container.querySelectorAll('.settings .settings-section > h3')).map((t) => t.textContent),
    ).toEqual(['File', 'Columns', 'Values', 'Display', 'Gemini', 'Cut values'])
    // They are not tabs: there is no selected state and no hidden group.
    expect(container.querySelectorAll('[role="tab"], [role="tabpanel"]')).toHaveLength(0)
    expect(container.querySelectorAll('.settings [hidden]')).toHaveLength(0)

    click(setting('flattenCsv'))

    const select = query<HTMLSelectElement>('.settings select[name="referenceFormat"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

    act(() => {
      setter?.call(select, 'path')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })

    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
      exportOptions: { ...DEFAULT_EXPORT_OPTIONS, flattenCsv: true, referenceFormat: 'path' },
    })
    expect(query('.saved-row').textContent).toContain('Saved')
  })
  it('the columns group and the CSV delimiter (2026-10-10): a single Save stores the delimiter of the file group and the times of the columns group together', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    const names = (name: string) =>
      Array.from(
        query(`.settings-section[data-section="${name}"]`).querySelectorAll<HTMLInputElement | HTMLSelectElement>(
          '[name]',
        ),
      ).map((control) => control.name)

    expect(names('file')).toEqual(['flattenCsv', 'csvDelimiter', 'jsonLayout', 'jsonTypes'])
    expect(names('columns')).toEqual(['documentPath', 'documentTimes'])

    const delimiter = query<HTMLSelectElement>('.settings select[name="csvDelimiter"]')
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

    act(() => {
      setter?.call(delimiter, 'semicolon')
      delimiter.dispatchEvent(new Event('change', { bubbles: true }))
    })
    click(setting('documentTimes'))
    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
      exportOptions: { ...DEFAULT_EXPORT_OPTIONS, csvDelimiter: 'semicolon', documentTimes: true },
    })
    expect(query('.saved-row').textContent).toContain('Saved')
  })

  describe('Reset to defaults (2026-10-10)', () => {
    /** All eight set to something other than the default. */
    const ALL_CHANGED = {
      flattenCsv: true,
      csvDelimiter: 'semicolon',
      documentPath: true,
      documentTimes: true,
      jsonLayout: 'yaml',
      timestampFormat: 'unixMillis',
      referenceFormat: 'path',
      jsonTypes: true,
    }

    function resetButton() {
      return query<HTMLButtonElement>('.settings-actions button.reset')
    }

    /** The control values of the three groups, which are one list. */
    function controlValues() {
      return Object.fromEntries(
        Array.from(container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.settings [name]')).map(
          (control) => [control.name, control instanceof HTMLInputElement ? control.checked : control.value],
        ),
      )
    }

    it('is disabled when all stored values are defaults: a text button in the same row as Save, with a tooltip that says it covers all settings and needs a save', async () => {
      stubBackground({ getActivationInfo: () => ({ data: null }) })
      await mount()

      await openSettings()

      expect(resetButton().disabled).toBe(true)
      expect(resetButton().textContent).toBe('Reset to defaults')
      expect(resetButton().classList.contains('text-button')).toBe(true)
      expect(resetButton().getAttribute('title')).toBe(
        'Puts every setting back to its default. Nothing changes until you save.',
      )
      // It does not take another row: it is inside the same `.settings-actions` as Save.
      expect(resetButton().parentElement).toBe(byText('button', 'Save').parentElement)
    })

    it('resets all eight of the three groups at once but changes only the draft: Save is needed to store it', async () => {
      await fakeBrowser.storage.local.set({ exportOptions: ALL_CHANGED })
      // All eight are shown without a license too (2026-12-13, settings do not depend on the plan). Before that, basic
      // reset only the four it could see.
      stubBackground({ getActivationInfo: () => ({ data: null }) })
      await mount()

      await openSettings()

      expect(resetButton().disabled).toBe(false)
      expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)

      click(resetButton())

      expect(controlValues()).toEqual({
        flattenCsv: false,
        csvDelimiter: 'comma',
        jsonLayout: 'array',
        documentPath: false,
        documentTimes: false,
        timestampFormat: 'iso',
        referenceFormat: 'name',
        jsonTypes: false,
        popupTheme: 'device',
        hideLogo: false,
        autoSend: false,
        originals: 'ask',
      })
      expect(resetButton().disabled).toBe(true)
      // Not saved yet.
      await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({ exportOptions: ALL_CHANGED })

      click(byText('button', 'Save'))
      await flushAsync()

      await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({
        exportOptions: DEFAULT_EXPORT_OPTIONS,
      })
      expect(query('.saved-row').textContent).toContain('Saved')
    })

    it('leaving with the back button after a reset stores nothing', async () => {
      await fakeBrowser.storage.local.set({ exportOptions: ALL_CHANGED })
      stubBackground({ getActivationInfo: () => ({ data: null }) })
      await mount()

      await openSettings()
      click(resetButton())
      click(query('button[aria-label="Back"]'))
      await flushAsync()

      await expect(fakeBrowser.storage.local.get('exportOptions')).resolves.toEqual({ exportOptions: ALL_CHANGED })
    })

    it('the Saved text right after saving disappears on a reset (the draft differs from the stored values again)', async () => {
      stubBackground({ getActivationInfo: () => ({ data: null }) })
      await mount()

      await openSettings()
      click(setting('flattenCsv'))
      click(byText('button', 'Save'))
      await flushAsync()

      expect(query('.saved-row').textContent).toContain('Saved')

      click(resetButton())

      expect(container.querySelector('.saved-row')).toBeNull()
      expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(false)
    })
  })

  describe('settings do not depend on the plan (2026-12-13)', () => {
    // From the evening of 2026-10-14 to 12-13 the popup read the plan (`getLicense`) and hid the four advanced-only
    // settings from basic. When the free limit became one active project (see the header comment of
    // utils/googleProject.ts), the free plan came to export everything in the active project too. The popup has no
    // project, so all groups are always shown. The console's dialog follows the project of its tab
    // (test/firestoreApp.render.test.tsx).
    function controlNames() {
      return Array.from(container.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.settings [name]')).map(
        (control) => control.name,
      )
    }

    function jumpsShown() {
      return Array.from(container.querySelectorAll('.view-header .settings-jump')).map((jump) => jump.textContent)
    }

    it('without a license the shortcuts and groups are still `File | Columns | Values | Display` with eight export rows, and the plan is not asked for', async () => {
      const sent = stubBackground({ getActivationInfo: () => ({ data: null }) })
      await mount()

      await openSettings()

      expect(jumpsShown()).toEqual(['File', 'Columns', 'Values', 'Display'])
      expect(controlNames()).toEqual([
        'flattenCsv',
        'csvDelimiter',
        'jsonLayout',
        'jsonTypes',
        'documentPath',
        'documentTimes',
        'timestampFormat',
        'referenceFormat',
        'popupTheme',
        'hideLogo',
        'autoSend',
        'originals',
      ])
      expect(sent.map((message) => message.type)).not.toContain('getLicense')
    })
  })
})

describe('popup: display settings (2026-11-20)', () => {
  // The option to hide the Firexport logo, and the option to have the popup theme follow the device or be set to light
  // or dark. They are the `Display` group after the export groups and are written to a different key than the export
  // settings (displayOptions in storage.local, utils/displayOptions.ts). The same single Save stores them, and "Reset
  // to defaults" resets them too. How the theme is applied to the popup (`<html data-theme>`) is in
  // test/displayOptions.test.ts, and the console's logo is in test/firexportLogo.render.test.tsx.

  async function openSettings() {
    click(query('button[aria-label="Settings"]'))
    await flushAsync()
  }

  function theme() {
    return query<HTMLSelectElement>('.settings select[name="popupTheme"]')
  }

  function hideLogo() {
    return query<HTMLInputElement>('.settings input[name="hideLogo"]')
  }

  function chooseTheme(value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

    act(() => {
      setter?.call(theme(), value)
      theme().dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  it('is the fourth group, after the export groups: a theme dropdown (device, light, dark) and a logo checkbox, each row only a name', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    const section = query('.settings-section[data-section="display"]')

    expect(section.querySelector('h3')?.textContent).toBe('Display')
    expect(
      Array.from(section.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]')).map(
        (control) => `${control.tagName.toLowerCase()}:${control.name}`,
      ),
    ).toEqual(['select:popupTheme', 'input:hideLogo'])
    expect(section.querySelector(`label[for="${theme().id}"]`)?.textContent).toBe('Popup theme')
    expect(Array.from(theme().options).map((option) => [option.value, option.textContent])).toEqual([
      ['device', 'Device'],
      ['light', 'Light'],
      ['dark', 'Dark'],
    ])
    expect(theme().value).toBe('device')
    expect(hideLogo().closest('label')?.textContent).toBe('Hide the Firexport logo in the console')
    expect(hideLogo().checked).toBe(false)
    // There is no description (the rule: on-screen text is names, states, buttons and errors only).
    expect(section.querySelectorAll('.description')).toHaveLength(0)
  })

  it('starts from the stored values and writes to displayOptions on Save, without creating a key for the unchanged export settings', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { popupTheme: 'dark', hideLogo: false } })
    const sent = stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    const sentAfterOpen = sent.length

    expect(theme().value).toBe('dark')
    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)

    chooseTheme('light')
    click(hideLogo())

    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(false)

    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get(['displayOptions', 'exportOptions'])).resolves.toEqual({
      displayOptions: { popupTheme: 'light', hideLogo: true },
    })
    expect(query('.saved-row').textContent).toContain('Saved')
    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)
    // The popup does not send the save to the background: it writes to storage.local directly.
    expect(sent.slice(sentAfterOpen)).toEqual([])
  })

  it('changing only export settings does not create the displayOptions key', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()
    click(query('.settings input[name="flattenCsv"]'))
    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('displayOptions')).resolves.toEqual({})
  })

  it('keeps fields this build does not know', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { popupTheme: 'light', later: 1 } })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()
    chooseTheme('dark')
    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('displayOptions')).resolves.toEqual({
      displayOptions: { popupTheme: 'dark', hideLogo: false, later: 1 },
    })
  })

  it('Reset to defaults resets the display group too (draft only), and is enabled even when only display is not at its default', async () => {
    await fakeBrowser.storage.local.set({ displayOptions: { popupTheme: 'dark', hideLogo: true } })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    const reset = query<HTMLButtonElement>('.settings-actions button.reset')

    expect(reset.disabled).toBe(false)

    click(reset)

    expect(theme().value).toBe('device')
    expect(hideLogo().checked).toBe(false)
    expect(reset.disabled).toBe(true)
    await expect(fakeBrowser.storage.local.get('displayOptions')).resolves.toEqual({
      displayOptions: { popupTheme: 'dark', hideLogo: true },
    })

    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get(['displayOptions', 'exportOptions'])).resolves.toEqual({
      displayOptions: { popupTheme: 'device', hideLogo: false },
    })
  })

  it('says so when saving fails', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await mount()

    await openSettings()
    click(hideLogo())
    vi.spyOn(fakeBrowser.storage.local, 'set').mockRejectedValueOnce(new Error('quota'))

    click(byText('button', 'Save'))
    await flushAsync()

    expect(query('.error-row').textContent).toContain('Couldn’t save')
    expect(container.querySelector('.saved-row')).toBeNull()
  })
})

describe('popup: Gemini settings (2026-12-11)', () => {
  // The `Gemini` group after the Display group: whether "Ask Gemini" in the quick query form also presses send
  // automatically after writing the question. It is written to a different key (geminiOptions in storage.local,
  // utils/geminiOptions.ts). The same single Save stores it, and "Reset to defaults" resets it too. The form reading it
  // is covered by test/quickQuery.render.test.tsx.

  async function openSettings() {
    click(query('button[aria-label="Settings"]'))
    await flushAsync()
  }

  function autoSend() {
    return query<HTMLInputElement>('.settings input[name="autoSend"]')
  }

  it('is the fifth group, after display: one automatic sending checkbox, only a name, off by default, with no shortcut', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    const section = autoSend().closest('.settings-section') as HTMLElement

    expect(section.querySelector('h3')?.textContent).toBe('Gemini')
    expect(section.previousElementSibling?.getAttribute('data-section')).toBe('display')
    expect(section.hasAttribute('data-section')).toBe(false)
    expect(Array.from(section.querySelectorAll<HTMLInputElement>('[name]')).map((control) => control.name)).toEqual([
      'autoSend',
    ])
    expect(autoSend().closest('label')?.textContent).toBe('Send questions automatically')
    expect(autoSend().checked).toBe(false)
    expect(section.querySelectorAll('.description')).toHaveLength(0)
    expect(container.querySelector('.view-header .settings-jump[data-section="gemini"]')).toBeNull()
  })

  it('starts from the stored value and writes to geminiOptions on Save, without creating other keys and keeping unknown fields', async () => {
    await fakeBrowser.storage.local.set({ geminiOptions: { later: 1 } })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    expect(autoSend().checked).toBe(false)
    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)

    click(autoSend())

    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(false)

    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get(['geminiOptions', 'exportOptions', 'displayOptions'])).resolves.toEqual({
      geminiOptions: { autoSend: true, later: 1 },
    })
    expect(query('.saved-row').textContent).toContain('Saved')
    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)
  })

  it('Reset to defaults resets the Gemini group too (draft only), and is enabled even when only Gemini is not at its default', async () => {
    await fakeBrowser.storage.local.set({ geminiOptions: { autoSend: true } })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    const reset = query<HTMLButtonElement>('.settings-actions button.reset')

    expect(autoSend().checked).toBe(true)
    expect(reset.disabled).toBe(false)

    click(reset)

    expect(autoSend().checked).toBe(false)
    expect(reset.disabled).toBe(true)
    await expect(fakeBrowser.storage.local.get('geminiOptions')).resolves.toEqual({
      geminiOptions: { autoSend: true },
    })

    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('geminiOptions')).resolves.toEqual({
      geminiOptions: { autoSend: false },
    })
  })
})

describe('popup: cut value settings (2026-12-14)', () => {
  // The console's dialog tells the user about cut values, and there the user can choose not to see it again. That
  // setting can also be changed in the popup. It is the `Cut values` group after the Gemini group: whether to load the
  // originals of cut values in query editor results (ask every time, always, never). It is written to a different key
  // (cutValueOptions in storage.local, utils/cutValueOptions.ts). The same single Save stores it, and "Reset to
  // defaults" resets it too. The console's dialog writing it and the export following it are covered by
  // test/useApp.pipelineRows.test.ts.

  async function openSettings() {
    click(query('button[aria-label="Settings"]'))
    await flushAsync()
  }

  function originals() {
    return query<HTMLSelectElement>('.settings select[name="originals"]')
  }

  function choose(value: string) {
    act(() => {
      originals().value = value
      originals().dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  it('is the sixth group, after Gemini: one dropdown for loading originals, only a name, asking every time by default, with no shortcut', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    const section = originals().closest('.settings-section') as HTMLElement

    expect(section.querySelector('h3')?.textContent).toBe('Cut values')
    expect(section.previousElementSibling?.querySelector('h3')?.textContent).toBe('Gemini')
    expect(section.nextElementSibling).toBeNull()
    expect(section.hasAttribute('data-section')).toBe(false)
    expect(Array.from(section.querySelectorAll<HTMLSelectElement>('[name]')).map((control) => control.name)).toEqual([
      'originals',
    ])
    expect(container.querySelector(`.settings label[for="${originals().id}"]`)?.textContent).toBe('Load originals')
    expect(originals().value).toBe('ask')
    expect(Array.from(originals().options).map((option) => [option.value, option.textContent])).toEqual([
      ['ask', 'Ask every time'],
      ['always', 'Always'],
      ['never', 'Never'],
    ])
    expect(section.querySelectorAll('.description')).toHaveLength(0)
  })

  it("starts from the stored value: what 'Don’t show again' in the dialog wrote is undone here, without creating other keys and keeping unknown fields", async () => {
    await fakeBrowser.storage.local.set({ cutValueOptions: { originals: 'never', later: 1 } })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    expect(originals().value).toBe('never')
    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)

    choose('ask')

    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(false)

    click(byText('button', 'Save'))
    await flushAsync()

    await expect(
      fakeBrowser.storage.local.get(['cutValueOptions', 'exportOptions', 'displayOptions', 'geminiOptions']),
    ).resolves.toEqual({ cutValueOptions: { originals: 'ask', later: 1 } })
    expect(query('.saved-row').textContent).toContain('Saved')
    expect(byText<HTMLButtonElement>('button', 'Save').disabled).toBe(true)
  })

  it('Reset to defaults resets the cut value group too (draft only), and is enabled even when only this group is not at its default', async () => {
    await fakeBrowser.storage.local.set({ cutValueOptions: { originals: 'always' } })
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openSettings()

    const reset = query<HTMLButtonElement>('.settings-actions button.reset')

    expect(originals().value).toBe('always')
    expect(reset.disabled).toBe(false)

    click(reset)

    expect(originals().value).toBe('ask')
    expect(reset.disabled).toBe(true)
    await expect(fakeBrowser.storage.local.get('cutValueOptions')).resolves.toEqual({
      cutValueOptions: { originals: 'always' },
    })

    click(byText('button', 'Save'))
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('cutValueOptions')).resolves.toEqual({
      cutValueOptions: { originals: 'ask' },
    })
  })
})

describe('popup: feedback (2026-10-06)', () => {
  // Feedback and questions are taken both in the extension and on the landing site; in the extension it is the popup.
  // The button in the footer opens the view, and the only thing sent is `submitFeedback` to the background (the shape
  // that goes to Firestore is in background.feedback.test.ts). It sends no analytics events.
  async function openFeedback() {
    click(byText('.links button', 'Send feedback'))
    await flushAsync()
  }

  function sendButton() {
    return query<HTMLButtonElement>('.feedback button[type="submit"]')
  }

  it('Send feedback in the footer opens the feedback view: no footer, and the back button returns to the first screen', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    await openFeedback()

    expect(query('.view-header .title').textContent).toBe('Send feedback')
    expect(container.querySelector('.links')).toBeNull()
    expect([...container.querySelectorAll('.kinds .kind')].map((el) => el.textContent)).toEqual([
      'Bug',
      'Idea',
      'Question',
      'Other',
    ])
    // Email is still a way to reach us: the address that was in the footer moved to the last line of this view.
    expect(query('.view > .note').textContent).toBe('Prefer email? jerry@firexport.dev')
    expect(query<HTMLAnchorElement>('.view > .note a').getAttribute('href')).toBe('mailto:jerry@firexport.dev')

    click(query('button[aria-label="Back"]'))

    expect(container.querySelector('.links')).not.toBeNull()
  })

  it('Send cannot be clicked while the message is empty or only spaces: the topic and the email are optional', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()
    await openFeedback()

    expect(sendButton().disabled).toBe(true)

    typeInto('#feedbackMessage', '   ')
    expect(sendButton().disabled).toBe(true)

    typeInto('#feedbackMessage', 'Export to JSONL please')
    expect(sendButton().disabled).toBe(false)
  })

  it('choosing, writing and sending sends one submitFeedback to the background and says thanks, with no analytics events', async () => {
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      submitFeedback: () => ({ data: { sent: true } }),
    })
    await mount()
    await openFeedback()
    const sentBefore = sent.length

    click(query('.kinds input[value="idea"]'))
    typeInto('#feedbackMessage', 'Export to JSONL please')
    typeInto('#feedbackEmail', 'me@example.com')
    click(sendButton())
    await flushAsync()

    expect(sent.slice(sentBefore)).toEqual([
      {
        type: 'submitFeedback',
        data: { kind: 'idea', message: 'Export to JSONL please', email: 'me@example.com', lang: 'en' },
      },
    ])
    expect(query('.feedback-sent').textContent).toContain('Thank you')
    expect(container.querySelector('.feedback')).toBeNull()
  })

  it('on failure it says so with the email address, and keeps the text so it can be sent again', async () => {
    stubBackground({
      getActivationInfo: () => ({ data: null }),
      submitFeedback: () => ({ data: null, error: { name: 'Error', message: 'feedback not saved: 403' } }),
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await mount()
    await openFeedback()

    typeInto('#feedbackMessage', 'It froze')
    click(sendButton())
    await flushAsync()

    expect(query('.error-row').textContent).toBe('Your message wasn’t sent. Try again, or email jerry@firexport.dev.')
    expect(query<HTMLTextAreaElement>('#feedbackMessage').value).toBe('It froze')
    expect(sendButton().disabled).toBe(false)
  })

  it('an unfinished text stays on this device and is there on reopening: the popup closes when it loses focus', async () => {
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()
    await openFeedback()

    click(query('.kinds input[value="bug"]'))
    typeInto('#feedbackMessage', 'The Export button is gone')
    await flushAsync()

    await expect(fakeBrowser.storage.local.get('feedbackDraft')).resolves.toEqual({
      feedbackDraft: { kind: 'bug', message: 'The Export button is gone', email: '' },
    })

    // Closes the popup and opens it again.
    await act(async () => {
      root.unmount()
    })
    root = createRoot(container)
    await mount()
    await openFeedback()

    expect(query<HTMLTextAreaElement>('#feedbackMessage').value).toBe('The Export button is gone')
    expect(query<HTMLInputElement>('.kinds input[value="bug"]').checked).toBe(true)
  })
})

// 2026-10-07: the 5-pass pack. The active card draws which pass it is, when it ends, and by when the remaining passes
// must be started, and has no Deactivate. The card of an ended pass starts the next pass with the same key (after a
// confirmation). If the variant is known, the plan name is the name in the price list.
describe('popup: the 5-pass pack (2026-10-07)', () => {
  const ENDS = Date.UTC(2026, 9, 10, 12, 0, 0)
  const KEY_EXPIRES = '2027-10-07T12:00:00.000Z'
  const PASS_KEY = 'PASSKEY-1234-5678-ABCD'

  function passActivation(
    pass: Partial<{ number: number; total: number; used: number; left: number; ended: boolean }> = {},
  ) {
    return {
      ...ACTIVATION,
      licenseKey: PASS_KEY,
      activationLimit: 5,
      activationUsage: 1,
      expiresAt: KEY_EXPIRES,
      variantId: 2178354,
      pass: {
        number: 1,
        total: 5,
        used: 1,
        left: 4,
        startedAt: '2026-10-07T12:00:00.000Z',
        endsAt: ENDS,
        ended: false,
        keyExpiresAt: KEY_EXPIRES,
        ...pass,
      },
    }
  }

  const when = (time: number | string) =>
    new Date(time).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })

  function facts() {
    return [...container.querySelectorAll('.facts > *')].map((el) => el.textContent)
  }

  it('running pass: named 5 passes, draws which one it is, its end and the use-by date, and has no Deactivate', async () => {
    stubBackground({ getActivationInfo: () => ({ data: passActivation() }) })
    await mount()

    expect(query('.plan-badge.advanced').textContent).toBe('Pro · 5 passes')
    expect(facts()).toEqual([
      'License',
      `PASSKEY-${'*'.repeat(PASS_KEY.length - 8)}`,
      'Pass',
      `1 of 5 · ends ${when(ENDS)}`,
      'Use passes by',
      when(KEY_EXPIRES),
    ])
    expect([...container.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Deactivate')).toBe(false)
  })

  it("'Use another key' first says that this pass ends here and coming back starts a new pass, and then goes to the activation view", async () => {
    stubBackground({ getActivationInfo: () => ({ data: passActivation() }) })
    await mount()

    click(byText('button', 'Use another key'))

    expect(query('.confirm p').textContent).toBe(
      'Switching keys ends this pass here. Using this key again starts a new pass.',
    )
    expect(container.querySelector('#licenseKey')).toBeNull()

    click(byText('.confirm button', 'Use another key'))

    expect(container.querySelector('#licenseKey')).not.toBeNull()
  })

  it('ended pass: says it ended, and starts the next pass with the same key only after a confirmation', async () => {
    let started = false

    const sent = stubBackground({
      getActivationInfo: () => ({
        data: started ? passActivation({ number: 2, used: 2, left: 3 }) : passActivation({ ended: true }),
      }),
      validateLicenseKey: () => ({
        data: { error: null, valid: true, pass: { status: 'start', number: 2, total: 5 } },
      }),
      activateLicenseKey: () => {
        started = true
        return { data: { licenseKey: PASS_KEY, instanceId: 'instance-2', endsAt: ENDS } }
      },
    })
    await mount()

    expect(query('.plan-badge').textContent).toBe('Pass 1 of 5 ended')
    expect(container.querySelector('.plan-badge.advanced')).toBeNull()

    click(byText('button', 'Start next pass (4 left)'))
    await flushAsync()

    expect(sent.find((s) => s.type === 'validateLicenseKey')?.data).toEqual({ licenseKey: PASS_KEY })
    expect(query('.confirm p').textContent).toBe('Start pass 2 of 5 now? It lasts 72 hours in this browser profile.')
    // Nothing is activated before the confirmation: that one activation is one pass.
    expect(sent.filter((s) => s.type === 'activateLicenseKey')).toHaveLength(0)

    click(byText('.confirm button', 'Start pass'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'activateLicenseKey')).toHaveLength(1)
    expect(sent.filter((s) => s.type === 'getActivationInfo')).toHaveLength(2)
    expect(query('.plan-badge.advanced').textContent).toBe('Pro · 5 passes')
  })

  it('when the next pass was started elsewhere while clicking on the ended card (running), it reads again and becomes the running card', async () => {
    let calls = 0

    const sent = stubBackground({
      getActivationInfo: () => {
        calls += 1
        return { data: calls === 1 ? passActivation({ ended: true }) : passActivation({ number: 2, used: 2, left: 3 }) }
      },
      validateLicenseKey: () => ({ data: { error: null, valid: true, pass: { status: 'running', endsAt: ENDS } } }),
    })
    await mount()

    expect(container.textContent).toContain('Use passes by')

    click(byText('button', 'Start next pass (4 left)'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'activateLicenseKey')).toHaveLength(0)
    expect(sent.filter((s) => s.type === 'getActivationInfo')).toHaveLength(2)
    expect(query('.plan-badge.advanced').textContent).toBe('Pro · 5 passes')
    expect(container.textContent).not.toContain('Start next pass')
  })

  it('when the key expires before the 72 hours are over, the confirmation gives that time', async () => {
    const capped = Date.UTC(2026, 9, 8, 12, 0, 0)

    stubBackground({
      getActivationInfo: () => ({ data: passActivation({ ended: true }) }),
      validateLicenseKey: () => ({
        data: { error: null, valid: true, pass: { status: 'start', number: 2, total: 5, endsAt: capped } },
      }),
    })
    await mount()

    click(byText('button', 'Start next pass (4 left)'))
    await flushAsync()

    expect(query('.confirm p').textContent).toBe(
      `Start pass 2 of 5 now? It runs until ${when(capped)} in this browser profile.`,
    )
  })

  it('Cancel in the confirmation of an ended pass activates nothing', async () => {
    const sent = stubBackground({
      getActivationInfo: () => ({ data: passActivation({ ended: true }) }),
      validateLicenseKey: () => ({
        data: { error: null, valid: true, pass: { status: 'start', number: 2, total: 5 } },
      }),
    })
    await mount()

    click(byText('button', 'Start next pass (4 left)'))
    await flushAsync()
    click(byText('.confirm button', 'Cancel'))

    expect(container.querySelector('.confirm')).toBeNull()
    expect(sent.filter((s) => s.type === 'activateLicenseKey')).toHaveLength(0)
  })

  it('used-up pass: says so and opens the store in a new tab, with no button for a next pass', async () => {
    stubBackground({
      getActivationInfo: () => ({ data: passActivation({ ended: true, number: 5, used: 5, left: 0 }) }),
    })
    await mount()

    expect(query('.plan-badge').textContent).toBe('Pass 5 of 5 ended')
    expect(container.textContent).toContain('All 5 passes used')
    expect(container.textContent).not.toContain('Start next pass')
    // With no passes left there is no 'use by' line either.
    expect(container.textContent).not.toContain('Use passes by')

    const buy = byText<HTMLAnchorElement>('a.primary', 'Get a license')

    expect(buy.href).toBe('https://firexport.lemonsqueezy.com/')
    expect(buy.target).toBe('_blank')
  })

  it('used-up pass: "Remove this key" removes the key without asking and returns to the free screen, without sending a deactivate (2026-10-08)', async () => {
    const sent = stubBackground({
      getActivationInfo: () => ({ data: passActivation({ ended: true, number: 5, used: 5, left: 0 }) }),
    })
    await mount()

    click(byText('button', 'Remove this key'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'removePassKey')).toHaveLength(1)
    expect(sent.filter((s) => s.type === 'deactivateLicense')).toHaveLength(0)
    expect(byText('button', 'See plans')).toBeTruthy()
  })

  it('when the background refuses the removal it shows that text and stays on the card', async () => {
    stubBackground({
      getActivationInfo: () => ({ data: passActivation({ ended: true, number: 5, used: 5, left: 0 }) }),
      removePassKey: () => ({ error: { name: 'NotPassKey', message: 'Only a pass key can be removed this way.' } }),
    })
    await mount()

    click(byText('button', 'Remove this key'))
    await flushAsync()

    expect(query('.error-row').textContent).toContain('Only a pass key can be removed this way.')
    expect(container.textContent).toContain('All 5 passes used')
  })

  it('an ended card with passes left has no "Remove this key"', async () => {
    stubBackground({
      getActivationInfo: () => ({ data: passActivation({ ended: true, number: 2, used: 2, left: 3 }) }),
    })
    await mount()

    expect(container.textContent).toContain('Start next pass (3 left)')
    expect(container.textContent).not.toContain('Remove this key')
  })

  it.each([
    // Since 2026-11-23 the plan name is Pro (before that Advanced).
    [2178320, '2026-10-10T00:00:00.000Z', 'Pro · 3-day pass'],
    [621271, null, 'Pro · Lifetime'],
    [668070, '2026-11-01T00:00:00.000Z', 'Pro · Subscription'],
    [undefined, '2026-11-01T00:00:00.000Z', 'Pro · Subscription'],
  ])('plan name: variant %s with expiry %s is "%s"', async (variantId, expiresAt, label) => {
    stubBackground({ getActivationInfo: () => ({ data: { ...ACTIVATION, expiresAt, variantId, pass: null } }) })
    await mount()

    expect(query('.plan-badge.advanced').textContent).toBe(label)
    // A key that is not a pass can be deactivated as before.
    expect(byText('button', 'Deactivate')).toBeTruthy()
  })

  describe('activation view', () => {
    async function typeAndActivate(sentAnswers: Record<string, (data: any) => any>) {
      const sent = stubBackground({ getActivationInfo: () => ({ data: null }), ...sentAnswers })
      await mount()

      click(byText('button', 'Activate a key'))
      typeInto('#licenseKey', PASS_KEY)
      click(byText('button', 'Activate'))
      await flushAsync()

      return sent
    }

    it('for a pass key asks about starting that numbered pass, and activates only on Start pass', async () => {
      const sent = await typeAndActivate({
        validateLicenseKey: () => ({
          data: { error: null, valid: true, pass: { status: 'start', number: 1, total: 5 } },
        }),
        activateLicenseKey: () => ({ data: { licenseKey: PASS_KEY, instanceId: 'i1', endsAt: ENDS } }),
      })

      expect(query('.confirm p').textContent).toBe('Start pass 1 of 5 now? It lasts 72 hours in this browser profile.')
      expect(sent.filter((s) => s.type === 'activateLicenseKey')).toHaveLength(0)

      click(byText('.confirm button', 'Start pass'))
      await flushAsync()

      // Tells the background that this activation was confirmed, so that LS's limit error is recognized as 'All N
      // passes used' even without meta.
      expect(sent.find((s) => s.type === 'activateLicenseKey')?.data).toEqual({ licenseKey: PASS_KEY, pass: true })
    })

    it('does not activate a key that is already running in this profile, and says so', async () => {
      const sent = await typeAndActivate({
        validateLicenseKey: () => ({ data: { error: null, valid: true, pass: { status: 'running', endsAt: ENDS } } }),
      })

      expect(query('.confirm p').textContent).toBe(
        `This pass is already running in this browser profile until ${when(ENDS)}.`,
      )
      expect(sent.filter((s) => s.type === 'activateLicenseKey')).toHaveLength(0)
    })

    it('for a used-up key gives the number of passes instead of the LS error', async () => {
      const sent = await typeAndActivate({
        validateLicenseKey: () => ({ data: { error: null, valid: true, pass: { status: 'usedUp', total: 5 } } }),
      })

      expect(query('.error-row').textContent).toContain('All 5 passes used')
      expect(sent.filter((s) => s.type === 'activateLicenseKey')).toHaveLength(0)
    })

    it('when activation after the confirmation is PassesUsedUp (another browser used the last pass meanwhile), gives that number', async () => {
      await typeAndActivate({
        validateLicenseKey: () => ({
          data: { error: null, valid: true, pass: { status: 'start', number: 5, total: 5 } },
        }),
        activateLicenseKey: () => ({
          error: { name: 'PassesUsedUp', message: 'This license key has reached the activation limit.' },
        }),
      })

      click(byText('.confirm button', 'Start pass'))
      await flushAsync()

      expect(query('.error-row').textContent).toContain('All 5 passes used')
      expect(container.querySelector('.confirm')).toBeNull()
    })
  })
})

describe('popup: Google account screen (2026-11-06)', () => {
  // popup/AccountView.tsx. It merged the earlier Google account view (2026-10-12: connect, disconnect) and the cloud
  // save view (2026-11-03: turn on, turn off, delete). What was decided: sign-in and allowing access; signing in means
  // saving (no way to turn it off); signing out means the same one thing on every computer; several accounts; no delete
  // on the screen; and no explanatory text on the screen. The button is shown only when the manifest has the `identity`
  // permission. It sends googleConnections and cloudBackupStatus (on opening), googleConnect and googleDisconnect, and
  // no analytics events. It is fixed at 600px and only the body scrolls (like the settings view).
  const ME = 'me@example.com'
  const SAVED_AT = Date.UTC(2026, 10, 3, 9, 30)
  const STATUS = {
    available: true,
    mode: 'unset',
    accounts: [],
    waitingForConsole: 0,
    otherAccounts: [],
    issues: [],
    consoleAccount: null,
    signedOut: [],
  }
  const SIGNED_IN = {
    ...STATUS,
    mode: 'on',
    accounts: [{ account: ME, projects: 2, syncedAt: SAVED_AT, pending: false, issue: null }],
  }
  const googleButton = () =>
    container.querySelector<HTMLButtonElement>('button.header-button[aria-label="Google account"]')
  const primary = () => query<HTMLButtonElement>('.account-actions .primary')
  const row = (account: string) =>
    [...container.querySelectorAll<HTMLElement>('.account-row')].find(
      (item) => item.querySelector('.email')?.textContent === account,
    ) as HTMLElement
  const buttonsIn = (element: Element) => [...element.querySelectorAll('button')].map((button) => button.textContent)
  const buttonIn = (element: Element, text: string) =>
    [...element.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === text,
    ) as HTMLButtonElement
  const connections =
    (...items: { account: string; scopes: string[]; signedIn?: boolean }[]) =>
    () => ({
      data: { available: true, connections: items.map((item) => ({ expiresAt: 1, signedIn: false, ...item })) },
    })

  function withIdentityPermission(permissions = ['storage', 'identity']) {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '1.5.0', permissions } as any)
  }

  async function openAccount() {
    const button = googleButton()

    if (!button) {
      throw new Error('no Google account button')
    }

    click(button)
    await flushAsync()
  }

  it('without the identity permission in the manifest (a prod build) the header has no button', async () => {
    withIdentityPermission(['storage'])
    stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    expect(googleButton()).toBeNull()
  })

  it('the header has a single button (the cloud button was removed): it opens at a fixed 600px, with no footer and no explanatory text, with sign-in and the privacy policy link', async () => {
    withIdentityPermission()
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections(),
      cloudBackupStatus: () => ({ data: STATUS }),
    })
    await mount()

    expect([...container.querySelectorAll('.header-button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Console usage',
      'Google account',
      'Settings',
    ])

    await openAccount()

    expect(sent.map((s) => s.type)).toEqual(expect.arrayContaining(['googleConnections', 'cloudBackupStatus']))
    expect(query('.view-header .title').textContent).toBe('Google account')
    expect(query('.popup').classList.contains('fixed-height')).toBe(true)
    expect(container.querySelector('.links')).toBeNull()
    expect(container.querySelector('.account-row')).toBeNull()
    expect(primary().textContent).toBe('Sign in')
    expect(primary().disabled).toBe(false)
    // There is no explanatory text: names, states, buttons and errors only, by design. The privacy policy link stands
    // in for the list of facts.
    expect(
      container.querySelectorAll('.account-view .blurb, .account-view .note, .account-view ul.backup-facts'),
    ).toHaveLength(0)
    expect(query<HTMLAnchorElement>('.account-actions a.privacy').href).toBe('https://firexport.dev/privacy/')
    expect(query('.account-actions a.privacy').textContent).toBe('Privacy policy')

    click(query('button[aria-label="Back"]'))

    expect(container.querySelector('.links')).not.toBeNull()
  })

  it('signed-in account: the save state, ✓ name or [Allow access] per permission, [Sign out], and the button below signs in with another account', async () => {
    withIdentityPermission()
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections({ account: ME, scopes: ['firestore'], signedIn: true }),
      cloudBackupStatus: () => ({ data: SIGNED_IN }),
      googleConnect: () => ({ data: { account: ME, scopes: ['firestore', 'identityToolkit'], expiresAt: 2 } }),
    })
    await mount()
    await openAccount()

    const me = row(ME)
    expect(me.classList.contains('signedIn')).toBe(true)
    expect(me.querySelector('.email')?.getAttribute('title')).toBe(ME)
    // Since 2026-11-20 'N projects' is the number of Firebase projects the account can see. This account does not have
    // the project list permission, so the number is unknown and is not shown (`projects: 2` in the cloud status, the
    // number of projects with saved quick queries, is no longer shown). The save time was removed too (2026-11-20), so
    // this account has no small text.
    expect(me.querySelector('.detail')).toBeNull()
    // 2026-11-18: the third permission, "Project list" (`projects` = `firebase.readonly`, the list of the active
    // project select), is in the same place.
    expect([...me.querySelectorAll('.account-permissions li')].map((li) => li.textContent)).toEqual([
      '✓ Firestore',
      'AuthenticationAllow access',
      'Project listAllow access',
    ])
    expect(buttonsIn(me)).toEqual(['Sign out', 'Allow access', 'Allow access'])
    expect(primary().textContent).toBe('Sign in with another account')

    click(buttonIn(me, 'Allow access'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'googleConnect')).toEqual([
      { type: 'googleConnect', data: { scopes: ['identityToolkit'], account: ME } },
    ])
  })

  it('the project count on an account row is the number of Firebase projects that account can see: shared projects count for each account, and it is not shown without the list permission (2026-11-20)', async () => {
    withIdentityPermission()
    const YOU = 'you@example.com'
    const THEM = 'them@example.com'
    stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections(
        { account: ME, scopes: ['firestore', 'projects'], signedIn: true },
        { account: YOU, scopes: ['firestore', 'projects'], signedIn: true },
        { account: THEM, scopes: ['firestore'], signedIn: true },
      ),
      cloudBackupStatus: () => ({
        data: {
          ...SIGNED_IN,
          accounts: [
            { account: ME, projects: 5, syncedAt: SAVED_AT, pending: false, issue: null },
            { account: YOU, projects: 0, syncedAt: null, pending: true, issue: null },
            { account: THEM, projects: 1, syncedAt: SAVED_AT, pending: false, issue: null },
          ],
        },
      }),
      googleFreeProject: () => ({ data: { licensed: false, freeProject: 'shared' } }),
      googleProjectList: () => ({
        data: {
          listed: true,
          projects: [
            { projectId: 'mine', displayName: '', accounts: [ME] },
            { projectId: 'shared', displayName: '', accounts: [ME, YOU] },
          ],
        },
      }),
    })
    await mount()
    await openAccount()

    // The save time and 'waiting to save' are not shown (the same day).
    expect(row(ME).querySelector('.detail')?.textContent).toBe('2 projects')
    expect(row(YOU).querySelector('.detail')?.textContent).toBe('1 project')
    // An account without the list permission: the number is unknown, so there is no line.
    expect(row(THEM).querySelector('.detail')).toBeNull()
  })

  it('an account for which Google answered that access must be allowed again while reading the list (reconnect) goes back to [Allow access] for the project list, and allowing it reads the list again (2026-11-21)', async () => {
    // INFO: This is when this device's record says `projects` was granted, but Google turns the silent flow away with
    // `interaction_required` (the background's `googleProjectList` puts that account in `reconnect`). Before this, the
    // ✓ stayed and only 'Couldn’t load the project list.' was shown, with no way to allow access again.
    withIdentityPermission()
    let reconnect = [ME]
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections({ account: ME, scopes: ['firestore', 'projects'], signedIn: true }),
      cloudBackupStatus: () => ({ data: SIGNED_IN }),
      googleFreeProject: () => ({ data: { licensed: false, freeProject: 'other' } }),
      googleProjectList: () => ({
        data: {
          listed: true,
          projects: reconnect.length > 0 ? [] : [{ projectId: 'alpha', displayName: '', accounts: [ME] }],
          reconnect,
        },
      }),
      googleConnect: () => {
        reconnect = []
        return { data: { account: ME, scopes: ['firestore', 'projects'], expiresAt: 2 } }
      },
    })
    await mount()
    await openAccount()

    const permissions = () => [...row(ME).querySelectorAll('.account-permissions li')].map((li) => li.textContent)
    const projectList = () =>
      [...row(ME).querySelectorAll('.account-permissions li')].find((li) => li.textContent?.startsWith('Project list'))
    const note = () => container.querySelector('.active-project-note')?.textContent ?? null

    expect(permissions()).toEqual(['✓ Firestore', 'AuthenticationAllow access', 'Project listAllow access'])
    // The number is unknown: there is no line, rather than '0 projects'.
    expect(row(ME).querySelector('.detail')).toBeNull()
    // It is not the list failure line: the active project field has the single line asking to allow that permission
    // (the same as without the list permission).
    expect(container.querySelector('.active-project .error-row')).toBeNull()
    expect(note()).toBe('Allow Project list access to change the active project.')

    click(projectList()?.querySelector('button') as HTMLElement)
    await flushAsync()

    expect(sent.filter((s) => s.type === 'googleConnect')).toEqual([
      { type: 'googleConnect', data: { scopes: ['projects'], account: ME } },
    ])
    // The recorded scopes are unchanged, so the connection list alone does not trigger another read: the list is read
    // once more after access is allowed.
    expect(sent.filter((s) => s.type === 'googleProjectList')).toHaveLength(2)
    expect(permissions()).toEqual(['✓ Firestore', 'AuthenticationAllow access', '✓ Project list'])
    expect(row(ME).querySelector('.detail')?.textContent).toBe('1 project')
    expect(note()).toBeNull()
    expect(
      [...(container.querySelector('.active-project select') as HTMLSelectElement).options].map((o) => o.value),
    ).toEqual(['other', 'alpha'])
  })

  it('[Allow access] of an account that does not need to allow again does not read the list again: only a change in the connection list does', async () => {
    withIdentityPermission()
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections({ account: ME, scopes: ['firestore', 'projects'], signedIn: true }),
      cloudBackupStatus: () => ({ data: SIGNED_IN }),
      googleFreeProject: () => ({ data: { licensed: false, freeProject: 'other' } }),
      googleProjectList: () => ({ data: { listed: true, projects: [], reconnect: [] } }),
      googleConnect: () => ({
        data: { account: ME, scopes: ['firestore', 'identityToolkit', 'projects'], expiresAt: 2 },
      }),
    })
    await mount()
    await openAccount()

    click(buttonIn(row(ME), 'Allow access'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'googleConnect')).toEqual([
      { type: 'googleConnect', data: { scopes: ['identityToolkit'], account: ME } },
    ])
    expect(sent.filter((s) => s.type === 'googleProjectList')).toHaveLength(1)
  })

  it('an account that only granted permissions (edge: an old account that was only connected) shows Not signed in, [Sign in] and only the granted permissions, without [Allow access]', async () => {
    withIdentityPermission()
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections({ account: ME, scopes: ['firestore'] }),
      cloudBackupStatus: () => ({ data: STATUS }),
      googleConnect: () => ({ data: { account: ME, scopes: ['firestore'], expiresAt: 2 } }),
    })
    await mount()
    await openAccount()

    const me = row(ME)
    expect(me.classList.contains('permissionOnly')).toBe(true)
    expect(me.querySelector('.account-line')?.textContent).toBe('Not signed inSign in')
    expect([...me.querySelectorAll('.account-permissions li')].map((li) => li.textContent)).toEqual(['✓ Firestore'])
    expect(buttonsIn(me)).toEqual(['Sign out', 'Sign in'])

    click(buttonIn(me, 'Sign in'))
    await flushAsync()

    // Signing in is without scopes: the window asks only for sign-in (the permissions the account already granted come
    // along).
    expect(sent.filter((s) => s.type === 'googleConnect')).toEqual([
      { type: 'googleConnect', data: { scopes: [], account: ME } },
    ])
  })

  it('a console account that is not signed in (signedOut of the status, or a project opened with that account) shows only Not signed in and [Sign in]', async () => {
    withIdentityPermission()
    stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections(),
      cloudBackupStatus: () => ({
        data: {
          ...STATUS,
          signedOut: ['a@example.com', 'b@example.com', 'c@example.com'],
          otherAccounts: [{ account: 'd@example.com', projects: 1 }],
        },
      }),
    })
    await mount()
    await openAccount()

    expect([...container.querySelectorAll('.account-row .email')].map((e) => e.textContent)).toEqual([
      'a@example.com',
      'b@example.com',
      'c@example.com',
      'd@example.com',
    ])

    for (const account of ['a@example.com', 'd@example.com']) {
      expect(row(account).classList.contains('signedOut')).toBe(true)
      expect(buttonsIn(row(account))).toEqual(['Sign in'])
      expect(row(account).querySelector('.account-permissions')).toBeNull()
    }

    // When nobody is signed in, the button below is just the sign-in.
    expect(primary().textContent).toBe('Sign in')
  })

  it('signing out sends googleDisconnect for that account only, without a confirmation, and reads again', async () => {
    withIdentityPermission()
    let signedOut = false
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: () =>
        connections(...(signedOut ? [] : [{ account: ME, scopes: ['firestore'], signedIn: true }]))(),
      cloudBackupStatus: () => ({ data: signedOut ? STATUS : SIGNED_IN }),
      googleDisconnect: () => {
        signedOut = true
        return { data: { disconnected: true } }
      },
    })
    await mount()
    await openAccount()

    click(buttonIn(row(ME), 'Sign out'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'googleDisconnect')).toEqual([
      { type: 'googleDisconnect', data: { account: ME } },
    ])
    expect(container.querySelector('.confirm')).toBeNull()
    expect(container.querySelector('.account-row')).toBeNull()
    expect(primary().textContent).toBe('Sign in')
  })

  it('the button below is a sign-in that picks an account (without scopes): closing the window cancels, and other failures say to try again', async () => {
    withIdentityPermission()
    let answer: any = { error: { name: 'GoogleApiError', message: 'google_api_consent_cancelled' } }
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections(),
      cloudBackupStatus: () => ({ data: STATUS }),
      googleConnect: () => answer,
    })
    await mount()
    await openAccount()

    click(primary())
    await flushAsync()

    expect(sent.filter((s) => s.type === 'googleConnect')).toEqual([{ type: 'googleConnect', data: { scopes: [] } }])
    expect(query('.account-actions .error-row').textContent).toBe('Sign-in cancelled.')

    answer = { error: { name: 'GoogleApiError', message: 'google_api_unreachable' } }
    click(primary())
    await flushAsync()

    expect(query('.account-actions .error-row').textContent).toBe('Couldn’t sign in. Try again.')
  })

  it('without an OAuth client (available false) the button is disabled and it says it is not available in this build', async () => {
    withIdentityPermission()
    stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: () => ({ data: { available: false, connections: [] } }),
      cloudBackupStatus: () => ({ data: { ...STATUS, available: false } }),
    })
    await mount()
    await openAccount()

    expect(primary().disabled).toBe(true)
    expect(query('.account-actions .note').textContent).toBe('Not available in this build.')
  })

  it('a halt that needs a sign-in is an error line and [Sign in], and a halt outside the accounts turned on (the remote was deleted) is one line with the account', async () => {
    withIdentityPermission()
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections({ account: ME, scopes: [], signedIn: true }),
      cloudBackupStatus: () => ({
        data: {
          ...SIGNED_IN,
          accounts: [{ ...SIGNED_IN.accounts[0], issue: { code: 'reconnect', at: 1 }, syncedAt: null, pending: true }],
          issues: [{ account: 'old@example.com', issue: { code: 'deleted_elsewhere', at: 1 } }],
        },
      }),
      googleConnect: () => ({ data: { account: ME, scopes: [], expiresAt: 2 } }),
    })
    await mount()
    await openAccount()

    const me = row(ME)
    expect(me.querySelector('.error-row')?.textContent).toBe('You need to sign in.Sign in')
    expect(query('.account-body > .error-row').textContent).toContain('old@example.com — ')

    click(buttonIn(me.querySelector('.error-row') as Element, 'Sign in'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'googleConnect')).toEqual([
      { type: 'googleConnect', data: { scopes: [], account: ME } },
    ])
  })

  it('reads again when the account list or the cloud save changes while the popup is open', async () => {
    withIdentityPermission()
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: connections(),
      cloudBackupStatus: () => ({ data: STATUS }),
    })
    await mount()
    await openAccount()

    await act(async () => {
      await fakeBrowser.storage.local.set({ googleOAuthAccounts: { [ME]: { scopes: [] } } })
    })
    await flushAsync()
    await act(async () => {
      await fakeBrowser.storage.local.set({ cloudBackup: { schema: 1, mode: 'on', accounts: [ME] } })
    })
    await flushAsync()

    expect(sent.filter((s) => s.type === 'googleConnections')).toHaveLength(3)
  })

  it('the settings view always has a single [Sign in and remember settings] when no account is signed in, and a click signs in from settings (2026-11-06)', async () => {
    withIdentityPermission()
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      getLicense: () => ({ data: null }),
      // INFO: It is shown even before the automatic turning on has looked (even when signedOut is empty): whenever
      // nobody is signed in.
      cloudBackupStatus: () => ({ data: { ...STATUS, consoleAccount: ME } }),
      cloudBackupEnable: () => ({ data: SIGNED_IN }),
    })
    await mount()
    click(query('button.header-button[aria-label="Settings"]'))
    await flushAsync()

    // The description of where settings are saved, the name of the feature ('Cloud save') and 'Not saving' were all
    // removed.
    expect(container.querySelector('.settings-view > .blurb')).toBeNull()
    expect(query('.settings-cloud').textContent).toBe('Sign in and remember settings')
    expect([...container.querySelectorAll('.settings-cloud button')].map((b) => b.textContent)).toEqual([
      'Sign in and remember settings',
    ])

    click(query('.settings-cloud .text-button'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'cloudBackupEnable')).toEqual([
      { type: 'cloudBackupEnable', data: { from: 'settings' } },
    ])
    expect(sent.some((s) => s.type === 'cloudBackupDecline')).toBe(false)
    expect(container.querySelector('.settings-cloud')).toBeNull()
  })

  it('the sign-in row of the settings view is not shown when any account is signed in or when it is not available in this build', async () => {
    for (const status of [SIGNED_IN, { ...STATUS, available: false }]) {
      withIdentityPermission()
      stubBackground({
        getActivationInfo: () => ({ data: null }),
        getLicense: () => ({ data: null }),
        cloudBackupStatus: () => ({ data: status }),
      })
      await mount()
      click(query('button.header-button[aria-label="Settings"]'))
      await flushAsync()

      expect(container.querySelector('.settings-cloud')).toBeNull()
    }
  })
})

describe('popup: active project field (2026-11-18)', () => {
  // `ActiveProject` in popup/AccountView.tsx. On Basic, features work in one project only (the active project,
  // utils/googleProject.ts): all of them since 2026-12-13, and before that only those that use Google access. **This is
  // the only place to change it** (third version, 2026-11-18: a select of the visible projects shows the active one and
  // lets the user pick, and nothing more; the list is every project of the Google accounts). The field is "Active
  // project" and a select, and picking one sends `googleFreeProjectSet`: right away when there is no active project
  // yet, and otherwise after a warning (since 2026-11-20). The list is `googleProjectList`. Advanced says "All
  // projects". Until 2026-12-13 there was no field without any granted permission or active project; now it is always
  // shown. Since 2026-11-20, only on Basic when no account has been granted the project list permission, so the project
  // cannot be changed, one line under the select says to allow that permission to change the active project.
  // The same day the select was grouped by account (so that it is clear which account a project belongs to), with
  // `<optgroup label={account}>`. For a short time there was also a line under the select with the account that
  // returned the current active project, and an entry row with a sub-screen; the line, the row and the sub-screen were
  // removed.
  const ME = 'me@example.com'
  const NOTE = 'Allow Project list access to change the active project.'
  const PROJECTS = [
    { projectId: 'alpha', displayName: 'Alpha', accounts: [ME] },
    { projectId: 'demo', displayName: 'demo', accounts: [ME] },
  ]

  function withIdentityPermission() {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
      version: '1.5.0',
      permissions: ['storage', 'identity'],
    } as any)
  }

  /**
   * Stands in for the background: on `googleFreeProjectSet` it switches to that project. With `list` null, the list
   * fails.
   */
  function stub(
    state: { licensed: boolean; freeProject: string | null },
    {
      scopes = ['firestore', 'projects'],
      list = { listed: true, projects: PROJECTS } as { listed: boolean; projects: typeof PROJECTS } | null,
    } = {},
  ) {
    return stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: () => ({
        data: { available: true, connections: [{ account: ME, scopes, expiresAt: 1, signedIn: true }] },
      }),
      cloudBackupStatus: () => ({ data: null }),
      googleFreeProject: () => ({ data: { ...state } }),
      googleProjectList: () => {
        if (list === null) {
          throw new Error('PERMISSION_DENIED')
        }
        return { data: list }
      },
      googleFreeProjectSet: (data) => {
        state.freeProject = data.projectId
        return { data: { access: 'free', freeProject: data.projectId } }
      },
    })
  }

  async function openAccount() {
    await mount()
    click(query('button.header-button[aria-label="Google account"]'))
    await flushAsync()
  }

  const section = () => container.querySelector<HTMLElement>('.active-project')
  const select = () => section()?.querySelector<HTMLSelectElement>('select') ?? null
  const options = () => [...(select()?.options ?? [])].map((option) => option.textContent)
  /** [account, the rows in it] per group. Rows outside a group are left out. */
  const groups = () =>
    [...(select()?.querySelectorAll('optgroup') ?? [])].map((group) => [
      group.label,
      [...group.querySelectorAll('option')].map((option) => option.textContent),
    ])
  /** The warning before a free user changes the project (2026-11-20). */
  const confirmBox = () => section()?.querySelector<HTMLElement>('.confirm') ?? null
  /** It is one line (2026-11-20): it says only that the settings are deleted, and explains no further. */
  const WARNING = 'Changing the active project deletes your settings.'
  const buttonIn = (scope: Element | null, text: string) =>
    [...(scope?.querySelectorAll('button') ?? [])].find((button) => button.textContent === text) as HTMLElement

  /**
   * The account line under the select existed briefly and was removed (2026-11-20). This checks that it does not come
   * back.
   */
  const accountLine = () => section()?.querySelector('.active-project-account')?.textContent ?? null

  function choose(value: string) {
    const element = select() as HTMLSelectElement
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

    act(() => {
      setter?.call(element, value)
      element.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  it('the active project field under the account rows: the select is grouped by account, and picking one switches to that ID', async () => {
    withIdentityPermission()
    const sent = stub({ licensed: false, freeProject: 'other' })
    await openAccount()

    expect(section()?.querySelector('label')?.textContent).toBe('Active project')
    // If the current active project is not in the list, it is at the very top without a group. If the name differs from
    // the ID, it is 'name (ID)'.
    expect(options()).toEqual(['other', 'Alpha (alpha)', 'demo'])
    expect(groups()).toEqual([[ME, ['Alpha (alpha)', 'demo']]])
    expect(select()?.value).toBe('other')
    expect(select()?.disabled).toBe(false)
    expect(section()?.querySelectorAll('button')).toHaveLength(0)

    choose('demo')
    await flushAsync()

    // For a free user it does not switch right away: the warning comes first (2026-11-20). The select is unchanged.
    expect(sent.filter((s) => s.type === 'googleFreeProjectSet')).toEqual([])
    expect(select()?.value).toBe('other')
    expect(confirmBox()?.querySelector('p')?.textContent).toBe(WARNING)
    expect([...(confirmBox()?.querySelectorAll('button') ?? [])].map((button) => button.textContent)).toEqual([
      'Cancel',
      'Activate demo',
    ])

    click(buttonIn(confirmBox(), 'Activate demo'))
    await flushAsync()

    expect(sent.filter((s) => s.type === 'googleFreeProjectSet')).toEqual([
      { type: 'googleFreeProjectSet', data: { projectId: 'demo' } },
    ])
    expect(confirmBox()).toBeNull()
    expect(select()?.value).toBe('demo')
    expect(options()).toEqual(['Alpha (alpha)', 'demo'])
    // The account is visible only as the group name: the account line under the select was removed (2026-11-20, because
    // an account shown on its own was not understood).
    expect(accountLine()).toBeNull()
  })

  it('[Cancel] in the warning does not switch, and picking another project again asks again with that name (2026-11-20)', async () => {
    withIdentityPermission()
    const sent = stub({ licensed: false, freeProject: 'other' })
    await openAccount()

    choose('demo')
    await flushAsync()
    choose('alpha')
    await flushAsync()

    expect(buttonIn(confirmBox(), 'Activate alpha')).toBeDefined()

    click(buttonIn(confirmBox(), 'Cancel'))
    await flushAsync()

    expect(confirmBox()).toBeNull()
    expect(select()?.value).toBe('other')
    expect(sent.filter((s) => s.type === 'googleFreeProjectSet')).toEqual([])
  })

  it('the first pick with no active project switches right away without asking: there is nothing to delete', async () => {
    withIdentityPermission()
    const sent = stub({ licensed: false, freeProject: null })
    await openAccount()

    choose('demo')
    await flushAsync()

    expect(confirmBox()).toBeNull()
    expect(sent.filter((s) => s.type === 'googleFreeProjectSet')).toEqual([
      { type: 'googleFreeProjectSet', data: { projectId: 'demo' } },
    ])
  })

  it('when the switch fails the warning stays, with an error line', async () => {
    withIdentityPermission()
    stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: () => ({
        data: {
          available: true,
          connections: [{ account: ME, scopes: ['firestore', 'projects'], expiresAt: 1, signedIn: true }],
        },
      }),
      cloudBackupStatus: () => ({ data: null }),
      googleFreeProject: () => ({ data: { licensed: false, freeProject: 'other' } }),
      googleProjectList: () => ({ data: { listed: true, projects: PROJECTS } }),
      googleFreeProjectSet: () => {
        throw new Error('QUOTA_BYTES quota exceeded')
      },
    })
    await openAccount()

    choose('demo')
    await flushAsync()
    click(buttonIn(confirmBox(), 'Activate demo'))
    await flushAsync()

    expect(confirmBox()).not.toBeNull()
    expect(select()?.value).toBe('other')
    expect(section()?.querySelector('.error-row')?.textContent).toBe('Couldn’t activate. Try again.')
  })

  it('with several accounts there is a group per account, in the order of the connection list, and shared projects are in each group (2026-11-20)', async () => {
    withIdentityPermission()
    const YOU = 'you@example.com'
    stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: () => ({
        data: {
          available: true,
          connections: [
            { account: ME, scopes: ['firestore', 'projects'], expiresAt: 1, signedIn: true },
            { account: YOU, scopes: ['firestore', 'projects'], expiresAt: 1, signedIn: true },
          ],
        },
      }),
      cloudBackupStatus: () => ({ data: null }),
      googleFreeProject: () => ({ data: { licensed: false, freeProject: 'shared' } }),
      googleProjectList: () => ({
        data: {
          listed: true,
          projects: [
            { projectId: 'mine', displayName: 'Mine', accounts: [ME] },
            { projectId: 'shared', displayName: '', accounts: [ME, YOU] },
            { projectId: 'yours', displayName: '', accounts: [YOU] },
          ],
        },
      }),
    })
    await openAccount()

    expect(groups()).toEqual([
      [ME, ['Mine (mine)', 'shared']],
      [YOU, ['shared', 'yours']],
    ])
    expect(select()?.value).toBe('shared')
    expect(accountLine()).toBeNull()
  })

  it('without an active project the top entry is None', async () => {
    withIdentityPermission()
    stub({ licensed: false, freeProject: null })
    await openAccount()

    expect(options()).toEqual(['None', 'Alpha (alpha)', 'demo'])
    expect(select()?.value).toBe('')
  })

  it('with the project list permission there is no notice line: even with nothing to pick, it is not a permission problem (2026-11-20)', async () => {
    withIdentityPermission()

    for (const projects of [PROJECTS, []]) {
      await act(async () => {
        root.unmount()
      })
      root = createRoot(container)
      fakeBrowser.runtime.onMessage.removeAllListeners()
      stub({ licensed: false, freeProject: 'other' }, { list: { listed: true, projects } })
      await openAccount()

      expect(section(), String(projects.length)).not.toBeNull()
      expect(section()?.querySelector('.active-project-note'), String(projects.length)).toBeNull()
    }
  })

  it('without the project list permission it does not ask, and the select has only the current active project and is disabled, with no spinner and one line saying to allow that permission', async () => {
    withIdentityPermission()
    const sent = stub(
      { licensed: false, freeProject: 'other' },
      { scopes: ['firestore'], list: { listed: false, projects: [] } },
    )
    await openAccount()

    expect(options()).toEqual(['other'])
    expect(groups()).toEqual([])
    expect(select()?.disabled).toBe(true)
    expect(section()?.querySelector('.select.busy')).toBeNull()
    expect(sent.some((s) => s.type === 'googleProjectList')).toBe(false)

    const note = section()?.querySelector('.active-project-note')

    expect(note?.textContent).toBe(NOTE)
    // Right after the select.
    expect(note?.previousElementSibling?.classList.contains('select')).toBe(true)
    // The button that allows it is the one on the account row above: this field has no button.
    expect(section()?.querySelectorAll('button')).toHaveLength(0)
    expect(
      [...container.querySelectorAll('.account-permissions li')]
        .find((item) => item.textContent?.startsWith('Project list'))
        ?.querySelector('button')?.textContent,
    ).toBe('Allow access')
  })

  it('without the project list permission it is the same line even with no active project', async () => {
    withIdentityPermission()
    stub({ licensed: false, freeProject: null }, { scopes: ['firestore'], list: { listed: false, projects: [] } })
    await openAccount()

    expect(options()).toEqual(['None'])
    expect(section()?.querySelector('.active-project-note')?.textContent).toBe(NOTE)
  })

  it('while the list is being read the select is disabled and a spinner turns in place of the arrow, and it is enabled when the list arrives', async () => {
    withIdentityPermission()
    let answerList: ((response: unknown) => void) | null = null
    const answers: Record<string, unknown> = {
      getActivationInfo: { data: null },
      googleConnections: {
        data: {
          available: true,
          connections: [{ account: ME, scopes: ['firestore', 'projects'], expiresAt: 1, signedIn: true }],
        },
      },
      cloudBackupStatus: { data: null },
      googleFreeProject: { data: { licensed: false, freeProject: 'other' } },
    }

    fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      if (message?.type === 'googleProjectList') {
        answerList = sendResponse
      } else {
        sendResponse(answers[message?.type] ?? { data: null })
      }

      return true
    })
    await openAccount()

    expect(select()?.disabled).toBe(true)
    expect(select()?.getAttribute('aria-busy')).toBe('true')
    expect(section()?.querySelector('.select.busy')).not.toBeNull()
    expect(section()?.textContent).toBe('Active projectother')

    await act(async () => {
      answerList?.({ data: { listed: true, projects: PROJECTS } })
    })
    await flushAsync()

    expect(select()?.disabled).toBe(false)
    expect(select()?.getAttribute('aria-busy')).toBe('false')
    expect(section()?.querySelector('.select.busy')).toBeNull()
    expect(options()).toEqual(['other', 'Alpha (alpha)', 'demo'])
  })

  it('an error line when the list cannot be read', async () => {
    withIdentityPermission()
    stub({ licensed: false, freeProject: 'other' }, { list: null })
    await openAccount()

    expect(options()).toEqual(['other'])
    expect(section()?.querySelector('.error-row')?.textContent).toBe('Couldn’t load the project list.')
  })

  it('Advanced says All projects, without a select', async () => {
    withIdentityPermission()
    stub({ licensed: true, freeProject: 'other' })
    await openAccount()

    // There is no notice line and no account line (there is nothing to change).
    expect(section()?.textContent).toBe('Active projectAll projects')
    expect(section()?.querySelector('.active-project-note')).toBeNull()
    expect(select()).toBeNull()
  })

  // Until 2026-12-13 there was no field without any granted permission or active project. Since the free limit became
  // one active project (see the header comment of utils/googleProject.ts) it is always shown: even when not signed in,
  // it has the current active project (None if there is none). It is first set in the console's pricing dialog, and
  // this is the only place to change it (there is something to pick only with the list permission).
  it('without any granted permission or active project the field is None with nothing to pick (2026-12-13)', async () => {
    withIdentityPermission()
    const sent = stub({ licensed: false, freeProject: null }, { scopes: [], list: { listed: false, projects: [] } })
    await openAccount()

    expect(query('.account-row')).not.toBeNull()
    expect(options()).toEqual(['None'])
    expect(select()?.disabled).toBe(true)
    expect(section()?.querySelector('.active-project-note')?.textContent).toBe(NOTE)
    expect(sent.map((message) => message.type)).not.toContain('googleProjectList')
  })

  it('shows the current active project even when not signed in (2026-12-13)', async () => {
    withIdentityPermission()
    const sent = stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: () => ({ data: { available: true, connections: [] } }),
      cloudBackupStatus: () => ({ data: null }),
      googleFreeProject: () => ({ data: { licensed: false, freeProject: 'demo' } }),
    })
    await openAccount()

    expect(options()).toEqual(['demo'])
    expect(select()?.disabled).toBe(true)
    expect(section()?.querySelector('.active-project-note')?.textContent).toBe(NOTE)
    expect(sent.map((message) => message.type)).not.toContain('googleProjectList')
  })

  it('there is no field when no answer comes', async () => {
    withIdentityPermission()
    stubBackground({
      getActivationInfo: () => ({ data: null }),
      googleConnections: () => ({
        data: { available: true, connections: [{ account: ME, scopes: ['firestore'], expiresAt: 1, signedIn: true }] },
      }),
      cloudBackupStatus: () => ({ data: null }),
    })
    await openAccount()

    expect(section()).toBeNull()
  })
})

describe('popup: checking for updates with the version in the header (2026-11-19)', () => {
  // popup/VersionButton.tsx. Clicking the version in the header sends `checkForUpdate` to the background
  // (background/message/update.message.ts), and the text in its place tells the state. If there is a new version, the
  // background reloads the extension; only the message and the text are checked here (the reload is in
  // test/background.updateCheck.test.ts). **Whether the header keeps its height cannot be seen**: happy-dom does not
  // compute styles.

  function withManifest() {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '1.5.0', permissions: ['storage'] } as any)
  }

  const versionButton = () => container.querySelector<HTMLButtonElement>('.brand button.version')

  /** Holds the answer to `checkForUpdate` and gives it with `settle`. */
  function holdUpdateCheck() {
    let settle: (answer: unknown) => void = () => {}
    const held = new Promise((resolve) => {
      settle = resolve
    })
    const sent = stubBackground({ getActivationInfo: () => ({ data: null }), checkForUpdate: () => held })

    return { sent, settle }
  }

  async function settleWith(settle: (answer: unknown) => void, answer: unknown) {
    await act(async () => {
      settle(answer)
    })
    await flushAsync()
  }

  it('the version is a button, and nothing is asked before a click', async () => {
    withManifest()
    const sent = stubBackground({ getActivationInfo: () => ({ data: null }) })
    await mount()

    const button = versionButton()

    expect(button?.textContent).toBe('v1.5.0')
    expect(button?.title).toBe('Check for updates')
    expect(button?.disabled).toBe(false)
    expect(sent.map((message) => message.type)).not.toContain('checkForUpdate')
  })

  it('a click sends checkForUpdate, and until the answer comes it is checking and cannot be clicked again', async () => {
    withManifest()
    const { sent } = holdUpdateCheck()
    await mount()

    click(versionButton() as HTMLButtonElement)
    await flushAsync()

    expect(sent.filter((message) => message.type === 'checkForUpdate')).toHaveLength(1)
    expect(versionButton()?.textContent).toBe('Checking…')
    expect(versionButton()?.disabled).toBe(true)
  })

  it('when up to date it says the current version and that it is the latest, and another click asks again', async () => {
    withManifest()
    const { sent, settle } = holdUpdateCheck()
    await mount()

    click(versionButton() as HTMLButtonElement)
    await settleWith(settle, { data: { status: 'no_update', version: null } })

    expect(versionButton()?.textContent).toBe('v1.5.0 · Up to date')
    expect(versionButton()?.disabled).toBe(false)

    click(versionButton() as HTMLButtonElement)
    await flushAsync()

    expect(sent.filter((message) => message.type === 'checkForUpdate')).toHaveLength(2)
  })

  it('with a new version it says it is updating to that version and cannot be clicked any more (the background reloads soon)', async () => {
    withManifest()
    const { settle } = holdUpdateCheck()
    await mount()

    click(versionButton() as HTMLButtonElement)
    await settleWith(settle, { data: { status: 'update_available', version: '1.5.1' } })

    expect(versionButton()?.textContent).toBe('Updating to v1.5.1…')
    expect(versionButton()?.disabled).toBe(true)
  })

  it('when the browser refuses (throttled) it briefly says to try again later and goes back to the version (2026-11-20)', async () => {
    // flushAsync waits for setTimeout(0), so time is left running and only THROTTLED_MS is skipped.
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      withManifest()
      const { sent, settle } = holdUpdateCheck()
      await mount()

      click(versionButton() as HTMLButtonElement)
      await settleWith(settle, { data: { status: 'throttled', version: null } })

      expect(versionButton()?.textContent).toBe('Try again later')
      expect(versionButton()?.disabled).toBe(false)

      act(() => {
        vi.advanceTimersByTime(THROTTLED_MS - 100)
      })

      expect(versionButton()?.textContent).toBe('Try again later')

      act(() => {
        vi.advanceTimersByTime(100)
      })

      expect(versionButton()?.textContent).toBe('v1.5.0')
      expect(versionButton()?.disabled).toBe(false)

      click(versionButton() as HTMLButtonElement)
      await flushAsync()

      expect(sent.filter((message) => message.type === 'checkForUpdate')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the up-to-date text stays after a while: only throttled is shown briefly', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      withManifest()
      const { settle } = holdUpdateCheck()
      await mount()

      click(versionButton() as HTMLButtonElement)
      await settleWith(settle, { data: { status: 'no_update', version: null } })

      act(() => {
        vi.advanceTimersByTime(THROTTLED_MS * 2)
      })

      expect(versionButton()?.textContent).toBe('v1.5.0 · Up to date')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says it could not check when the background fails', async () => {
    withManifest()
    const { settle } = holdUpdateCheck()
    await mount()

    click(versionButton() as HTMLButtonElement)
    await settleWith(settle, { data: null, error: { name: 'Error', message: 'boom' } })

    expect(versionButton()?.textContent).toBe('Couldn’t check')
    expect(versionButton()?.disabled).toBe(false)
  })

  it('when the browser has no update check, only the text is shown as before', async () => {
    withManifest()
    const runtime = fakeBrowser.runtime as unknown as { requestUpdateCheck: unknown }
    const original = runtime.requestUpdateCheck
    runtime.requestUpdateCheck = undefined

    try {
      stubBackground({ getActivationInfo: () => ({ data: null }) })
      await mount()

      expect(versionButton()).toBeNull()
      expect(query('.brand .version').tagName).toBe('SPAN')
      expect(query('.brand .version').textContent).toBe('v1.5.0')
    } finally {
      runtime.requestUpdateCheck = original
    }
  })
})
