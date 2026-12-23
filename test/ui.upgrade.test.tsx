/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { UpgradeDialogs } from '../entrypoints/app.content/ui/UpgradeDialogs'
import { useUpgrade } from '../entrypoints/app.content/ui/useUpgrade'
import { LIST_PRICE_USD, TEAM_PRICE_USD } from '../entrypoints/background/analytics/pricing'
import { resetLocale, setLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import { flushAsync } from './helpers/firestoreApp'

/**
 * The two languages sent with every console event (2026-09-27, app.content/i18n.ts). The tests do not set
 * `<html lang>`, so they are an empty value and English.
 */
const LANG = { console_lang: '', ui_lang: 'en' }

// A characterization test. It attaches useUpgrade + UpgradeDialogs the way App.tsx did, and pins that the upgrade flow
// (pricing dialog → license dialog → activation) is unchanged after it was moved out into components: the state
// transitions of opening and closing, the Personal / Team toggle and what it changes on the Pro card, the outcome of a
// successful and a failed activation, and handing the license to onActivated on success. It is also pinned here that
// the advance notice of the pricing change, which was at the top of the pricing dialog from 2026-09-03, is gone now
// that the change is in effect.
//
// What cannot be seen here: whether a dialog is really visible (.active is only a class, and style.scss decides
// display), and the real license validation of the background (a fakeBrowser listener answers instead).

type License = { licenseKey: string; instanceId: string; licenseKeyId: number | null; endsAt?: number }

let root: Root
let container: HTMLDivElement
let latest: ReturnType<typeof useUpgrade> | null

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

  // happy-dom 20.x does not implement window.alert.
  vi.stubGlobal('alert', vi.fn())

  latest = null
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
  vi.unstubAllGlobals()
})

function Probe({ onActivated }: { onActivated: (license: License) => void }) {
  const upgrade = useUpgrade({ onActivated })

  latest = upgrade

  return <UpgradeDialogs {...upgrade} />
}

function render(onActivated: (license: License) => void = () => {}) {
  act(() => {
    root.render(<Probe onActivated={onActivated} />)
  })
}

function current() {
  if (!latest) {
    throw new Error('hook not rendered')
  }

  return latest
}

function query<T extends Element = HTMLElement>(selector: string): T {
  const found = container.querySelector<T>(selector)

  if (!found) {
    throw new Error(`no element for ${selector}`)
  }

  return found
}

