import { describe, expect, it } from 'vitest'

import { escapeNoncharacters } from '../scripts/escape-noncharacters.mjs'

// **This is a regression test.** Unicode noncharacters in the bundle (2026-12-16, scripts/escape-noncharacters.mjs).
// The script editor's `@codemirror/view` has a string literal holding U+FFFF, and the bundler wrote it as the raw
// character, so Chrome rejected the content script as "not UTF-8" (none of the extension's UI appeared in the console).
// What it protects:
//  - U+FFFF, U+FFFE, U+FDD0–U+FDEF and the supplementary-plane code points ending in FFFE or FFFF become `\uXXXX`
//    escapes. The value is the same.
//  - Every other character stays as is (Hangul, emoji, and the neighbors of noncharacters such as U+FDCF, U+FDF0 and
//    U+FFFD).

describe('escapeNoncharacters', () => {
  it('escapes U+FFFF the way @codemirror/view wrote it and keeps the value', () => {
    const built = `var LineBreakPlaceholder = "${String.fromCharCode(0xffff)}";`
    const escaped = escapeNoncharacters(built)

    expect(escaped).toBe('var LineBreakPlaceholder = "\\uFFFF";')
    expect(new Function(`${escaped}; return LineBreakPlaceholder`)()).toBe(String.fromCharCode(0xffff))
  })

  it('escapes every noncharacter range, astral ones as a surrogate pair', () => {
    const text = [0xfdd0, 0xfdef, 0xfffe, 0x1fffe, 0x10ffff]
      .map((codePoint) => String.fromCodePoint(codePoint))
      .join('')

    expect(escapeNoncharacters(text)).toBe('\\uFDD0\\uFDEF\\uFFFE\\uD83F\\uDFFE\\uDBFF\\uDFFF')
  })

  it('leaves ordinary text alone', () => {
    const text = `한글 😀 ${[0xfdcf, 0xfdf0, 0xfffd, 0x1fffd].map((codePoint) => String.fromCodePoint(codePoint)).join('')}`

    expect(escapeNoncharacters(text)).toBe(text)
  })
})
