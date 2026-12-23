import {
  FIELD_TYPES,
  collectionIdOfShape,
  collectionShapeOf,
  isSometimesMissing,
  parentFieldPath,
  typesOfCodes,
} from './shape'
import type { FieldType } from './shape'
import { hasKnownChildren, hasNoDocuments } from './store'
import type { StoredSchema } from './store'

// The **structure lines** included in the question (2026-12-16, script stage 4). The script's Gemini field
// (`jsGeminiPrompt` in jsQuery/gemini.ts) puts them after the rules and before the current code.
//
//   Structure of this database … (header line, in the console's language)
//   - users: name(string), age(integer|double), address(map), address.city(string)
//   - users/{id}/orders: total(double), user(reference → users), items(array), items[].sku(string)
//   - logs
//   - specialties (no documents, only subcollections)
//   - specialties/{id}/workers: name(string)
//   - Collection groups with unknown paths: events, audits
//   - members: age(integer, missing in some documents), deleted(boolean, missing in some documents), name(string)
//   - stores: staff(map, keys are values, e.g. Seoul, Busan, Daegu), staff.{key}(integer)
//
// - One line per collection. Fields are in path order (a parent, then the fields inside it), types are joined with `|`,
//   and a reference has the path shape of the collection it points to after an arrow. If the fields are unknown, only
//   the path. A collection that has no documents and only subcollections gets those words instead of fields
//   (2026-12-17: without them, Gemini looped over the parents with `get()` and the result was empty. It pairs with
//   `listDocuments()` in the rule lines; jsQuery/gemini.ts). There are no blank lines and no backticks (for the same
//   reason as in quickQuery/question.ts: if the user's line is rendered as a code block, its text differs from the
//   question and the answer cannot be found).
// - **The console renders the user's line as Markdown** (measured in the dev browser 2026-12-16: it becomes a list, and
//   `tags[](integer)` becomes an empty link, so `integer` disappeared). The answer is looked for after the line that
//   has the same letters and digits as the question (`findGeminiAnswer` in consoleGemini.ts), so if rendering removes
//   characters, the answer is never found. That is why the type of an array element is written with a space, as in
//   `items[] (map)`, and paths and names that could become a link, HTML, a character reference or a numbered list
//   (`](`, `<`, `&`, `1. `) are not included.
// - Order: the ones to include first (the collection that is open, the collections named in the request), then the rest
//   from the most recently seen. Groups with unknown paths are one line at the very end.
// - If the total, including the header line, is over `SCHEMA_PROMPT_LIMIT` characters, lines are dropped from the end
//   (2026-12-16: even with a question of 99,087 characters it wrote correct code).
// - **Fields missing in some documents** (2026-12-18, the `?` of the store) say so. Gemini did not know that where and
//   orderBy leave out documents without the field, and gave 2 people instead of 17 with
//   `where('deleted', '==', false)`. It pairs with the rule lines (jsQuery/gemini.ts).
// - **Maps whose keys are values** (2026-12-18, `staff: { Seoul: 3, Busan: 2 }`): if the keys differ from document to
//   document (more than three keys below it, all missing in some documents) or there are very many, those keys are
//   folded into one `{key}` line and the map shows a few keys as examples. When each key was included as a field,
//   Gemini added up only the keys it had seen (just Seoul and Busan; the correct answer covers seven regions).

export const SCHEMA_PROMPT_LIMIT = 100_000

export type SchemaPromptWords = {
  /**
   * The header line: the shape of the lines, that `{id}` stands for a document ID, and that this was seen in a few
   * documents.
   */
  structure: string
  /** The text of the line for collection groups with unknown paths. `ids` is the IDs joined with commas. */
  groups: (ids: string) => string
  /** The words added to the line of a collection that has no documents and only subcollections. */
  noDocuments: string
  /** The words added after the type of a field that is missing in some documents. */
  missing: string
  /** The words added to a map whose keys are values. `keys` is a few example keys joined with commas. */
  keyedMap: (keys: string) => string
}

export type SchemaPrompt = {
  /** The header line and the collection lines. An empty array if there is nothing to include. */
  lines: string[]
  /** The number of collection lines included (a range in analytics). */
  collections: number
}

/**
 * Structure → the lines of the question. `first` is the path shapes of the collections to include first
 * (`orderedShapes`).
 */