function click(selector: string) {
  const target = query(selector)

  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function clickButtonWithText(text: string) {
  const target = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === text)

  if (!target) {
    throw new Error(`no button with text ${text}`)
  }

  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function keyDown(selector: string, key: string) {
  const target = query(selector)

  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}

/**
 * React puts a tracker on the node's value property and compares it with the value it set itself. onChange only sees a
 * new value when it is written directly with the prototype's setter and an input event is dispatched.
 */
function typeInto(selector: string, value: string) {
  const input = query<HTMLInputElement>(selector)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

  if (!setter) {
    throw new Error('HTMLInputElement.prototype.value has no setter')
  }

  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function isOpen(selector: '.overlay' | '.dimmed') {
  return query(selector).classList.contains('active')
}

/**
 * Answers the two license messages in place of the background. The other messages get a success envelope so that
 * nothing dies.
 * Returns the received messages in order, so things like "sends nothing for an empty key" can be checked too.
 * `track` (ui_view when a dialog opens) is not put in this list, because what is checked here is what the license flow
 * asks the background. The 'ui_view' describe below checks ui_view separately.
 */
function stubLicenseBackend({
  valid = true,
  validateError = null,
  pass,
  activateError,
  license = { licenseKey: 'KEY-1', instanceId: 'inst-1', licenseKeyId: 4242 },
  endedPass = null,
  stored = null,
}: {
  valid?: boolean
  validateError?: string | null
  /**
   * The verdict on a 5-pass key (2026-10-07, `PassCheck` in utils/pass.ts). When present, it is added to the answer of
   * validateLicenseKey.
   */
  pass?: unknown
  /**
   * When present, activateLicenseKey is answered with an { error } envelope. utils turns name/message back into an
   * Error.
   */
  activateError?: { name: string; message: string }
  license?: License
  /**
   * The answer to the 'ended pass' question asked when the pricing dialog opens (2026-10-07). Like track, that question
   * (`getEndedPass`) is not put in the list; it is checked separately below.
   */
  endedPass?: unknown
  /** The answer to `getLicense`: when the dialog is told 'already running', it reads the stored license again. */
  stored?: License | null
} = {}) {
  const messages: any[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    if (message?.type === 'getEndedPass') {
      sendResponse({ data: endedPass })
      return true
    }

    if (message?.type !== 'track') {
      messages.push(message)
    }

    if (message?.type === 'getLicense') {
      sendResponse({ data: stored })
      return true
    }

    if (message?.type === 'validateLicenseKey') {
      sendResponse({ data: pass ? { error: validateError, valid, pass } : { error: validateError, valid } })
      return true
    }

    if (message?.type === 'activateLicenseKey') {
      sendResponse(activateError ? { error: activateError } : { data: license })
      return true
    }

    sendResponse({ data: null })
    return true
  })

  return messages
}

describe('useUpgrade + UpgradeDialogs: opening and closing', () => {
  it('both dialogs are closed at first, and both are rendered in the DOM', () => {
    render()

    expect(isOpen('.overlay')).toBe(false)
    expect(isOpen('.dimmed')).toBe(false)
    expect(query('.overlay .modal')).toBeTruthy()
    expect(query('.dimmed .modal')).toBeTruthy()
  })

  it('both dialogs can take focus, so clicking text or an empty place does not drop focus to `<body>` (measured 2026-10-27)', () => {
    // An Escape that had dropped to `<body>` detached the panel filter card open below the pricing dialog of quick
    // queries and killed the filter icon. happy-dom does not move focus on a click, so that path cannot be seen; this
    // only checks that the dialogs can take focus.
    render()

    expect(query<HTMLElement>('.overlay')?.tabIndex).toBe(-1)
    expect(query<HTMLElement>('.dimmed')?.tabIndex).toBe(-1)
  })

  it('open opens the pricing dialog, and Close closes it', () => {
    render()

    act(() => {
      current().open('export_menu')
    })

    expect(isOpen('.overlay')).toBe(true)
    expect(isOpen('.dimmed')).toBe(false)

    click('[aria-label="Close"]')

    expect(isOpen('.overlay')).toBe(false)
  })

  it('Close is a div but also closes with Enter and Space', () => {
    render()

    act(() => {
      current().open('export_menu')
    })
    keyDown('[aria-label="Close"]', 'Enter')
    expect(isOpen('.overlay')).toBe(false)

    act(() => {
      current().open('export_menu')
    })
    keyDown('[aria-label="Close"]', ' ')
    expect(isOpen('.overlay')).toBe(false)

    act(() => {
      current().open('export_menu')
    })
    keyDown('[aria-label="Close"]', 'Escape')
    expect(isOpen('.overlay')).toBe(true)
  })

  it('when switching between the pricing and license dialogs, the box of the newly shown dialog gets focus, since the clicked button is in the dialog being hidden (measured 2026-10-27)', () => {
    // Measured: focus was on `<body>` after switching, and that Escape makes the panel filter card open below the
    // pricing dialog of quick queries lose its icon.
    render()
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()

    try {
      act(() => {
        current().open('export_menu')
      })

      // Focus is not taken from the button that opened the dialog.
      expect(document.activeElement).toBe(opener)

      query<HTMLElement>('button.cta').focus()
      click('button.cta')

      expect(document.activeElement).toBe(query('.dimmed .modal'))

      query<HTMLElement>('[aria-label="Back"]').focus()
      click('[aria-label="Back"]')

      expect(document.activeElement).toBe(query('.overlay .modal'))
    } finally {
      opener.remove()
    }
  })

  it("'Upgrade via license' closes the pricing dialog and opens the license dialog, and Back reverses it", () => {
    render()

    act(() => {
      current().open('export_menu')
    })
    click('button.cta')

    expect(isOpen('.overlay')).toBe(false)
    expect(isOpen('.dimmed')).toBe(true)

    typeInto('#licenseKey', 'abc')
    click('[aria-label="Back"]')

    expect(isOpen('.dimmed')).toBe(false)
    expect(isOpen('.overlay')).toBe(true)
    // Back discards the typed key.
    expect(query<HTMLInputElement>('#licenseKey').value).toBe('')
  })

  it("'Do this later' closes only the license dialog and discards the key", () => {
    render()

    act(() => {
      current().open('export_menu')
    })
    click('button.cta')
    typeInto('#licenseKey', 'abc')
    clickButtonWithText('Do this later')

    expect(isOpen('.dimmed')).toBe(false)
    expect(isOpen('.overlay')).toBe(false)
    expect(query<HTMLInputElement>('#licenseKey').value).toBe('')
  })

  it("'Get a license' opens the lemonsqueezy store in a new tab", () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)

    render()

    act(() => {
      current().open('export_menu')
    })
    click('button.cta')
    click('.purchase')

    expect(open).toHaveBeenCalledWith('https://firexport.lemonsqueezy.com/', '_blank')
  })

  // 2026-10-08: sends someone who lost their key to LS's page for buyers (My Orders). The same place (the end of the
  // key field's label row) and the same text as in the activation view of the popup.
  // It is an outgoing link in UI injected into someone else's page, so it is noreferrer to keep the console address
  // from being passed on as Referer (for the same reason as the roadmap row).
  it("the end of the key field's label row opens the Lemon Squeezy page for buyers in a new tab, with text in the console language", () => {
    setLocale('ko')

    try {
      render()

      const link = query<HTMLAnchorElement>('.dimmed .license .label-row a')

      expect(link.closest('.label-row')?.querySelector('label')?.htmlFor).toBe('licenseKey')
      expect(link.getAttribute('href')).toBe('https://app.lemonsqueezy.com/my-orders/login')
      expect(link.target).toBe('_blank')
      expect(link.rel.split(' ').sort()).toEqual(['noopener', 'noreferrer'])
      expect(link.textContent).toBe(MESSAGES.ko.orders.findKey)
      expect(link.title).toBe(MESSAGES.ko.orders.hint)
    } finally {
      resetLocale()
    }
  })
})

