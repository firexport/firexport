import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import {
  readListFields,
  resetListFieldsForTest,
  subscribeListFields,
  toggleListField,
  writeListFields,
} from '../entrypoints/app.content/firestore/listFields/selection'
import { LIST_FIELDS_KEY, MAX_LIST_FIELDS, listFieldsScopeOf } from '../utils/listFields'

// Storing the fields shown in the list (2026-12-10, listFields/selection.ts). Per database and collection ID, at most
// 3, in the order chosen.

const PREFIX = 'projects/demo/databases/(default)'
const USERS = `${PREFIX}/users`

async function flush() {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  resetListFieldsForTest()
})

afterEach(() => {
  resetListFieldsForTest()
})

describe('listFieldsScopeOf', () => {
  it('the database prefix and the collection ID: a subcollection is the same scope whatever its parent document', () => {
    expect(listFieldsScopeOf(PREFIX, 'orders')).toBe(`${PREFIX}/orders`)
    expect(listFieldsScopeOf(null, 'orders')).toBeNull()
    expect(listFieldsScopeOf(PREFIX, '')).toBeNull()
  })
})

describe('toggleListField', () => {
  it('adds at the end, and removing moves the rest up', () => {
    expect(toggleListField([], 'name')).toEqual(['name'])
    expect(toggleListField(['name'], 'age')).toEqual(['name', 'age'])
    expect(toggleListField(['name', 'age', 'email'], 'age')).toEqual(['name', 'email'])
  })

  it(`stays as is when full (${MAX_LIST_FIELDS}), returning the same array`, () => {
    const full = ['a', 'b', 'c']

    expect(MAX_LIST_FIELDS).toBe(3)
    expect(toggleListField(full, 'd')).toBe(full)
  })
})

describe('reading and writing', () => {
  it('what was written can be read right away without waiting, and stays in storage under the scope key', async () => {
    const unsubscribe = subscribeListFields(() => {})
    const writing = writeListFields(USERS, ['name', 'age'])

    expect(readListFields(USERS)).toEqual(['name', 'age'])

    await writing

    expect((await fakeBrowser.storage.local.get(LIST_FIELDS_KEY))[LIST_FIELDS_KEY]).toEqual({
      [USERS]: ['name', 'age'],
    })
    unsubscribe()
  })

  it('deletes the scope key itself when all fields are removed', async () => {
    await writeListFields(USERS, ['name'])
    await writeListFields(USERS, [])

    expect((await fakeBrowser.storage.local.get(LIST_FIELDS_KEY))[LIST_FIELDS_KEY]).toEqual({})
    expect(readListFields(USERS)).toEqual([])
  })

  it('does not touch those of other scopes', async () => {
    await fakeBrowser.storage.local.set({ [LIST_FIELDS_KEY]: { [`${PREFIX}/orders`]: ['total'] } })

    await writeListFields(USERS, ['name'])

    expect((await fakeBrowser.storage.local.get(LIST_FIELDS_KEY))[LIST_FIELDS_KEY]).toEqual({
      [`${PREFIX}/orders`]: ['total'],
      [USERS]: ['name'],
    })
  })

  it('reads what is stored on the first subscription: drops odd values, and cuts duplicates and those over the limit', async () => {
    await fakeBrowser.storage.local.set({
      [LIST_FIELDS_KEY]: { [USERS]: ['a', 'a', 7, '', 'b', 'c', 'd'], broken: 'x' },
    })

    let calls = 0
    const unsubscribe = subscribeListFields(() => {
      calls += 1
    })

    await flush()

    expect(readListFields(USERS)).toEqual(['a', 'b', 'c'])
    expect(readListFields('broken')).toEqual([])
    expect(calls).toBeGreaterThan(0)
    unsubscribe()
  })

  it('follows what another tab changed, and a scope that did not change keeps the same array', async () => {
    await fakeBrowser.storage.local.set({ [LIST_FIELDS_KEY]: { [USERS]: ['name'], [`${PREFIX}/orders`]: ['total'] } })

    const unsubscribe = subscribeListFields(() => {})
    await flush()

    const before = readListFields(USERS)

    await fakeBrowser.storage.local.set({
      [LIST_FIELDS_KEY]: { [USERS]: ['name'], [`${PREFIX}/orders`]: ['total', 'paid'] },
    })
    await flush()

    expect(readListFields(`${PREFIX}/orders`)).toEqual(['total', 'paid'])
    expect(readListFields(USERS)).toBe(before)
    unsubscribe()
  })
})
