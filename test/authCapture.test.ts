import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AUTH_USERS_PER_MESSAGE_LIMIT } from '../utils/authUsers'
import {
  AUTH_USERS_CAPTURE_LIMIT,
  capturedAuthUser,
  capturedAuthUsersVersion,
  countCapturedAuthUsers,
  resetCapturedAuthUsers,
  saveAuthUsers,
  subscribeCapturedAuthUsers,
} from '../entrypoints/app.content/auth/capture'

// **This is a regression test.** The place where this tab holds the user records used by the advanced export of
// Authentication > Users (entrypoints/app.content/auth/capture.ts, 2026-09-29). It does not freeze the current behavior
// but asserts what the receiver promises.
//
//  - **It is a listener without an origin check** (app.content/index.ts). Firestore messages and messages from others
//    arrive through the same window message. A message of the wrong shape does not throw, and nothing is held.
//  - The received users are filtered **again** by the allowlist (utils/authUsers.ts): the sender is not trusted.
//  - Held by project and UID. When the same UID is seen again, the most recent one wins. Projects do not mix.
//  - A UID is user data: `__proto__` and `constructor` are UIDs too. The prototype is not touched.
//  - Over the limit of one tab (AUTH_USERS_CAPTURE_LIMIT), the ones seen longest ago are dropped first. A UID seen
//    again counts as newly seen.
//  - From one message, users are held up to the same limit as on the sender (AUTH_USERS_PER_MESSAGE_LIMIT); the rest
//    are dropped.
//  - (2026-09-30) When the records change, the listeners are called and the version number goes up: an open user
//    details card (UserDetails.tsx) draws a newly arrived record right away through `useSyncExternalStore`. If one
//    listener throws, the others and the saving do not stop.
//  - (2026-09-30) `passwordUpdatedAt` and `expireTime` are held too (the allowlist was widened, utils/authUsers.ts).
//
// What is not proven here: whether the console really calls `accounts:query` again for each page when the page changes
// (it was measured, but that is Google's contract), and whether the interceptor sends this shape (that is for the
// interceptor's tests).

const PROJECT = 'firexport-test'
const OTHER = 'other-project'

function save(data: unknown) {
  saveAuthUsers(data, {} as any)
}

function message(users: unknown, project: unknown = PROJECT) {
  return { authUsersProject: project, authUsers: users }
}

function fixtureUsers(): Record<string, unknown>[] {
  const body = JSON.parse(
    readFileSync(resolve(process.cwd(), 'test/fixtures/auth-users/accounts-query-offset50.response.json'), 'utf8'),
  )
  return body.userInfo
}

beforeEach(() => {
  resetCapturedAuthUsers()
})