// The price numbers come from the price table (background/analytics/pricing.ts), the same constants as the table that
// purchased uses to value revenue.
// This only checks that the screen draws those constants. The values themselves are pinned by
// test/pricing.netUsd.test.ts.
describe('useUpgrade + UpgradeDialogs: Personal / Team toggle', () => {
  // The change of 2026-10-06: the period toggle was 3-day pass, 5-pass pack and lifetime. Before that it was 1 month
  // ($1), 1 year ($10) and Lifetime ($19.9, limit 3).
  // Since 2026-11-23 passes are not sold, and the only thing sold is the lifetime license. The same day a Personal /
  // Team toggle was put into the pricing view of the popup, and the toggle of this dialog has the same two. Personal is
  // the lifetime license (Lifetime next to the price, limit line 1, 7-day refund), and Team is the 'Team Pro' group
  // below.
  const proLines = () =>
    Array.from(document.querySelectorAll('.plan:nth-child(2) .feature .description')).map((el) => el.textContent)

  it('the toggle is Personal · Team with Personal as the default: lifetime $19.9 · Lifetime / refund / limit 1, and no passes', () => {
    render()

    expect(Array.from(document.querySelectorAll('.toggle .label')).map((el) => el.textContent)).toEqual([
      'Personal',
      'Team',
    ])
    expect(current().audience).toBe('personal')
    expect(query('.toggle.active .label').textContent).toBe('Personal')
    expect(query('.plan:nth-child(2) .price').textContent).toBe(`$${LIST_PRICE_USD.lifetime}`)
    expect(query('.plan:nth-child(2) .duration').textContent).toBe('Lifetime')
    expect(query('.highlight-number').textContent?.trim()).toBe('1')
    expect(proLines().at(-1)?.replace(/\s+/g, ' ')).toBe('Activate up to 1 browser-linked account(s) across devices')
    expect(document.querySelector('.overlay')?.textContent).not.toMatch(/3-day pass|5 passes|72 hours/)
  })

  it('the toggle is in Korean when the console is in Korean', () => {
    setLocale('ko')

    try {
      render()

      expect(Array.from(document.querySelectorAll('.toggle .label')).map((el) => el.textContent)).toEqual([
        '개인',
        '팀',
      ])
    } finally {
      resetLocale()
    }
  })

  // Decided 2026-10-06: the 7-day refund is for the lifetime license only. With Team selected there is no refund line.
  it('the refund line is on the Pro card only when Personal is selected', () => {
    render()

    // After the feature lines and before the activation limit line (where it was the last line of the Advanced list
    // before the change). Since 2026-12-13 there are two feature lines (the free plan's limit is one active project;
    // before that there were four, including original values, firestore.indexes.json and unlimited quick queries).
    expect(proLines().slice(0, 3)).toEqual(['Everything in Free', 'All projects', '7-day refund policy'])
    expect(proLines()).toHaveLength(4)

    clickButtonWithText('Team')
    expect(proLines()).not.toContain('7-day refund policy')

    clickButtonWithText('Personal')
    expect(proLines()).toContain('7-day refund policy')
  })

  it('there is no advance notice now that the change is in effect, and the old 1 month and 1 year are not in the toggle either', () => {
    render()

    expect(document.querySelector('.overlay .notice')).toBeNull()
    expect(document.querySelector('.overlay')?.textContent).not.toMatch(/1 month|1 year|coming soon/)
  })
})

