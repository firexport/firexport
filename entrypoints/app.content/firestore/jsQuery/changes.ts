// Compares the code Gemini returned with the previous code in the editor (2026-12-17, fixing from the code), so that
// only the changed lines are marked.
//
// - **Blank lines follow the previous code.** The question carries the code without its blank lines (`jsGeminiPrompt`
//   in gemini.ts), so Gemini does not know there were any. Inserted as is, every one-line fix would wipe out all blank
//   lines of the code. The blank lines between kept lines are restored from the previous code.
// - Lines are compared without leading and trailing whitespace. A line where only the indentation differs does not
//   count as changed and gets no mark (the inserted text is that of the answer). Such lines are counted separately
//   (`reindented`), because an answer to a request to fix only the indentation has to be inserted too.
// - Semicolons at line ends follow the previous code too: Gemini adds them to every line without being asked (measured
//   2026-12-17). A line that only gained one is not a changed line and keeps the text of the previous code. The
//   answer's version is used only where leaving it out would change the meaning (the next line starts with `(`, `[` and
//   the like). A semicolon the answer removed is not restored (the line may continue on the next one).
// - If fewer than half of the lines are kept, or the kept lines are less than 1/4 of the new code, **and the names used
//   do not overlap by that much either**, it is treated as new code and no lines are marked. Lines with only brackets
//   such as `}` are not counted (they are everywhere). Names are looked at as well because in short code, renaming a
//   single variable changes nearly every line (`doc` → `docRef`, measured 2026-12-17). An answer to selected lines or
//   to an error (`isFix`) is a fix as long as at least one line is kept.

/** Marks drawn in the editor. Line numbers start at 1 and are those of the new code. */
export type JsCodeMarks = {
  /** Added lines. */
  added: number[]
  /**
   * Removed lines, shown before `line` (at the very end if it is the line count of the new code + 1). In the order of
   * the previous code.
   */
  removed: { line: number; text: string }[]
}

export type JsCodeComparison = {
  /**
   * The text to put in the editor: the answer with the blank lines of the previous code restored. For new code, the
   * answer as is.
   */
  code: string
  marks: JsCodeMarks
  /**
   * Number of changed lines: for each chunk, the larger of its removed and added lines, summed up. Blank lines are not
   * counted. 0 means nothing changed.
   */
  count: number
  /**
   * Number of lines where only the indentation differs. If both this and `count` are 0, the text to insert is the same
   * as the previous code.
   */
  reindented: number
  isNew: boolean
}

type Line = { text: string; key: string /** Number of blank lines right before it. */; gap: number }

/**
 * Upper limit on the cells compared. Above it (thousands of lines on both sides) nothing is compared and the answer is
 * treated as new code.
 */
const CELL_LIMIT = 4_000_000

export function compareJsCode(before: string, answer: string, { isFix = false } = {}): JsCodeComparison {
  const a = linesOf(before)
  const b = linesOf(answer)
  const pairs = pairsOf(a, b)
  const output: string[] = []
  const numbers: number[] = []

  for (const [j, line] of b.entries()) {
    const gap = gapOf(a, b, pairs, j)

    for (let blank = 0; blank < gap; blank += 1) {
      output.push('')
    }

    output.push(textOf(a[pairs.before[j] ?? -1], line, b[j + 1]))
    numbers.push(output.length)
  }

  const marks: JsCodeMarks = { added: [], removed: [] }
  let count = 0
  let i = 0
  let j = 0

  while (i < a.length || j < b.length) {
    const at = numbers[j] ?? output.length + 1
    let removed = 0
    let added = 0

    while (i < a.length && !pairs.isKept[i]) {
      marks.removed.push({ line: at, text: a[i]?.text ?? '' })
      removed += 1
      i += 1
    }

    while (j < b.length && pairs.before[j] === -1) {
      const number = numbers[j] ?? 0

      // Blank lines between added lines are added too, so that they show as one chunk.
      for (let blank = added === 0 ? number : (numbers[j - 1] ?? 0) + 1; blank < number; blank += 1) {
        marks.added.push(blank)
      }

      marks.added.push(number)
      added += 1
      j += 1
    }

    count += Math.max(removed, added)

    // A kept line: both sides move forward together.
    if (i < a.length && j < b.length) {
      i += 1
      j += 1
    }
  }

  const kept = b.filter((line, index) => pairs.before[index] !== -1 && isMeaningful(line)).length
  const total = a.filter(isMeaningful).length
  const isKept = isFix ? kept > 0 : kept >= total / 2 && kept >= b.filter(isMeaningful).length / 4
  const isNew = total === 0 || (!isKept && !sharesNames(before, answer))

  const reindented = b.filter((line, index) => {
    const kept = a[pairs.before[index] ?? -1]

    return kept !== undefined && indentOf(kept.text) !== indentOf(line.text)
  }).length

  // New code is the answer as is: there is no reason to follow the blank lines and semicolons of the previous code.
  return count > 0 && isNew
    ? { code: answer.trim(), marks, count, reindented, isNew: true }
    : { code: output.join('\n'), marks, count, reindented, isNew: false }
}

function linesOf(code: string): Line[] {
  const lines: Line[] = []
  let gap = 0

  for (const text of code.split('\n')) {
    const trimmed = text.trimEnd()

    if (trimmed === '') {
      gap += 1
    } else {
      lines.push({ text: trimmed, key: bare(trimmed.trimStart()), gap })
      gap = 0
    }
  }

  return lines
}

