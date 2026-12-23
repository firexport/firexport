import { useSyncExternalStore } from 'react'

// The console's "Add user" button (2026-10-26). Our split button (AddUserButton.tsx) takes its place and the console's
// is hidden (`ensureAuthAddUser` in auth/checkAndRender.tsx). The default action of the split button ("Basic") is **to
// press this button**, which opens the console's inline form (email and password).
//
// Measured (2026-10-26, `firexport-test`, Chrome, Korean, dark):
// `button[mat-raised-button][color=primary][data-test-id="add-user-button"]`, the text is in `span.mdc-button__label`
// ("Add user"), and the classes include `fire-popover-trigger` and `mat-mdc-button-disabled-interactive`. When
// disabled, it has `aria-disabled="true"` and `mat-mdc-button-disabled` instead of the `disabled` attribute (Angular
// Material's `disabledInteractive`, which does not add the `disabled` attribute). **The console disables it for one
// reason only.** From the console's own template (read in its bundle the same day):
// `disabled = (isEmailSignInEnabled$ === false)`; then the sibling `fire-cdk-popover` shows a link that enables the
// email provider (`data-test-id="enable-provider-link"` → `enableEmailProvider()`) and a click does nothing. That is
// why our tooltip and the notice in the advanced dialog state that reason. The same day we actually turned the
// email/password provider of `firexport-test` off and on again: the button was disabled through the two attributes
// above, and the popover text said, in Korean, to enable email and password in the sign-in methods in order to add
// users directly.
//
// Its parent is one slot of the action row (`div.ng-star-inserted`, holding the button and its popover). An untrusted
// `click()` opened the inline form too, and "Cancel" closed it. It works the same with the slot hidden (the same day,
// pressing the left half of the split button with a real mouse).
//
// The gate reads the text and the disabled state on every tick (500ms) and puts them here (`setConsoleAddUser`): the
// split button shows **the same text as the console** and turns off its default action while the console has the button
// disabled. The text is what the console drew, so it is in the console's language (even one outside our nine
// languages).

/** The console's "Add user". The gate finds it and the split button presses it. */
export const CONSOLE_ADD_USER_BUTTON = 'user-search-bar [data-test-id="add-user-button"]'

export type ConsoleAddUser = {
  /**
   * The text of the button. Null when it could not be read: the split button then uses our own text
   * (`authAddUser.button`).
   */
  label: string | null
  /** Whether the console disabled the button (`disabled`, `aria-disabled="true"`, `mat-mdc-button-disabled`). */
  disabled: boolean
}

let state: ConsoleAddUser = { label: null, disabled: false }

const listeners = new Set<() => void>()

/** Reads the text and the disabled state from the console button. A pure function (it only reads the DOM). */
export function readConsoleAddUser(button: Element): ConsoleAddUser {
  const text = (button.querySelector('.mdc-button__label') ?? button).textContent?.trim() ?? ''
  const disabled =
    (button as HTMLButtonElement).disabled === true ||
    button.getAttribute('aria-disabled') === 'true' ||
    button.classList.contains('mat-mdc-button-disabled')

  return { label: text === '' ? null : text, disabled }
}

/** Stores what the gate read. Does not notify when nothing changed. */
export function setConsoleAddUser(next: ConsoleAddUser): void {
  if (next.label === state.label && next.disabled === state.disabled) {
    return
  }

  state = next

  for (const listener of listeners) {
    listener()
  }
}

export function getConsoleAddUser(): ConsoleAddUser {
  return state
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useConsoleAddUser(): ConsoleAddUser {
  return useSyncExternalStore(subscribe, getConsoleAddUser)
}

/**
 * Presses the console's "Add user", while it is hidden by the gate (`click()` fires the button's click whether it is
 * visible or not). When the button is missing or disabled, it does not press and returns false.
 */
export function clickConsoleAddUser(): boolean {
  const button = document.querySelector<HTMLElement>(CONSOLE_ADD_USER_BUTTON)

  if (button === null || readConsoleAddUser(button).disabled) {
    return false
  }

  button.click()

  return true
}