describe('useUpgrade + UpgradeDialogs — Free·Pro (2026-11-23)', () => {
  // By design (together with the landing site change): the plan names are Free and Pro, there is no roadmap line at the
  // end of the Free list (2026-10-06 ~ 11-23, a line saying 'more to come'), and '(One-Time Purchase, No Subscription)'
  // next to the title was removed because Team is paid monthly.
  it('the two cards are named Free and Pro and Free costs $0, with neither the roadmap line nor the no-subscription text', () => {
    render()

    expect(Array.from(document.querySelectorAll('.overlay .plan .name')).map((el) => el.textContent)).toEqual([
      'Free',
      'Pro',
    ])
    expect(query('.overlay .plan:nth-child(1) .price').textContent).toBe('$0')
    expect(query('.overlay .header .title').textContent).toBe('Firexport License Pricing')
    expect(document.querySelector('.overlay .feature.more')).toBeNull()
    expect(document.querySelector('.overlay a[href*="/roadmap/"]')).toBeNull()
    expect(document.querySelector('.overlay')?.textContent).not.toMatch(/Basic|Advanced|No Subscription|roadmap/)
  })

  it('the plan names stay the same when the console is in Korean (they are not translated)', () => {
    setLocale('ko')

    try {
      render()

      expect(Array.from(document.querySelectorAll('.overlay .plan .name')).map((el) => el.textContent)).toEqual([
        'Free',
        'Pro',
      ])
      expect(query('.overlay .plan:nth-child(2) .feature .description').textContent).toBe('Free의 모든 기능')
    } finally {
      resetLocale()
    }
  })
})

describe('useUpgrade + UpgradeDialogs — Team Pro (2026-11-23)', () => {
  // By design: Team Pro from the pricing section of the landing site is also shown in the console dialog (including the
  // license management line). It is not sold yet. 'Team' in the toggle turns the Pro card into Team Pro
  // (`PricingAudience` in pricing.ts).
  const proLines = () =>
    Array.from(document.querySelectorAll('.overlay .plan:nth-child(2) .feature .description')).map(
      (el) => el.textContent,
    )

  it('selecting Team gives the Pro card a price per member per month, a disabled Coming soon button and the three team lines, without refund, limit or pass lines', () => {
    render()

    act(() => {
      current().open('export_menu')
    })
    clickButtonWithText('Team')

    expect(current().audience).toBe('team')
    expect(current().isTeam).toBe(true)
    expect(query('.toggle.active .label').textContent).toBe('Team')
    expect(query('.overlay .plan:nth-child(2) .name').textContent).toBe('Pro')
    expect(query('.overlay .plan:nth-child(2) .price').textContent).toBe(`$${TEAM_PRICE_USD}`)
    expect(query('.overlay .plan:nth-child(2) .duration').textContent).toBe('per member / month')
    expect(proLines()).toEqual([
      'Everything in Pro, for each member',
      'License management for your team',
      'Billed monthly, per member',
    ])
    expect(document.querySelector('.overlay .highlight-number')).toBeNull()

    const cta = query<HTMLButtonElement>('.overlay .plan:nth-child(2) .cta')

    expect(cta.textContent).toBe('Coming soon')
    expect(cta.disabled).toBe(true)
    // A disabled button does not go to the license dialog: the pricing dialog stays open.
    click('.overlay .plan:nth-child(2) .cta')
    expect(current().isLicenseModalOpened).toBe(false)
    expect(current().isPricingModalOpened).toBe(true)
  })

  it('going back from Team to Personal gives the personal Pro card', () => {
    render()

    clickButtonWithText('Team')
    clickButtonWithText('Personal')

    expect(current().isTeam).toBe(false)
    expect(query('.overlay .plan:nth-child(2) .price').textContent).toBe(`$${LIST_PRICE_USD.lifetime}`)
    expect(query('.overlay .plan:nth-child(2) .duration').textContent).toBe('Lifetime')
    expect(query('.overlay .plan:nth-child(2) .cta').textContent).toBe('Upgrade via license')
    expect(proLines()[0]).toBe('Everything in Free')
    expect(proLines()).toContain('7-day refund policy')
    expect(query('.highlight-number').textContent?.trim()).toBe('1')
  })

  it('the Free card stays the same when Team is selected', () => {
    render()

    const freeLines = () =>
      Array.from(document.querySelectorAll('.overlay .plan:nth-child(1) .feature .description')).map(
        (el) => el.textContent,
      )
    const before = freeLines()

    clickButtonWithText('Team')

    expect(freeLines()).toEqual(before)
    expect(query('.overlay .plan:nth-child(1) .price').textContent).toBe('$0')
  })
})

