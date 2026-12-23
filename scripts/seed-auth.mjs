// Seed: Authentication users.
//
// docs/console-export-survey.md rates the Auth user list as grade B (email, UID, provider and flags have all already
// reached the screen, and there is no native export). To see that screen, **there have to be users on it.** The default
// project has just two, so neither paging nor sparse columns can be seen.
//
// Every email is in the `.invalid` domain (a TLD permanently reserved by RFC 2606). It cannot reach a real address even
// by mistake, and **the drop targets can be told apart by name alone.**
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { api, chunk } from './seed-http.mjs'

/** The mark of accounts we created. It is put in both the localId and the email. */
export const PREFIX = 'fx-seed-'
const DOMAIN = 'fx-seed.invalid'

const base = (p) => `https://identitytoolkit.googleapis.com/v1/projects/${p}`
const ms = (iso) => String(Date.parse(iso))

export const auth = {
  name: 'auth',
  why: 'The user list is grade B (it has all already reached the screen) and has no native export (docs/console-export-survey.md).',
  requires: ['identitytoolkit.googleapis.com'],
  consoleUrl: (p) => `https://console.firebase.google.com/project/${p}/authentication/users`,

  plan() {
    const u = (id, extra) => ({
      id: `${PREFIX}${id}`,
      user: {
        localId: `${PREFIX}${id}`,
        createdAt: ms('2026-08-24T04:16:09Z'),
        lastLoginAt: ms('2026-08-31T09:00:00Z'),
        ...extra,
      },
    })

    return {
      groups: [
        { name: 'flags', why: 'Combinations of emailVerified / disabled. What becomes of the values the console draws as badges in an export.' },
        { name: 'providers', why: 'password / google.com / phone / multiple. The provider column is a value that advanced restores.' },
        { name: 'empty cells and quoting', why: 'Accounts without a display name, and display names with commas and quotes. The same question as fx_sparse / fx_quoting on the Firestore side.' },
        { name: 'paging', why: 'The console breaks at 50/page. With the default 2 users the paginator cannot be seen.' },
        {
          name: 'claims, two-factor authentication, anonymous',
          why: '2026-09-29. Three of the fields that Auth export carries and that had not been seen in the real console: whether custom claims come in the console response, the shape of mfaInfo, and how the table draws a user with neither provider nor email.',
        },
      ],
      items: [
        u('u01-verified', { email: `u01@${DOMAIN}`, emailVerified: true, displayName: 'Verified user' }),
        u('u02-unverified', { email: `u02@${DOMAIN}`, emailVerified: false, displayName: 'Unverified user' }),
        u('u03-disabled', { email: `u03@${DOMAIN}`, emailVerified: true, disabled: true, displayName: 'Disabled user' }),
        u('u04-phone-only', { phoneNumber: '+15005550401', displayName: 'Phone number only' }),
        u('u05-google', {
          email: `u05@${DOMAIN}`,
          emailVerified: true,
          displayName: 'Google provider',
          providerUserInfo: [{ providerId: 'google.com', rawId: `${PREFIX}u05-raw`, email: `u05@${DOMAIN}` }],
        }),
        u('u06-multi', {
          email: `u06@${DOMAIN}`,
          emailVerified: true,
          displayName: 'Two providers',
          providerUserInfo: [
            { providerId: 'google.com', rawId: `${PREFIX}u06-raw`, email: `u06@${DOMAIN}` },
            { providerId: 'github.com', rawId: `${PREFIX}u06-gh`, email: `u06@${DOMAIN}` },
          ],
        }),
        u('u07-comma', { email: `u07@${DOMAIN}`, displayName: 'Doe, "Jane" J.' }),
        u('u08-unicode', { email: `u08@${DOMAIN}`, displayName: '🔥 이모지 · مرحبا' }),
        u('u09-long', { email: `u09@${DOMAIN}`, displayName: 'long'.repeat(40) }),
        u('u10-no-name', { email: `u10@${DOMAIN}` }),
        u('u11-photo', { email: `u11@${DOMAIN}`, displayName: 'Has a photo', photoUrl: 'https://example.invalid/p.png' }),
        u('u12-old', {
          email: `u12@${DOMAIN}`,
          displayName: 'Old account',
          createdAt: ms('2020-01-01T00:00:00Z'),
          lastLoginAt: ms('2020-01-02T00:00:00Z'),
        }),
        u('u13-claims', {
          email: `u13@${DOMAIN}`,
          displayName: 'custom claims',
          customAttributes: JSON.stringify({ role: 'admin', tier: 2 }),
        }),
        u('u14-mfa', {
          email: `u14@${DOMAIN}`,
          emailVerified: true,
          displayName: 'Two-factor authentication',
          mfaInfo: [
            {
              mfaEnrollmentId: `${PREFIX}u14-factor`,
              displayName: 'Work phone',
              phoneInfo: '+15005550414',
              enrolledAt: '2026-08-24T04:16:09Z',
            },
          ],
        }),
        // Anonymous: no email, no phone number, no provider.
        u('u15-anonymous', {}),
        // For paging. The console breaks at 50, so together with the 15 above this goes over 60.
        ...Array.from({ length: 50 }, (_, i) =>
          u(`p${String(i + 1).padStart(2, '0')}`, {
            email: `p${String(i + 1).padStart(2, '0')}@${DOMAIN}`,
            displayName: `Paging ${i + 1}`,
            emailVerified: i % 2 === 0,
          }),
        ),
      ],
    }
  },

  async apply(ctx, items) {
    let created = 0
    // batchCreate accepts up to 1000 at a time, but failures are reported per batch, so we use small batches to know
    // where it went wrong.
    for (const batch of chunk(items, 50)) {
      const res = await api(ctx, `${base(ctx.projectId)}/accounts:batchCreate`, {
        method: 'POST',
        body: { users: batch.map((i) => i.user), allowOverwrite: true, sanityCheck: false },
      })
      const failed = res.error ?? []
      created += batch.length - failed.length
      if (failed.length) ctx.log(`  auth: ${failed.length} rejected — ${JSON.stringify(failed[0]).slice(0, 160)}`)
    }
    return { created }
  },

  async drop(ctx, items) {
    let deleted = 0
    for (const batch of chunk(items, 100)) {
      const res = await api(ctx, `${base(ctx.projectId)}/accounts:batchDelete`, {
        method: 'POST',
        body: { localIds: batch.map((i) => i.id), force: true },
      })
      deleted += batch.length - (res.errors ?? []).length
    }
    return { deleted }
  },

  async verify(ctx, items) {
    const sample = items.slice(0, 20).map((i) => i.id)
    const res = await api(ctx, `${base(ctx.projectId)}/accounts:lookup`, {
      method: 'POST',
      body: { localId: sample },
    })
    return { checked: sample.length, found: (res.users ?? []).length }
  },
}
