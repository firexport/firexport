/**
 * The URL of the Firexport logo (the extension asset `icon/128.png`). An empty string if it cannot be obtained.
 *
 * **Does not throw.** `runtime.getURL` can throw without an extension context (in the test harness, or right after the
 * context is invalidated), and then it is better for only the logo to be missing than for the whole UI that uses it not
 * to appear. `style.scss` hides an empty src with `[src='']`, so that no broken image icon is shown.
 *
 * The asset is open only to the console host, in `web_accessible_resources` of `wxt.config.ts`. **If it is removed from
 * there, the image silently does not appear.** It is not redrawn as inline SVG: it is a brand mark, and an
 * approximation would simply be a different logo.
 *
 * It is drawn by `FirexportLogo` (ui/FirexportLogo.tsx, which follows the logo hiding of the display settings,
 * 2026-11-20) and by the items inserted into the console's menus (ui/consoleMenu.ts). To draw the logo, use that
 * component and do not put this directly into an `<img>`, or that one place will not follow the hiding.
 */
export function logoUrl(): string {
  try {
    return browser.runtime.getURL('/icon/128.png')
  } catch (e) {
    console.log(e)
    return ''
  }
}