/** The text without the semicolon at the end of the line. */
function bare(text: string): string {
  return text.replace(/\s*;+$/, '')
}

function indentOf(text: string): string {
  return text.slice(0, text.length - text.trimStart().length)
}

/**
 * One line of the new code. If it only adds a semicolon to the line of the previous code, the previous text is used
 * (with the indentation of the answer).
 */
function textOf(before: Line | undefined, line: Line, next: Line | undefined): string {
  const own = before?.text.trimStart()
  const isOnlySemicolon =
    own !== undefined && line.text.trimStart() !== own && line.key === own && !/^[([`+\-/*]/.test(next?.key ?? '')

  return isOnlySemicolon ? indentOf(line.text) + own : line.text
}

/** Names found in any script. Sharing them does not mean the code does the same thing. */
const COMMON_NAMES = new Set(
  (
    'const let var async await for of in if else while do return new function true false null undefined typeof try catch finally throw switch case ' +
    'break continue this class static get set db admin doc docs ref refs snap snapshot data id path collection collectionGroup listDocuments ' +
    'listCollections where orderBy limit select startAfter startAt endAt endBefore count sum average aggregate getAll exists empty size create update ' +
    'delete add batch commit FieldValue FieldPath Filter AggregateField Timestamp GeoPoint toDate toMillis console log Object Array Map Set Promise ' +
    'Date Math Number String JSON all map filter reduce forEach push sort slice entries keys values fromEntries has length key value item result results ' +
    'a b c d e i j k n x y acc error'
  ).split(' '),
)

/**
 * Whether the names used by the two codes (variables, fields, collections) overlap, by the same yardstick as the lines
 * (half of the previous, 1/4 of the new).
 */
function sharesNames(before: string, after: string): boolean {
  const a = namesOf(before)
  const b = namesOf(after)
  const shared = [...a].filter((name) => b.has(name)).length

  return shared > 0 && shared >= a.size / 2 && shared >= b.size / 4
}

function namesOf(code: string): Set<string> {
  const names = code.replace(/(^|\s)\/\/.*$/gm, '').match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? []

  return new Set(names.filter((name) => !COMMON_NAMES.has(name)))
}

function isMeaningful(line: Line): boolean {
  return /[\p{L}\p{N}]/u.test(line.key)
}

type Pairs = {
  /** For each line of the new code, the matching line of the previous code (-1 if none). */
  before: number[]
  /** For each line of the previous code, whether it is kept. */
  isKept: boolean[]
}

/** The longest common subsequence (LCS) of lines. Equal lines at the start and the end are taken off first. */
function pairsOf(a: readonly Line[], b: readonly Line[]): Pairs {
  const pairs: Pairs = { before: new Array(b.length).fill(-1), isKept: new Array(a.length).fill(false) }
  const keep = (i: number, j: number) => {
    pairs.before[j] = i
    pairs.isKept[i] = true
  }
  let head = 0

  while (head < a.length && head < b.length && a[head]?.key === b[head]?.key) {
    keep(head, head)
    head += 1
  }

  let aEnd = a.length
  let bEnd = b.length

  while (aEnd > head && bEnd > head && a[aEnd - 1]?.key === b[bEnd - 1]?.key) {
    aEnd -= 1
    bEnd -= 1
    keep(aEnd, bEnd)
  }

  const rows = aEnd - head
  const columns = bEnd - head

  if (rows === 0 || columns === 0 || rows * columns > CELL_LIMIT) {
    return pairs
  }

  const width = columns + 1
  const table = new Uint32Array((rows + 1) * width)

  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[head + i]?.key === b[head + j]?.key
          ? cell(table, (i + 1) * width + j + 1) + 1
          : Math.max(cell(table, (i + 1) * width + j), cell(table, i * width + j + 1))
    }
  }

  let i = 0
  let j = 0

  while (i < rows && j < columns) {
    if (a[head + i]?.key === b[head + j]?.key) {
      keep(head + i, head + j)
      i += 1
      j += 1
    } else if (cell(table, (i + 1) * width + j) >= cell(table, i * width + j + 1)) {
      i += 1
    } else {
      j += 1
    }
  }

  return pairs
}

function cell(table: Uint32Array, index: number): number {
  return table[index] ?? 0
}

/** Number of blank lines to put before a line of the new code. */
function gapOf(a: readonly Line[], b: readonly Line[], pairs: Pairs, j: number): number {
  const own = b[j]?.gap ?? 0
  const at = pairs.before[j] ?? -1
  const previous = j === 0 ? -1 : (pairs.before[j - 1] ?? -1)

  if (j > 0 && previous === -1) {
    // After an added line: a kept line retains the blank lines that were before it in the previous code.
    return at === -1 ? own : Math.max(own, a[at]?.gap ?? 0)
  }

  if (at !== -1) {
    // Two lines that were adjacent in the previous code too stay as they were there; if the lines between them were
    // removed, the wider of the two gaps is used.
    return at === previous + 1 ? (a[at]?.gap ?? 0) : j === 0 ? 0 : Math.max(own, a[at]?.gap ?? 0)
  }

  // A new line right after a kept line: if it replaced the line of the previous code at that spot, the blank lines
  // before that line are retained.
  const replaced = a[previous + 1]

  return replaced !== undefined && !pairs.isKept[previous + 1] ? Math.max(own, replaced.gap) : j === 0 ? 0 : own
}
