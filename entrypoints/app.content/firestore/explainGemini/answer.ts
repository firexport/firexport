import { pickScript, scriptEndOf } from '../jsQuery/gemini'
import { codeText } from '../quickQuery/consoleGemini'
import type { ExplainSurface } from './question'

// Reads Gemini's answer to the query explain question (2026-12-19). The answer, which the console renders from Markdown
// (`.helios-response`), is read block by block.
//
// - Text outside code blocks → paragraphs of the explain box (one per block: a paragraph, a list item, a heading).
// - One code block → "Fix it this way". For a script it is the block that is a finished script (`pickScript` in
//   jsQuery/gemini.ts); for the query editor, the first block. The query builder does not ask for a fixed query, so it
//   is not read there.
// - Index JSON (`{"indexes":[…]}`) → index rows (checked by indexPlan.ts). It comes either in a code block or attached
//   to the end of a paragraph; in both cases only the JSON is cut out, and the remaining text is a paragraph.
// - Citation marks in paragraphs (such as `[1]` before the final period) are removed: the console's Gemini writes them
//   as text and there is no list of sources (measured 2026-12-19).
//
// The console does not finish the answer for a long time (20-40 seconds) after it has been fully written (see the
// header comment of consoleGemini.ts). So this also returns **whether it looks fully written** (`isComplete`): the last
// block ends like a sentence (period, question mark, exclamation mark), or is finished code (an outermost `return`,
// `scriptEndOf`; for the editor, all brackets closed), or is a closed index JSON.

export type ExplainAnswer = Readonly<{
  /** The text outside code blocks, one entry per block. Index JSON is taken out. */
  paragraphs: readonly string[]
  /** The fixed code or query. null if there is none. */
  code: string | null
  /** The text of the index JSON. null if there is none. */
  index: string | null
  /** Whether it looks fully written (see the header comment). */
  isComplete: boolean
}>

/** A code block as the console renders it. Same as `CODE_BLOCK` in quickQuery/consoleGemini.ts. */
const CODE_BLOCK = '.fire-code-block'
/**
 * The blocks of the answer. Blocks that contain another block are skipped, so only the innermost ones are read (same as
 * `blockText` in consoleGemini.ts).
 */
const BLOCKS = `p, li, h1, h2, h3, h4, h5, h6, pre, ${CODE_BLOCK}`

/**
 * Whether the sentence has ended: a period, question mark or exclamation mark (closing quotes or brackets may follow).
 */
const SENTENCE_END = /[.!?。！？…][)\]"'”’」』]*$/u

type Piece = { isCode: boolean; text: string }

export function readExplainAnswer(response: HTMLElement, surface: ExplainSurface): ExplainAnswer {
  const blocks = Array.from(response.querySelectorAll(BLOCKS)).filter(
    (block) => block.querySelector(`p, li, pre, ${CODE_BLOCK}`) === null,
  )
  const pieces: Piece[] =
    blocks.length === 0
      ? [{ isCode: false, text: response.textContent ?? '' }]
      : blocks.map((block) =>
          block.matches(CODE_BLOCK)
            ? { isCode: true, text: codeText(block) }
            : { isCode: false, text: block.textContent ?? '' },
        )
  const paragraphs: string[] = []
  const codes: string[] = []
  let index: string | null = null
  let isIndexClosed = true
  let isLastDone = false

  for (const piece of pieces) {
    const text = piece.isCode ? piece.text.replace(/^(?:[ \t]*\n)+/, '').trimEnd() : withoutCitations(flat(piece.text))

    if (text === '') {
      continue
    }

    const found: IndexJson | null = index === null ? indexJsonIn(text) : null
    const rest = found === null ? text : found.rest

    if (found !== null) {
      index = found.json
      isIndexClosed = found.isClosed
    }

    if (rest.trim() === '') {
      isLastDone = found?.isClosed ?? false
      continue
    }

    if (piece.isCode) {
      codes.push(rest)
      isLastDone = surface === 'script' ? scriptEndOf(rest) !== 'open' : isBalanced(rest)
    } else {
      paragraphs.push(rest.trim())
      isLastDone = (found?.isClosed && found.isAtEnd) || SENTENCE_END.test(rest.trim())
    }
  }

  const code = surface === 'script' ? pickScript(codes) : surface === 'editor' ? (codes[0] ?? '') : ''

  return {
    paragraphs,
    code: code === '' ? null : code,
    index,
    isComplete: (paragraphs.length > 0 || code !== '' || index !== null) && isLastDone && isIndexClosed,
  }
}

/**
 * The answer as a single string, compared to see whether what was read has changed. Empty if there is nothing (no
 * answer yet).
 */
export function explainAnswerKey(answer: ExplainAnswer): string {
  return answer.paragraphs.length === 0 && answer.code === null && answer.index === null
    ? ''
    : JSON.stringify([answer.paragraphs, answer.code, answer.index])
}

function flat(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Citation marks: `[1]`, `[1, 2]`, `[1][2]` and the whitespace before them. One attached directly to a letter, a digit,
 * `]` or `)` is code (`docs[1]`) and is left alone.
 */
const CITATION = /(\s*)((?:\[\d+(?:\s*,\s*\d+)*\])+)/g

function withoutCitations(text: string): string {
  return text
    .replace(CITATION, (all: string, space: string, _marks: string, at: number, whole: string) =>
      space === '' && /[\w$\])]/.test(whole[at - 1] ?? '') ? all : '',
    )
    .trim()
}

/**
 * The index JSON inside a text: from `{"indexes"` to the matching `}` (brackets inside strings are not counted). If the
 * match has not arrived yet (still being written), it runs to the end and `isClosed` is false. `rest` is the text
 * without it; `isAtEnd` means there is no text after the JSON.
 */
type IndexJson = { json: string; rest: string; isClosed: boolean; isAtEnd: boolean }

function indexJsonIn(text: string): IndexJson | null {
  const start = text.search(/\{\s*"indexes"\s*:/)

  if (start < 0) {
    return null
  }

  let depth = 0
  let inString = false
  let end = -1

  for (let at = start; at < text.length; at += 1) {
    const char = text[at]

    if (inString) {
      if (char === '\\') {
        at += 1
      } else if (char === '"') {
        inString = false
      }
    } else if (char === '"') {
      inString = true
    } else if (char === '{' || char === '[') {
      depth += 1
    } else if (char === '}' || char === ']') {
      depth -= 1

      if (depth === 0) {
        end = at + 1
        break
      }
    }
  }

  const json = text.slice(start, end < 0 ? text.length : end)
  const after = end < 0 ? '' : text.slice(end)

  return {
    json,
    rest: `${text.slice(0, start)}${after}`.replace(/[ \t]+\n/g, '\n'),
    isClosed: end >= 0,
    isAtEnd: after.trim() === '',
  }
}

/**
 * Whether all brackets are closed: tells whether the fixed query of the query editor (pipeline JS or MQL) has fully
 * arrived. The insides of strings are not counted.
 */
function isBalanced(code: string): boolean {
  const open: string[] = []
  let quote: string | null = null

  for (let at = 0; at < code.length; at += 1) {
    const char = code[at] ?? ''

    if (quote !== null) {
      if (char === '\\') {
        at += 1
      } else if (char === quote) {
        quote = null
      }
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
    } else if (char === '(' || char === '[' || char === '{') {
      open.push(char)
    } else if (char === ')' || char === ']' || char === '}') {
      const last = open.pop()

      if (last === undefined || '([{'.indexOf(last) !== ')]}'.indexOf(char)) {
        return false
      }
    }
  }

  return open.length === 0 && quote === null
}
