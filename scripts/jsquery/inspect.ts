// Value → log text. The shape is the one Node's `util.inspect` draws, which users are familiar with.
//
// The npm `util` in the bundle does not know Map, Set, bigint, Symbol or Promise and draws them as `{}`. Scripts that
// collect into a Map and print it are common, so we have our own. This file knows nothing about Firestore: the caller
// passes the text for documents, timestamps and errors through `describe` (logText.ts).

import { cleanStackText } from './stack'

export type InspectOptions = {
  /** How many levels to open. null means all the way. */
  depth?: number | null
  maxArrayLength?: number | null
  maxStringLength?: number | null
  /** The width of one line. */
  breakLength?: number
  /** The text (`text`) or value (`as`) that replaces this value. Without one, it is drawn as an ordinary value. */
  describe?: (value: object) => { text: string } | { as: unknown } | undefined
}

const DEPTH = 2
const ARRAY_LIMIT = 100
const STRING_LIMIT = 10_000
const BYTES_LIMIT = 50
const WIDTH = 76
/**
 * The limit on the characters one value may use. When `depth: null` opens a value that points to the same object many
 * times, the text grows several times over.
 */
const TEXT_LIMIT = 1_000_000

type Context = {
  depth: number
  maxArray: number
  maxString: number
  width: number
  describe: NonNullable<InspectOptions['describe']>
  /** The ancestors of the value being drawn. Only meeting an ancestor again is a cycle. */
  ancestors: object[]
  /** The depth of the last opened object. Beyond three levels, the text is split into lines. */
  deepest: number
  left: number
}

export function inspect(value: unknown, options: InspectOptions = {}): string {
  return format(value, 0, {
    depth: limitOf(options.depth, DEPTH),
    maxArray: limitOf(options.maxArrayLength, ARRAY_LIMIT),
    maxString: limitOf(options.maxStringLength, STRING_LIMIT),
    width: limitOf(options.breakLength, WIDTH),
    describe: options.describe ?? (() => undefined),
    ancestors: [],
    deepest: 0,
    left: TEXT_LIMIT,
  })
}

function limitOf(option: unknown, fallback: number): number {
  if (option === null) {
    return Number.POSITIVE_INFINITY
  }

  return typeof option === 'number' && option >= 0 ? option : fallback
}

function format(value: unknown, level: number, ctx: Context): string {
  if (ctx.left <= 0) {
    return '…'
  }

  let text: string

  try {
    text =
      typeof value === 'string' ? quoted(value, ctx) : (primitiveText(value) ?? objectText(value as object, level, ctx))
  } catch {
    // INFO: One throwing getter or Proxy must not lose the rest of the line.
    text = '[…]'
  }

  ctx.left -= text.length

  return text
}

/** The text of a value that is not an object, function or string. Otherwise null. */
function primitiveText(value: unknown): string | null {
  switch (typeof value) {
    case 'number':
      return Object.is(value, -0) ? '-0' : String(value)
    case 'bigint':
      return `${value}n`
    case 'object':
      return value === null ? 'null' : null
    case 'function':
      return null
    default:
      return String(value)
  }
}

const ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f', '\v': '\\v' }