describe('useUpgrade + UpgradeDialogs: the import line of the Basic list (2026-10-14)', () => {
  // The same gate as the import icon: it is shown right after the export line only in builds with `identity` in the
  // manifest. On 2026-10-14 import and the Google connection were hidden until OAuth verification was finished
  // (`GOOGLE_API_RELEASE` in scripts/google-api-release.mjs; since 2026-10-21 (1.4.14) every build has `identity`).
  function basicLines(): string[] {
    return Array.from(
      document.querySelectorAll('.overlay .plan:nth-child(1) .bottom .feature:not(.more) .description'),
    ).map((row) => row.textContent ?? '')
  }

  function advancedLines(): string[] {
    return Array.from(
      document.querySelectorAll('.overlay .plan:nth-child(2) .bottom .feature:not(.more) .description'),
    ).map((row) => row.textContent ?? '')
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('there is no import line without identity in the manifest', () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({ version: '1.4.12', permissions: ['storage'] } as any)
    render()

    expect(basicLines()).toEqual(MESSAGES.en.upgrade.basicFeatures)
    expect(basicLines()).not.toContain(MESSAGES.en.upgrade.importFeature)
    expect(basicLines()).not.toContain(MESSAGES.en.upgrade.googleFeature)
    expect(advancedLines().slice(0, 2)).toEqual(MESSAGES.en.upgrade.advancedFeatures)
  })

  // **Since 2026-11-23 the order of the lines is that of the pricing section of the landing site** (by design). Since
  // 2026-12-13 the only limit of the free plan is 1 active project. The first line of Free is that limit, and there are
  // two lines for what is done with a Google account (import, after the limit; document history, ID changes and user
  // edits, after copy as JSON), without numbers. Pro has only two. Before that, Free had the latest 1 of document
  // history and 1 project, and Pro had original values, firestore.indexes.json, full document history, unlimited quick
  // queries and all projects.
  // The English list is written out as text: the same text in the same order as `home.pricing.free/pro.features` of the
  // landing site.
  it('with identity in the manifest the lines follow the landing site: the limit first, and the import and Google lines in their places', () => {
    vi.spyOn(fakeBrowser.runtime, 'getManifest').mockReturnValue({
      version: '1.4.12',
      permissions: ['storage', 'identity'],
    } as any)
    render()

    expect(basicLines()).toEqual([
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
      // Until 2026-12-11 this was 'Read meter for the Firebase console'. The read meter became Console usage (the
      // pricing line of the landing site is changed separately).
      'Console usage for Firestore',
      'Console-aligned design',
    ])
    // The refund and activation limit lines come after it.
    expect(advancedLines().slice(0, 2)).toEqual(['Everything in Free', 'All projects'])
  })
})

