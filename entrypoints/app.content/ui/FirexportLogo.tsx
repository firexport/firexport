import { useSyncExternalStore } from 'react'

import { readDisplayOptions, watchDisplayOptions } from '../../../utils/displayOptions'
import { logoUrl } from './logoUrl'

// The Firexport logo inside the console (2026-11-20). It follows `hideLogo` of the display settings
// (utils/displayOptions.ts, the `Display` group of the popup's settings view). Console tabs listen for saves in the
// popup and follow without a reload.
//
// **Hiding the logo also hides the name next to it (`Firexport`)** (since the same day; the first version removed only
// the image). Places where the logo and the name are a pair use `FirexportBrand` (both) or `useLogoHidden` (with their
// box), and places where the logo stands without the name (next to the text of a button, a tab or a menu item) use
// `FirexportLogo`. Text that leads into the name, such as 'Copied by' in the copy notice, changes to text without a
// name ('Copied'). Sentences that tell what Firexport did (error messages and so on), tooltips and screen reader text
// are unchanged.
//
// The value is read once per tab and kept in the module. The logo appears in more than twenty places, so reading it on
// every mount would make the logo flash and vanish for someone who hid it. Reading begins when the content script
// starts (`startLogoPreference` in index.ts), and places that draw before that (tests, and until 2026-11-23 the
// onboarding demo) start it on the first draw. **While the value is unknown, the logo is visible** (the default):
// failing to read it does not change the screen as it was before.

let isHidden = false
let isStarted = false
const listeners = new Set<() => void>()

function setHidden(next: boolean) {
  if (next === isHidden) {
    return
  }

  isHidden = next

  for (const listener of listeners) {
    listener()
  }
}

/**
 * Reads the stored value and follows changes to it. However many times it is called, it does so only once. Does not
 * throw.
 */
export function startLogoPreference(): void {
  if (isStarted) {
    return
  }

  isStarted = true

  let isChanged = false

  try {
    watchDisplayOptions((options) => {
      isChanged = true
      setHidden(options.hideLogo)
    })
  } catch (e) {
    console.log(e)
  }

  readDisplayOptions()
    .then((options) => {
      // INFO: If it changed while reading, that value is the newer one.
      if (!isChanged) {
        setHidden(options.hideLogo)
      }
    })
    .catch((e) => console.log(e))
}

/**
 * Whether the logo is hidden now. Code outside React (the menu item inserted into the console's light DOM,
 * ui/consoleMenu.ts) asks at the moment it inserts.
 */
export function isLogoHidden(): boolean {
  startLogoPreference()

  return isHidden
}

function subscribe(listener: () => void) {
  startLogoPreference()
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function snapshot() {
  return isHidden
}

/**
 * Whether the logo (and the name) is hidden now. Renders again when it changes. Used where a box holding only the logo
 * and the name (the brand in a dialog header, the `by` at the end of a card) is removed as a whole.
 */
export function useLogoHidden(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/**
 * A single logo image. When hidden, it draws nothing (and leaves no empty space). The look comes from the `.logo` rule
 * of each place (firestore/style.scss). There is a name or the text of the feature next to it, so it is decoration: alt
 * is empty and screen readers skip it.
 */
export function FirexportLogo({ size }: { size: number }) {
  if (useLogoHidden()) {
    return null
  }

  return <img className="logo" src={logoUrl()} alt="" aria-hidden="true" width={size} height={size} />
}

/**
 * The logo and the name `Firexport` (a brand, so it is not translated). When hidden, both are gone. With `className` it
 * is wrapped in a `<span>` of that class, and when hidden the whole box is gone: a box that holds only the logo and the
 * name, such as `doc-edit-brand` in a dialog header. The class of the name differs by place (`nameClassName`, usually
 * `name`).
 */
export function FirexportBrand({
  size,
  className,
  nameClassName = 'name',
}: {
  size: number
  className?: string
  nameClassName?: string
}) {
  if (useLogoHidden()) {
    return null
  }

  const brand = (
    <>
      <img className="logo" src={logoUrl()} alt="" aria-hidden="true" width={size} height={size} />
      <span className={nameClassName}>Firexport</span>
    </>
  )

  return className ? <span className={className}>{brand}</span> : brand
}
