/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetCapturedAuthUsers } from '../entrypoints/app.content/auth/capture'
import { AuthUserCard, AuthUserDetailsButton } from '../entrypoints/app.content/auth/UserDetails'
import { resetRememberedConsoleLang, startConsoleLocale } from '../entrypoints/app.content/i18n'
import { resetLocale } from '../utils/i18n/current'
import { MESSAGES } from '../utils/i18n/messages'
import {
  authUsersFixtureRecords,
  authUsersFixtureRows,
  flushAsync,
  seedAuthUsers,
  setAuthConsoleUrl,
  stubBackground,
} from './helpers/authApp'
import type { TrackCall } from './helpers/authApp'

// This is a regression test. It asserts as the correct behavior **the user details icon on each row and the card** of
// Authentication > Users (2026-09-30, UserDetails.tsx):
//
// - The icon (`button.auth-user-details-button`, one AuthUserDetailsButton per row) has a tooltip and an aria-label
//   (with the identifier in it, as literal text), and like the console's icons it is `visible` **only while the mouse
//   is on the row or focus is inside the row**. While the card is open, it stays visible even after leaving the row.
// - There is **one card per page** (`div.auth-user-card`, role dialog; AuthUserCard: a review the same day removed the
//   card on every row). Clicking the icon makes that card `open` and draws the values of that row, and the icon gets
//   `aria-expanded="true"`. Focus goes to the card. The click does not bubble to the row (`<tr>`), which may be a click
//   target of the console itself.
// - The body of the card is the record received by this tab, converted by the same function as the advanced file
//   (authUserEntity): claims are JSON, second factors are type, name and number, an anonymous user has an expiration
//   and 'None', and providers are their list. Times are a date and time in the console's language, with the ISO value
//   in the tooltip.
// - If the record is missing or does not match the row on screen (the disabled badge or the identifier email differs),
//   it makes up no values and says `notReceived`. If a record arrives after opening, the card changes right away.
// - One card at a time. It closes on an outside pointerdown, Esc, Tab inside the card (for Esc and Tab, focus goes to
//   the icon), clicking the icon again, and unmounting.
// - One `ui_view` per opening, with exactly the shape `{ ui: 'auth_user_details', record, console_lang, ui_lang }`.
//   Hovering does not send it, and the user's UID, email, name and phone number are not in any message.
//
// The table is the real fixture (the 17 `<tr>` of test/fixtures/auth-users/users-page2.ko.html) and the records are a
// real response (accounts-query-offset50.response.json). The div holding the icon is attached **at the very front of
// the row's actions cell (`td.cdk-column-actions`)**, and one div holding the card at the end of body, as in the real
// thing (checkAndRender.tsx). With detached divs, neither the click not bubbling to the row nor the focus after Esc
// could be seen.
//
// **What this does not prove**: the look inside the shadow root (host and styles are for checkAndRender), the position
// of the card (sizes are 0 in happy-dom), and whether it is really drawn in the top layer (there is no Popover API;
// this only checks that togglePopover is called).

const PROJECT = 'firexport-test'

const UID = {
  disabled: 'fx-seed-u03-disabled',
  phoneOnly: 'fx-seed-u04-phone-only',
  multi: 'fx-seed-u06-multi',
  claims: 'fx-seed-u13-claims',
  mfa: 'fx-seed-u14-mfa',
  anonymous: 'fx-seed-u15-anonymous',
  verified: 'fx-seed-u01-verified',
} as const

/**
 * The same format as localTime of UserDetails.tsx: a date and time in the console's language (down to seconds and the
 * time zone, in this device's time zone).
 */
function consoleTime(iso: string, intl: string): string {
  return new Intl.DateTimeFormat(intl, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso))
}

/** The same values for all fixture records (accounts-query-offset50.response.json). */
const CREATED_ISO = new Date(1787544969000).toISOString()
const LAST_LOGIN_ISO = new Date(1788166800000).toISOString()
const VALID_SINCE_ISO = new Date(1790666620 * 1000).toISOString()

type Mounted = {
  row: HTMLTableRowElement
  container: HTMLDivElement
  button: () => HTMLButtonElement
  card: () => HTMLDivElement
  unmount: () => Promise<void>
}

let mounted: Array<{ root: Root; container: HTMLDivElement; alive: boolean }> = []
let stop: (() => void) | null = null
let cardContainer: HTMLDivElement | null = null

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('alert', vi.fn())

  document.documentElement.lang = ''
  resetLocale()
  resetRememberedConsoleLang()
  resetCapturedAuthUsers()
  setAuthConsoleUrl({ project: PROJECT })

  document.body.innerHTML =
    '<user-table><table class="mat-mdc-table"><thead><tr><th class="cdk-column-actions"></th></tr></thead>' +
    `<tbody>${authUsersFixtureRows().join('')}</tbody></table></user-table>`
})

afterEach(async () => {
  stop?.()
  stop = null

  for (const entry of mounted) {
    if (entry.alive) {
      await act(async () => {
        entry.root.unmount()
      })
    }
  }

  mounted = []
  cardContainer = null
  document.body.innerHTML = ''
  document.documentElement.lang = ''
  resetLocale()
  resetCapturedAuthUsers()
  vi.unstubAllGlobals()
  // One test plants this on the prototype. happy-dom does not have it, so deleting it restores the original state (same
  // as ui.topLayer.test.tsx).
  delete (HTMLElement.prototype as any).togglePopover
})

