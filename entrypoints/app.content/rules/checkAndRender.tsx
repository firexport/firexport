import { createShadowRootUi } from '#imports'
import type { ShadowRootContentScriptUi } from '#imports'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import type { CheckAndRender } from '../type'
import { FeatureHost } from '../ui/Feature'
import { FirestoreRulesApp } from './App'
import { RULES_ACTION_BAR_SELECTOR, RULES_ACTIVE_BAR_SELECTOR, RULES_VERSION_OPTIONS_SELECTOR } from './editorText'

/**
 * The host name. It differs from the read meter tab attached on the same page (`firexport-firestore-read-meter-tab`)
 * and from the hosts of the other gates. If they were the same, each one's "is it already attached" would see the other
 * and skip.
 */
export const FIRESTORE_RULES_APP_NAME = 'firexport-firestore-rules-app'

/** The same loop interval as the editor, meter and Authentication gates. */
const WATCH_INTERVAL_MS = 500

/**
 * Between the console's `version-options` and our button. The same as the gap the console buttons of this page keep
 * between them (measured `margin-left: 8px`).
 */
const VERSION_OPTIONS_GAP_PX = 8

/**
 * The mark that says our button is on the row with unpublished edits (the color theme). It is an attribute of `#root`
 * inside the shadow. `:host(firexport-firestore-rules-app) #root[data-bar-active]` of style.scss looks at it and draws
 * the button as an outline only (`outlineOnActiveBar`).
 */
const RULES_BAR_ACTIVE_ATTRIBUTE = 'data-bar-active'

let rulesShadow: ShadowRootContentScriptUi<any> | undefined
/**
 * The `#root` we made inside the shadow of the attached host. On every loop the console's row is checked and two things
 * are set on this `#root`: the margin that keeps clear of the `version-options` of an old version
 * (`standClearOfVersionOptions`) and the mark for the row with unpublished edits (`outlineOnActiveBar`).
 */
let rulesRoot: HTMLElement | undefined
let isWatchingRules = false

/**
 * The Export of Firestore > Rules (2026-09-30): the tenth gate. It is attached as the **last child** of the action row
 * in the right header of the rules card (`RULES_ACTION_BAR_SELECTOR`). The host's `margin-left: auto`
 * (`:host(firexport-firestore-rules-app)` of style.scss) pushes it to the right end of the row. With the latest version
 * and with unpublished edits (Publish and Discard at the left of the row) it is at the right end. When an old version
 * is selected, the console's `version-options` (Compare to latest and delete) appears at that right end **out of the
 * flow** (absolute). In DOM order we come after it, but on screen it is the same place, so we stand clear to the left
 * by the width of that box (`standClearOfVersionOptions`: `[Export][Compare to latest][delete]`). With unpublished
 * edits the row takes a color theme that is the same color as the fill of our button, so during that time the button is
 * drawn as an outline only (`outlineOnActiveBar`).
 *
 * It has the same form as the Authentication gate: while the URL is the rules page, it checks the place every 500ms and
 * attaches our host if it is not there. It does not just attach once when the URL changes, because the rules card is
 * drawn **separately** from the URL notification (on the first load the notification can come before the card, and
 * switching databases draws a new card). "Is it already attached" is asked on the anchor with `:scope >`, and an old
 * host detached by the console is taken down including its React root. Nothing waits for the watching (the
 * `Promise.all` of the entrypoint).
 *
 * **The URL is the gate.** The read meter tab is attached on this page too (the eighth gate, at the end of the tab row,
 * with a different anchor). Even if the shape of the rules card remains on another page, nothing is attached unless the
 * URL is the rules page. When the user leaves the rules page, it is removed and the watching stops.
 */
export const checkAndRenderFirestoreRulesApp: CheckAndRender = async (_oldUrl, newUrl, ctx) => {
  if (!isFirestoreRulesPage(newUrl)) {
    removeRulesShadow()
    return
  }

  if (isWatchingRules) {
    return
  }

  isWatchingRules = true

  watchRules(ctx)
    .catch((e) => console.log(e))
    .finally(() => {
      isWatchingRules = false
    })
}

