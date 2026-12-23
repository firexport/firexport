/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isTypableSegment, submitConsolePath } from '../entrypoints/app.content/firestore/pathEditor'
import { mountFakePathEditor } from './helpers/consolePathEditor'

// The way in through the console's **'Edit path'** (2026-10-06, POC). **This is a regression test.**
//
// What the measurement of 2026-10-06 settled:
// - Clicking the pencil creates the input field **synchronously**. If the click, the fill and the submit happen in one
//   task, the field is never painted; with even one setTimeout in between, it is visible for 130ms in place of the
//   breadcrumb. So if it is not synchronous, we give up instead of waiting.
// - Without an `input` event Angular cannot read the value, and `form.submit()` bypasses Angular and does a **full page
//   reload**.
// - The field takes the text literally (no decoding, trimming or quotes). Only line breaks are removed by
//   `<input type=text>`, which leads to a different document.

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('submitConsolePath', () => {
  it('clicks the pencil, fills in the path and submits: once, with the literal text', () => {
    const editor = mountFakePathEditor()

    expect(submitConsolePath(['users', 'u999'])).toBe(true)
    expect(editor.submitted).toEqual(['/users/u999'])
    expect(editor.input()).toBeNull()
  })

  it('is synchronous: already submitted when it returns (no chance for the field to be painted)', () => {
    const editor = mountFakePathEditor()

    submitConsolePath(['users', 'u999'])

    // Look right away, without await. If this is empty, the task was yielded somewhere, and then the field gets
    // painted.
    expect(editor.submitted).toEqual(['/users/u999'])
  })

  it('uses requestSubmit(), not form.submit(): submit() does a full page reload of the current document', () => {
    mountFakePathEditor()
    const nativeSubmit = vi.spyOn(HTMLFormElement.prototype, 'submit')

    submitConsolePath(['users', 'u999'])

    expect(nativeSubmit).not.toHaveBeenCalled()
  })

  it('fires an input event: without it the console goes to the prefilled current path', () => {
    const editor = mountFakePathEditor({ current: '/users/u1' })

    submitConsolePath(['users', 'u999'])

    // The imitation takes the value only from an input event (like Angular). Without the event, '/users/u1' would be
    // submitted.
    expect(editor.submitted).toEqual(['/users/u999'])
  })

  it('does not encode the ID: the field decodes neither percent signs nor quotes', () => {
    const editor = mountFakePathEditor()

    submitConsolePath(['fx_idshapes', ' 186'])
    submitConsolePath(['fx_idshapes', '{a: 1}'])
    submitConsolePath(['fx_idshapes', '가나다 %20'])

    expect(editor.submitted).toEqual(['/fx_idshapes/ 186', '/fx_idshapes/{a: 1}', '/fx_idshapes/가나다 %20'])
  })

  it('fills in the whole path for a subcollection too', () => {
    const editor = mountFakePathEditor()

    submitConsolePath(['fx_parent', 'pa', 'fx_group', 'pa_g1'])

    expect(editor.submitted).toEqual(['/fx_parent/pa/fx_group/pa_g1'])
  })

  it('does nothing and returns false without a pencil (not the Panel view)', () => {
    expect(submitConsolePath(['users', 'u999'])).toBe(false)
  })

  it('returns false without waiting when the field does not appear synchronously: waiting would let it be painted', async () => {
    const editor = mountFakePathEditor({ opens: 'later' })

    expect(submitConsolePath(['users', 'u999'])).toBe(false)

    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(editor.submitted).toEqual([])
  })

  it('does not even click for an ID with a line break: the field would remove it and go to another document (`ab`)', () => {
    const editor = mountFakePathEditor()
    const click = vi.fn()
    editor.button()?.addEventListener('click', click)

    expect(submitConsolePath(['fx_idshapes', 'a\nb'])).toBe(false)
    expect(submitConsolePath(['fx_idshapes', 'a\rb'])).toBe(false)
    expect(click).not.toHaveBeenCalled()
    expect(editor.submitted).toEqual([])
  })

  it('closes without submitting when the field changes the text', () => {
    const editor = mountFakePathEditor()
    const button = editor.button()

    // When the console creates the field, swap in one that normalizes its value (imitating the day it cleans up
    // something other than line breaks).
    button?.addEventListener('click', () => {
      const input = editor.input()

      if (input) {
        Object.defineProperty(input, 'value', {
          configurable: true,
          get: () => '/users/trimmed',
          set: () => {},
        })
      }
    })

    expect(submitConsolePath(['users', 'u999'])).toBe(false)
    expect(editor.submitted).toEqual([])
    expect(editor.input()).toBeNull()
    expect(editor.button()).not.toBeNull()
  })

  it('uses the open field when the user already has the path editor open: there is no pencil then', () => {
    const editor = mountFakePathEditor()
    editor.button()?.click()
    expect(editor.button()).toBeNull()

    expect(submitConsolePath(['users', 'u999'])).toBe(true)
    expect(editor.submitted).toEqual(['/users/u999'])
  })

  it('restores the scroll position moved by the focus the console gave the field', () => {
    const scroller = document.createElement('main')
    document.body.append(scroller)
    scroller.scrollTop = 472

    mountFakePathEditor({ parent: scroller })
    // Imitates the console: when the field is off screen, focus() scrolls its ancestor up (measured 472 → 415).
    scroller.querySelector('button.crumb-mode-edit-button')?.addEventListener('click', () => {
      scroller.scrollTop = 415
    })

    submitConsolePath(['users', 'u999'])

    expect(scroller.scrollTop).toBe(472)
  })
})

describe('isTypableSegment', () => {
  it('segments the field drops or splits cannot be typed', () => {
    for (const segment of ['', '.', '..', 'a/b', 'a\nb', 'a\rb']) {
      expect(isTypableSegment(segment)).toBe(false)
    }
  })

  it('types everything else literally, including surrounding spaces, NBSP, tabs, percent signs and quotes', () => {
    for (const segment of [' 186', '186 ', ' ', 'a\tb', '50%', '`a.b`', 'a.b', '...', '가나다']) {
      expect(isTypableSegment(segment)).toBe(true)
    }
  })
})