describe('useUpgrade + UpgradeDialogs: activation', () => {
  async function openLicenseModalAndType(key: string, onActivated: (license: License) => void = () => {}) {
    render(onActivated)

    act(() => {
      current().open('export_menu')
    })
    click('button.cta')

    if (key) {
      typeInto('#licenseKey', key)
    }
  }

  it('on success, passes the license from the background to onActivated, closes both dialogs, clears the key and shows a congratulation alert', async () => {
    const license = { licenseKey: 'KEY-9', instanceId: 'inst-9', licenseKeyId: 4242 }
    const messages = stubLicenseBackend({ license })
    const onActivated = vi.fn()

    await openLicenseModalAndType('KEY-9', onActivated)
    clickButtonWithText('Activate')
    await flushAsync()

    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey', 'activateLicenseKey'])
    expect(messages[0].data).toEqual({ licenseKey: 'KEY-9' })
    expect(messages[1].data).toEqual({ licenseKey: 'KEY-9' })

    expect(onActivated).toHaveBeenCalledTimes(1)
    expect(onActivated).toHaveBeenCalledWith(license)

    expect(isOpen('.dimmed')).toBe(false)
    expect(isOpen('.overlay')).toBe(false)
    expect(query<HTMLInputElement>('#licenseKey').value).toBe('')
    expect(current().isActivating).toBe(false)

    expect(alert).toHaveBeenCalledTimes(1)
    expect(vi.mocked(alert).mock.calls[0]?.[0]).toMatch(/^🎉 Your license has been successfully activated/)
  })

  it('when validation gives valid: false, shows the error text of the background and does not go on to activation', async () => {
    const messages = stubLicenseBackend({ valid: false, validateError: 'License key has expired' })
    const onActivated = vi.fn()

    await openLicenseModalAndType('OLD-KEY', onActivated)
    clickButtonWithText('Activate')
    await flushAsync()

    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey'])
    expect(onActivated).not.toHaveBeenCalled()
    expect(isOpen('.dimmed')).toBe(true)
    expect(query('#licenseKey').classList.contains('invalid')).toBe(true)
    expect(query('.error .message').textContent).toBe('License key has expired')
    expect(alert).not.toHaveBeenCalled()
  })

  it('uses the default text when valid: false comes with an empty error', async () => {
    stubLicenseBackend({ valid: false, validateError: null })

    await openLicenseModalAndType('X')
    clickButtonWithText('Activate')
    await flushAsync()

    expect(query('.error .message').textContent).toBe('Invalid license key')
  })

  it('shows the message when activation fails with a KnownError, and the default text for any other error', async () => {
    stubLicenseBackend({ activateError: { name: 'KnownError', message: 'Activation limit reached' } })

    await openLicenseModalAndType('KEY-1')
    clickButtonWithText('Activate')
    await flushAsync()

    expect(query('.error .message').textContent).toBe('Activation limit reached')

    await act(async () => {
      root.unmount()
    })
    root = createRoot(container)
    fakeBrowser.reset()
    stubLicenseBackend({ activateError: { name: 'TypeError', message: 'network down' } })

    await openLicenseModalAndType('KEY-1')
    clickButtonWithText('Activate')
    await flushAsync()

    expect(query('.error .message').textContent).toBe('An unknown error occurred. Please try again later')
  })

  it('the error text disappears when the key is typed again', async () => {
    stubLicenseBackend({ valid: false, validateError: 'nope' })

    await openLicenseModalAndType('BAD')
    clickButtonWithText('Activate')
    await flushAsync()

    expect(query('.error .message').textContent).toBe('nope')

    typeInto('#licenseKey', 'BAD2')

    expect(container.querySelector('.error .message')).toBeNull()
    expect(query('#licenseKey').classList.contains('invalid')).toBe(false)
  })

  it('clicking Activate with an empty key sends nothing to the background', async () => {
    const messages = stubLicenseBackend()

    await openLicenseModalAndType('')
    clickButtonWithText('Activate')
    await flushAsync()

    expect(messages).toEqual([])
    expect(isOpen('.dimmed')).toBe(true)
  })
})

