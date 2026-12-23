// @vitest-environment happy-dom

import { describe, expect, it, vi, beforeEach } from 'vitest'

import {
  copyToClipboard,
  createEntityFileWriter,
  entitiesToCsv,
  jsonEntityText,
  jsonLineText,
} from '../entrypoints/app.content/firestore/util'
import type { FileSink } from '../entrypoints/app.content/firestore/util'

// Pins **the shape of what is exported**, not the bytes of a file: streaming page by page, and the clipboard.
//
// This suite has one point: **a streamed file and a file made in one go must not differ by a single byte.** If the
// shape of the file depended on whether there are more than 10,000 rows, that would be a bug and not a feature, and the
// user would only find out by opening it.

const BOM = '﻿'

const ROWS = [
  { 'Document ID': 'u1', name: 'kim', age: 30 },
  { 'Document ID': 'u2', name: 'lee', age: 31 },
  { 'Document ID': 'u3', name: 'park', age: 32 },
]

function fakeSink() {
  const chunks: string[] = []
  const calls: string[] = []

  const sink: FileSink = {
    write: async (chunk) => {
      chunks.push(chunk)
    },
    close: async () => {
      calls.push('close')
    },
    abort: async () => {
      calls.push('abort')
    },
  }

  return { sink, chunks, calls, text: () => chunks.join('') }
}

describe('jsonEntityText', () => {
  it('equals the text JSON.stringify(entities, null, 2) prints at that place', () => {
    const oneShot = JSON.stringify(ROWS, null, 2)
    const streamed = `[\n${ROWS.map((row) => jsonEntityText(row)).join(',\n')}\n]`

    expect(streamed).toBe(oneShot)
  })
})

describe('jsonLineText (2026-10-08)', () => {
  it('one line read back equals one element of the JSON file: it ends with a line break and has none inside', () => {
    const rows = [...ROWS, { q: 'he said "hi"\nbye', nested: { a: [1, { b: null }] }, e: '🔥' }]

    for (const row of rows) {
      const line = jsonLineText(row)

      expect(line.endsWith('\n')).toBe(true)
      expect(line.slice(0, -1)).not.toContain('\n')
      expect(JSON.parse(line)).toEqual(JSON.parse(jsonEntityText(row)))
    }
  })

  it('U+2028 and U+2029 are escaped: still one line for readers that split lines by the Unicode rules, and the value read is the same', () => {
    const row = { text: 'a\u2028b\u2029c' }
    const line = jsonLineText(row)

    expect(line).toBe('{"text":"a\\u2028b\\u2029c"}\n')
    expect(line.slice(0, -1).split(/\r\n|[\n\r\u2028\u2029]/)).toHaveLength(1)
    expect(JSON.parse(line)).toEqual(row)
  })
})