function rowOf(uid: string): HTMLTableRowElement {
  for (const tr of document.querySelectorAll<HTMLTableRowElement>('user-table table > tbody > tr')) {
    if (tr.querySelector(':scope > .cdk-column-uid')?.textContent?.trim() === uid) {
      return tr
    }
  }

  throw new Error(`no fixture row for ${uid}`)
}

/** The card: one at the end of body (drawn on the first call). */
async function ensureCard(): Promise<HTMLDivElement> {
  if (cardContainer) {
    return cardContainer
  }

  const container = document.createElement('div')

  document.body.append(container)
  cardContainer = container

  const root = createRoot(container)

  mounted.push({ root, container, alive: true })

  await act(async () => {
    root.render(<AuthUserCard />)
  })

  return container
}

function theCard(): HTMLDivElement {
  const found = cardContainer?.querySelector<HTMLDivElement>('div.auth-user-card')

  if (!found) {
    throw new Error('no card')
  }

  return found
}

/**
 * Attaches a div at the very front of the row's actions cell and draws AuthUserDetailsButton (drawing the card first if
 * there is none).
 */
async function renderDetails(uid: string): Promise<Mounted> {
  await ensureCard()

  const row = rowOf(uid)
  const cell = row.querySelector(':scope > td.cdk-column-actions')

  if (!cell) {
    throw new Error(`no actions cell for ${uid}`)
  }

  const container = document.createElement('div')

  cell.prepend(container)

  const root = createRoot(container)
  const entry = { root, container, alive: true }

  mounted.push(entry)

  await act(async () => {
    root.render(<AuthUserDetailsButton row={row} />)
  })

  const find = <T extends Element>(selector: string): T => {
    const found = container.querySelector<T>(selector)

    if (!found) {
      throw new Error(`no element for ${selector}`)
    }

    return found
  }

  return {
    row,
    container,
    button: () => find<HTMLButtonElement>('button.auth-user-details-button'),
    card: theCard,
    unmount: async () => {
      entry.alive = false
      await act(async () => {
        root.unmount()
      })
    },
  }
}

function seedFixture(patch?: { [uid: string]: { [key: string]: unknown } }) {
  const records = authUsersFixtureRecords().map((record) =>
    patch?.[record.localId] ? { ...record, ...patch[record.localId] } : record,
  )

  act(() => {
    seedAuthUsers(PROJECT, records)
  })
}

async function click(target: Element) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })

  await flushAsync()
}

function dispatch(target: EventTarget, event: Event) {
  act(() => {
    target.dispatchEvent(event)
  })
}

/**
 * The card is open and **belongs to this row** (there is one card, so being open alone does not tell which row it is).
 */
function isOpen(details: Mounted): boolean {
  return details.card().classList.contains('open') && details.button().getAttribute('aria-expanded') === 'true'
}

/** The fields of the card: [label, value cell]. */
function fields(details: Mounted): Array<[string, HTMLElement]> {
  return [...details.card().querySelectorAll<HTMLElement>('dl.fields > .field')].map((field) => [
    field.querySelector('dt')?.textContent ?? '',
    field.querySelector('dd') as HTMLElement,
  ])
}

function field(details: Mounted, label: string): HTMLElement {
  const found = fields(details).find(([name]) => name === label)

  if (!found) {
    throw new Error(`no field ${label}`)
  }

  return found[1]
}

function uiViews(calls: TrackCall[]) {
  return calls.filter((call) => call.event === 'ui_view')
}

const EN = MESSAGES.en.authUserDetails
const KO = MESSAGES.ko.authUserDetails
const LANG = { console_lang: '', ui_lang: 'en' }

