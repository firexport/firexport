/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CachedDocument } from '../entrypoints/app.content/firestore/store'

// The screen of the dialog that edits a whole document at once (edit/DocEditDialog.tsx): it fills in the current values
// in the shape of the console's 'Add document' form, counts the changes, blocks what is invalid, and states the result
// of a save. The part that clicks through the console (run.ts) is replaced; test/docEdit.run.test.ts covers it on a
// fake console.
//
// What this does not prove: the top layer, layout and colors (happy-dom does not draw what `showModal` looks like), and
// the real console.

const mocks = vi.hoisted(() => ({
  runEditOps: vi.fn(),
  trackUiView: vi.fn(),
  trackConsoleTool: vi.fn(),
}))

vi.mock('../entrypoints/app.content/firestore/edit/run', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../entrypoints/app.content/firestore/edit/run')>()),
  runEditOps: mocks.runEditOps,
}))
vi.mock('../entrypoints/app.content/views', () => ({
  trackUiView: mocks.trackUiView,
  trackConsoleTool: mocks.trackConsoleTool,
}))

const { DocEditDialog } = await import('../entrypoints/app.content/firestore/edit/DocEditDialog')
const { getDocEditDialogState, resetDocEditDialog, showDocEditRequest } = await import(
  '../entrypoints/app.content/firestore/edit/dialogStore'
)

const PREFIX = 'projects/demo/databases/(default)'

const DOCUMENT: CachedDocument = {
  fields: {
    name: { stringValue: 'kim' },
    count: { integerValue: '3' },
    meta: { mapValue: { fields: { tag: { stringValue: 'a' } } } },
    raw: { bytesValue: 'AAEC' },
  },
  createTime: null,
  updateTime: '2026-10-14T00:00:01.000000Z',
}

let root: Root
let container: HTMLDivElement

function open(document_: CachedDocument | null = DOCUMENT) {
  act(() => {
    showDocEditRequest({
      path: 'users/u1',
      databasePrefix: PREFIX,
      key: `${PREFIX}/documents/users/u1`,
      document: document_,
    })
  })
}

function dialog(): HTMLDialogElement {
  return container.querySelector('dialog.doc-edit') as HTMLDialogElement
}

function rows(): HTMLElement[] {
  return Array.from(dialog().querySelectorAll<HTMLElement>('.doc-edit-row'))
}

function rowNamed(name: string): HTMLElement {
  const row = rows().find(
    (candidate) =>
      (candidate.querySelector(':scope > .doc-edit-line .doc-edit-name input') as HTMLInputElement | null)?.value ===
      name,
  )

  if (!row) {
    throw new Error(`no row ${name}`)
  }

  return row
}

function type(input: HTMLInputElement | HTMLTextAreaElement, text: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
    setter?.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function click(element: Element | null) {
  act(() => {
    ;(element as HTMLElement).click()
  })
}

function summary(): string {
  return dialog().querySelector('.doc-edit-summary')?.textContent ?? ''
}

function saveButton(): HTMLButtonElement {
  return dialog().querySelector('.doc-edit-foot .primary') as HTMLButtonElement
}

beforeEach(() => {
  resetDocEditDialog()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root.render(<DocEditDialog />)
  })
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  resetDocEditDialog()
})