describe('saveAuthUsers: receives and holds', () => {
  it('holds by project and UID', () => {
    save(message([{ localId: 'u1', email: 'u1@example.invalid' }, { localId: 'u2' }]))

    expect(capturedAuthUser(PROJECT, 'u1')).toStrictEqual({ localId: 'u1', email: 'u1@example.invalid' })
    expect(capturedAuthUser(PROJECT, 'u2')).toStrictEqual({ localId: 'u2' })
    expect(capturedAuthUser(PROJECT, 'u3')).toBeUndefined()
    expect(countCapturedAuthUsers(PROJECT)).toBe(2)
  })

  it('filters the received users by the allowlist again: forbidden fields are not held even if the sender includes them', () => {
    save(
      message([
        {
          localId: 'u1',
          email: 'u1@example.invalid',
          passwordHash: 'SECRET-passwordHash',
          salt: 'SECRET-salt',
          rawPassword: 'SECRET-rawPassword',
          tenantId: 'SECRET-tenantId',
          screenName: 'SECRET-screenName',
          federatedId: 'SECRET-user-federatedId',
          unknownFutureField: 'SECRET-unknown',
          providerUserInfo: [{ providerId: 'google.com', federatedId: 'SECRET-federatedId' }],
          mfaInfo: [{ totpInfo: { sharedSecretKey: 'SECRET-sharedSecretKey' } }],
          emailVerified: 'yes',
        },
      ]),
    )

    const record = capturedAuthUser(PROJECT, 'u1')

    expect(record).toStrictEqual({
      localId: 'u1',
      email: 'u1@example.invalid',
      providerUserInfo: [{ providerId: 'google.com' }],
      mfaInfo: [{ totp: true }],
    })
    expect(JSON.stringify(record)).not.toContain('SECRET')
  })

  it('skips entries that are not accepted as users and holds their siblings', () => {
    save(message([null, 'u0', { email: 'no-id@example.invalid' }, { localId: '' }, { localId: 7 }, { localId: 'u1' }]))

    expect(countCapturedAuthUsers(PROJECT)).toBe(1)
    expect(capturedAuthUser(PROJECT, 'u1')).toStrictEqual({ localId: 'u1' })
  })

  it('an empty list changes nothing', () => {
    save(message([{ localId: 'u1' }]))
    save(message([]))

    expect(countCapturedAuthUsers(PROJECT)).toBe(1)
  })

  // Changed on purpose on 2026-09-30: expireTime of u15 is now an allowed field, so it is in the record (before, it was
  // dropped).
  it('holds the 17 users of a real response, in the shape filtered and sent by the interceptor', () => {
    const users = fixtureUsers()

    save(message(users))

    expect(countCapturedAuthUsers(PROJECT)).toBe(17)
    expect(capturedAuthUser(PROJECT, 'fx-seed-u13-claims')?.customAttributes).toBe('{"role":"admin","tier":2}')
    expect(capturedAuthUser(PROJECT, 'fx-seed-u15-anonymous')).toStrictEqual({
      localId: 'fx-seed-u15-anonymous',
      emailVerified: false,
      validSince: '1790666620',
      disabled: false,
      lastLoginAt: '1788166800000',
      createdAt: '1787544969000',
      expireTime: '2026-10-29T07:23:40.089Z',
    })
  })

  it('holds passwordUpdatedAt (a number) and expireTime too; the number becomes a string', () => {
    save(message([{ localId: 'u1', passwordUpdatedAt: 1788166800123, expireTime: '2026-10-29T07:23:40.089Z' }]))

    expect(capturedAuthUser(PROJECT, 'u1')).toStrictEqual({
      localId: 'u1',
      passwordUpdatedAt: '1788166800123',
      expireTime: '2026-10-29T07:23:40.089Z',
    })
  })
})

