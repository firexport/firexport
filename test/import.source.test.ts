import { describe, expect, it } from 'vitest'

import { importSourceName, isImportSourceTooLarge, parseImportSource } from '../entrypoints/app.content/import/source'

// **This is a regression test.** The source of what is imported (entrypoints/app.content/import/source.ts, 2026-10-13):
// text input is accepted as well as files. Pasted text has no name, so its format is decided by the content, and the
// limit is counted in the same bytes (UTF-8) as for a file. For a file the extension of the name comes first.

describe('pasted text', () => {
  it('has no name: the screen calls it Pasted text', () => {
    expect(importSourceName({ kind: 'text', text: 'a' })).toBeNull()
    expect(importSourceName({ kind: 'file', file: new File(['a'], 'x.csv') })).toBe('x.csv')
  })

  it.each([
    ['CSV', '"a","b"\n"1","2"', 'csv'],
    ['JSON array', '[{"a":1}]', 'json'],
    ['JSON map', '{"k":{"a":1}}', 'json-map'],
    ['JSON Lines', '{"a":1}\n{"a":2}', 'jsonl'],
  ])('the format comes from the content: %s', async (_label, text, format) => {
    expect((await parseImportSource({ kind: 'text', text })).format).toBe(format)
  })

  it('{ users: [...] } of Authentication goes through the same option too', async () => {
    const parsed = await parseImportSource({ kind: 'text', text: '{"users":[{"localId":"a"}]}' }, { arrayKey: 'users' })

    expect(parsed.format).toBe('json')
    expect(parsed.rows).toHaveLength(1)
  })

  it('for a file the extension comes first: the same text is JSON Lines when the name ends in .jsonl', async () => {
    const text = '{"k":{"a":1}}'

    expect((await parseImportSource({ kind: 'file', file: new File([text], 'x.jsonl') })).format).toBe('jsonl')
    expect((await parseImportSource({ kind: 'text', text })).format).toBe('json-map')
  })
})

describe('isImportSourceTooLarge: counts bytes', () => {
  it('for ASCII the number of characters is the number of bytes', () => {
    expect(isImportSourceTooLarge({ kind: 'text', text: 'abcd' }, 4)).toBe(false)
    expect(isImportSourceTooLarge({ kind: 'text', text: 'abcde' }, 4)).toBe(true)
  })

  it('multi-byte characters as UTF-8: a Hangul syllable is 3 bytes, an emoji (surrogate pair) is 4 bytes', () => {
    expect(isImportSourceTooLarge({ kind: 'text', text: '가나' }, 6)).toBe(false)
    expect(isImportSourceTooLarge({ kind: 'text', text: '가나' }, 5)).toBe(true)
    expect(isImportSourceTooLarge({ kind: 'text', text: '😀' }, 4)).toBe(false)
    expect(isImportSourceTooLarge({ kind: 'text', text: '😀' }, 3)).toBe(true)
  })

  it('for a file it is the size', () => {
    expect(isImportSourceTooLarge({ kind: 'file', file: new File(['가나'], 'x.csv') }, 6)).toBe(false)
    expect(isImportSourceTooLarge({ kind: 'file', file: new File(['가나'], 'x.csv') }, 5)).toBe(true)
  })
})
