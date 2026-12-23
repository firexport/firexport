import { describe, expect, it } from 'vitest'
import { hasGoogleApiInBuild } from '../scripts/google-api-release.mjs'

// The switch for which builds ship the Google account connection and the import (2026-10-14,
// scripts/google-api-release.mjs). The manifest (`identity`) in wxt.config.ts reads it (until 2026-11-23 the import
// step of the onboarding tour read it too).

describe('hasGoogleApiInBuild', () => {
  it.each([
    ['off', false, false],
    ['dev', true, false],
    ['all', true, true],
  ] as const)('%s — development %s, production %s', (release, development, production) => {
    expect(hasGoogleApiInBuild('development', release)).toBe(development)
    expect(hasGoogleApiInBuild('production', release)).toBe(production)
  })

  // An expected value that is fixed on purpose. By a decision of 2026-10-14 it was hidden until the verification of the
  // Google OAuth app was finished. On 2026-10-20 the verification was finished and it was turned on again for dev only,
  // and **since 2026-10-21 (1.4.14) it ships to everyone**. The extension in the store (production) has it. If this
  // line changes, `identity` in the manifest and the features that go out to the store change.
  it('the current value: production builds have it too', () => {
    expect(hasGoogleApiInBuild('production')).toBe(true)
  })
})