describe('AuthUserDetails: icon (2026-09-30)', () => {
  it('the tooltip is open, the aria-label is ariaLabel with the identifier; closed with aria-expanded false and aria-haspopup dialog', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)
    const button = details.button()

    expect(button.getAttribute('title')).toBe(EN.open)
    expect(button.getAttribute('aria-label')).toBe(EN.ariaLabel('u13@fx-seed.invalid'))
    expect(button.getAttribute('aria-label')).toBe('User details for u13@fx-seed.invalid')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-haspopup')).toBe('dialog')
    expect(button.getAttribute('type')).toBe('button')
    expect(isOpen(details)).toBe(false)
    // A closed card has no body.
    expect(details.card().childElementCount).toBe(0)
  })

  it('not visible before the mouse enters the row, visible on mouseenter, and not again on mouseleave', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    expect(details.button().classList.contains('visible')).toBe(false)

    dispatch(details.row, new MouseEvent('mouseenter'))
    expect(details.button().classList.contains('visible')).toBe(true)

    dispatch(details.row, new MouseEvent('mouseleave'))
    expect(details.button().classList.contains('visible')).toBe(false)
  })

  it('visible when focus enters the row; stays when it moves inside the row, and not when it leaves the row', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)
    const uidCell = details.row.querySelector(':scope > .cdk-column-uid') as HTMLElement
    const identifierCell = details.row.querySelector(':scope > .cdk-column-identifier') as HTMLElement

    dispatch(uidCell, new FocusEvent('focusin', { bubbles: true }))
    expect(details.button().classList.contains('visible')).toBe(true)

    dispatch(uidCell, new FocusEvent('focusout', { bubbles: true, relatedTarget: identifierCell }))
    expect(details.button().classList.contains('visible')).toBe(true)

    dispatch(uidCell, new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }))
    expect(details.button().classList.contains('visible')).toBe(false)
  })

  it('hovering another row does not show this icon', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    dispatch(rowOf(UID.mfa), new MouseEvent('mouseenter'))

    expect(details.button().classList.contains('visible')).toBe(false)
  })

  it('a click makes the card open and the icon aria-expanded true, open and visible; the click does not bubble to the row (<tr>)', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)
    const onRowClick = vi.fn()

    details.row.addEventListener('click', onRowClick)

    await click(details.button())

    expect(isOpen(details)).toBe(true)
    expect(details.button().getAttribute('aria-expanded')).toBe('true')
    expect(details.button().classList.contains('open')).toBe(true)
    // Visible while open even without the mouse on the row.
    expect(details.button().classList.contains('visible')).toBe(true)
    expect(details.card().getAttribute('role')).toBe('dialog')
    expect(details.card().getAttribute('aria-label')).toBe(EN.open)
    expect(details.card().getAttribute('popover')).toBe('manual')
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('stays visible after leaving the row while open; on closing, visible is removed too because the mouse is not on the row', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    dispatch(details.row, new MouseEvent('mouseenter'))
    await click(details.button())
    dispatch(details.row, new MouseEvent('mouseleave'))

    expect(details.button().classList.contains('visible')).toBe(true)

    await click(details.button())

    expect(details.button().classList.contains('visible')).toBe(false)
    expect(details.button().classList.contains('open')).toBe(false)
  })

  it('puts the card into the top layer on opening and takes it out on closing: togglePopover(true), then togglePopover(false)', async () => {
    const toggles: Array<{ element: Element; force: unknown }> = []

    ;(HTMLElement.prototype as any).togglePopover = function (this: Element, force: unknown) {
      toggles.push({ element: this, force })
      return Boolean(force)
    }

    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)
    const card = details.card()
    const forCard = () => toggles.filter((call) => call.element === card).map((call) => call.force)

    // Once at mount, closed.
    expect(forCard()).toEqual([false])

    await click(details.button())
    expect(forCard()).toEqual([false, true])

    await click(details.button())
    expect(forCard()).toEqual([false, true, false])
  })
})

