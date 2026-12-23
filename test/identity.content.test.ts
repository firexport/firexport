/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from 'vitest'
import { readAccountUserId } from '../entrypoints/app.content/firestore/identity'

// This is a regression test. It asserts the content script half of user identification as the correct behavior: the
// email is read from the account meta and used as is as the analytics identifier.
//
// Until 2026-08-31 this suite had a SHA-256 hash (`ga_973dfe463ec85785`) hard-coded. Going back to plain text was the
// maintainer's decision, and the assertions were changed to plain text in the same commit.

const TEST_EMAIL = 'test@example.com'
const OTHER_EMAIL = 'other@example.com'

function setMeta(name: string, content: string) {
  const meta = document.createElement('meta')
  meta.setAttribute('name', name)
  meta.setAttribute('content', content)
  document.head.append(meta)
}

afterEach(() => {
  document.head.innerHTML = ''
})

describe('readAccountUserId', () => {
  it('returns the email of fbc-profile-acct as is, without hashing', () => {
    setMeta('fbc-profile-acct', TEST_EMAIL)

    expect(readAccountUserId()).toBe(TEST_EMAIL)
  })

  it('does only trim + toLowerCase, so it is the same person even when case and surrounding spaces differ', () => {
    setMeta('fbc-profile-acct', '  Test@Example.COM  ')

    expect(readAccountUserId()).toBe(TEST_EMAIL)
  })

  it('falls back to og-profile-acct without fbc', () => {
    setMeta('og-profile-acct', TEST_EMAIL)

    expect(readAccountUserId()).toBe(TEST_EMAIL)
  })

  it('falls back to og also when fbc is an empty string or only spaces, so it fails only if two independent tags break at once', () => {
    setMeta('fbc-profile-acct', '   ')
    setMeta('og-profile-acct', TEST_EMAIL)

    expect(readAccountUserId()).toBe(TEST_EMAIL)
  })

  it('fbc wins when both exist', () => {
    setMeta('fbc-profile-acct', TEST_EMAIL)
    setMeta('og-profile-acct', OTHER_EMAIL)

    expect(readAccountUserId()).toBe(TEST_EMAIL)
  })

  it('a different email is a different identifier', () => {
    setMeta('og-profile-acct', OTHER_EMAIL)

    expect(readAccountUserId()).toBe(OTHER_EMAIL)
  })

  it('is null when both metas are absent, and the background sends with the install UUID', () => {
    expect(readAccountUserId()).toBeNull()
  })

  it('is null also when there is no content attribute at all', () => {
    const meta = document.createElement('meta')
    meta.setAttribute('name', 'fbc-profile-acct')
    document.head.append(meta)

    expect(readAccountUserId()).toBeNull()
  })
})