describe('DocEditDialog', () => {
  it('fills in the current values in the shape of the console form: sorted by name, existing names fixed, the type of maps and bytes locked', () => {
    open()

    expect(dialog().open).toBe(true)
    expect(mocks.trackUiView).toHaveBeenCalledWith('panel_doc_edit')
    expect(
      rows()
        .filter((row) => row.parentElement?.parentElement?.classList.contains('doc-edit-fields'))
        .map((row) => (row.querySelector('.doc-edit-name input') as HTMLInputElement).value),
    ).toEqual(['count', 'meta', 'name', 'raw'])
    expect((rowNamed('name').querySelector('.doc-edit-name input') as HTMLInputElement).disabled).toBe(true)
    expect((rowNamed('name').querySelector('textarea') as HTMLTextAreaElement).value).toBe('kim')
    expect((rowNamed('meta').querySelector(':scope > .doc-edit-line select') as HTMLSelectElement).disabled).toBe(true)
    expect((rowNamed('raw').querySelector(':scope > .doc-edit-line select') as HTMLSelectElement).disabled).toBe(true)
    expect((rowNamed('count').querySelector(':scope > .doc-edit-line select') as HTMLSelectElement).disabled).toBe(
      false,
    )
    expect(summary()).toBe('No changes yet')
    expect(saveButton().disabled).toBe(true)
  })

  it('editing a value marks its row and shows the number of writes', () => {
    open()
    type(rowNamed('name').querySelector('textarea') as HTMLTextAreaElement, 'lee')

    expect(rowNamed('name').classList.contains('is-changed')).toBe(true)
    expect(summary()).toBe('1 change · 1 write')
    expect(saveButton().disabled).toBe(false)
  })

  it('an invalid value is reported at its field and disables Save', () => {
    open()
    type(rowNamed('count').querySelector('.doc-edit-value input') as HTMLInputElement, '3.5')

    expect(rowNamed('count').querySelector('.doc-edit-problem')?.textContent).toBe(
      'Enter a whole number between -2^63 and 2^63-1',
    )
    expect(saveButton().disabled).toBe(true)
  })

  it('deleting an existing row only marks it, and it can be restored', () => {
    open()
    click(rowNamed('count').querySelector(':scope > .doc-edit-line .doc-edit-icon-button'))

    expect(rowNamed('count').classList.contains('is-deleted')).toBe(true)
    expect(summary()).toBe('1 change · 1 write')

    click(rowNamed('count').querySelector(':scope > .doc-edit-line .doc-edit-icon-button'))

    expect(rowNamed('count').classList.contains('is-deleted')).toBe(false)
    expect(summary()).toBe('No changes yet')
  })

  it('Add field: the name of a new row is typed, and an empty or duplicate name disables Save', () => {
    open()
    click(dialog().querySelector('.doc-edit-fields > .doc-edit-add'))

    const fresh = rows().at(-1) as HTMLElement
    const name = fresh.querySelector('.doc-edit-name input') as HTMLInputElement

    expect(fresh.classList.contains('is-new')).toBe(true)
    expect(name.disabled).toBe(false)
    expect(saveButton().disabled).toBe(true)

    type(name, 'name')
    expect(fresh.querySelector('.doc-edit-problem')?.textContent).toBe('This name is already used here')

    type(name, 'city')
    expect(saveButton().disabled).toBe(false)
    expect(summary()).toBe('1 change · 1 write')
  })

  it('Save: passes the planned operations to the run, and when all are done closes and sends one result event', async () => {
    mocks.runEditOps.mockResolvedValue({ outcome: 'saved', done: 1 })
    open()
    type(rowNamed('name').querySelector('textarea') as HTMLTextAreaElement, 'lee')

    await act(async () => {
      saveButton().click()
    })

    expect(mocks.runEditOps).toHaveBeenCalledWith(
      expect.objectContaining({
        ops: [{ type: 'edit', path: ['name'], value: { kind: 'string', text: 'lee' } }],
        baseUpdateTime: '2026-10-14T00:00:01.000000Z',
        databasePrefix: PREFIX,
      }),
    )
    expect(getDocEditDialogState().request).toBeNull()
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_edit',
      expect.objectContaining({
        screen: 'firestore_panel',
        outcome: 'saved',
        count_writes: 1,
        count_done: 1,
        count_fields: 1,
      }),
    )
    // No path, name or value is sent.
    expect(JSON.stringify(mocks.trackConsoleTool.mock.calls)).not.toMatch(/users|lee|name/)
  })

  it('when it stops, says how many were written, where it stopped and why, and does not close', async () => {
    mocks.runEditOps.mockResolvedValue({
      outcome: 'failed',
      done: 0,
      failure: 'rejected',
      detail: 'property path is longer than 1500 bytes.',
      op: { type: 'edit', path: ['name'], value: { kind: 'string', text: 'lee' } },
      updateTime: '2026-10-14T00:00:01.000000Z',
    })
    open()
    type(rowNamed('name').querySelector('textarea') as HTMLTextAreaElement, 'lee')

    await act(async () => {
      saveButton().click()
    })

    const notice = dialog().querySelector('.doc-edit-stopped')?.textContent ?? ''

    expect(getDocEditDialogState().request).not.toBeNull()
    expect(notice).toContain('Stopped before saving any of the 1 changes. Nothing was saved.')
    expect(notice).toContain('Stopped at: name')
    expect(notice).toContain('The console rejected this change:')
    expect(notice).toContain('property path is longer than 1500 bytes.')
    expect(mocks.trackConsoleTool).toHaveBeenCalledWith(
      'doc_edit',
      expect.objectContaining({ outcome: 'failed', failure_reason: 'rejected' }),
    )
    expect(JSON.stringify(mocks.trackConsoleTool.mock.calls)).not.toContain('1500 bytes')
    // A rejection would be rejected again if the same value were sent again, so it does not continue.
    expect(dialog().querySelectorAll('.doc-edit-stopped .text-button')).toHaveLength(1)
  })

  it('a stop where the console could not be clicked shows where as a code, and the rest is saved by continuing from the version at the stop', async () => {
    const editName = { type: 'edit', path: ['name'], value: { kind: 'string', text: 'lee' } }
    mocks.runEditOps
      .mockResolvedValueOnce({
        outcome: 'failed',
        done: 1,
        failure: 'no_button',
        detail: 'edit',
        op: editName,
        updateTime: '2026-10-14T00:00:02.000000Z',
      })
      .mockResolvedValueOnce({ outcome: 'saved', done: 1 })
    open()
    type(rowNamed('count').querySelector('.doc-edit-value input') as HTMLInputElement, '4')
    type(rowNamed('name').querySelector('textarea') as HTMLTextAreaElement, 'lee')

    await act(async () => {
      saveButton().click()
    })

    const notice = dialog().querySelector('.doc-edit-stopped') as HTMLElement

    expect(notice.textContent).toContain('Stopped after 1 of 2 changes.')
    expect(notice.textContent).toContain('edit')
    expect(notice.textContent).toContain('(no_button)')

    const resume = notice.querySelector('.text-button') as HTMLButtonElement

    expect(resume.textContent).toBe('Continue with the remaining change')

    await act(async () => {
      resume.click()
    })

    expect(mocks.runEditOps).toHaveBeenLastCalledWith(
      expect.objectContaining({ ops: [editName], baseUpdateTime: '2026-10-14T00:00:02.000000Z' }),
    )
    expect(getDocEditDialogState().request).toBeNull()
    expect(mocks.trackConsoleTool).toHaveBeenLastCalledWith(
      'doc_edit',
      expect.objectContaining({ outcome: 'saved', count_writes: 1, count_done: 1, continued: true }),
    )
  })

  it('does not close on Esc when there are edits, while × and Cancel do close it', () => {
    open()
    type(rowNamed('name').querySelector('textarea') as HTMLTextAreaElement, 'lee')

    act(() => {
      dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(getDocEditDialogState().request).not.toBeNull()

    click(dialog().querySelector('.doc-edit-close'))
    expect(getDocEditDialogState().request).toBeNull()
  })

  it('says to refresh when the document is not in the cache, with no editor', () => {
    open(null)

    expect(dialog().querySelector('.doc-edit-notice')?.textContent).toBe(
      "Firexport hasn't received this document yet. Refresh the page, then open it again.",
    )
    expect(rows()).toEqual([])
  })
})