describe('AuthUserDetails: card body with the advanced values when there is a record that matches the row (2026-09-30)', () => {
  it('u13: the header is the display name and UID, custom claims are an indented JSON <pre>; the credit is the logo + Firexport', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)

    await click(details.button())

    const card = details.card()

    expect(card.querySelector('.head .name')?.textContent).toBe('custom claims')
    expect(card.querySelector('.head .uid')?.textContent).toBe(UID.claims)
    expect(card.querySelector('p.missing')).toBeNull()

    const claims = field(details, EN.customClaims).querySelector('pre.code')

    expect(claims?.textContent).toBe(JSON.stringify({ role: 'admin', tier: 2 }, null, 2))
    expect(field(details, EN.displayName).textContent).toBe('custom claims')
    expect(field(details, EN.email).textContent).toBe('u13@fx-seed.invalid')
    expect(field(details, EN.emailVerified).textContent).toBe(EN.no)
    expect(field(details, EN.providers).textContent).toBe(EN.none)
    expect(field(details, EN.multiFactor).textContent).toBe(EN.none)

    const by = card.querySelector('.by') as HTMLElement

    expect(by.querySelector('img.logo')?.getAttribute('alt')).toBe('')
    expect(by.querySelector('.brand')?.textContent).toBe('Firexport')
    // The text 'Shown by' was removed the same day, 2026-09-30: the credit is only the logo and the name.
    expect(by.textContent).toBe('Firexport')
  })

  it('u14: a second factor is its type (SMS), name, phone number and enrollment time (in the language of the console, ISO in the tooltip)', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.mfa)

    await click(details.button())

    const factors = [...field(details, EN.multiFactor).querySelectorAll('ul.list > li')]

    expect(factors).toHaveLength(1)

    const factor = factors[0] as HTMLElement
    const enrolledIso = '2026-08-24T04:16:09.000Z'

    expect(factor.querySelector('.tag')?.textContent).toBe(EN.factorPhone)
    expect([...factor.querySelectorAll('.detail')].map((detail) => detail.textContent)).toEqual([
      '업무 전화',
      '+15005550414',
      consoleTime(enrolledIso, 'en-US'),
    ])
    expect(factor.querySelector(`.detail[title="${enrolledIso}"]`)?.textContent).toBe(consoleTime(enrolledIso, 'en-US'))
    expect(field(details, EN.emailVerified).textContent).toBe(EN.yes)
    expect(field(details, EN.customClaims).textContent).toBe(EN.none)
  })

  it('u15 (anonymous): the header is the text of the identifier cell, the fields come in this order: no email; display name, providers, claims and second factors are None; there is an expiration', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.anonymous)

    await click(details.button())

    expect(details.card().querySelector('.head .name')?.textContent).toBe('(익명)')
    expect(details.card().querySelector('.head .uid')?.textContent).toBe(UID.anonymous)
    // Times without a value (lastRefresh, passwordUpdated) and the email, phone number and photo are left out as whole
    // fields.
    expect(fields(details).map(([label]) => label)).toEqual([
      EN.displayName,
      EN.emailVerified,
      EN.providers,
      EN.creationTime,
      EN.lastSignInTime,
      EN.tokensValidAfterTime,
      EN.expirationTime,
      EN.customClaims,
      EN.multiFactor,
    ])
    expect(field(details, EN.displayName).textContent).toBe(EN.none)
    expect(field(details, EN.providers).textContent).toBe(EN.none)
    expect(field(details, EN.customClaims).textContent).toBe(EN.none)
    expect(field(details, EN.multiFactor).textContent).toBe(EN.none)

    const expiresIso = '2026-10-29T07:23:40.089Z'
    const expires = field(details, EN.expirationTime).querySelector('span') as HTMLElement

    expect(expires.getAttribute('title')).toBe(expiresIso)
    expect(expires.textContent).toBe(consoleTime(expiresIso, 'en-US'))
  })

  it('a time field is a date and time in the language of the console, not the original ISO, which is the title', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)

    await click(details.button())

    for (const [label, iso] of [
      [EN.creationTime, CREATED_ISO],
      [EN.lastSignInTime, LAST_LOGIN_ISO],
      [EN.tokensValidAfterTime, VALID_SINCE_ISO],
    ] as const) {
      const span = field(details, label).querySelector('span') as HTMLElement

      expect(span.getAttribute('title')).toBe(iso)
      expect(span.textContent).not.toBe(iso)
      expect(span.textContent).toBe(consoleTime(iso, 'en-US'))
    }
  })

  it('u06: two providers, each with a provider ID tag, email and original UID (federatedId is filtered out)', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.multi)

    await click(details.button())

    const providers = [...field(details, EN.providers).querySelectorAll('ul.list > li')].map((item) => ({
      tag: item.querySelector('.tag')?.textContent,
      details: [...item.querySelectorAll('.detail')].map((detail) => detail.textContent),
    }))

    expect(providers).toEqual([
      { tag: 'google.com', details: ['u06@fx-seed.invalid', 'fx-seed-u06-raw'] },
      { tag: 'github.com', details: ['u06@fx-seed.invalid', 'fx-seed-u06-gh'] },
    ])
  })

  it('u03 (disabled): if both the badge and the record say disabled, the row matches and the values are shown', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.disabled)

    await click(details.button())

    expect(details.card().querySelector('p.missing')).toBeNull()
    expect(field(details, EN.displayName).textContent).toBe('정지된 사용자')
  })

  it('passwordUpdatedAt (sent since 2026-09-30; a number in the response) becomes the Password changed field', async () => {
    // None of the 17 users of the real fixture has that value, so it is added to the u01 record as a number (epoch ms;
    // utils/authUsers.ts turns it into a string).
    stubBackground({ license: null })
    seedFixture({ [UID.verified]: { passwordUpdatedAt: 1788166800000 } })
    const details = await renderDetails(UID.verified)

    await click(details.button())

    const span = field(details, EN.passwordUpdatedTime).querySelector('span') as HTMLElement

    expect(span.getAttribute('title')).toBe(LAST_LOGIN_ISO)
    expect(span.textContent).toBe(consoleTime(LAST_LOGIN_ISO, 'en-US'))
  })
})

describe('AuthUserDetails: fixed by a review the same day (2026-09-30)', () => {
  it('the identifier in the aria-label is literal text: replacement patterns such as `$&` and `$$` are not expanded', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)
    const identifier = details.row.querySelector('.identifier-text') as HTMLElement

    identifier.textContent = 'a$&b$$c@fx-seed.invalid'
    // Moves the mouse onto the row to make it render again (the identifier is read on render).
    dispatch(details.row, new MouseEvent('mouseenter'))

    expect(details.button().getAttribute('aria-label')).toBe('User details for a$&b$$c@fx-seed.invalid')
  })

  it('writes the name of a second factor only once if it equals the phone number; keys do not collide', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    stubBackground({ license: null })
    seedFixture({
      [UID.mfa]: {
        mfaInfo: [
          {
            mfaEnrollmentId: 'fx-seed-u14-factor',
            displayName: '+15005550414',
            phoneInfo: '+15005550414',
            enrolledAt: '2026-08-24T04:16:09Z',
          },
        ],
      },
    })
    const details = await renderDetails(UID.mfa)

    await click(details.button())

    const factor = field(details, EN.multiFactor).querySelector('ul.list > li') as HTMLElement

    expect([...factor.querySelectorAll('.detail')].map((detail) => detail.textContent)).toEqual([
      '+15005550414',
      consoleTime('2026-08-24T04:16:09.000Z', 'en-US'),
    ])
    expect(errors.mock.calls.map((call) => String(call[0])).filter((message) => message.includes('same key'))).toEqual(
      [],
    )
  })

  it('does not render again while open if the position stays the same: measuring every 250ms does not rebuild the body (time formatting)', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)

    await click(details.button())
    expect(isOpen(details)).toBe(true)

    const formats = vi.spyOn(Intl, 'DateTimeFormat')

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700))
    })

    expect(isOpen(details)).toBe(true)
    expect(formats).not.toHaveBeenCalled()
  })
})