describe('createEntityFileWriter', () => {
  it('CSV: written page by page it equals the file made in one go (BOM and header included)', async () => {
    const { sink, text, calls } = fakeSink()
    const writer = createEntityFileWriter(sink, 'csv')

    await writer.writePage(ROWS.slice(0, 2))
    await writer.writePage(ROWS.slice(2))
    await writer.finish()

    expect(text()).toBe(`${BOM}${entitiesToCsv(ROWS)}`)
    expect(calls).toEqual(['close'])
  })

  it('JSON: written page by page it equals the file made in one go', async () => {
    const { sink, text } = fakeSink()
    const writer = createEntityFileWriter(sink, 'json')

    await writer.writePage(ROWS.slice(0, 1))
    await writer.writePage(ROWS.slice(1))
    await writer.finish()

    expect(text()).toBe(JSON.stringify(ROWS, null, 2))
  })

  it('JSON Lines: written page by page it equals the file made in one go, and each page is written right away', async () => {
    const { sink, text, chunks, calls } = fakeSink()
    const writer = createEntityFileWriter(sink, 'jsonl')

    await writer.writePage(ROWS.slice(0, 1))
    await writer.writePage(ROWS.slice(1))

    expect(chunks).toHaveLength(2)

    await writer.finish()

    expect(text()).toBe(ROWS.map((row) => jsonLineText(row)).join(''))
    expect(text()).toBe(`${ROWS.map((row) => JSON.stringify(row)).join('\n')}\n`)
    expect(calls).toEqual(['close'])
  })

  it('without any rows JSON is `[]`, and CSV and JSON Lines are empty files', async () => {
    const json = fakeSink()
    const jsonWriter = createEntityFileWriter(json.sink, 'json')
    await jsonWriter.writePage([])
    await jsonWriter.finish()

    const csv = fakeSink()
    const csvWriter = createEntityFileWriter(csv.sink, 'csv')
    await csvWriter.writePage([])
    await csvWriter.finish()

    const jsonl = fakeSink()
    const jsonlWriter = createEntityFileWriter(jsonl.sink, 'jsonl')
    await jsonlWriter.writePage([])
    await jsonlWriter.finish()

    expect(json.text()).toBe('[]')
    expect(csv.text()).toBe('')
    expect(jsonl.text()).toBe('')
    expect(jsonl.calls).toEqual(['close'])
  })

  it('the header is **the union of all pages**: a column first seen on a later page is in the header too', async () => {
    const { sink, text } = fakeSink()
    const writer = createEntityFileWriter(sink, 'csv')

    await writer.writePage([{ a: 1 }])
    await writer.writePage([{ a: 2, b: 3 }])
    await writer.finish()

    // The same rule as the path that makes the file in one go (csv.ts). Before 2026-09-23 the first row of the first
    // page decided the header, and `"a"\n"1"\n"2","3"`, a file one column short, went out.
    expect(text()).toBe(`${BOM}${entitiesToCsv([{ a: 1 }, { a: 2, b: 3 }])}`)
    expect(text()).toBe(`${BOM}"a","b"\n"1",""\n"2","3"`)
  })

  it('CSV writes nothing before finish: the header is known only after the last page', async () => {
    const { sink, chunks } = fakeSink()
    const writer = createEntityFileWriter(sink, 'csv')

    await writer.writePage(ROWS.slice(0, 1))
    await writer.writePage(ROWS.slice(1))

    expect(chunks).toEqual([])

    await writer.finish()

    expect(chunks.length).toBeGreaterThan(0)
  })

  it('with maps and arrays flattened too, a file written page by page equals the file made in one go, even when a long array is on a later page', async () => {
    const rows = [
      { 'Document ID': 'a', tags: ['x'], meta: { k: 1 } },
      { 'Document ID': 'b', tags: ['y', 'z', 'w'] },
      { 'Document ID': 'c', meta: { k: 2, extra: { deep: true } }, late: 'only here' },
    ]
    const { sink, text } = fakeSink()
    const writer = createEntityFileWriter(sink, 'csv', { flatten: true })

    await writer.writePage(rows.slice(0, 1))
    await writer.writePage(rows.slice(1, 2))
    await writer.writePage(rows.slice(2))
    await writer.finish()

    expect(text()).toBe(`${BOM}${entitiesToCsv(rows, { flatten: true })}`)
    expect(text().split('\n')[0]).toBe(
      `${BOM}"Document ID","tags.0","tags.1","tags.2","meta.k","meta.extra.deep","late"`,
    )
  })

  it('the text of a cell does not change in the Blob round trip: Infinity, undefined, quotes, line breaks, emoji', async () => {
    const rows = [{ n: Number.POSITIVE_INFINITY, u: undefined, q: 'he said "hi"\nbye', e: '🔥', z: -0 }]
    const { sink, text } = fakeSink()
    const writer = createEntityFileWriter(sink, 'csv')

    await writer.writePage(rows)
    await writer.finish()

    expect(text()).toBe(`${BOM}${entitiesToCsv(rows)}`)
  })

  it('canceling during finish throws and does not commit: the caller aborts', async () => {
    const controller = new AbortController()
    const chunks: string[] = []
    const calls: string[] = []
    const sink: FileSink = {
      write: async (chunk) => {
        chunks.push(chunk)
        // The user pressed cancel at the very moment the header was being written.
        controller.abort()
      },
      close: async () => {
        calls.push('close')
      },
      abort: async () => {
        calls.push('abort')
      },
    }
    const writer = createEntityFileWriter(sink, 'csv', undefined, controller.signal)

    await writer.writePage(ROWS)
    await expect(writer.finish()).rejects.toThrow('canceled')

    expect(calls).toEqual([])
    expect(chunks).toHaveLength(1)
  })
})

describe('copyToClipboard', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  function stubClipboard(writeText: () => Promise<void>) {
    const spy = vi.fn(writeText)

    Object.defineProperty(navigator, 'clipboard', { value: { writeText: spy }, configurable: true })

    return spy
  }

  it('the Promise path comes first: when it succeeds no textarea is created', async () => {
    const writeText = stubClipboard(async () => {})

    await copyToClipboard('hello')

    expect(writeText).toHaveBeenCalledExactlyOnceWith('hello')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('when it is blocked, execCommand is tried once more, and whether it succeeds or fails no textarea is left behind', async () => {
    stubClipboard(async () => {
      throw new Error('not focused')
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    let copiedValue: string | null = null
    const execCommand = vi.fn(() => {
      copiedValue = document.querySelector('textarea')?.value ?? null
      return true
    })
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })

    await copyToClipboard('fallback text')

    expect(execCommand).toHaveBeenCalledExactlyOnceWith('copy')
    // It was copied while the textarea was **attached to the document**. Inside a shadow root the selection does not
    // work.
    expect(copiedValue).toBe('fallback text')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('throws when both are blocked: it does not claim to have copied when nothing was copied', async () => {
    stubClipboard(async () => {
      throw new Error('not focused')
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })

    await expect(copyToClipboard('nope')).rejects.toThrow('clipboard write was rejected')
    expect(document.querySelector('textarea')).toBeNull()
  })
})