async function watchRules(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: Removed however it ends (even on a throw).
  try {
    while (!ctx.isInvalid && isFirestoreRulesPage(new URL(location.href))) {
      await ensureRulesApp(ctx)

      await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS))
    }
  } finally {
    removeRulesShadow()
  }
}

async function ensureRulesApp(ctx: Parameters<CheckAndRender>[2]): Promise<void> {
  // INFO: When the console drew the card anew and detached the host, it is taken down first, React root included, even
  // if the new place is not there yet.
  if (rulesShadow?.shadowHost?.isConnected === false) {
    removeRulesShadow()
  }

  const anchor = document.querySelector(RULES_ACTION_BAR_SELECTOR)

  if (anchor === null) {
    return
  }

  if (!hasRulesHost(anchor)) {
    // The place exists but our host is not in it. If the old one is still attached somewhere else (an old card), remove
    // it and attach a new one. There is one host.
    removeRulesShadow()
    await mountRulesApp(ctx, anchor)
  }

  // INFO: Measured again on every loop: when the version changes, the console adds and removes `version-options`
  // without telling us. It is also measured in the very loop that attached the host (so that they do not overlap for
  // half a second when attached to a screen showing an old version).
  standClearOfVersionOptions(anchor)
  // INFO: Checked in the same loop: when the editor is edited, or on Publish or Discard, the console adds and removes
  // `.is-active` on the row without telling us.
  outlineOnActiveBar(anchor)
}

/**
 * Makes the button be drawn as an **outline only** while there are unpublished edits.
 *
 * At that time the console turns the action row into a color theme (`.is-active`, the header comment of editorText.ts).
 * In the real console on 2026-09-30 (dark), the background of that row was `rgb(124, 172, 248)`, the **same color** as
 * the fill of our button, so the shape of the button disappeared and only the text and icon seemed to float. It is
 * drawn the way the console's Discard button is in that row (transparent + a 1px inner border). The look is in
 * `:host(firexport-firestore-rules-app) #root[data-bar-active]` of style.scss; here the mark
 * (`RULES_BAR_ACTIVE_ATTRIBUTE`) is only added and removed.
 *
 * **The mark is put on `#root` inside the shadow**, the same place as the margin for standing clear. The stylesheet
 * cannot see the console's DOM (a rule inside the shadow cannot pick an ancestor outside the host with a selector;
 * `:host-context()` exists only in Chrome). So the gate looks and passes it on as an attribute. There is no new CSS
 * variable.
 *
 * It is called from the 500ms loop, so for up to half a second after the first character is typed, the filled button
 * can look buried in the row.
 */
function outlineOnActiveBar(anchor: Element): void {
  const host = rulesShadow?.shadowHost
  const root = rulesRoot

  if (!host || !root || host.parentElement !== anchor) {
    return
  }

  const isActive = anchor.closest(RULES_ACTIVE_BAR_SELECTOR) !== null

  if (root.hasAttribute(RULES_BAR_ACTIVE_ATTRIBUTE) !== isActive) {
    root.toggleAttribute(RULES_BAR_ACTIVE_ATTRIBUTE, isActive)
  }
}

/**
 * Stands clear of the console's `version-options` (Compare to latest and delete) when an old version is selected.
 *
 * That box appears at the right end of the action row with `position: absolute; right: 0` (measured 2026-09-30, the
 * header comment of editorText.ts). It is out of the flow, so it does not push our host, and it **overlapped almost
 * entirely** with our button, which stands at the same end with `margin-left: auto`: pressing the middle of Export
 * pressed the console's 'Compare to latest', and the console's delete icon was covered by our more button (confirmed
 * with `elementFromPoint`). So while that box lies over our right end, our button is moved left to **the left edge of
 * that box + 8px**.
 *
 * - **The margin is given to `#root` inside the shadow.** The box of the host cannot be changed from outside:
 *   `:host{all:initial !important}` of the shadow stylesheet beats inline styles (measured: even with an inline
 *   `display:none !important`, the computed value was flex). `margin-right` on `#root` widens the host (flex, not
 *   shrinking, `margin-left:auto`) by that much and pushes the button left. It needs neither a new CSS variable nor a
 *   rule in style.scss.
 * - **The width is measured.** The box is as wide as its text (180px in Korean, 205px in English), so a fixed value
 *   cannot fit. The right edge of the host stays in place even with the margin (the right end of the row), so our
 *   margin does not disturb the measured value.
 * - **It stands clear only when they overlap**: when the box is drawn (on the compare screen it is 0×0) and our right
 *   edge is inside it. If the console moves that box into the flow, they do not overlap, so no margin is given.
 *
 * It is called from the 500ms loop, so they can look overlapped for up to half a second after the version changes.
 */