describe('AuthUserDetails: notReceived when there is no record or it does not match the row (2026-09-30)', () => {
  it('without a record only the notReceived text: no fields or UID, and the header is the text of the identifier cell', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    await click(details.button())

    expect(details.card().querySelector('p.missing')?.textContent).toBe(EN.notReceived)
    expect(details.card().querySelector('dl.fields')).toBeNull()
    expect(details.card().querySelector('.head .uid')).toBeNull()
    expect(details.card().querySelector('.head .name')?.textContent).toBe('u13@fx-seed.invalid')
    // The credit stays.
    expect(details.card().querySelector('.by .brand')?.textContent).toBe('Firexport')
  })

  it('a record of the same UID in another project does not belong to this row', async () => {
    stubBackground({ license: null })
    act(() => {
      seedAuthUsers('other-project', authUsersFixtureRecords())
    })
    const details = await renderDetails(UID.claims)

    await click(details.button())

    expect(details.card().querySelector('p.missing')?.textContent).toBe(EN.notReceived)
  })

  it('stale record ①: notReceived if the row has the disabled badge but the record says disabled false', async () => {
    stubBackground({ license: null })
    seedFixture({ [UID.disabled]: { disabled: false } })
    const details = await renderDetails(UID.disabled)

    await click(details.button())

    expect(details.card().querySelector('p.missing')?.textContent).toBe(EN.notReceived)
    expect(details.card().querySelector('dl.fields')).toBeNull()
  })

  it('stale record ②: notReceived if the email in the identifier cell differs from the email in the record', async () => {
    stubBackground({ license: null })
    seedFixture({ [UID.claims]: { email: 'someone-else@fx-seed.invalid' } })
    const details = await renderDetails(UID.claims)

    await click(details.button())

    expect(details.card().querySelector('p.missing')?.textContent).toBe(EN.notReceived)
    expect(details.card().textContent).not.toContain('someone-else@fx-seed.invalid')
  })

  it('if a record arrives after opening, the card changes to its values right away; the only ui_view is the missing one from the moment of opening', async () => {
    const trackCalls = stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    await click(details.button())

    expect(details.card().querySelector('p.missing')?.textContent).toBe(EN.notReceived)

    seedFixture()

    expect(isOpen(details)).toBe(true)
    expect(details.card().querySelector('p.missing')).toBeNull()
    expect(details.card().querySelector('.head .uid')?.textContent).toBe(UID.claims)
    expect(field(details, EN.customClaims).querySelector('pre.code')?.textContent).toBe(
      JSON.stringify({ role: 'admin', tier: 2 }, null, 2),
    )

    await flushAsync()

    expect(uiViews(trackCalls).map((call) => call.props.record)).toEqual(['missing'])
  })

  it('if the records are cleared while open (the tab lost what it held), goes back to notReceived', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)

    await click(details.button())

    expect(details.card().querySelector('dl.fields')).not.toBeNull()

    act(() => {
      resetCapturedAuthUsers()
    })

    expect(details.card().querySelector('p.missing')?.textContent).toBe(EN.notReceived)
  })
})