describe('messages of the wrong shape: does not throw and holds nothing', () => {
  // This listener has no origin check. If it threw, the try in index.ts would swallow it, but passing over it quietly
  // is what the receiver promises (the same reason as the describe of the same name in pipeline.test.ts).
  const USERS = [{ localId: 'u1' }]

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['an empty object', {}],
    ['a string', 'hello'],
    ['a number', 42],
    ['an array', [USERS]],
    ['a Listen chunk', { firestoreStreamId: 's1', firestoreChunkedText: '1\n[]' }],
    [
      'a list of document IDs',
      { firestoreListCollection: 'projects/p/databases/(default)/documents/c', firestoreListText: '{}' },
    ],
    ['no project', { authUsers: USERS }],
    ['project is null', message(USERS, null)],
    ['project is a number', message(USERS, 42)],
    ['project is an array', message(USERS, [PROJECT])],
    ['project is an empty string', message(USERS, '')],
    ["project contains '/'", message(USERS, 'projects/firexport-test')],
    ["project ends with '/'", message(USERS, `${PROJECT}/`)],
    ['project contains a space', message(USERS, 'firexport test')],
    ['project starts with a space', message(USERS, ` ${PROJECT}`)],
    ['project ends with a line break', message(USERS, `${PROJECT}\n`)],
    ['project contains a tab', message(USERS, 'firexport\ttest')],
    ['project has 129 characters', message(USERS, 'p'.repeat(129))],
    ['no users', { authUsersProject: PROJECT }],
    ['users is null', message(null)],
    ['users is an object', message({ localId: 'u1' })],
    ['users is a string', message('u1')],
    ['users is the whole response (wrapped in userInfo)', message({ userInfo: USERS })],
  ])('%s', (_label, data) => {
    expect(() => save(data)).not.toThrow()
    expect(capturedAuthUser(PROJECT, 'u1')).toBeUndefined()
    expect(countCapturedAuthUsers(PROJECT)).toBe(0)
  })

  it('accepts a project of up to 128 characters', () => {
    const project = 'p'.repeat(128)

    save(message(USERS, project))

    expect(capturedAuthUser(project, 'u1')).toStrictEqual({ localId: 'u1' })
  })

  it('a message of the wrong shape neither deletes nor changes records already held', () => {
    save(message([{ localId: 'u1', email: 'u1@example.invalid' }]))
    const before = capturedAuthUser(PROJECT, 'u1')

    save(null)
    save(message([{ localId: 'u1', email: 'forged@example.invalid' }], `${PROJECT}/`))
    save(message({ localId: 'u1' }))
    save(message([{ localId: 'u1', email: 42 }], ' '))

    expect(capturedAuthUser(PROJECT, 'u1')).toBe(before)
    expect(countCapturedAuthUsers(PROJECT)).toBe(1)
  })
})

describe('the most recent one wins', () => {
  it('when the same UID is seen again, replaces the whole record: old fields are not merged', () => {
    save(message([{ localId: 'u1', email: 'old@example.invalid', displayName: 'old name', disabled: false }]))
    save(message([{ localId: 'u1', disabled: true }]))

    expect(capturedAuthUser(PROJECT, 'u1')).toStrictEqual({ localId: 'u1', disabled: true })
    expect(countCapturedAuthUsers(PROJECT)).toBe(1)
  })

  it('if one message has the same UID twice, the later one is kept', () => {
    save(
      message([
        { localId: 'u1', displayName: 'earlier' },
        { localId: 'u1', displayName: 'later' },
      ]),
    )

    expect(capturedAuthUser(PROJECT, 'u1')).toStrictEqual({ localId: 'u1', displayName: 'later' })
    expect(countCapturedAuthUsers(PROJECT)).toBe(1)
  })
})

describe('projects do not mix', () => {
  it('the same UID is held separately for each project', () => {
    save(message([{ localId: 'u1', displayName: 'A' }], PROJECT))
    save(message([{ localId: 'u1', displayName: 'B' }], OTHER))

    expect(capturedAuthUser(PROJECT, 'u1')).toStrictEqual({ localId: 'u1', displayName: 'A' })
    expect(capturedAuthUser(OTHER, 'u1')).toStrictEqual({ localId: 'u1', displayName: 'B' })
  })

  it('countCapturedAuthUsers counts only that project; projects whose names share a beginning are separate too', () => {
    save(message([{ localId: 'u1' }, { localId: 'u2' }], 'proj'))
    save(message([{ localId: 'u1' }, { localId: 'u2' }, { localId: 'u3' }], 'proj-2'))
    save(message([{ localId: 'u9' }], 'pro'))

    expect(countCapturedAuthUsers('proj')).toBe(2)
    expect(countCapturedAuthUsers('proj-2')).toBe(3)
    expect(countCapturedAuthUsers('pro')).toBe(1)
    expect(countCapturedAuthUsers('pr')).toBe(0)
    expect(countCapturedAuthUsers('never-seen')).toBe(0)
  })

  it('does not find a UID of another project', () => {
    save(message([{ localId: 'u1' }], PROJECT))

    expect(capturedAuthUser(OTHER, 'u1')).toBeUndefined()
  })
})

