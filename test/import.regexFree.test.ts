import { describe, expect, it } from 'vitest'

import { convertValue, documentPathAfterName, inferFieldType } from '../entrypoints/app.content/firestore/import/fields'
import { leafFieldPaths } from '../entrypoints/app.content/firestore/import/plan'
import { describeRestValue } from '../entrypoints/app.content/firestore/import/preview'

// **This is a regression test.** 2026-10-13: when the import modules first went into the bundle of the onboarding demo,
// four regular expressions were replaced with code that is not a regular expression (a bare quote or backtick in a
// regular expression literal, or a `/` inside a character class, confused the module scanner of happy-dom and broke the
// whole `pnpm demo:smoke`). **The meaning must stay the same**: the old regular expressions serve as the oracle here,
// to see that the same input gives the same answer (they are left only in this test file, and tests do not go into the
// bundle). The existing tests (import.fields, import.preview, import.plan) already pin the common paths, so this covers
// the edges. The onboarding demo was deleted on 2026-11-23. The constraint that came from its smoke test is gone, but
// this stays as the test that pins the meaning of the replaced code.

/** `DOCUMENT_NAME` of the old fields.ts. */
const OLD_DOCUMENT_NAME = /^projects\/[^/]+\/databases\/[^/]+\/documents\/(.+)$/s
/** Removing the reference prefix in the old preview.ts. */
const OLD_PREVIEW_PREFIX = /^projects\/[^/]+\/databases\/[^/]+\/documents\//
/** The two bodies of `isBase64` in the old fields.ts. */
const OLD_BASE64_STANDARD = /^[A-Za-z0-9+/]*$/
const OLD_BASE64_URL = /^[A-Za-z0-9_-]*$/

const NAMES = [
  'projects/p/databases/(default)/documents/users/u1',
  'projects/p/databases/(default)/documents/users',
  'projects/p/databases/db/documents/',
  'projects/p/databases/db/documents//',
  'projects/p/databases/db/documents/a//b',
  'projects/p/databases/db/documents/a\nb',
  'projects/p/databases/db/documents/\n',
  'projects//databases/db/documents/users/u1',
  'projects/p/databases//documents/users/u1',
  'projects/p/databases/db/document/users/u1',
  'projects/p/databases/db/documents',
  'projects/p/databases/db',
  '/projects/p/databases/db/documents/users/u1',
  'Projects/p/databases/db/documents/users/u1',
  'projects/ p /databases/ d /documents/ u ',
  'projects/p\n/databases/d/documents/u',
  'projects/example.com:p/databases/(default)/documents/users/u1',
  'users/u1',
  '/users/u1',
  '',
  'projects',
  'x projects/p/databases/db/documents/users/u1',
]

describe('documentPathAfterName: the same answer as the old DOCUMENT_NAME', () => {
  it.each(NAMES)('%j', (text) => {
    const old = OLD_DOCUMENT_NAME.exec(text)?.[1]

    // The place of `DOCUMENT_NAME.test`: it is a name only when something non-empty follows.
    expect(Boolean(documentPathAfterName(text))).toBe(OLD_DOCUMENT_NAME.test(text))
    // The place of `DOCUMENT_NAME.exec(text)?.[1] ?? text`.
    expect(documentPathAfterName(text) || text).toBe(old ?? text)
    // The place in preview.ts that removes the prefix: it is removed even when what follows is an empty string.
    expect(documentPathAfterName(text) ?? text).toBe(text.replace(OLD_PREVIEW_PREFIX, ''))
  })

  it('the same where it is used: the suggestion (reference) and the text in the preview', () => {
    for (const text of NAMES) {
      expect(inferFieldType([text], 'json') === 'reference').toBe(OLD_DOCUMENT_NAME.test(text))
      expect(describeRestValue({ referenceValue: text })).toEqual({
        kind: 'reference',
        text: text.replace(OLD_PREVIEW_PREFIX, ''),
      })
    }
  })
})

const BASE64 = [
  '',
  'aGVsbG8=',
  'aGVsbG8',
  'aGVsbG8==',
  'aGVsbG8===',
  'a+b/',
  'a_b-',
  'a+b-',
  'a/b_',
  '_-8',
  'not base64!',
  'abc=def',
  'abcd',
  'abcde',
  'é',
  '😀',
  'abc\n',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
  '0',
  '==',
]

describe('the base64 check of bytes: the same answer as the old regular expression', () => {
  it.each(BASE64)('%j', (text) => {
    const body = text.replace(/={1,2}$/, '')
    const old = (OLD_BASE64_STANDARD.test(body) || OLD_BASE64_URL.test(body)) && body.length % 4 !== 1
    const converted = convertValue(text, 'bytes', 'json', { projectId: 'p', databaseId: '(default)' })

    expect('bytesValue' in converted).toBe(old)
  })
})

describe('a field path segment of the mask: the same answer as the old regular expression (a character class with a backtick)', () => {
  const oldSegment = (name: string) =>
    /^[A-Za-z_][A-Za-z_0-9]*$/.test(name) ? name : `\`${name.replace(/[\\`]/g, (char) => `\\${char}`)}\``

  it.each(['plain_1', 'a.b', 'tick`back\\', '\\`', '``', '\\\\', 'x y', '1st', '', 'é'])('%j', (name) => {
    expect(leafFieldPaths({ [name]: { stringValue: 'v' } })).toEqual([oldSegment(name)])
  })
})
