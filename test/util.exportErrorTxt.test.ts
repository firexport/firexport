/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { exportErrorTxt } from '../entrypoints/app.content/firestore/util'

// This is a characterization test. It pins the current behavior as is and is not a specification of the correct
// behavior.
//
// exportErrorTxt is the function that downloads the list of document IDs an advanced export did not find in the cache
// (noCacheIds) as firexport_error_*.txt. Paying users really receive this file, so its line-based format (two lines of
// guidance + a blank line + the list of IDs separated by line breaks) and its asymmetry with CSV (no BOM, text/plain
// without a charset) are recorded here.

const BOM = '\ufeff'

/** setup.ts replaces URL.createObjectURL with vi.fn. This reads back the Blob passed to it. */
function capturedBlob() {
  const [blob] = vi.mocked(URL.createObjectURL).mock.calls.at(-1) ?? []

  if (!(blob instanceof Blob)) {
    throw new Error('no blob captured')
  }

  return blob
}

/** Blocks a.click() and reads the download attribute back from the anchor on which click was called (mock.contexts). */
function spyClick() {
  return vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
}

function clickedDownloadName(spy: ReturnType<typeof spyClick>) {
  const anchor = spy.mock.contexts.at(-1)

  if (!(anchor instanceof HTMLAnchorElement)) {
    throw new Error('no anchor clicked')
  }

  return anchor.download
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('exportErrorTxt', () => {
  describe('body format', () => {
    it('joins two lines of guidance, a blank line and errorIds with line breaks', async () => {
      exportErrorTxt(['users/doc-a', 'users/doc-b'])

      const text = await capturedBlob().text()

      expect(text).toBe(
        [
          'Here is the list of document IDs that were likely exported as malformed data instead of complete data due to parsing failure.',
          'Please refresh and try again.',
          '',
          'users/doc-a',
          'users/doc-b',
        ].join('\n'),
      )
    })

    it('when errorIds is an empty array, a file with the two lines of guidance followed by two blank lines still goes out', async () => {
      // Even when join('\n') gives an empty string, the file is created without an early return: a file with only the
      // "refresh and try again" guidance and no IDs. Nothing here prevents it; it is only expected that callers do not
      // pass an empty array.
      exportErrorTxt([])

      const text = await capturedBlob().text()

      expect(text).toBe(
        'Here is the list of document IDs that were likely exported as malformed data instead of complete data due to parsing failure.' +
          '\n' +
          'Please refresh and try again.' +
          '\n\n',
      )
      expect(text.endsWith('\n\n')).toBe(true)
    })

    it('a line break inside an ID goes in unescaped and breaks the line-based format, while a comma is harmless', async () => {
      // The txt has the format "one line = one ID", but the IDs are only joined, without any escaping. One ID with a
      // line break splits into two lines, so a reader sees four IDs instead of three. Firestore document IDs forbid
      // only slashes, so a line break is possible in theory, but whether this path is reached in real use has not been
      // confirmed. It is pinned as a characterization only, without the known bug label.
      exportErrorTxt(['plain', 'with\nnewline', 'a,b'])

      const text = await capturedBlob().text()
      const [, idSection = ''] = text.split('\n\n')

      expect(idSection).toBe('plain\nwith\nnewline\na,b')
      expect(idSection.split('\n')).toHaveLength(4) // 3 IDs look like 4 lines
      expect(idSection.split('\n')).toContain('a,b') // a comma does not split a line
    })
  })

  describe('MIME type and BOM', () => {
    it('is text/plain and states no charset', () => {
      exportErrorTxt(['doc-a'])

      // Differs from 'text/csv;charset=utf-8' of exportToCsv.
      expect(capturedBlob().type).toBe('text/plain')
    })

    it('adds no BOM: an asymmetry, only exportToCsv adds one', async () => {
      // CSV gets UTF8_BOM because of the legacy code page problem of Windows Excel, but the guidance in this txt is
      // ASCII and the IDs mostly are too, so it goes out without a BOM. That stays the same when non-ASCII IDs are
      // mixed in.
      exportErrorTxt(['한글문서ID'])

      const text = await capturedBlob().text()

      expect(text.startsWith(BOM)).toBe(false)
      expect(text.endsWith('한글문서ID')).toBe(true)
    })
  })

  describe('file name', () => {
    it('the default file name is firexport_error_<epoch ms>.txt', () => {
      const spy = spyClick()

      exportErrorTxt(['doc-a'])

      expect(clickedDownloadName(spy)).toMatch(/^firexport_error_\d+\.txt$/)
    })

    it('an explicit filename argument is used as is, without adding an extension', () => {
      const spy = spyClick()

      exportErrorTxt(['doc-a'], 'my-errors.dat')

      expect(clickedDownloadName(spy)).toBe('my-errors.dat')
    })

    it('an empty filename is falsy, so it falls back to the default file name', () => {
      const spy = spyClick()

      exportErrorTxt(['doc-a'], '')

      expect(clickedDownloadName(spy)).toMatch(/^firexport_error_\d+\.txt$/)
    })
  })
})
