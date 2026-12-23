import { describe, expect, it } from 'vitest'

import { cleanAnswer, describeQuery, namingPrompt } from '../entrypoints/app.content/firestore/quickQuery/autoName'
import { LOCALES } from '../utils/i18n/locale'
import { MESSAGES } from '../utils/i18n/messages'
import type { QuickFilter } from '../utils/quickQuery'

// **regression test.** The question that asks the console's Gemini for a quick query's name, and its answer
// (quickQuery/autoName.ts). Names came from rules from 2026-10-23, from on-device and cloud AI from 2026-12-10, and
// since 2026-12-11 from the console's Gemini panel (the Gemini inside the console is used, without going through the
// Firexport server).
//
// What this pins: the query lines in the question (conditions → sorts → limit; an asked value is replaced by 'typed
// each time it runs'; lines with an empty field are left out, and it is null if there is nothing; whitespace in a line
// is collapsed, and the line is cut at the limit). The question is written in the console's language, with the lines at
// its end in English as a `- ` list (in all 9 languages). The name is taken from the first line of the answer, without
// quotes and the final period, and cut at the limit of the name field without splitting a surrogate pair (2026-10-27
// QA).
//
// Not covered here: answers of the real Gemini. On 2026-12-11, in the console (ko) of the development browser, the
// names that came back meant 'Search by name, newest first' and 'Price over 10, ascending'. The side that handles the
// panel is test/quickQuery.consoleGemini.test.ts.

function filter(overrides: Partial<QuickFilter> = {}): QuickFilter {
  return { field: 'name', op: 'eq', type: 'string', value: 'Ann', ...overrides }
}

describe('describeQuery: the query lines in the question', () => {
  it('conditions → sorts → limit, with an asked value replaced by the words that it is typed at run time, and a saved value in the same text as on the chip', () => {
    expect(
      describeQuery({
        filters: [filter({ value: '', ask: true }), filter({ field: 'status', value: 'paid' })],
        sorts: [{ field: 'price', direction: 'asc' }],
        limit: 10,
      }),
    ).toEqual([
      'filter: name == (a value typed each time it runs)',
      'filter: status == "paid"',
      'sort: price ascending',
      'limit: 10',
    ])
  })

  it('leaves out lines with an empty field, and returns null if there is nothing; a limit alone is enough to make a name', () => {
    expect(describeQuery({ filters: [filter({ field: ' ' })], sorts: [{ field: '', direction: 'asc' }] })).toBeNull()
    expect(describeQuery({ filters: [], sorts: [], limit: 5 })).toEqual(['limit: 5'])
    expect(describeQuery({ filters: [filter({ type: 'null' })], sorts: [] })).toEqual(['filter: name == null'])
  })

  it('collapses whitespace in a line to one space, and cuts the number of lines (20) and their length (120 code points) at the limits of the function', () => {
    const lines = describeQuery({
      filters: [
        filter({ field: ' note ', value: `a   b ${'🔥'.repeat(200)}` }),
        ...Array.from({ length: 30 }, (_, i) => filter({ field: `f${i}` })),
      ],
      sorts: [],
    })

    expect(lines).toHaveLength(20)
    expect(lines?.[0]?.startsWith('filter: note == "a b 🔥')).toBe(true)
    expect(Array.from(lines?.[0] ?? '')).toHaveLength(120)
    expect(hasLoneSurrogate(lines?.[0] ?? '')).toBe(false)
  })
})

/** Whether there is a lone surrogate, without a regular expression (the same rule as in autoName.ts). */
function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)

    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)

      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true
      }

      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }

  return false
}

describe('cleanAnswer: the answer from Gemini', () => {
  it('takes the first line and strips a leading Name:, quotes, emphasis marks and periods', () => {
    expect(cleanAnswer('"Newest first".')).toBe('Newest first')
    expect(cleanAnswer('**Find  by name**\nBecause the query…')).toBe('Find by name')
    expect(cleanAnswer('Name: “Top 10 by price”')).toBe('Top 10 by price')
    expect(cleanAnswer('「新しい順」。')).toBe('新しい順')
    expect(cleanAnswer('  \n')).toBeNull()
  })

  it('truncates at the limit of the name field (60 characters) without splitting a surrogate pair: half an emoji was saved as a broken character (2026-10-27 QA)', () => {
    for (const answer of [`${'y'.repeat(58)}🚀🚀`, 'z'.repeat(80)]) {
      const name = cleanAnswer(answer) ?? ''

      expect(name.length).toBeLessThanOrEqual(60)
      expect(name.endsWith('…')).toBe(true)
      expect(hasLoneSurrogate(name)).toBe(false)
    }
  })
})

describe('namingPrompt: the question typed into the Gemini panel of the console', () => {
  const draft = {
    filters: [filter({ value: '', ask: true })],
    sorts: [{ field: 'createdAt', direction: 'desc' as const }],
  }

  it('in all 9 languages, puts the query lines (English, a `- ` list) after one paragraph of instructions in that language', () => {
    for (const locale of LOCALES) {
      const prompt = namingPrompt(draft, MESSAGES[locale].quickQuery) ?? ''

      expect(
        prompt.endsWith('\n\n- filter: name == (a value typed each time it runs)\n- sort: createdAt descending'),
      ).toBe(true)
      expect(prompt.split('\n\n')).toHaveLength(2)
      expect(prompt.split('\n\n')[0]?.includes('Firestore')).toBe(true)
    }
  })

  it('returns null when there is nothing to name', () => {
    expect(namingPrompt({ filters: [], sorts: [] }, MESSAGES.ko.quickQuery)).toBeNull()
    expect(namingPrompt({ filters: [], sorts: [] }, MESSAGES.ko.quickQuery, 'users')).toBeNull()
  })

  it('puts a known collection on the first line; without one (an old entry) there is no such line', () => {
    expect(namingPrompt(draft, MESSAGES.en.quickQuery, '  orders ')).toBe(
      MESSAGES.en.quickQuery.geminiPrompt(
        '- collection: orders\n- filter: name == (a value typed each time it runs)\n- sort: createdAt descending',
      ),
    )
    expect(namingPrompt(draft, MESSAGES.en.quickQuery, '')).toBe(namingPrompt(draft, MESSAGES.en.quickQuery))
    expect(namingPrompt(draft, MESSAGES.en.quickQuery, null)).toBe(namingPrompt(draft, MESSAGES.en.quickQuery))
  })

  it('in all 9 languages, asks for short and plain words and gives examples of condition → name (2026-12-11)', () => {
    for (const locale of LOCALES) {
      const instruction = (namingPrompt(draft, MESSAGES[locale].quickQuery) ?? '').split('\n\n')[0] ?? ''

      // The examples use fields exactly as in the console and join them with arrows: six pairs.
      expect(instruction.split('→')).toHaveLength(7)
      expect(instruction.includes('updatedAt')).toBe(true)
      expect(instruction.includes('qty < 5')).toBe(true)
    }
  })
})