export function schemaPrompt(
  schema: StoredSchema,
  {
    first = [],
    words,
    limit = SCHEMA_PROMPT_LIMIT,
  }: { first?: readonly string[]; words: SchemaPromptWords; limit?: number },
): SchemaPrompt {
  const shapes = orderedShapes(schema, first)
  const collectionLines: string[] = []

  for (const shape of shapes) {
    const line = collectionLine(schema, shape, words)

    if (line !== null) {
      collectionLines.push(line)
    }
  }

  const knownIds = new Set(Object.keys(schema.c).map(collectionIdOfShape))
  const groups = Object.keys(schema.g ?? {})
    .filter((id) => !knownIds.has(id) && isPlainForGemini(id))
    .sort()
  const tail = groups.length > 0 ? [`- ${words.groups(groups.join(', '))}`] : []

  if (collectionLines.length === 0 && tail.length === 0) {
    return { lines: [], collections: 0 }
  }

  const lines = [words.structure]
  let size = words.structure.length
  let collections = 0

  for (const line of collectionLines) {
    size += 1 + line.length

    if (size > limit) {
      return { lines, collections }
    }

    lines.push(line)
    collections += 1
  }

  for (const line of tail) {
    if (size + 1 + line.length <= limit) {
      lines.push(line)
    }
  }

  return { lines, collections }
}

/**
 * Whether the text can be included as it is: no backtick (code), `](` (link), `<` (HTML) or `&` (character reference).
 * These are what the console removes or changes when it renders Markdown.
 */
