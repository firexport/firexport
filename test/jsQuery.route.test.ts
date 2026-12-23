import { describe, expect, it } from 'vitest'

import {
  isJsQueryUrl,
  jsQueryHref,
  jsQueryTargetKey,
  jsQueryTargetOf,
  jsQueryTemplate,
  panelViewHref,
  viewedCollectionOf,
} from '../entrypoints/app.content/firestore/jsQuery/route'

// The URL of the Script screen (2026-12-16, stage 2; app.content/firestore/jsQuery/route.ts). It protects:
//  - The screen appears only at `view=script` of the data tab. The same value in another place, such as the Indexes
//    tab, does not bring it up.
//  - The address for entering is the current path with just `?view=script`. Other query builder parameters are dropped.
//  - The editor starts with 20 documents of the collection being viewed, or the names of the root collections if there
//    is none. Quotes and line breaks in a collection name do not leak out of the string.

const BASE = 'https://console.firebase.google.com/project/demo-p/firestore/databases'

describe('isJsQueryUrl', () => {
  it('is true only on the data tab with view=script', () => {
    expect(isJsQueryUrl(new URL(`${BASE}/-default-/data?view=script`))).toBe(true)
    expect(isJsQueryUrl(new URL(`${BASE}/shop/data/~2Fusers?view=script`))).toBe(true)
    expect(isJsQueryUrl(new URL(`${BASE}/-default-/data?view=query-view`))).toBe(false)
    expect(isJsQueryUrl(new URL(`${BASE}/-default-/data`))).toBe(false)
    expect(isJsQueryUrl(new URL(`${BASE}/-default-/indexes?view=script`))).toBe(false)
  })
})

describe('jsQueryHref', () => {
  it('keeps the path and replaces the query with view=script', () => {
    expect(jsQueryHref(new URL(`${BASE}/-default-/data/~2Fusers~2Fu1?view=panel-view`))).toBe(
      `${BASE}/-default-/data/~2Fusers~2Fu1?view=script`,
    )
    expect(
      jsQueryHref(new URL(`${BASE}/shop/data?view=query-view&scopeType=collection&scopeName=%2Forders&query=x`)),
    ).toBe(`${BASE}/shop/data?view=script`)
  })

  it('is null off the data tab', () => {
    expect(jsQueryHref(new URL('https://console.firebase.google.com/project/demo-p/overview'))).toBeNull()
  })
})

describe('panelViewHref', () => {
  it('keeps the path and leaves for the panel view', () => {
    expect(panelViewHref(new URL(`${BASE}/shop/data/~2Fusers~2Fu1?view=script`))).toBe(
      `${BASE}/shop/data/~2Fusers~2Fu1?view=panel-view`,
    )
  })
})

describe('jsQueryTargetOf', () => {
  it('reads the project and the database, with -default- as (default)', () => {
    const target = jsQueryTargetOf(new URL(`${BASE}/-default-/data?view=script`))

    expect(target).toEqual({ projectId: 'demo-p', databaseId: '(default)' })
    expect(jsQueryTargetKey(target ?? { projectId: '', databaseId: '' })).toBe('demo-p/(default)')
    expect(jsQueryTargetOf(new URL(`${BASE}/shop/data?view=script`))).toEqual({
      projectId: 'demo-p',
      databaseId: 'shop',
    })
  })

  it('is null off the data tab', () => {
    expect(jsQueryTargetOf(new URL(`${BASE}/-default-/indexes`))).toBeNull()
    expect(jsQueryTargetOf(new URL('https://console.firebase.google.com/project/demo-p/overview'))).toBeNull()
  })
})

describe('viewedCollectionOf', () => {
  it('reads a name with a line break', () => {
    expect(viewedCollectionOf(new URL(`${BASE}/-default-/data/~2Fa%0Ab`))).toBe('a\nb')
  })

  it('reads the panel path, the collection of an open document and the query scope', () => {
    expect(viewedCollectionOf(new URL(`${BASE}/-default-/data/~2Fusers`))).toBe('users')
    expect(viewedCollectionOf(new URL(`${BASE}/-default-/data/~2Fusers~2Fu1~2Forders~2Fo9`))).toBe('users/u1/orders')
    expect(
      viewedCollectionOf(new URL(`${BASE}/-default-/data?view=query-view&scopeType=collection&scopeName=%2Fshops`)),
    ).toBe('shops')
    expect(viewedCollectionOf(new URL(`${BASE}/-default-/data`))).toBe('')
  })
})

describe('jsQueryTemplate', () => {
  it('reads 20 documents of the viewed collection', () => {
    expect(jsQueryTemplate('users/u1/orders')).toBe(
      "const snap = await db.collection('users/u1/orders').limit(20).get()\nreturn snap",
    )
  })

  it('keeps quotes and backslashes inside the string', () => {
    expect(jsQueryTemplate("it's\\x")).toBe(
      "const snap = await db.collection('it\\'s\\\\x').limit(20).get()\nreturn snap",
    )
  })

  it.each([
    ['a\nb', "'a\\nb'"],
    ['a\r\nb', "'a\\r\\nb'"],
    ['a\tb', "'a\\tb'"],
    ['a\u0000b\u2028c\u007f', "'a\\u0000b\\u2028c\\u007f'"],
    ["\\n it's 가\u{1f600}`{x}", "'\\\\n it\\'s 가\u{1f600}`{x}'"],
  ])('writes the name %j as one line of code that gives the same name back', (name, literal) => {
    const code = jsQueryTemplate(name)

    expect(code.split('\n')).toHaveLength(2)
    expect(code).toContain(`db.collection(${literal}).limit(20)`)
    expect(new Function(`return ${literal}`)()).toBe(name)
  })

  it('lists the root collections when no collection is viewed', () => {
    expect(jsQueryTemplate('')).toBe(
      'const collections = await db.listCollections()\nreturn collections.map((c) => c.id)',
    )
  })
})