// This is a regression test. For a 5-pass key (2026-10-07), activation starts the 72 hours right away, so it asks once
// more: the first Activate only validates, the information line says which pass it is, and the button becomes 'Start
// pass'. activate is sent only on the second click. A key already running in this tab's profile is not attached
// (attaching it again would use up one more pass). When all are used, it says so with that number instead of LS's
// English error.
describe('useUpgrade + UpgradeDialogs: confirming a 5-pass key (2026-10-07)', () => {
  async function openAndType(key: string, onActivated: (license: License) => void = () => {}) {
    render(onActivated)

    act(() => {
      current().open('export_menu')
    })
    click('button.cta')
    typeInto('#licenseKey', key)
  }

  it('the first Activate only asks, and the key is attached only after clicking Start pass', async () => {
    const license = { licenseKey: 'PASS-KEY', instanceId: 'inst-2', licenseKeyId: 4242, endsAt: Date.now() + 1000 }
    const messages = stubLicenseBackend({ pass: { status: 'start', number: 2, total: 5 }, license })
    const onActivated = vi.fn()

    await openAndType('PASS-KEY', onActivated)
    clickButtonWithText('Activate')
    await flushAsync()

    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey'])
    expect(query('.dimmed .information').textContent).toBe(
      'Start pass 2 of 5 now? It lasts 72 hours in this browser profile.',
    )
    expect(isOpen('.dimmed')).toBe(true)

    clickButtonWithText('Start pass')
    await flushAsync()

    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey', 'activateLicenseKey'])
    expect(onActivated).toHaveBeenCalledWith(license)
    expect(isOpen('.dimmed')).toBe(false)
    expect(alert).toHaveBeenCalledTimes(1)
  })

  it('changing the key during confirmation removes the confirmation and brings back the original information', async () => {
    stubLicenseBackend({ pass: { status: 'start', number: 1, total: 5 } })

    await openAndType('PASS-KEY')
    clickButtonWithText('Activate')
    await flushAsync()

    typeInto('#licenseKey', 'OTHER')

    expect(query('.dimmed .information').textContent).toBe(
      'You’ll receive the license key through email after purchase.',
    )
    expect(clickableTexts()).toContain('Activate')
  })

  it('a key already running in this profile is not attached, and it says until when it runs, reading the stored license again to bring the tab in line', async () => {
    const endsAt = Date.UTC(2026, 9, 10, 12, 0, 0)
    const stored = { licenseKey: 'PASS-KEY', instanceId: 'inst-2', licenseKeyId: 4242, endsAt }
    const messages = stubLicenseBackend({ pass: { status: 'running', endsAt }, stored })
    const onActivated = vi.fn()

    await openAndType('PASS-KEY', onActivated)
    clickButtonWithText('Activate')
    await flushAsync()

    // /activate is not sent. This tab may not have known about that pass (it was started elsewhere), so the stored
    // license is read again.
    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey', 'getLicense'])
    expect(query('.dimmed .information').textContent).toBe(
      `This pass is already running in this browser profile until ${new Date(endsAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}.`,
    )
    expect(onActivated).toHaveBeenCalledWith(stored)
  })

  it('when the key expires before the 72 hours are over, the confirmation gives that time', async () => {
    const endsAt = Date.UTC(2026, 9, 8, 12, 0, 0)

    stubLicenseBackend({ pass: { status: 'start', number: 5, total: 5, endsAt } })

    await openAndType('PASS-KEY')
    clickButtonWithText('Activate')
    await flushAsync()

    expect(query('.dimmed .information').textContent).toBe(
      `Start pass 5 of 5 now? It runs until ${new Date(endsAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} in this browser profile.`,
    )
  })

  it('activation after the confirmation tells the background that the pass was confirmed', async () => {
    const messages = stubLicenseBackend({ pass: { status: 'start', number: 2, total: 5 } })

    await openAndType(' PASS-KEY ')
    clickButtonWithText('Activate')
    await flushAsync()
    clickButtonWithText('Start pass')
    await flushAsync()

    expect(messages.find((message) => message.type === 'activateLicenseKey')?.data).toEqual({
      licenseKey: ' PASS-KEY ',
      pass: true,
    })
  })

  it('when all are used it says so with that number and does not attach the key', async () => {
    const messages = stubLicenseBackend({ pass: { status: 'usedUp', total: 5 } })

    await openAndType('PASS-KEY')
    clickButtonWithText('Activate')
    await flushAsync()

    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey'])
    expect(query('.error .message').textContent).toBe('All 5 passes used')
  })

  it('when activation after the confirmation gives PassesUsedUp, it says so with that number', async () => {
    stubLicenseBackend({
      pass: { status: 'start', number: 5, total: 5 },
      activateError: { name: 'PassesUsedUp', message: 'This license key has reached the activation limit.' },
    })

    await openAndType('PASS-KEY')
    clickButtonWithText('Activate')
    await flushAsync()
    clickButtonWithText('Start pass')
    await flushAsync()

    expect(query('.error .message').textContent).toBe('All 5 passes used')
    expect(clickableTexts()).toContain('Activate')
  })
})