function isPlainForGemini(text: string): boolean {
  return !/[`<&]|\]\(/.test(text)
}

/**
 * Text at the start of a list line that would be rendered as a numbered list (`1. `, `2) `), making the number
 * disappear.
 */
const ORDERED_LIST_START = /^\d+[.)](\s|$)/

/**
 * The key slot of a map: the name that folds the fields below a map whose keys are values into one line
 * (`staff.{key}`).
 */
export const KEY_SLOT = '{key}'

/**
 * A map whose keys are folded: it has more keys below it than this and all of them are missing in some documents, or
 */
const KEYED_MAP_MIN_KEYS = 3
/** it has more keys below it than this. */
const KEYED_MAP_MANY_KEYS = 30
/** How many keys are shown as examples on a map whose keys are values. */
const KEYED_MAP_EXAMPLES = 5

/** One field included in a line. */
type PromptField = { types: FieldType[]; missing: boolean; ref?: string; keys?: string[] }

/**
 * Folds maps whose keys are values: for a map that has more than `KEYED_MAP_MIN_KEYS` keys below it, all missing in
 * some documents (keys that differ per document), or more than `KEYED_MAP_MANY_KEYS`, the fields below it are merged
 * into `map.{key}…` (types are the union; whether each key is present is dropped). The folded map gets example keys. A
 * map inside a map is folded the same way (`a.{key}.{key}`).
 */
function foldKeyedMaps(fields: Map<string, PromptField>): Map<string, PromptField> {
  for (let round = 0; round < 4; round += 1) {
    const children = new Map<string, string[]>()

    for (const path of fields.keys()) {
      const parent = parentFieldPath(path)

      if (parent !== null && parent !== '' && fields.get(parent)?.types.includes('map') === true) {
        const list = children.get(parent) ?? []

        list.push(path)
        children.set(parent, list)
      }
    }

    const keyed = Array.from(children).find(
      ([map, paths]) =>
        !map.endsWith(`.${KEY_SLOT}`) &&
        ((paths.length > KEYED_MAP_MIN_KEYS && paths.every((path) => fields.get(path)?.missing === true)) ||
          paths.length > KEYED_MAP_MANY_KEYS),
    )

    if (keyed === undefined) {
      return fields
    }

    const [map, paths] = keyed
    const folded = new Map<string, PromptField>()
    const prefixes = paths.map((path) => ({ path, prefix: `${path}.`, key: path.slice(map.length + 1) }))
    const slot = `${map}.${KEY_SLOT}`

    for (const [path, field] of fields) {
      const under = prefixes.find((item) => path === item.path || path.startsWith(item.prefix))

      if (under === undefined) {
        folded.set(path, path === map ? { ...field, keys: prefixes.map((item) => item.key) } : field)
        continue
      }

      const renamed = slot + path.slice(under.path.length)
      const known = folded.get(renamed)

      folded.set(
        renamed,
        known === undefined
          ? { types: field.types, missing: renamed === slot ? false : field.missing }
          : {
              types: [...new Set([...known.types, ...field.types])],
              missing: renamed === slot ? false : known.missing || field.missing,
            },
      )
    }

    fields = folded
  }

  return fields
}

/** The line of one collection. A path that cannot be included as it is is left out (null). */
function collectionLine(schema: StoredSchema, shape: string, words: SchemaPromptWords): string | null {
  if (!isPlainForGemini(shape) || ORDERED_LIST_START.test(shape)) {
    return null
  }

  const collection = schema.c[shape]

  if (collection !== undefined && hasNoDocuments(collection) && hasKnownChildren(schema, shape)) {
    return `- ${shape} (${words.noDocuments})`
  }

  const stored = new Map<string, PromptField>()

  for (const [path, field] of Object.entries(collection?.f ?? {})) {
    const types = typesOfCodes(field[0])

    if (!isPlainForGemini(path) || types.length === 0) {
      continue
    }

    stored.set(path, {
      types,
      missing: isSometimesMissing(field[0]),
      ...(field[2] !== undefined && isPlainForGemini(field[2]) ? { ref: field[2] } : {}),
    })
  }

  const fields = foldKeyedMaps(stored)
  const parts = Array.from(fields.keys())
    .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
    .map((path) => {
      const field = fields.get(path) as PromptField
      const types = FIELD_TYPES.filter((type) => field.types.includes(type))
      const ref = types.includes('reference') && field.ref !== undefined ? ` → ${field.ref}` : ''
      const notes = [
        ...(field.keys !== undefined
          ? [
              words.keyedMap(
                field.keys.slice(0, KEYED_MAP_EXAMPLES).join(', ') +
                  (field.keys.length > KEYED_MAP_EXAMPLES ? ' …' : ''),
              ),
            ]
          : []),
        ...(field.missing ? [words.missing] : []),
      ]
      // `items[](map)` is an empty link in Markdown, so a space is added.
      const gap = path.endsWith(']') ? ' ' : ''

      return `${path}${gap}(${types.join('|')}${ref}${notes.map((note) => `, ${note}`).join('')})`
    })

  return parts.length === 0 ? `- ${shape}` : `- ${shape}: ${parts.join(', ')}`
}

/**
 * The order to include them: `first` (only those that exist, in the given order), then the rest from the most recently
 * seen (in path order when equal).
 */
export function orderedShapes(schema: StoredSchema, first: readonly string[]): string[] {
  const rest = Object.keys(schema.c).sort(
    (x, y) => (schema.c[y]?.s ?? 0) - (schema.c[x]?.s ?? 0) || (x < y ? -1 : x > y ? 1 : 0),
  )

  return [...new Set([...first.filter((shape) => schema.c[shape] !== undefined), ...rest])]
}

/**
 * The collections to include first: the collection that is open (a path, for example `users/u1/orders`), and the
 * collections whose ID appears as a word in the request (from the most recently seen). These are path shapes.
 */
export function firstShapes(
  schema: StoredSchema,
  { entered, request }: { entered: string | null; request: string },
): string[] {
  const shapes: string[] = []
  const enteredShape = entered === null || entered === '' ? null : collectionShapeOf(entered)

  if (enteredShape !== null) {
    shapes.push(enteredShape)
  }

  const asked = request.toLowerCase()

  for (const shape of orderedShapes(schema, [])) {
    const id = collectionIdOfShape(shape).toLowerCase()

    if (id.length >= 2 && hasWord(asked, id)) {
      shapes.push(shape)
    }
  }

  return [...new Set(shapes)]
}

/**
 * Whether `word` appears in `text` as a word: it is not next to a Latin letter, a digit or `_`. Hangul, kana and Han
 * characters do not count as part of the word, because in Korean a particle is attached directly to it (`users`
 * followed by the particle for "from").
 */
function hasWord(text: string, word: string): boolean {
  let from = 0

  while (from <= text.length - word.length) {
    const at = text.indexOf(word, from)

    if (at === -1) {
      return false
    }

    const before = text.charAt(at - 1)
    const after = text.charAt(at + word.length)

    if (!isWordChar(before) && !isWordChar(after)) {
      return true
    }

    from = at + 1
  }

  return false
}

function isWordChar(ch: string): boolean {
  return /^[A-Za-z0-9_]$/.test(ch)
}
