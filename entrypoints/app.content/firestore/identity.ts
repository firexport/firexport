// INFO: The account email exists only in the DOM of the console page, so only the content script can read it. This
// email is sent unhashed as `account_email` of the analytics (docs/analytics.md). It is for display, and the identifier
// is the install UUID.

/**
 * Returns the email of the signed-in console account. It does only `trim().toLowerCase()`: normalizing further, such as
 * removing Gmail dots, would change what the identity means.
 *
 * Null if the account cannot be read (outside the console, the meta is gone). The event then has no `account_email`.
 *
 * INFO: Both metas are the Firebase Console's own tags. They are not localized, persist across SPA navigation, and
 * follow the active account with multiple sign-ins (measured 2026-08-26). They are independent of each other, so this
 * fails only if both break at once. The aria-label of the OGB sign-out link is not parsed, because it changes with the
 * account's language.
 */
export function readAccountUserId(): string | null {
  for (const name of ['fbc-profile-acct', 'og-profile-acct']) {
    const content = document.querySelector(`meta[name="${name}"]`)?.getAttribute('content')
    const email = content?.trim().toLowerCase()

    if (email) {
      return email
    }
  }

  return null
}
