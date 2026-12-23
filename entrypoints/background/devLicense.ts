/**
 * The license stub for dev builds only. It is the only way to check the advanced export in the real console.
 *
 * **Why it exists.** Advanced is decided by the single line `license !== null` (`app.content/firestore/useApp.tsx`).
 * The only way to make that license for real is LemonSqueezy's `/activate`, and that uses up an activation irreversibly
 * (the limit is 1 on the monthly and yearly plans). So the advanced path was **code nobody had ever seen in the real
 * console**: overwriting the cache, classifying `noCacheIds`/`partialIds`, actually creating `firexport_error_*.txt`,
 * and the `'Export ✨'` label (the paid mark of that time; since 2026-10-01 it is the plan row of the more menu) were
 * all green only inside vitest.
 *
 * **The point of this file is what it does not do.**
 *
 *  - **It neither reads nor writes `licenseKey`/`instanceId` in `storage.sync`.** Those fields are the place of the
 *    real license, and since they are sync, they spread to every profile of that account. No license, real or fake, is
 *    ever seeded there. The stub looks at a single key in `storage.local`: it never leaves this profile, does not share
 *    a field with the real license, and leaves no side effects when turned off.
 *  - **It never calls LemonSqueezy.** While the stub is on, `getValidatedLicense`, `getActivationInfo` and
 *    `deactivateLicense` all turn back before the network. On this path neither using up an activation nor deleting the
 *    sync license because of `{valid:false}` can happen. The dev browser has had no network blocking since 2026-08-31,
 *    so this matters in practice: while the stub is on, opening the popup sends no validation request.
 *  - **It does not exist in production builds.** Vite statically replaces the `import.meta.env.DEV` below with `false`
 *    at build time, so the whole function body disappears. However the flag is set, the published extension knows
 *    nothing of this file. `test/license.devStub.test.ts` pins that gate.
 *
 * **What this still does not prove.** The stub only opens "the code path with a license"; the path of **getting** a
 * license (the shape of the LS `/activate` response, the `purchased` event, the activation dialog) is still unverified.
 * That can only be checked with a real key, by a person.
 *
 * It is turned on and off with `pnpm dev:advanced on|off|status` (`scripts/dev-advanced.mjs`). That script and this
 * file must look at **the same key string**.
 */

/** The toggle key in `storage.local`. Not sync: it never leaves this profile. */
export const DEV_ADVANCED_KEY = 'devAdvancedStub'

/**
 * The fake license the stub hands out.
 *
 * It **deliberately does not imitate** the shape of a LemonSqueezy key (a UUID). The popup masks everything but the
 * first 8 characters (`popup/App.tsx`), so what a person sees there is `FIREXPOR********…`. If it looked real, that
 * screen would read as "a real license is active", and that misunderstanding would lead to pressing Activate again,
 * which is one of the few irreversible things in this repository.
 */
export const DEV_ADVANCED_LICENSE = {
  licenseKey: 'FIREXPORT-DEV-STUB-NOT-A-REAL-LICENSE',
  instanceId: 'firexport-dev-stub',
  licenseKeyId: null,
}

/**
 * Returns the fake license if the stub is on, null otherwise. **In a prod build it is always null.**
 *
 * If the read throws, it counts as "off". A stub that fails to turn on is visible right there (the label stays
 * `'Export'`), but a stub that turns on silently changes the file name and the `plan` of analytics events without
 * anyone knowing.
 */
export async function readDevAdvancedLicense(): Promise<typeof DEV_ADVANCED_LICENSE | null> {
  if (!import.meta.env.DEV) {
    return null
  }

  try {
    const stored = await browser.storage.local.get(DEV_ADVANCED_KEY)

    return stored?.[DEV_ADVANCED_KEY] === true ? { ...DEV_ADVANCED_LICENSE } : null
  } catch (e) {
    console.log(e)
    return null
  }
}

/**
 * The `storage.local` key of the **basic** stub, for dev builds only (2026-10-09). It is the opposite of the advanced
 * stub: while it is on, the answer is **as if there were no license**, even if the same profile has a real one. It is
 * the way to see the basic export for real in that profile.
 *
 * **Why it exists.** While the dev browser profile runs on a real key that a person activated (a 5-pass pack), that
 * profile cannot be basic. Deleting the key removes it from every profile of that account, because it is in
 * `storage.sync`, and entering the same key again uses up one more pass through `/activate` (irreversible, see
 * `validateLicenseKey` in message/license.message.ts). For that reason the basic export of int64 could not be seen for
 * real on 2026-10-09.
 *
 * The boundaries are the same as for the advanced stub: it neither reads nor writes `storage.sync`, does not call
 * LemonSqueezy, and is absent from prod builds. There is one more: **while it is on, checking and activating a key is
 * refused.** The screen looks as if there were no license, so a person could enter a key, and if that were let through,
 * a real `/activate` would go out, use a pass and overwrite the real license in sync.
 *
 * The two stubs are never on together: `pnpm dev:advanced on|basic` deletes the other key. If both exist, basic wins
 * (the handler checks it first).
 */
export const DEV_BASIC_KEY = 'devBasicStub'

/**
 * Whether the basic stub is on. **In a prod build it is always false.** If the read throws, it counts as off, and
 * everything works as it did before.
 */
export async function readDevBasicStub(): Promise<boolean> {
  if (!import.meta.env.DEV) {
    return false
  }

  try {
    const stored = await browser.storage.local.get(DEV_BASIC_KEY)

    return stored?.[DEV_BASIC_KEY] === true
  } catch (e) {
    console.log(e)
    return false
  }
}

/**
 * Turns the basic stub on or off (used by tests; people use `pnpm dev:advanced basic|off`). **In a prod build it does
 * nothing.**
 */
export async function setDevBasicStub(on: boolean): Promise<void> {
  if (!import.meta.env.DEV) {
    return
  }

  if (on) {
    await browser.storage.local.set({ [DEV_BASIC_KEY]: true })
  } else {
    await browser.storage.local.remove(DEV_BASIC_KEY)
  }
}

/**
 * Turns the stub on or off. **In a prod build it does nothing.**
 *
 * Turning it off deletes the key instead of setting it to `false`. If it were left there, "it was on at some point" and
 * "it is off now" would have the same shape in storage, and `pnpm dev:advanced status` could not tell the two apart.
 */
export async function setDevAdvancedLicense(on: boolean): Promise<void> {
  if (!import.meta.env.DEV) {
    return
  }

  if (on) {
    await browser.storage.local.set({ [DEV_ADVANCED_KEY]: true })
  } else {
    await browser.storage.local.remove(DEV_ADVANCED_KEY)
  }
}