// This is a regression test (2026-10-07). For a buyer whose pass ended while working in the console, the pricing dialog
// says so **before the ways to buy**, and lets them start the next pass with the stored key without pasting it again
// (/activate only after the confirmation).
describe('useUpgrade + UpgradeDialogs: the band for an ended pass (2026-10-07)', () => {
  const ENDED = { licenseKey: 'PASS-KEY', number: 1, total: 5, left: 4 }

  async function openPricing(onActivated: (license: License) => void = () => {}) {
    render(onActivated)

    act(() => {
      current().open('export_menu')
    })
    await flushAsync()
  }

  it('there is no band without an ended pass', async () => {
    stubLicenseBackend()

    await openPricing()

    expect(document.querySelector('.pass-ended')).toBeNull()
  })

  it('when a pass has ended and some are left, says which one ended, and attaches the stored key only on confirmation → Start pass', async () => {
    const license = { licenseKey: 'PASS-KEY', instanceId: 'inst-2', licenseKeyId: 4242, endsAt: Date.now() + 1000 }
    const messages = stubLicenseBackend({
      endedPass: ENDED,
      pass: { status: 'start', number: 2, total: 5 },
      license,
      stored: license,
    })
    const onActivated = vi.fn()

    await openPricing(onActivated)

    expect(query('.pass-ended strong').textContent).toBe('Pass 1 of 5 ended')

    clickButtonWithText('Start next pass (4 left)')
    await flushAsync()

    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey'])
    expect(messages[0]?.data).toEqual({ licenseKey: 'PASS-KEY' })
    expect(query('.pass-ended').textContent).toContain(
      'Start pass 2 of 5 now? It lasts 72 hours in this browser profile.',
    )

    clickButtonWithText('Start pass')
    await flushAsync()

    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey', 'activateLicenseKey', 'getLicense'])
    expect(messages[1]?.data).toEqual({ licenseKey: 'PASS-KEY', pass: true })
    expect(onActivated).toHaveBeenCalledWith(license)
    expect(isOpen('.overlay')).toBe(false)
    expect(alert).toHaveBeenCalledTimes(1)
  })

  it('Cancel in the confirmation does not attach the key', async () => {
    const messages = stubLicenseBackend({ endedPass: ENDED, pass: { status: 'start', number: 2, total: 5 } })

    await openPricing()
    clickButtonWithText('Start next pass (4 left)')
    await flushAsync()
    clickButtonWithText('Cancel')

    expect(messages.map((message) => message.type)).toEqual(['validateLicenseKey'])
    expect(clickableTexts()).toContain('Start next pass (4 left)')
  })

  it('when all are used it says so and has no start button, and the ways to buy stay as in the dialog', async () => {
    stubLicenseBackend({ endedPass: { ...ENDED, number: 5, left: 0 } })

    await openPricing()

    expect(query('.pass-ended').textContent).toContain('Pass 5 of 5 ended')
    expect(query('.pass-ended').textContent).toContain('All 5 passes used')
    expect(document.querySelector('.pass-ended button')).toBeNull()
    expect(query('button.cta')).toBeTruthy()
  })
})

function clickableTexts() {
  return Array.from(container.querySelectorAll('button')).map((button) => button.textContent?.trim())
}

// This is a regression test. One ui_view each time a dialog opens, whatever the way it was opened (open, Back)
// (2026-09-17).
// For the pricing dialog, where it was opened from is sent as `from` (2026-09-21): the value passed to open, or
// 'license_modal' for Back.
describe('useUpgrade — ui_view', () => {
  function stubTrack() {
    const tracks: any[] = []

    fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      if (message?.type === 'track') {
        tracks.push(message.data)
      }

      sendResponse({ data: null })
      return true
    })

    return tracks
  }

  it('rendering alone sends nothing', async () => {
    const tracks = stubTrack()

    render()
    await flushAsync()

    expect(tracks).toEqual([])
  })

  it('pricing dialog → license dialog → Back sends pricing_modal · license_modal · pricing_modal in that order, with from being the value of open and then license_modal', async () => {
    const tracks = stubTrack()

    render()

    act(() => {
      current().open('export_menu')
    })
    click('button.cta')
    click('[aria-label="Back"]')
    await flushAsync()

    expect(tracks).toEqual([
      { event: 'ui_view', props: { ui: 'pricing_modal', from: 'export_menu', ...LANG }, accountEmail: null },
      { event: 'ui_view', props: { ui: 'license_modal', ...LANG }, accountEmail: null },
      { event: 'ui_view', props: { ui: 'pricing_modal', from: 'license_modal', ...LANG }, accountEmail: null },
    ])
  })

  it('from is export_notice when opened from the export card', async () => {
    const tracks = stubTrack()

    render()

    act(() => {
      current().open('export_notice')
    })
    await flushAsync()

    expect(tracks).toEqual([
      { event: 'ui_view', props: { ui: 'pricing_modal', from: 'export_notice', ...LANG }, accountEmail: null },
    ])
  })

  it('does not send again when rendered again while open, only when closed and opened again', async () => {
    const tracks = stubTrack()

    render()

    act(() => {
      current().open('export_menu')
    })
    act(() => {
      current().open('export_menu')
    })
    await flushAsync()

    expect(tracks.map((track) => track.props.ui)).toEqual(['pricing_modal'])
  })

  it('the dialog still opens without a background (no response), since instrumentation does not block the screen', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})

    render()

    act(() => {
      current().open('export_menu')
    })
    await flushAsync()

    expect(isOpen('.overlay')).toBe(true)
  })
})
