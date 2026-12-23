import { useEffect } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { GatedLicense } from '../../utils'
import { requestGetLicense } from '../../utils'
import { LICENSE_WATCH_KEYS } from '../../utils/pass'

// Keeps the license held by the console tab in line with what it is **now** (2026-10-07).
//
// The hooks of the screens (useApp of firestore, auth, indexes and rules) read the license once on mount. That used to
// be enough: the only thing that changed the key was the upgrade dialog of that same tab. The 5-pass pack is different:
//  - **A pass ends while the tab is open.** A query builder tab opened in hour 71 is not mounted again, so if left
//    alone it would keep exporting as Advanced for days. That is why a timer lowers it to Basic at `endsAt`, and it is
//    checked again synchronously at the moment an export starts (`liveLicense`).
//  - **When a pass is started in the popup**, open tabs do not know. Entering the same key again in the dialog of such
//    a tab used to use up one more pass. That is why it listens to the license fields of storage.sync and reads again
//    when they change (only what is stored; LemonSqueezy is not called).
// A key that is not a pass has no `endsAt`, so there is no timer and the synchronous check lets it through: the same as
// before.

// There are two clocks. `endsAt` is on the wall clock (Date.now()), and `deadline` is on the monotonic clock
// (performance.now(), `withDeadline` in utils/index.ts), recorded at the moment of receipt from the time left as judged
// by the background. The pass ends at **whichever comes first**: if the wall clock is turned back, the monotonic clock
// still ends it, and if the monotonic clock stops because the device is asleep (on macOS performance.now() can stand
// still during sleep), the wall clock ends it.

/**
 * Upper limit of a single timer. Even if the end is far away, it is measured again at this interval, so waking from
 * sleep or a moved wall clock is caught up with within a minute.
 */
const RECHECK_MS = 60_000

/**
 * Time left until the end (ms). Infinity without `endsAt` (a key that is not a pass), 0 (ended) if it is not a number.
 * The smaller of the two clocks.
 */
export function remainingMs(
  license: GatedLicense | null,
  wallNow: number = Date.now(),
  monoNow: number = performance.now(),
): number {
  if (!license || !('endsAt' in license) || license.endsAt === undefined) {
    return Number.POSITIVE_INFINITY
  }

  if (typeof license.endsAt !== 'number' || !Number.isFinite(license.endsAt)) {
    return 0
  }

  const byWall = license.endsAt - wallNow
  const byMono =
    typeof license.deadline === 'number' && Number.isFinite(license.deadline)
      ? license.deadline - monoNow
      : Number.POSITIVE_INFINITY

  return Math.min(byWall, byMono)
}

/**
 * The license at this very moment, synchronously. null if there is an `endsAt` and it has passed (also if it is not a
 * number, or if the monotonic `deadline` has passed). Call it **before the first await of the export handler**: the
 * save dialog of a streaming write has to be the first await of the click handler (firestore/useApp.tsx), so the
 * background is not asked again here.
 */
export function liveLicense<T extends GatedLicense>(
  license: T | null,
  now: number = Date.now(),
  monoNow: number = performance.now(),
): T | null {
  return remainingMs(license, now, monoNow) > 0 ? license : null
}

/**
 * Drops to Basic at `endsAt`, and reads the license again when it was changed in the popup (or another tab).
 * `setLicense` is the state setter of the screen's hook.
 * Reading again is `requestGetLicense()`: the background decides (null if the pass has ended), and the network is not
 * used.
 */
export function useLicenseGate(
  license: GatedLicense | null | undefined,
  setLicense: Dispatch<SetStateAction<GatedLicense | null | undefined>>,
): void {
  const endsAt = license?.endsAt
  const deadline = license?.deadline

  useEffect(() => {
    if (endsAt === undefined) {
      return
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    const probe = { licenseKey: '', instanceId: '', licenseKeyId: null, endsAt, deadline } as GatedLicense

    // INFO: Even if the timer wakes early (the wall clock moved back, or it was cut at the limit), it is **set again
    // inside the same effect**. It used to try to rerun the effect with `{ ...current }`, but the deps were the same
    // number, so it did not rerun, and a tab that woke early stayed Advanced forever.
    const check = () => {
      const left = remainingMs(probe)

      if (!(left > 0)) {
        setLicense((current) => (current && liveLicense(current) === null ? null : current))
        return
      }

      timer = setTimeout(check, Math.min(left, RECHECK_MS))
    }

    check()

    return () => {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
    }
  }, [endsAt, deadline, setLicense])

  useEffect(() => {
    const onChanged = browser.storage?.onChanged

    if (!onChanged) {
      return
    }

    let isMounted = true

    const handle = (changes: { [key: string]: unknown }, areaName: string) => {
      if (areaName !== 'sync' || !LICENSE_WATCH_KEYS.some((key) => key in changes)) {
        return
      }

      requestGetLicense()
        .then((next) => {
          if (isMounted) {
            setLicense(next)
          }
        })
        .catch((e) => console.log(e))
    }

    onChanged.addListener(handle)

    return () => {
      isMounted = false
      onChanged.removeListener(handle)
    }
  }, [setLicense])
}