describe('a UID is user data: names on Object.prototype are UIDs too', () => {
  it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'])(
    'holds the UID %s in its own slot and finds it',
    (uid) => {
      save(message([{ localId: uid, email: `${uid}@example.invalid` }]))

      expect(capturedAuthUser(PROJECT, uid)).toStrictEqual({ localId: uid, email: `${uid}@example.invalid` })
      expect(countCapturedAuthUsers(PROJECT)).toBe(1)
      expect(({} as Record<string, unknown>).email).toBeUndefined()
      expect(Object.getPrototypeOf({})).toBe(Object.prototype)
    },
  )

  it('finds nothing for names on Object.prototype that are not held', () => {
    save(message([{ localId: 'u1' }]))

    for (const uid of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(capturedAuthUser(PROJECT, uid)).toBeUndefined()
    }
  })

  it('a project `__proto__` or `constructor` is not shaped like a project ID, so it is not held and the prototype is not touched', () => {
    save(message([{ localId: 'u1', displayName: 'x' }], '__proto__'))

    expect(capturedAuthUser('__proto__', 'u1')).toBeUndefined()
    expect(countCapturedAuthUsers('__proto__')).toBe(0)
    expect(({} as Record<string, unknown>).displayName).toBeUndefined()

    // `constructor` does have the shape of a project ID: it is held, but only under its own key (this is a Map, so the
    // prototype does not matter).
    save(message([{ localId: 'u1', displayName: 'y' }], 'constructor'))

    expect(capturedAuthUser('constructor', 'u1')).toStrictEqual({ localId: 'u1', displayName: 'y' })
    expect(({} as Record<string, unknown>).displayName).toBeUndefined()
  })

  it('text not shaped like a project ID (NUL separator, space, slash, starting with an underscore) is not held', () => {
    for (const project of ['a\u0000b', 'a b', 'a/b', '_hidden', '']) {
      save(message([{ localId: 'u1' }], project))
      expect(capturedAuthUser(project, 'u1')).toBeUndefined()
    }

    expect(countCapturedAuthUsers('a')).toBe(0)
  })

  it('does not hold a `__proto__` field inside a user that came as JSON', () => {
    save(message([JSON.parse('{"localId":"u1","__proto__":{"email":"SECRET-proto"}}')]))

    const record = capturedAuthUser(PROJECT, 'u1')

    expect(record).toStrictEqual({ localId: 'u1' })
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).email).toBeUndefined()
  })
})