describe('AuthUserDetails: one at a time, and the ways it closes (2026-09-30)', () => {
  it('clicking the icon of another row closes the previous card: there is always one open card', async () => {
    stubBackground({ license: null })
    seedFixture()
    const first = await renderDetails(UID.claims)
    const second = await renderDetails(UID.mfa)

    await click(first.button())

    expect(isOpen(first)).toBe(true)
    expect(isOpen(second)).toBe(false)

    await click(second.button())

    expect(isOpen(first)).toBe(false)
    expect(first.button().getAttribute('aria-expanded')).toBe('false')
    expect(first.button().classList.contains('open')).toBe(false)
    expect(isOpen(second)).toBe(true)
    // The single card changed to the values of the second row.
    expect(second.card().querySelector('.head .uid')?.textContent).toBe(UID.mfa)
    expect(second.button().getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelectorAll('div.auth-user-card.open')).toHaveLength(1)
  })

  it('an outside pointerdown closes it; a pointerdown inside the card or on the icon does not', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)

    await click(details.button())

    dispatch(
      details.card().querySelector('.fields') as Element,
      new Event('pointerdown', { bubbles: true, composed: true }),
    )
    expect(isOpen(details)).toBe(true)

    dispatch(details.button(), new Event('pointerdown', { bubbles: true, composed: true }))
    expect(isOpen(details)).toBe(true)

    // Another cell of the same row is outside too.
    dispatch(
      details.row.querySelector(':scope > .cdk-column-uid') as Element,
      new Event('pointerdown', { bubbles: true, composed: true }),
    )
    expect(isOpen(details)).toBe(false)
    expect(details.button().getAttribute('aria-expanded')).toBe('false')
  })

  it('a pointerdown on body closes it too', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    await click(details.button())
    dispatch(document.body, new Event('pointerdown', { bubbles: true, composed: true }))

    expect(isOpen(details)).toBe(false)
  })

  it('Esc closes it and focus returns to the icon; Esc while closed does not touch the focus', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)
    const outside = document.createElement('button')

    document.body.append(outside)

    await click(details.button())
    act(() => {
      outside.focus()
    })
    expect(document.activeElement).toBe(outside)

    dispatch(document, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    expect(isOpen(details)).toBe(false)
    expect(document.activeElement).toBe(details.button())

    act(() => {
      outside.focus()
    })
    dispatch(document, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    expect(document.activeElement).toBe(outside)
  })

  it('focus goes to the card on opening (the card has tabIndex -1); without a record there is no button, so Tab and Shift+Tab close it and return to the icon', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    await click(details.button())

    expect(details.card().getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(details.card())
    expect(details.card().querySelector('button')).toBeNull()

    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true })

    dispatch(details.card(), tab)

    expect(tab.defaultPrevented).toBe(true)
    expect(isOpen(details)).toBe(false)
    expect(document.activeElement).toBe(details.button())

    await click(details.button())
    dispatch(
      details.card(),
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, composed: true }),
    )

    expect(isOpen(details)).toBe(false)
    expect(document.activeElement).toBe(details.button())
  })

  it('with a record, Tab goes to the copy icon of the card, and the next Tab closes it and returns to the icon; Shift+Tab closes it right away', async () => {
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)

    await click(details.button())

    const copyButton = details.card().querySelector('.head button.copy') as HTMLButtonElement
    const first = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true })

    dispatch(details.card(), first)

    expect(first.defaultPrevented).toBe(true)
    expect(isOpen(details)).toBe(true)
    expect(document.activeElement).toBe(copyButton)

    const second = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true })

    dispatch(copyButton, second)

    expect(second.defaultPrevented).toBe(true)
    expect(isOpen(details)).toBe(false)
    expect(document.activeElement).toBe(details.button())

    await click(details.button())
    act(() => {
      ;(details.card().querySelector('.head button.copy') as HTMLButtonElement).focus()
    })
    dispatch(
      details.card().querySelector('.head button.copy') as HTMLButtonElement,
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, composed: true }),
    )

    expect(isOpen(details)).toBe(false)
    expect(document.activeElement).toBe(details.button())
  })

  it('Tab outside the card neither closes the card nor is prevented', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)
    const outside = document.createElement('button')

    document.body.append(outside)

    await click(details.button())
    act(() => {
      outside.focus()
    })

    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true })

    dispatch(outside, tab)

    expect(tab.defaultPrevented).toBe(false)
    expect(isOpen(details)).toBe(true)
  })

  it('other keys do not close it', async () => {
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    await click(details.button())
    dispatch(document, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    expect(isOpen(details)).toBe(true)
  })

  it('clicking the icon again closes it; closing sends no ui_view', async () => {
    const trackCalls = stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)

    await click(details.button())
    await click(details.button())

    expect(isOpen(details)).toBe(false)
    expect(details.button().getAttribute('aria-expanded')).toBe('false')
    expect(uiViews(trackCalls)).toHaveLength(1)
  })

  it('the card disappears when unmounted while open, and pointerdown or Esc on the document does nothing after that; other rows open as usual', async () => {
    const trackCalls = stubBackground({ license: null })
    seedFixture()
    const first = await renderDetails(UID.claims)
    const second = await renderDetails(UID.mfa)

    await click(first.button())
    await first.unmount()

    // The card closes and its body is emptied.
    expect(theCard().classList.contains('open')).toBe(false)
    expect(theCard().childElementCount).toBe(0)
    expect(document.querySelectorAll('div.auth-user-card.open')).toHaveLength(0)

    const outside = document.createElement('button')

    document.body.append(outside)
    act(() => {
      outside.focus()
    })
    dispatch(document, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    dispatch(document.body, new Event('pointerdown', { bubbles: true, composed: true }))

    expect(document.activeElement).toBe(outside)
    expect(isOpen(second)).toBe(false)

    await click(second.button())

    expect(isOpen(second)).toBe(true)
    expect(uiViews(trackCalls)).toHaveLength(2)
  })

  it('an icon mounted again in the same row starts closed', async () => {
    stubBackground({ license: null })
    const first = await renderDetails(UID.claims)

    await click(first.button())
    await first.unmount()
    first.container.remove()

    const again = await renderDetails(UID.claims)

    expect(isOpen(again)).toBe(false)
    expect(again.button().getAttribute('aria-expanded')).toBe('false')
  })
})

