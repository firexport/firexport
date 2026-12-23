import { IS_OFFICIAL_BUILD } from '../../../utils/officialBuild'

// The ID of the OAuth client created in the Google Cloud console (its type is **web application**, see the header
// comment of oauth.ts). **It is a public value**: it is carried in the consent screen URL as is, and it is in the
// published bundle. No client secret is used (the implicit flow does not need one). It lives here and not in `.env` for
// the same reason as the extension's public key (the comment on EXTENSION_PUBLIC_KEY in wxt.config.ts: `WXT_*` in the
// shell silently beats `.env`).
//
// It is 'Firexport extension' in the Google Auth Platform of the project `firexport---prod` (number 1048721324026),
// created by hand on 2026-10-12. On 2026-10-12 its publishing status was testing (only test users could connect), and
// **it has passed the Google OAuth app verification** (confirmed 2026-10-21). The only authorized redirect URI is
// Chrome's `https://jffbbophhgjoholadeeehbkecddgajhc.chromiumapp.org/`; there is none for Firefox yet.
//
// **When it is empty, this whole path is `google_api_unavailable`** (the connect button in the popup is disabled too).
// It is a separate file for two reasons: changing it is a one-line diff, and the tests replace only this module. It is
// typed as `string` so that the comparison that checks whether it is empty (oauth.ts) is not narrowed to a comparison
// between literal types.
//
// **Only the official build uses this client.** An unofficial build uses `WXT_GOOGLE_OAUTH_CLIENT_ID` from `.env`, and
// without it the value is empty (Forks in CONTRIBUTING.md).
export const GOOGLE_OAUTH_CLIENT_ID: string = IS_OFFICIAL_BUILD
  ? '1048721324026-eibmja5hltmc61u46pr83li4eoljn94v.apps.googleusercontent.com'
  : (import.meta.env.WXT_GOOGLE_OAUTH_CLIENT_ID ?? '')
