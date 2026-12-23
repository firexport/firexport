// This is where Firefox's `technicalAndInteraction` consent is honored at runtime.
//
// **Why only this one has an opt-out.** In Mozilla's data collection consent schema, the 11 types of personal data are
// declared as `required` and agreed to as a whole at install time, but technical and interaction data **can only be
// declared as `optional`** (AMO rejects it in `required`). Optional means that the user can turn it off on the install
// screen and in about:addons, and once it is off the extension has to honor that. Declaring it and sending anyway is a
// policy violation. That is why the gate is in the code.
//
// **When it is denied, all analytics is turned off (2026-09-12; this is the rule other files call D-7).** Before that
// there was a `TECHNICAL_PROPS` list here, and only those properties were stripped while the rest was sent. Now the
// identity is the install UUID, an identifier that exists only for analytics, so when this category is denied there is
// nothing to use as distinct_id. The 4 required types mean "may be sent", not "must be sent". So `analytics/track.ts`
// and `identity.ts` use this function as the very first gate, and when it is false they neither enqueue anything nor
// touch the profile. That user's purchase is not captured either: the numerator and the denominator lose it together,
// so it is simply absent from the cohort.
//
// **This is not the same as the opt-out removed on 2026-08-31.** What was removed then was the "Share usage analytics"
// toggle in the popup, a switch we had made ourselves, and that decision stands. What is here is only the switch that
// Firefox provides in its own browser UI. Chrome has no such concept, so there the gate is always open.
// See docs/analytics.md and data_collection_permissions in wxt.config.ts.

/**
 * Whether analytics may be sent in this browser.
 *
 * In Firefox 140+, `permissions.contains` accepts the `data_collection` key. If the user turned it off, `false` comes
 * back.
 *
 * Chrome does not know the key and **throws** in argument validation. A throw means that this browser has neither the
 * consent screen nor the toggle, so analytics is sent. Thanks to `strict_min_version: '140.0'` in the manifest, **there
 * is no case of a Firefox that throws because it lacks support.**
 *
 * A build made without a token (a source build without `.env`) always gets `false`. Every analytics path checks this
 * function first, so neither Mixpanel nor the IP lookup is contacted.
 */
export async function isTechnicalDataAllowed(): Promise<boolean> {
  if (!import.meta.env.WXT_MIXPANEL_PROJECT_TOKEN) {
    return false
  }

  try {
    // INFO: The cast is needed for two reasons. `Permissions` in `@types/chrome` does not have `data_collection` yet,
    // and because of the callback overload the return type comes out as `Promise<boolean> & void`. The real signature
    // is `AnyPermissions.data_collection: OptionalDataCollectionPermission[]` of the Firefox schema.
    //
    // `browser.permissions` is cast as a whole and called as a method: detaching only `contains` would lose `this`.
    const permissions = browser.permissions as unknown as {
      contains(query: { data_collection: string[] }): Promise<boolean>
    }

    return await permissions.contains({ data_collection: ['technicalAndInteraction'] })
  } catch {
    return true
  }
}