describe('AuthUserDetails — ui_view (2026-09-30)', () => {
  it('exactly one { ui, record, console_lang, ui_lang } per opening: found with a record, missing without', async () => {
    const trackCalls = stubBackground({ license: null })
    seedFixture()
    const found = await renderDetails(UID.claims)

    await click(found.button())

    expect(uiViews(trackCalls).map((call) => call.props)).toEqual([
      { ui: 'auth_user_details', record: 'found', ...LANG },
    ])

    act(() => {
      resetCapturedAuthUsers()
    })
    await click(found.button())
    await click(found.button())

    expect(uiViews(trackCalls).map((call) => call.props)).toEqual([
      { ui: 'auth_user_details', record: 'found', ...LANG },
      { ui: 'auth_user_details', record: 'missing', ...LANG },
    ])
  })

  it('a stale record (it does not match the row) is missing', async () => {
    const trackCalls = stubBackground({ license: null })
    seedFixture({ [UID.disabled]: { disabled: false } })
    const details = await renderDetails(UID.disabled)

    await click(details.button())

    expect(uiViews(trackCalls).map((call) => call.props.record)).toEqual(['missing'])
  })

  it('hover and focus alone send no event', async () => {
    const trackCalls = stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.claims)

    dispatch(details.row, new MouseEvent('mouseenter'))
    dispatch(
      details.row.querySelector(':scope > .cdk-column-uid') as Element,
      new FocusEvent('focusin', { bubbles: true }),
    )
    dispatch(details.row, new MouseEvent('mouseleave'))
    await flushAsync()

    expect(trackCalls).toEqual([])
  })

  it('no message contains the UID, email, name or phone number of the user', async () => {
    const trackCalls = stubBackground({ license: null })
    seedFixture()
    const mfa = await renderDetails(UID.mfa)
    const phone = await renderDetails(UID.phoneOnly)
    const claims = await renderDetails(UID.claims)

    await click(mfa.button())
    await click(phone.button())
    await click(claims.button())

    expect(uiViews(trackCalls)).toHaveLength(3)

    const sent = JSON.stringify(trackCalls)

    for (const secret of [
      UID.mfa,
      'u14@fx-seed.invalid',
      '2단계 인증',
      '업무 전화',
      '+15005550414',
      'fx-seed-u14-factor',
      UID.phoneOnly,
      '+15005550401',
      '전화번호만',
      UID.claims,
      'u13@fx-seed.invalid',
      'custom claims',
      'admin',
      'fx-seed',
    ]) {
      expect(sent).not.toContain(secret)
    }
  })
})

describe('AuthUserDetails: copy JSON (2026-09-30, on every plan)', () => {
  function stubClipboard() {
    const writeText = vi.fn(async (_text: string) => {})

    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    return writeText
  }

  function copyButton(details: Mounted): HTMLButtonElement {
    const found = details.card().querySelector<HTMLButtonElement>('.head button.copy')

    if (!found) {
      throw new Error('no copy button')
    }

    return found
  }

  function copies(calls: TrackCall[]) {
    return calls.filter((call) => call.event === 'copy')
  }

  it('with a record there is a copy icon at the right of the header, with copy as tooltip and aria-label; without a record there is no icon', async () => {
    stubBackground({ license: null })
    const missing = await renderDetails(UID.claims)

    await click(missing.button())
    expect(missing.card().querySelector('.head button.copy')).toBeNull()
    await click(missing.button())

    seedFixture()
    await click(missing.button())

    expect(copyButton(missing).getAttribute('title')).toBe(EN.copy)
    expect(copyButton(missing).getAttribute('aria-label')).toBe(EN.copy)
    expect(copyButton(missing).getAttribute('type')).toBe('button')
  })

  it('a click puts the same indented JSON as the row of that user in the advanced JSON file on the clipboard, with a check icon and the Copied by notice; the card stays open', async () => {
    const writeText = stubClipboard()
    stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.mfa)

    await click(details.button())
    await click(copyButton(details))

    expect(writeText).toHaveBeenCalledTimes(1)

    const text = writeText.mock.calls[0]?.[0] ?? ''
    const copied = JSON.parse(text)

    expect(text).toBe(JSON.stringify(copied, null, 2))
    expect(copied.uid).toBe(UID.mfa)
    expect(copied.email).toBe('u14@fx-seed.invalid')
    expect(copied.emailVerified).toBe(true)
    expect(copied.creationTime).toBe(CREATED_ISO)
    expect(copied.multiFactor).toEqual([
      {
        uid: 'fx-seed-u14-factor',
        factorId: 'phone',
        displayName: '업무 전화',
        enrollmentTime: '2026-08-24T04:16:09.000Z',
        phoneNumber: '+15005550414',
      },
    ])
    expect(Object.keys(copied)).not.toContain('passwordHash')

    expect(isOpen(details)).toBe(true)
    expect(copyButton(details).getAttribute('title')).toBe(MESSAGES.en.panelDoc.copied)
    expect(details.card().querySelector('.copied-toast')?.classList.contains('open')).toBe(true)
    expect(details.card().querySelector('.copied-toast .name')?.textContent).toBe('Firexport')
  })

  it('the copy event is only { plan, screen: auth_users, format: json, duration, languages, success, count_fields }, with no values of the user', async () => {
    const writeText = stubClipboard()
    const trackCalls = stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.mfa)

    await click(details.button())
    await click(copyButton(details))
    await flushAsync()

    const [event] = copies(trackCalls)
    const copied = JSON.parse(writeText.mock.calls[0]?.[0] ?? '{}')

    expect(copies(trackCalls)).toHaveLength(1)
    expect(Object.keys(event?.props ?? {}).sort()).toEqual(
      ['console_lang', 'count_fields', 'duration', 'format', 'plan', 'screen', 'success', 'ui_lang'].sort(),
    )
    expect(event?.props).toMatchObject({
      plan: 'basic',
      screen: 'auth_users',
      format: 'json',
      success: true,
      count_fields: Object.keys(copied).length,
      ...LANG,
    })

    const sent = JSON.stringify(trackCalls)

    for (const secret of [UID.mfa, 'u14@fx-seed.invalid', '업무 전화', '+15005550414', 'fx-seed-u14-factor']) {
      expect(sent).not.toContain(secret)
    }
  })

  it('plan is advanced for an advanced user; the copy itself is the same', async () => {
    const writeText = stubClipboard()
    const trackCalls = stubBackground({
      license: { licenseKey: 'test-key', instanceId: 'test-instance', licenseKeyId: 4242 },
    })
    seedFixture()
    const details = await renderDetails(UID.claims)

    await click(details.button())
    await click(copyButton(details))
    await flushAsync()

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(copies(trackCalls)[0]?.props.plan).toBe('advanced')
  })

  it('if both ways to the clipboard fail, a copyFailed alert and success false; the failure reason is only the error name', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn(async () => {
          throw new Error('u14@fx-seed.invalid')
        }),
      },
      configurable: true,
    })
    const execCommand = vi.fn(() => false)
    ;(document as any).execCommand = execCommand
    const trackCalls = stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.mfa)

    await click(details.button())
    await click(copyButton(details))
    await flushAsync()

    expect(globalThis.alert).toHaveBeenCalledWith(MESSAGES.en.panelDoc.copyFailed)
    expect(copies(trackCalls).map((call) => call.props)).toEqual([
      expect.objectContaining({ success: false, failure_reason: 'Error', screen: 'auth_users' }),
    ])
    expect(JSON.stringify(trackCalls)).not.toContain('u14@fx-seed.invalid')
    expect(details.card().querySelector('.copied-toast.open')).toBeNull()

    delete (document as any).execCommand
  })

  it('the copied mark does not follow when the card changes to another row', async () => {
    stubClipboard()
    stubBackground({ license: null })
    seedFixture()
    const first = await renderDetails(UID.mfa)
    const second = await renderDetails(UID.claims)

    await click(first.button())
    await click(copyButton(first))
    expect(copyButton(first).getAttribute('title')).toBe(MESSAGES.en.panelDoc.copied)

    await click(second.button())

    expect(copyButton(second).getAttribute('title')).toBe(EN.copy)
  })
})

