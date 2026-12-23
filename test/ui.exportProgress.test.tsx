/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ExportProgress } from '../entrypoints/app.content/ui/ExportProgress'
import type { ExportProgress as Progress } from '../entrypoints/app.content/firestore/useApp'

// The card shown on the overlay while an export is running. There used to be only a loader, so the screen said nothing
// but "it is running", and there was no way to stop.
//
// **The read cost text is the most important assertion in this suite.** Neither basic nor advanced reads more from
// Firestore when turning pages: the billed reads already happened when the user ran the query. Saying this wrongly
// would create the opposite misunderstanding, "the extension burns my quota". If scraping is ever changed so that it
// causes reads, this test turns red first.

let root: Root
let container: HTMLDivElement

const BASE: Progress = { rows: 0, pages: 0, expected: null, streaming: false, canceling: false }

async function render(progress: Partial<Progress>, onCancel = vi.fn()) {
  await act(async () => {
    root.render(<ExportProgress progress={{ ...BASE, ...progress }} onCancel={onCancel} />)
  })

  return onCancel
}

function text(selector: string) {
  return container.querySelector(selector)?.textContent?.trim() ?? null
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })

  container.remove()
})

describe('ExportProgress', () => {
  it('shows the denominator when the total row count is known, with en-US digit grouping', async () => {
    await render({ rows: 1_234, pages: 3, expected: 12_000 })

    expect(text('.count')).toBe('1,234 / 12,000 rows · 3 pages')
  })

  it('does not make up a denominator when the label could not be read', async () => {
    await render({ rows: 50, pages: 1, expected: null })

    // With a single page it does not mention the page count either: neither missing information nor unneeded
    // information is shown.
    expect(text('.count')).toBe('50 rows')
  })

  it('says that the read cost is "no more", since the reads already happened when the query ran', async () => {
    await render({ rows: 0, expected: 12_000 })

    expect(text('.note')).toBe(
      'No extra Firestore reads — the console already read these 12,000 documents when it ran your query.',
    )
  })

  it('says the same without a number when the total row count is unknown', async () => {
    await render({ rows: 0, expected: null })

    expect(text('.note')).toBe('No extra Firestore reads — the console already read this page when it ran your query.')
  })

  it('has a different title while streaming to a file', async () => {
    await render({})
    expect(text('.title')).toBe('Exporting…')

    await render({ streaming: true })
    // Before 2026-09-23 this was 'Writing to your file…'. CSV is now written all at once at the end, so the file is
    // empty while scraping.
    expect(text('.title')).toBe('Exporting to your file…')
  })

  it('says so in one more line while streaming to a file', async () => {
    await render({ streaming: true, expected: 12_000 })

    const notes = Array.from(container.querySelectorAll('.note')).map((note) => note.textContent?.trim())

    expect(notes).toHaveLength(2)
    // Before 2026-09-23 this was 'Rows go straight to the file you picked, …'. That stopped being true when CSV began
    // to set pages aside as Blobs. What is true for both formats is "rows do not pile up in this tab".
    expect(notes[1]).toBe('Rows leave this tab page by page, so the export never has to fit in its memory.')
  })

  it('clicking cancel calls the callback, and after the click it says that it is waiting', async () => {
    const onCancel = await render({ rows: 100, expected: 12_000 })

    await act(async () => {
      container.querySelector('button.cancel')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(onCancel).toHaveBeenCalledTimes(1)

    // Cancellation is checked at page boundaries. It does not stop at the moment of the click, so the screen has to say
    // what is happening in between. If it looks as if nothing happened, the user clicks the same button again.
    await render({ rows: 100, expected: 12_000, canceling: true })

    expect(text('.title')).toBe('Canceling…')
    expect(text('button.cancel')).toBe('Canceling…')
    expect(container.querySelector<HTMLButtonElement>('button.cancel')?.disabled).toBe(true)
  })

  it('is announced to screen readers as a live region', async () => {
    await render({ rows: 10 })

    expect(container.querySelector('.progress')?.getAttribute('role')).toBe('status')
    expect(container.querySelector('.progress')?.getAttribute('aria-live')).toBe('polite')
  })
})

// This is a regression test (2026-09-29, Export of Authentication > Users). When `note` is passed, that text is drawn
// **instead of** the read sentence. That sentence is a measured fact about Firestore query results, and it is not true
// for the user table (a screen where the console asks anew on every page turn). When it is not passed, everything is as
// expected in the describe above (the Firestore app does not pass it).
describe('ExportProgress — note (2026-09-29)', () => {
  const NOTE = "Firexport turns the console's pages for you — each page loads just as it does when you click Next."

  async function renderWithNote(progress: Partial<Progress>, note?: string) {
    await act(async () => {
      root.render(<ExportProgress progress={{ ...BASE, ...progress }} onCancel={vi.fn()} note={note} />)
    })
  }

  function notes() {
    return Array.from(container.querySelectorAll('.note')).map((note) => note.textContent?.trim())
  }

  it('draws note instead of the read sentence, whether or not the total row count is known', async () => {
    await renderWithNote({ rows: 10, expected: 67 }, NOTE)

    expect(notes()).toEqual([NOTE])
    expect(container.textContent).not.toContain('Firestore reads')

    await renderWithNote({ rows: 10, expected: null }, NOTE)

    expect(notes()).toEqual([NOTE])
    expect(container.textContent).not.toContain('Firestore reads')
  })

  it('the streaming line still follows it, since note replaces only the read sentence', async () => {
    await renderWithNote({ streaming: true, expected: 12_000 }, NOTE)

    expect(notes()).toEqual([NOTE, 'Rows leave this tab page by page, so the export never has to fit in its memory.'])
  })

  it('the numbers, title and cancel button do not depend on note', async () => {
    await renderWithNote({ rows: 1_234, pages: 3, expected: 12_000 }, NOTE)

    expect(text('.title')).toBe('Exporting…')
    expect(text('.count')).toBe('1,234 / 12,000 rows · 3 pages')
    expect(text('button.cancel')).toBe('Cancel')
  })

  it('passing note as undefined is the same as not passing it, and the read sentence stays', async () => {
    await renderWithNote({ rows: 0, expected: 12_000 }, undefined)

    expect(notes()).toEqual([
      'No extra Firestore reads — the console already read these 12,000 documents when it ran your query.',
    ])

    await renderWithNote({ rows: 0, expected: null }, undefined)

    expect(notes()).toEqual(['No extra Firestore reads — the console already read this page when it ran your query.'])

    // The DOM does not differ by a single character either: the same as when the prop is not passed at all (render of
    // the describe above).
    for (const progress of [{ rows: 5, pages: 2, expected: 40 }, { streaming: true }, { canceling: true }]) {
      await render(progress)
      const without = container.innerHTML

      await renderWithNote(progress, undefined)

      expect(container.innerHTML).toBe(without)
    }
  })
})