/** A quoted string. If it contains a single quote, it is wrapped in double quotes. */
function quoted(raw: string, ctx: Context): string {
  const value = cleanStackText(raw)
  const shown = value.slice(0, ctx.maxString)
  const rest = value.length - shown.length
  const quote = !shown.includes("'") ? "'" : !shown.includes('"') ? '"' : !/[`$]/.test(shown) ? '`' : "'"
  // biome-ignore lint/suspicious/noControlCharactersInRegex: looks for control characters in order to show them as text
  const text = shown.replace(/[\x00-\x1f\x7f-\x9f\\'"`]/g, (char) => {
    if (char === "'" || char === '"' || char === '`') {
      return char === quote ? `\\${char}` : char
    }

    return char === '\\'
      ? '\\\\'
      : (ESCAPES[char] ?? `\\x${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
  })

  return `${quote}${text}${quote}${rest > 0 ? `... ${more(rest, 'character')}` : ''}`
}

function more(count: number, what: string): string {
  return `${count} more ${what}${count === 1 ? '' : 's'}`
}

function objectText(value: object, level: number, ctx: Context): string {
  if (ctx.ancestors.includes(value)) {
    return '[Circular]'
  }

  const described = ctx.describe(value)

  if (described !== undefined && 'text' in described) {
    return described.text
  }

  ctx.ancestors.push(value)

  try {
    // INFO: The outer shell of a value that is drawn as something else (document → `{ id, path, data }`) does not count
    // as a level, so that the data inside is not folded into `[Object]`.
    return described === undefined ? plainText(value, level, ctx) : format(described.as, level - 1, ctx)
  } finally {
    ctx.ancestors.pop()
  }
}

/** The name of the constructor. null if there is none, as with `Object.create(null)`. */
export function classNameOf(value: object): string | null {
  for (let at: object | null = value; at !== null; at = Object.getPrototypeOf(at)) {
    const type = Object.getOwnPropertyDescriptor(at, 'constructor')?.value

    if (typeof type === 'function' && typeof type.name === 'string' && type.name !== '') {
      return type.name
    }
  }

  return null
}

type Shape = {
  /** The text before the bracket (`Map(2)`, `[Function: run]` …). An empty string if there is none. */
  prefix: string
  open: string
  close: string
  /**
   * The number of things held inside other than fields (items of an array or Map), and the function that draws them.
   */
  size: number
  items?: (level: number) => string[]
  /** The name to write in the brackets when the depth limit is exceeded. */
  name: string
}

function plainText(value: object, level: number, ctx: Context): string {
  const shape = shapeOf(value, ctx)

  if (typeof shape === 'string') {
    return shape
  }

  const keys = fieldsOf(value)
  const head = shape.prefix === '' ? shape.open : `${shape.prefix} ${shape.open}`

  if (shape.size === 0 && keys.length === 0) {
    return typeof value === 'function' ? shape.prefix : `${head}${shape.close}`
  }

  if (level > ctx.depth) {
    return typeof value === 'function' ? shape.prefix : `[${shape.name}]`
  }

  ctx.deepest = level

  const items = shape.items?.(level + 1) ?? []
  const fields = keys.map((key) => fieldText(value, key, level + 1, ctx))

  return boxed([...items, ...fields], head, shape.close, level, ctx, shape.open === '[')
}

/**
 * Puts the entries on one line, or one per line if that is long or several levels deep. An array with many short items
 * gets several per line.
 */
function boxed(entries: string[], head: string, close: string, level: number, ctx: Context, isArray: boolean): string {
  const length = entries.reduce((sum, entry) => sum + entry.length + 2, head.length + close.length + level * 2)

  if (ctx.deepest - level < 3 && length <= ctx.width && entries.every((entry) => !entry.includes('\n'))) {
    return `${head} ${entries.join(', ')} ${close}`
  }

  const lines = isArray ? packed(entries, ctx.width - level * 2) : entries

  return `${head}\n${lines.map((line) => `  ${line.replace(/\n/g, '\n  ')}`).join(',\n')}\n${close}`
}

function packed(entries: string[], width: number): string[] {
  const last = entries.at(-1) ?? ''
  const items = last.startsWith('... ') ? entries.slice(0, -1) : entries
  const widest = items.reduce((max, item) => Math.max(max, item.length), 0) + 2
  const columns = Math.min(16, Math.floor(width / widest))

  // An array that holds objects or arrays is easier to read with one item per line.
  if (items.length <= 6 || columns < 3 || items.some((item) => /[}\]\n]/.test(item))) {
    return entries
  }

  const lines: string[] = []

  for (let at = 0; at < items.length; at += columns) {
    const row = items.slice(at, at + columns)

    lines.push(row.map((item, index) => (index === row.length - 1 ? item : `${item},`.padEnd(widest))).join(''))
  }

  return items === entries ? lines : [...lines, last]
}

/**
 * The outer shape of a value. For a value that is not opened (a function, date, regular expression …) it is the text
 * itself.
 */
function shapeOf(value: object, ctx: Context): Shape | string {
  const name = classNameOf(value)
  const tag = Object.prototype.toString.call(value).slice(8, -1)
  const shownName = name ?? 'Object: null prototype'

  if (Array.isArray(value)) {
    return {
      prefix: name === 'Array' ? '' : `${name ?? '[Array: null prototype]'}(${value.length})`,
      open: '[',
      close: ']',
      size: value.length,
      items: (level) => arrayItems(value, level, ctx),
      name: shownName,
    }
  }

  if (typeof value === 'function') {
    return { prefix: functionText(value, tag), open: '{', close: '}', size: 0, name: shownName }
  }

  if (value instanceof Map) {
    return {
      prefix: `${shownName}(${value.size})`,
      open: '{',
      close: '}',
      size: value.size,
      items: (level) =>
        limited(value, value.size, ctx, ([key, item]) => `${format(key, level, ctx)} => ${format(item, level, ctx)}`),
      name: shownName,
    }
  }

  if (value instanceof Set) {
    return {
      prefix: `${shownName}(${value.size})`,
      open: '{',
      close: '}',
      size: value.size,
      items: (level) => limited(value, value.size, ctx, (item) => format(item, level, ctx)),
      name: shownName,
    }
  }

  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    const items = value as unknown as ArrayLike<unknown> & Iterable<unknown>

    if (name === 'Buffer') {
      return `<Buffer${hex(value)}>`
    }

    return {
      prefix: `${shownName}(${items.length})`,
      open: '[',
      close: ']',
      size: items.length,
      items: (level) => limited(items, items.length, ctx, (item) => format(item, level, ctx)),
      name: shownName,
    }
  }

  if (value instanceof ArrayBuffer) {
    return `${shownName} { <${hex(new Uint8Array(value)).trim()}>, byteLength: ${value.byteLength} }`
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
  }

  if (value instanceof URLSearchParams) {
    const entries = [...value]

    return {
      prefix: shownName,
      open: '{',
      close: '}',
      size: entries.length,
      items: (level) =>
        limited(
          entries,
          entries.length,
          ctx,
          ([key, item]) => `${format(key, level, ctx)} => ${format(item, level, ctx)}`,
        ),
      name: shownName,
    }
  }

  // INFO: Looking inside takes the items out one by one, which leaves nothing for the code that comes after.
  if (tag === 'Map Iterator' || tag === 'Set Iterator') {
    return `[${tag}] { … }`
  }

  if (value instanceof Number || value instanceof Boolean || value instanceof String) {
    return `[${shownName}: ${format(value.valueOf(), 0, ctx)}]`
  }

  // INFO: The browser does not tell us whether a Promise has settled or what a WeakMap holds.
  if (value instanceof RegExp || value instanceof Promise || value instanceof WeakMap || value instanceof WeakSet) {
    return value instanceof RegExp ? String(value) : `${shownName} { … }`
  }

  // If the class's tag (`Symbol.toStringTag`) differs from its name, both are shown: `Object [Generator] {}`.
  const label = tag === 'Object' || tag === name ? '' : ` [${tag}]`
  const prefix = name === null ? `[${shownName}]${label}` : name === 'Object' && label === '' ? '' : `${name}${label}`

  return { prefix, open: '{', close: '}', size: 0, name: shownName }
}

function functionText(value: object, tag: string): string {
  const fn = value as { name?: unknown }
  const name = typeof fn.name === 'string' && fn.name !== '' ? fn.name : null
  const source = Function.prototype.toString.call(value)

  if (/^class\b/.test(source)) {
    const parent = Object.getPrototypeOf(value) as { name?: unknown } | null
    const parentName = typeof parent?.name === 'string' && parent.name !== '' ? ` extends ${parent.name}` : ''

    return `[class ${name ?? '(anonymous)'}${parentName}]`
  }

  return `[${tag}${name === null ? ' (anonymous)' : `: ${name}`}]`
}

function hex(view: ArrayBufferView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  const rest = bytes.length - BYTES_LIMIT

  return `${Array.from(bytes.subarray(0, BYTES_LIMIT), (byte) => ` ${byte.toString(16).padStart(2, '0')}`).join('')}${
    rest > 0 ? ` ... ${more(rest, 'byte')}` : ''
  }`
}

function limited<T>(items: Iterable<T>, size: number, ctx: Context, text: (item: T) => string): string[] {
  const out: string[] = []

  for (const item of items) {
    if (out.length >= ctx.maxArray || ctx.left <= 0) {
      out.push(`... ${more(size - out.length, 'item')}`)
      break
    }

    out.push(text(item))
  }

  return out
}

function arrayItems(value: unknown[], level: number, ctx: Context): string[] {
  const out: string[] = []
  let index = 0

  while (index < value.length) {
    if (out.length >= ctx.maxArray || ctx.left <= 0) {
      out.push(`... ${more(value.length - index, 'item')}`)
      break
    }

    if (Object.hasOwn(value, index)) {
      out.push(format(value[index], level, ctx))
      index += 1
      continue
    }

    const from = index
    // INFO: Empty slots are skipped, not walked one by one, so even `new Array(1e9)` is one log line.
    const next = Object.keys(value).find((key) => Number(key) > from)

    index = next === undefined ? value.length : Number(next)
    out.push(`<${index - from} empty item${index - from === 1 ? '' : 's'}>`)
  }

  return out
}

/**
 * The fields to draw. For an array, only those that are not indices (`match.index` …). Large arrays are not enumerated.
 */
function fieldsOf(value: object): (string | symbol)[] {
  if (ArrayBuffer.isView(value) || (Array.isArray(value) && value.length > STRING_LIMIT)) {
    return []
  }

  const keys = Object.keys(value)
  const symbols = Object.getOwnPropertySymbols(value).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(value, key),
  )

  return [...(Array.isArray(value) ? keys.filter((key) => !/^\d+$/.test(key)) : keys), ...symbols]
}

function fieldText(value: object, key: string | symbol, level: number, ctx: Context): string {
  const name =
    typeof key === 'symbol'
      ? `[${String(key)}]`
      : /^[A-Za-z_$][\w$]*$/.test(key)
        ? key
        : quoted(key, { ...ctx, maxString: STRING_LIMIT })
  const field = Object.getOwnPropertyDescriptor(value, key)

  // INFO: Getters are not called: logging must not run the user's code.
  if (field !== undefined && (field.get !== undefined || field.set !== undefined)) {
    return `${name}: ${field.get === undefined ? '[Setter]' : field.set === undefined ? '[Getter]' : '[Getter/Setter]'}`
  }

  return `${name}: ${format((value as Record<string | symbol, unknown>)[key], level, ctx)}`
}