function standClearOfVersionOptions(anchor: Element): void {
  const host = rulesShadow?.shadowHost
  const root = rulesRoot

  if (!host || !root || host.parentElement !== anchor) {
    return
  }

  const options = anchor.querySelector(RULES_VERSION_OPTIONS_SELECTOR)?.getBoundingClientRect()
  const hostRight = host.getBoundingClientRect().right
  const overlaps =
    options !== undefined &&
    options.width > 0 &&
    options.height > 0 &&
    options.left < hostRight &&
    options.right >= hostRight
  const marginRight = overlaps ? `${Math.ceil(hostRight - options.left) + VERSION_OPTIONS_GAP_PX}px` : ''

  if (root.style.marginRight !== marginRight) {
    root.style.marginRight = marginRight
  }
}

async function mountRulesApp(ctx: Parameters<CheckAndRender>[2], anchor: Element): Promise<void> {
  const shadow = await createShadowRootUi(ctx, {
    name: FIRESTORE_RULES_APP_NAME,
    // INFO: 'inline' gives the host no style: the action row (flex) just gets one more item. Placing the host inside
    // the row and pushing it to the right is done by `:host(firexport-firestore-rules-app)` of style.scss
    // (`:host{all:initial}` makes display inline).
    position: 'inline',
    anchor,
    append: 'last',
    onMount(shadowBody: HTMLElement) {
      const container = document.createElement('div')
      container.id = 'root'
      shadowBody.append(container)

      const root = createRoot(container)

      root.render(
        <FeatureHost features={['firestore/rules-indexes/export']}>
          <FirestoreRulesApp />
        </FeatureHost>,
      )

      // INFO: Where the margin for standing clear goes (`standClearOfVersionOptions`). There is one host, so the module
      // holds just one; it is released together on removal.
      rulesRoot = container

      return { root }
    },
    onRemove(mounted?: { root: Root }) {
      mounted?.root.unmount()
    },
  })

  // INFO: createShadowRootUi is an await too. If in the meantime the user left the rules page, the console discarded
  // that row, or another run attached first, do not attach (the same second check as in the meter tab and
  // Authentication gates).
  if (!isFirestoreRulesPage(new URL(location.href)) || !anchor.isConnected || hasRulesHost(anchor)) {
    shadow.remove()
    return
  }

  shadow.mount()

  rulesShadow = shadow
}

function hasRulesHost(anchor: Element): boolean {
  return anchor.querySelector(`:scope > ${FIRESTORE_RULES_APP_NAME}`) !== null
}

function removeRulesShadow(): void {
  rulesShadow?.remove()
  rulesShadow = undefined
  rulesRoot = undefined
}

/**
 * @internal Exported for tests only. Not used outside this module at runtime.
 *
 * Whether this is the **Rules** page of Firestore: `/project/{p}/firestore/databases/{db}/security/rules` (measured
 * 2026-09-30, English and Korean consoles) or `/project/{p}/firestore/databases/{db}/rules` (the form the read meter
 * tab gate tests used; both are accepted). The multi-account prefix (`/u/1/…`) and `?hl=` are accepted too. The other
 * tabs of the same database (Data, Indexes, …) and the database list are not. These URL segments also belong to Google
 * (the header comment of editorText.ts).
 */
export function isFirestoreRulesPage(url: URL): boolean {
  if (url.host !== 'console.firebase.google.com') {
    return false
  }

  const segments = url.pathname.split('/')
  const project = segments.indexOf('project')

  if (
    project === -1 ||
    !segments[project + 1] ||
    segments[project + 2] !== 'firestore' ||
    segments[project + 3] !== 'databases' ||
    !segments[project + 4]
  ) {
    return false
  }

  const page = segments[project + 5]

  return page === 'rules' || (page === 'security' && segments[project + 6] === 'rules')
}
