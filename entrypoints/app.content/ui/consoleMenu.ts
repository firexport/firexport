import { isLogoHidden } from './FirexportLogo'
import { logoUrl } from './logoUrl'

// Two pieces for inserting one item of ours into the console's own mat-menu (the ⋮ of a row). They were moved out of
// firestore/rename/menu.ts on 2026-10-26, when 'Edit user' of Authentication > Users (auth/editUser/menu.ts) was added.
// Both menus have the same shape (measured in Chrome 155, Korean, dark: changing the Document ID 2026-10-23, editing a
// user 2026-10-26). On a click on ⋮ the trigger gets `aria-expanded="true"` and `aria-controls="mat-menu-panel-N"`, and
// the `div.mat-mdc-menu-panel > div.mat-mdc-menu-content` with that id appears in a cdk overlay (together with a
// transparent backdrop). An item is `button.mat-mdc-menu-item.mat-focus-indicator[role=menuitem]` +
// `span.mat-mdc-menu-item-text`. A `<button>` with the console's classes, inserted at the very front, was drawn with
// the same size, font and color as the console's items (32px, 14px Google Sans).
//
// - The item is in **the console's light DOM** (to get the console's menu styles as they are). The page can click it,
//   so the caller checks for user input (`isUserGesture`).
// - The console closes the menu: a click on the item bubbles up to the menu panel and the console's mat-menu closes
//   (the same as for the console's own items).
// - **The item cannot be reached with the keyboard**, because the arrow navigation of the console's mat-menu goes only
//   through the items the console knows.
// - If the menu is too narrow for the inserted item (its text wrapped), the console is made to position the menu again,
//   and the menu is hidden until it has done so: `repositionIfWrapped` (2026-11-07, the ⋮ of the document panel
//   header). The item is inserted before the first paint of the menu: `waitForConsoleMenu` (the same day). Both are
//   there to keep the menu from flickering.
// - **Tier 1 does not capture these selectors.** If Google changes them, the item silently does not appear.

const MENU_CONTENT = '.mat-mdc-menu-content'
/**
 * The mark of an item we inserted, so that it is not doubled when the menu is reused. The value is the caller's name
 * (`doc-rename` …).
 */
const ITEM_ATTRIBUTE = 'data-firexport-item'

/**
 * How long to wait for the console to open the menu after the click on ⋮. As measured, it appeared within the same task
 * (editing a user, 2026-10-26: within 44ms).
 */
const MENU_WAIT_MS = 1_000
/**
 * The longest time the menu is hidden while it is positioned again. The console's cdk collects `resize` for 20ms
 * (ViewportRuler). If it does not manage in this time, the menu is simply shown.
 */
const REPOSITION_WAIT_MS = 300

/**
 * The item box of the menu that this ⋮ opened. null if it does not open (the click closed it again).
 *
 * **It watches DOM changes instead of polling** (2026-11-07, so that nothing flickers). When it looked every 20ms, the
 * menu was drawn once with only the console's items, then our item squeezed in and the menu grew. The console builds
 * the menu inside the click handling of ⋮, so the `MutationObserver` callback (a microtask after that handling has
 * ended) comes **before the first paint**. Inserted there, the menu is drawn together with our item from the start. If
 * the caller inserts right after the `await`, it is still within the same microtask checkpoint.
 */
export function waitForConsoleMenu(trigger: Element): Promise<Element | null> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (content: Element | null) => {
      observer.disconnect()
      clearTimeout(timer)
      resolve(content)
    }

    const observer = new MutationObserver(() => {
      const content = openMenuContentOf(trigger)

      if (content) {
        finish(content)
      }
    })

    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-expanded', 'aria-controls'],
    })
    timer = setTimeout(() => finish(null), MENU_WAIT_MS)
  })
}

function openMenuContentOf(trigger: Element): Element | null {
  const id = trigger.getAttribute('aria-controls')

  return trigger.getAttribute('aria-expanded') === 'true' && id !== null
    ? (document.getElementById(id)?.querySelector(MENU_CONTENT) ?? null)
    : null
}