describe('the limit of one tab: drops the ones seen longest ago first', () => {
  function users(prefix: string, count: number) {
    return Array.from({ length: count }, (_, i) => ({ localId: `${prefix}${i}` }))
  }

  /** Feeds them in batches of the message limit, as the console sends them page by page (in the same order). */
  function saveInPages(list: Array<{ localId: string }>, project: string = PROJECT) {
    for (let start = 0; start < list.length; start += AUTH_USERS_PER_MESSAGE_LIMIT) {
      save(message(list.slice(start, start + AUTH_USERS_PER_MESSAGE_LIMIT), project))
    }
  }

  it('from one message, holds only up to the same limit as the sender; the rest are dropped', () => {
    save(message(users('u', AUTH_USERS_PER_MESSAGE_LIMIT + 3)))

    expect(countCapturedAuthUsers(PROJECT)).toBe(AUTH_USERS_PER_MESSAGE_LIMIT)
    expect(capturedAuthUser(PROJECT, `u${AUTH_USERS_PER_MESSAGE_LIMIT - 1}`)).toStrictEqual({
      localId: `u${AUTH_USERS_PER_MESSAGE_LIMIT - 1}`,
    })
    expect(capturedAuthUser(PROJECT, `u${AUTH_USERS_PER_MESSAGE_LIMIT}`)).toBeUndefined()
  })

  it('the limit is 10,000', () => {
    expect(AUTH_USERS_CAPTURE_LIMIT).toBe(10_000)
  })

  it('drops none up to the limit', () => {
    saveInPages(users('u', AUTH_USERS_CAPTURE_LIMIT))

    expect(countCapturedAuthUsers(PROJECT)).toBe(AUTH_USERS_CAPTURE_LIMIT)
    expect(capturedAuthUser(PROJECT, 'u0')).toStrictEqual({ localId: 'u0' })
  })

  it('over it, drops the ones seen longest ago first', () => {
    saveInPages(users('u', AUTH_USERS_CAPTURE_LIMIT))
    save(message([{ localId: 'new1' }, { localId: 'new2' }]))

    expect(countCapturedAuthUsers(PROJECT)).toBe(AUTH_USERS_CAPTURE_LIMIT)
    expect(capturedAuthUser(PROJECT, 'u0')).toBeUndefined()
    expect(capturedAuthUser(PROJECT, 'u1')).toBeUndefined()
    expect(capturedAuthUser(PROJECT, 'u2')).toStrictEqual({ localId: 'u2' })
    expect(capturedAuthUser(PROJECT, 'new1')).toStrictEqual({ localId: 'new1' })
    expect(capturedAuthUser(PROJECT, 'new2')).toStrictEqual({ localId: 'new2' })
  })

  it('when fed past the limit, drops the first seen and stays at the limit', () => {
    saveInPages(users('u', AUTH_USERS_CAPTURE_LIMIT + 5))

    expect(countCapturedAuthUsers(PROJECT)).toBe(AUTH_USERS_CAPTURE_LIMIT)
    expect(capturedAuthUser(PROJECT, 'u4')).toBeUndefined()
    expect(capturedAuthUser(PROJECT, 'u5')).toStrictEqual({ localId: 'u5' })
    expect(capturedAuthUser(PROJECT, `u${AUTH_USERS_CAPTURE_LIMIT + 4}`)).toStrictEqual({
      localId: `u${AUTH_USERS_CAPTURE_LIMIT + 4}`,
    })
  })

  it('a UID seen again counts as newly seen: its turn to be dropped moves back', () => {
    saveInPages(users('u', AUTH_USERS_CAPTURE_LIMIT))
    save(message([{ localId: 'u0', displayName: 'seen again' }]))
    save(message([{ localId: 'new1' }]))

    expect(capturedAuthUser(PROJECT, 'u0')).toStrictEqual({ localId: 'u0', displayName: 'seen again' })
    expect(capturedAuthUser(PROJECT, 'u1')).toBeUndefined()
    expect(countCapturedAuthUsers(PROJECT)).toBe(AUTH_USERS_CAPTURE_LIMIT)
  })

  it('the limit belongs to one tab: drops the one seen longest ago whatever its project', () => {
    save(message([{ localId: 'old' }], OTHER))
    saveInPages(users('u', AUTH_USERS_CAPTURE_LIMIT))

    expect(capturedAuthUser(OTHER, 'old')).toBeUndefined()
    expect(countCapturedAuthUsers(OTHER)).toBe(0)
    expect(countCapturedAuthUsers(PROJECT)).toBe(AUTH_USERS_CAPTURE_LIMIT)
  })

  it('entries of the wrong shape take up no room', () => {
    saveInPages(users('u', AUTH_USERS_CAPTURE_LIMIT))
    save(message([null, { email: 'no-id@example.invalid' }, { localId: '' }]))

    expect(capturedAuthUser(PROJECT, 'u0')).toStrictEqual({ localId: 'u0' })
    expect(countCapturedAuthUsers(PROJECT)).toBe(AUTH_USERS_CAPTURE_LIMIT)
  })
})

describe('resetCapturedAuthUsers', () => {
  it('clears the records of every project', () => {
    save(message([{ localId: 'u1' }], PROJECT))
    save(message([{ localId: 'u1' }], OTHER))

    resetCapturedAuthUsers()

    expect(capturedAuthUser(PROJECT, 'u1')).toBeUndefined()
    expect(capturedAuthUser(OTHER, 'u1')).toBeUndefined()
    expect(countCapturedAuthUsers(PROJECT)).toBe(0)
    expect(countCapturedAuthUsers(OTHER)).toBe(0)
  })
})