describe('AuthUserDetails: Korean console (2026-09-30)', () => {
  it('with <html lang="ko"> the tooltip, aria-label, labels, Yes/No, None, SMS and times are Korean, and the language in ui_view is ko too', async () => {
    document.documentElement.lang = 'ko'
    stop = startConsoleLocale()
    const trackCalls = stubBackground({ license: null })
    seedFixture()
    const details = await renderDetails(UID.mfa)

    expect(details.button().getAttribute('title')).toBe(KO.open)
    expect(details.button().getAttribute('title')).toBe('사용자 정보')
    expect(details.button().getAttribute('aria-label')).toBe('u14@fx-seed.invalid의 사용자 정보')

    await click(details.button())

    expect(details.card().getAttribute('aria-label')).toBe(KO.open)
    expect(fields(details).map(([label]) => label)).toEqual([
      KO.displayName,
      KO.email,
      KO.emailVerified,
      KO.providers,
      KO.creationTime,
      KO.lastSignInTime,
      KO.tokensValidAfterTime,
      KO.customClaims,
      KO.multiFactor,
    ])
    expect(field(details, KO.emailVerified).textContent).toBe('예')
    expect(field(details, KO.providers).textContent).toBe('없음')
    expect(field(details, KO.customClaims).textContent).toBe('없음')
    expect(field(details, KO.multiFactor).querySelector('.tag')?.textContent).toBe(KO.factorPhone)

    const created = field(details, KO.creationTime).querySelector('span') as HTMLElement

    expect(created.getAttribute('title')).toBe(CREATED_ISO)
    expect(created.textContent).toBe(consoleTime(CREATED_ISO, 'ko-KR'))
    expect(details.card().querySelector('.by')?.textContent).toBe('Firexport')

    await flushAsync()

    expect(uiViews(trackCalls).map((call) => call.props)).toEqual([
      { ui: 'auth_user_details', record: 'found', console_lang: 'ko', ui_lang: 'ko' },
    ])
  })

  it('the wording for a missing record in a Korean console', async () => {
    document.documentElement.lang = 'ko'
    stop = startConsoleLocale()
    stubBackground({ license: null })
    const details = await renderDetails(UID.claims)

    await click(details.button())

    expect(details.card().querySelector('p.missing')?.textContent).toBe(KO.notReceived)
  })
})
