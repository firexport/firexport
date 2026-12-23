import type { ReactNode } from 'react'

import type { FeatureKey } from '../../../utils/featureSwitches'
import { useFeatureOn, useOffFeatures } from '../../../utils/featureSwitchStore'

// The two boxes that remove switchable features from the console (2026-12-20, utils/featureSwitches.ts, the switches in
// the popup's buttons view). Turning a feature off in the popup takes its content down without a reload, and turning it
// on brings it back.
//
// The mount gates stay as they are: a gate attaches its host by looking only at the console's place and the URL, and
// what is turned off is simply not drawn inside. Giving every gate one more way to attach and detach would conflict
// with its check for 'is it already attached' (the ones in Panel view remember it by path). What touches the console's
// DOM directly (hiding the table for the chart, the script slot of the view switcher, hiding the raw text of query
// explain, the icons, columns and width of the users table, the console's "Add user") and the items inserted into
// console menus have their own gates ask `isFeatureOn`.

/** Draws only while that feature is on. */
export function Feature({ id, children }: { id: FeatureKey; children: ReactNode }) {
  return useFeatureOn(id) ? children : null
}

/**
 * Everything inside one host. `features` are the features shown in it. When all of them are off, it draws nothing and
 * **hides the whole host** (`HOST_OFF_ATTRIBUTE`, style.scss): the host is one slot in a row (flex) of the console, so
 * its margin and gap would remain even with nothing inside.
 */
export function FeatureHost({ features, children }: { features: readonly FeatureKey[]; children: ReactNode }) {
  const off = useOffFeatures()

  return features.every((key) => off.has(key)) ? <span ref={hideHost} hidden /> : children
}

const HOST_OFF_ATTRIBUTE = 'data-firexport-off'

/** Hides the host this element is in. When the element goes away, the host is restored (the ref's cleanup function). */
function hideHost(element: HTMLElement) {
  const root = element.getRootNode()
  const host = root instanceof ShadowRoot ? root.host : null

  host?.setAttribute(HOST_OFF_ATTRIBUTE, '')

  return () => {
    host?.removeAttribute(HOST_OFF_ATTRIBUTE)
  }
}