describe('listeners and the version number: subscribeCapturedAuthUsers, capturedAuthUsersVersion (2026-09-30)', () => {
  // This is module state, so saves in other tests have already raised the number. Look at how much it goes up, not at
  // the absolute value.
  it('saveAuthUsers calls the listener once and raises the version number by one', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeCapturedAuthUsers(listener)
    const before = capturedAuthUsersVersion()

    save(message([{ localId: 'u1' }, { localId: 'u2' }]))

    expect(listener).toHaveBeenCalledTimes(1)
    expect(capturedAuthUsersVersion()).toBe(before + 1)
    unsubscribe()
  })

  it('the listener is called after saving: it reads the new record inside the call', () => {
    let seen: unknown
    let seenVersion = -1
    const unsubscribe = subscribeCapturedAuthUsers(() => {
      seen = capturedAuthUser(PROJECT, 'u1')
      seenVersion = capturedAuthUsersVersion()
    })
    const before = capturedAuthUsersVersion()

    save(message([{ localId: 'u1', displayName: 'new name' }]))

    expect(seen).toStrictEqual({ localId: 'u1', displayName: 'new name' })
    expect(seenVersion).toBe(before + 1)
    unsubscribe()
  })

  it('resetCapturedAuthUsers also calls the listener and raises the version number', () => {
    save(message([{ localId: 'u1' }]))
    const listener = vi.fn()
    const unsubscribe = subscribeCapturedAuthUsers(listener)
    const before = capturedAuthUsersVersion()

    resetCapturedAuthUsers()

    expect(listener).toHaveBeenCalledTimes(1)
    expect(capturedAuthUsersVersion()).toBe(before + 1)
    unsubscribe()
  })

  it('a message whose project has the wrong shape neither calls the listener nor raises the number: nothing changed', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeCapturedAuthUsers(listener)
    const before = capturedAuthUsersVersion()

    save(null)
    save(message([{ localId: 'u1' }], 'a/b'))
    save(message({ localId: 'u1' }))

    expect(listener).not.toHaveBeenCalled()
    expect(capturedAuthUsersVersion()).toBe(before)
    unsubscribe()
  })

  it('if one listener throws, the others are still called and the save completes', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const first = vi.fn()
    const throwing = vi.fn(() => {
      throw new Error('listener failed')
    })
    const last = vi.fn()
    const unsubscribers = [first, throwing, last].map((listener) => subscribeCapturedAuthUsers(listener))
    const before = capturedAuthUsersVersion()

    expect(() => save(message([{ localId: 'u1', email: 'u1@example.invalid' }]))).not.toThrow()

    expect(first).toHaveBeenCalledTimes(1)
    expect(throwing).toHaveBeenCalledTimes(1)
    expect(last).toHaveBeenCalledTimes(1)
    expect(capturedAuthUser(PROJECT, 'u1')).toStrictEqual({ localId: 'u1', email: 'u1@example.invalid' })
    expect(capturedAuthUsersVersion()).toBe(before + 1)

    for (const unsubscribe of unsubscribers) {
      unsubscribe()
    }
    log.mockRestore()
  })

  it('no longer called after unsubscribing with the returned function; other listeners stay', () => {
    const gone = vi.fn()
    const kept = vi.fn()
    const unsubscribeGone = subscribeCapturedAuthUsers(gone)
    const unsubscribeKept = subscribeCapturedAuthUsers(kept)

    unsubscribeGone()
    save(message([{ localId: 'u1' }]))
    resetCapturedAuthUsers()

    expect(gone).not.toHaveBeenCalled()
    expect(kept).toHaveBeenCalledTimes(2)
    // Unsubscribing twice does not throw.
    expect(() => unsubscribeGone()).not.toThrow()
    unsubscribeKept()
  })
})
