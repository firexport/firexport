import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { AuthUserDetailsButton } from './UserDetails'
import userDetailsButtonCss from './userDetailsButton.scss?inline'

/**
 * The host name of the user details icon on each row. It goes at the **very front** of the actions cell (2026-09-30).
 */
export const AUTH_USER_DETAILS_NAME = 'firexport-auth-user-details'

/**
 * Creates the user details icon host of one row (it does not attach it; the caller decides where it goes).
 *
 * It is not made with WXT's createShadowRootUi: that fetches the whole content script stylesheet on every call and puts
 * it in the shadow root, and it holds on to the host so that it can remove it when the context ends (it does not let go
 * even after the host is detached). Each move through 250-row pages piled up 250 copies of the stylesheet (2026-09-30
 * review). So we create the element and an open shadow root ourselves, and put in only the icon's own small stylesheet
 * (userDetailsButton.scss) and the `div.root` that holds the React root.
 *
 * The caller is the extension's gate (checkAndRender.tsx, at the very front of the console's actions cell; until
 * 2026-11-23 the onboarding tour's mirror console called it too). To remove it, `unmount` unmounts the React root and
 * takes the host out of the document.
 */
export function createUserDetailsHost(row: Element): { host: HTMLElement; root: Root; unmount: () => void } {
  const host = document.createElement(AUTH_USER_DETAILS_NAME)
  const shadowRoot = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  const container = document.createElement('div')

  style.textContent = userDetailsButtonCss
  container.className = 'root'
  shadowRoot.append(style, container)

  const root = createRoot(container)

  root.render(<AuthUserDetailsButton row={row} />)

  return {
    host,
    root,
    unmount: () => {
      root.unmount()
      host.remove()
    },
  }
}
