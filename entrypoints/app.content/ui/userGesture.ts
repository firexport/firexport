// Whether a person did it (2026-10-12, the write UI inside the console). The import dialog writes with the permissions
// of the user's Google account, and Security Rules do not stop it. But this UI is inside the console page, so a script
// on the page can press our buttons (`el.click()`) or fill the file input and fire `change`. `isTrusted` of such events
// is false: it is true only for events the browser made from a person's input (scripts/console-export-probe.mjs relies
// on the same fact). So every place that leads to a write (opening the dialog, change and drop of a file, choosing,
// connecting, granting more permissions, starting, continuing, reconnecting) goes through this one check. If it is
// false, nothing happens.
//
// It is the other half of the closed shadow root: closing it keeps the page from finding our elements, and if they are
// found anyway (`openOrClosedShadowRoot` of another extension), events that do not come from a person are not accepted.
// **Tests `vi.mock` this module**: the events happy-dom and testing-library make are always `isTrusted: false`. That
// real input from a person gives true can only be proven in real Chrome.

/** A React synthetic event or a DOM event. */
export type GestureEvent = { nativeEvent: Event } | Event

/** Whether the browser made this event from a person's input. */
export function isUserGesture(event: GestureEvent): boolean {
  const native = 'nativeEvent' in event ? event.nativeEvent : event

  return native.isTrusted === true
}
