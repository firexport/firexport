import { MAX_IMPORT_FILE_BYTES, parseImportFile } from './parse'
import type { ImportParseOptions, ParsedFile } from './parse'

// Where the text to import came from (2026-10-13: typed text is accepted, not only files). It is a picked or dropped
// file, or text pasted into the dialog's field. Both surfaces (Firestore, Authentication) read it the same way: check
// the size, get the text, and build rows with parse.ts.
//
// **Pasted text has no name**, so its format is decided by content alone (an empty name for `parseImportFile` in
// parse.ts: if the first character is `[` it is a JSON array, if it is `{` a single JSON object is tried first and then
// JSON Lines, and anything else is CSV). The UI shows "Pasted text" in place of the file name (`importSourceName` is
// null).

/**
 * One thing to import. A file is one the user picked or dropped; text is the value of the field at the moment the user
 * pressed "Read" after pasting (FileSection.tsx).
 */
export type ImportSource = { kind: 'file'; file: File } | { kind: 'text'; text: string }

/** The name to show on screen: the file's name, or null for pasted text. */
export function importSourceName(source: ImportSource): string | null {
  return source.kind === 'file' ? source.file.name : null
}

/**
 * Whether it exceeds the limit (`MAX_IMPORT_FILE_BYTES`). A file is measured by its size, pasted text by its **UTF-8
 * bytes**, the same number as if the text had been saved to a file and picked. The string length filters first: one
 * UTF-16 unit is 1 to 3 bytes in UTF-8 (a surrogate pair of two units is 4 bytes), so if it is certainly over or
 * certainly under, nothing is counted. `limit` is a parameter so that tests can use a small number.
 */
export function isImportSourceTooLarge(source: ImportSource, limit = MAX_IMPORT_FILE_BYTES): boolean {
  if (source.kind === 'file') {
    return source.file.size > limit
  }

  const { text } = source

  if (text.length > limit) {
    return true
  }

  if (text.length * 3 <= limit) {
    return false
  }

  return new TextEncoder().encode(text).byteLength > limit
}

/**
 * A source to rows. For a file the extension of its name decides first, for pasted text the content alone decides the
 * format (see the header comment). Throws like parse.ts if it cannot be read.
 */
export async function parseImportSource(source: ImportSource, options: ImportParseOptions = {}): Promise<ParsedFile> {
  if (source.kind === 'file') {
    return parseImportFile(await source.file.text(), source.file.name, options)
  }

  return parseImportFile(source.text, '', options)
}
