# Languages: how the interface language is chosen

The text the extension draws comes in nine languages: English, Spanish, Portuguese, Japanese, Korean, French, German, Simplified Chinese and Traditional Chinese. The tables are in `utils/i18n/messages/`. This document says **which language each screen uses**, and records the **measurements of the console's own rules** behind that choice. Decided on 2026-09-24, built this way on 2026-09-27.

## Requirements

**The extension must choose its language by the same rule as the Firebase console.** Everything else follows from this. It applies to what is inside the console page and next to it (the toolbar popup, the Console usage page). **What the browser opens outside the console follows the browser's rule**: the store listing and the extension name, the welcome tab right after installing, and the uninstall page ([below](#how-the-language-is-chosen)).

The way to keep this rule is **not to reimplement the console's rule, but to read what the console chose**. A reimplementation (reading `hl` from the URL, the browser language, guessing the account language) drifts apart silently when there is a branch we do not know, or when Google changes the rule. What the console chose is in `<html lang>` (`document.documentElement.lang`).

| Candidate | When it differs from the console |
|---|---|
| `browser.i18n.getUILanguage()` / `browser.i18n.getMessage` | Uses the **browser's UI language**. The console uses the language of the Google account. With an English Chrome and a Korean account, the console is Korean and the extension would be English |
| `navigator.language` | Same reason. It is only the browser's language preference |
| Reading `hl=` from the URL | The console **ignores an `hl` value it does not know** (measured below: `id`, `th`, `tr`, `ar`, `ru`, `hi`). Following `hl` would show a different language than the console on exactly those URLs. Without `hl` it says nothing |
| **`<html lang>`** | It is the console's choice itself. `hl`, the account language, whether the language is supported and the fallback are all in it already |

If the value is empty or an unknown language, the text is **English**.

## How the console chooses its language

### The official description

According to the Firebase FAQ, the console follows **the language setting of the Google account**, and `hl=` in the URL overrides it. This was read in a search result summary, not in the FAQ itself. That summary listed Indonesian and Russian as supported, which contradicts the measurement below. Until it is measured again, the measurement counts.

### Measured on 2026-09-06, Chrome 152, Korean account

`<html lang>` was read over CDP in one tab while only `hl` changed. The last three (`zh-TW`, `zh-HK`, `es-419`) were measured with the same account in Chrome 154 on 2026-09-27.

| `hl` | `<html lang>` | |
|---|---|---|
| `ko` | `ko` | |
| `ja` | `ja` | |
| `en` | `en` | |
| `es` | `es` | |
| `pt-BR` | `pt` | The region is dropped |
| `de` | `de` | |
| `fr` | `fr` | |
| `zh-CN` | `zh` | The region is dropped |
| `hi`, `tr`, `ar`, `id`, `th`, `ru` | `ko` | **Languages the console does not know: it fell back to the account language** |
| `zh-TW`, `zh-HK` | `zh` | The page title is drawn in Traditional Chinese (`資料庫`) |
| `es-419` | `es` | |

What this shows:

1. **`hl` comes before the account language, but only for a language the console has.** For any other language, it is as if there were no `hl`.
2. **`lang` loses the region.** Even when the console draws Traditional Chinese, `lang` is `zh`, so **`lang` cannot tell Simplified from Traditional.** That is why the Traditional Chinese translation (`zh-TW.ts`) never shows inside the console. It is used only where the browser's rule applies (the popup before any console was seen, and the `lang` of the welcome and uninstall pages).
3. **The console itself is only partly translated.** Even in the Korean console, the `aria-label`s of the paginator and the `'Document ID'` header were English.

### Unknowns

- What `lang` is for `pt-PT`, `it`, `vi` and `pl`.
- Where it falls back to when the account language is one the console does not know and there is no `hl`. The fallback measured above was "the account language (Korean)", which is a different case.
- Whether `lang` can change without reloading the page (for example when the account language is changed in another tab).

They can be measured the same way as the table above: in the development browser started by `pnpm dev`, open the same tab with `?hl=<value>` and read `document.documentElement.lang` over CDP. For the fallback, the test account's language has to be changed.

## How the language is chosen

| Screen | Rule |
|---|---|
| Inside the console page (content script) | The console's `<html lang>` |
| Toolbar popup, Console usage page | The `<html lang>` of the last console seen. If none was ever seen, the browser's rule |
| Welcome tab right after installing | The browser's rule: `browser.i18n.getUILanguage()` |
| Uninstall page | The browser's rule, like the welcome tab |
| Store listing, extension name | The rules of the store and the browser (`_locales`) |

1. **Inside the console page, everything the content script draws** follows `document.documentElement.lang` (`entrypoints/app.content/i18n.ts`).
   - It looks for the full tag first (`zh-TW`), then for the first part (`zh`), and otherwise uses English (`utils/i18n/locale.ts`).
   - `pt` is the Brazilian Portuguese translation, because that is what the console's Portuguese is (`hl=pt-BR` → `pt`).
   - It follows the value when it changes, with one `MutationObserver` and `attributeFilter: ['lang']`.
2. **The toolbar popup and the Console usage page follow the last console seen, and the browser's rule if none was seen** (`utils/i18n/uiLanguage.ts`). They are outside the console, so there is no console DOM.
   - The content script writes the last `lang` it saw to `storage.local`, and these pages use it.
   - If there is none yet (for example right after installing), they use `browser.i18n.getUILanguage()`. The translation is looked up in the same order as in 1.
3. **The welcome tab right after installing follows the browser's rule.** `entrypoints/background/onboarding.ts` opens it, and the landing site (another repository) draws the page. At that point the user has usually not seen the console yet, and the page continues the store listing they just came from. So it uses the same rule as the extension name.
   - The landing site cannot use extension APIs, so the extension passes the `getUILanguage()` value as `lang` in the URL.
   - The welcome URL is built on top of `buildUninstallUrl`, so putting `lang` there once gives it to the uninstall page as well.
4. **The uninstall page follows the browser's rule too** (`entrypoints/background/uninstall.ts`). This URL is registered again on install, on update and each time the browser starts. So a changed browser language is picked up the next time the browser starts.
5. **The store and the browser choose the language of the store listing and the extension name.** These are `extName` and `extDescription` in `_locales`, and `__MSG_*` in the manifest. The extension cannot change this.
6. **The text the extension draws (1 and 2) is never looked up with `browser.i18n.getMessage`.** That API only knows the browser's UI language. So the tables live in the extension's code, and there is one table whether the language comes from the console's `lang` or from `getUILanguage()`.
7. **Three things are not translated.** See below.

### What is not translated

- Values that go out in analytics events (such as `failure_reason`). If they differed by language, the same thing could not be counted together.
- The contents of exported files (CSV headers, JSON keys).
- Selectors and strings used to find things in the console's DOM.

## Which languages are translated

Because the rule is the console's rule, **a translation shows inside the console only when the console itself is in that language.** If the console does not know Indonesian, nobody would ever see an Indonesian translation there. So the languages are chosen from those the console has. The nine languages are ones that the console did show in the measurement above.

Events from inside the console carry two languages: `console_lang` (the console's `<html lang>` as it is) and `ui_lang` (the language the extension drew for it). The console gives `zh` for Traditional Chinese too, so these values cannot tell it apart. The full list of outgoing data is in [analytics.md](analytics.md).

## What this document does not prove

- **`hl` is not the console's language.** The two are the same only when the console knows the value, and a URL without `hl` says nothing.
- **The measurements come from one Korean account.** The fallback for other account languages was not measured.