/**
 * Inserts a button with the same classes as the console's menu items at the **very front** of that menu. A small logo
 * after the text shows inside the console's menu that it is ours (absent when hidden in the Display settings). When the
 * menu is reused (the same menu was opened again), the earlier item is removed, because its row may have been recycled
 * for something else in the meantime. `onClick` does not check for user input (the caller does).
 */
export function prependConsoleMenuItem(
  content: Element,
  name: string,
  label: string,
  onClick: (event: MouseEvent) => void,
): HTMLButtonElement {
  content.querySelector(`[${ITEM_ATTRIBUTE}="${name}"]`)?.remove()

  const button = document.createElement('button')

  button.type = 'button'
  button.className = 'mat-mdc-menu-item mat-focus-indicator'
  button.setAttribute('role', 'menuitem')
  button.setAttribute('tabindex', '0')
  button.setAttribute(ITEM_ATTRIBUTE, name)

  const text = document.createElement('span')

  text.className = 'mat-mdc-menu-item-text'
  text.textContent = label
  button.append(text)

  // INFO: When the logo is hidden in the Display settings, it is text only (2026-11-20, ui/FirexportLogo.tsx). This is
  // asked once at the moment of inserting. An open menu does not follow a change (it is right the next time it opens).
  const logo = isLogoHidden() ? '' : logoUrl()

  if (logo !== '') {
    const image = document.createElement('img')

    image.src = logo
    image.alt = ''
    image.setAttribute('aria-hidden', 'true')
    // INFO: This is in the light DOM, out of reach of our sheet (inside the shadow), so the styles are set through
    // CSSOM (not an inline `style` attribute).
    image.style.width = '14px'
    image.style.height = '14px'
    image.style.flex = 'none'
    image.style.marginLeft = '12px'
    button.append(image)
  }

  button.addEventListener('click', onClick)
  content.prepend(button)
  repositionIfWrapped(content, button)

  return button
}

/**
 * If the text of the inserted item wrapped, makes the console position the menu again (2026-11-07, measured on the ⋮ of
 * the document panel header: Chrome, Korean, dark, 1440px). The console's cdk overlay fixes the place and the box width
 * with the width at the moment the menu opens, which is **before** our item appears. The ⋮ at the right edge of the
 * screen stayed opened to the right, confined to the remaining width (119px), and the Korean text of "Change document
 * ID" became two lines (47px). After one `resize` was sent, the overlay chose again with the width of the current
 * content, opened to the left of the ⋮, and all items were on one line (32px). This is what the console does by itself
 * when the window size changes. If nothing wrapped, it is not sent (it would wake the console's other `resize`
 * listeners too).
 *
 * **The menu is hidden until it is positioned again** (so that nothing flickers). The console collects `resize` for
 * 20ms, and in that time the wrapped menu was visible on the right and then jumped to the left. The overlay pane
 * (`.cdk-overlay-pane`) is made transparent, and restored as soon as cdk rewrites the box (its parent, which carries
 * the `style` that sets the place). The opacity of the console's menu panel itself (the opening animation) is not
 * touched. If it is not positioned again, it is simply shown after `REPOSITION_WAIT_MS`.
 */
function repositionIfWrapped(content: Element, button: HTMLElement): void {
  const sibling = Array.from(content.children).find(
    (child): child is HTMLElement =>
      child !== button && child instanceof HTMLElement && child.matches('.mat-mdc-menu-item'),
  )

  if (sibling === undefined) {
    return
  }

  const height = button.getBoundingClientRect().height
  const siblingHeight = sibling.getBoundingClientRect().height

  if (siblingHeight === 0 || height <= siblingHeight + 1) {
    return
  }

  const pane = content.closest('.cdk-overlay-pane')
  const box = pane?.parentElement

  if (pane instanceof HTMLElement && box) {
    pane.style.opacity = '0'

    const reveal = () => {
      observer.disconnect()
      clearTimeout(timer)
      pane.style.removeProperty('opacity')
    }
    const observer = new MutationObserver(reveal)
    const timer = setTimeout(reveal, REPOSITION_WAIT_MS)

    observer.observe(box, { attributes: true, attributeFilter: ['style', 'class'] })
  }

  window.dispatchEvent(new Event('resize'))
}
