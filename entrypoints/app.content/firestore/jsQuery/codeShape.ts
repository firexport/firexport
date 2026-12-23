import { javascriptLanguage, typescriptLanguage } from '@codemirror/lang-javascript'
import { idleNamesOf, runsFile } from './codeIdle'
import {
  argsOf,
  calleeOf,
  callableAround,
  isCalled,
  isInside,
  lastName,
  nameOf,
  nodesOf,
  scopeOf,
  textOf,
} from './codeTree'
import type { Source, SyntaxNode } from './codeTree'
import { DYNAMIC_IMPORT } from './protocol'

// The text in the editor → the code handed to the Worker (2026-12-17). The user's text becomes the body of an async
// function (scripts/jsquery/workerSource.ts), so whatever would break if left as is gets fixed.
//  - A top-level `import … from 'm'` becomes `const … = require('m')` on the same line, and `export` in front of a
//    declaration is removed: code from docs and from AI is often an ES module.
//  - Code that returns nothing and ends with an expression gets a `return` on that expression, so typing just
//    `db.collection('users').get()` shows the documents.
//  - Code that only declares `run` gets it called at the end (`callsRun`).
//
// **The line count and line numbers are the same as in the editor**, because the lines of errors come from there. This
// works on the syntax tree, not on the text: tripping over a `run()` or `import` inside a comment or string would make
// the code silently not run, or run twice. An error in the tree is not a syntax error: there is valid text the parser
// does not know (`[a[i], a[j]] = [a[j], a[i]]`), and broken text is rejected by V8 before it runs
// (scripts/jsquery/syntax.ts). Pure functions only.

export type JsQueryCodeShape = {
  /** The code to hand to the Worker. */
  code: string
  /**
   * The same code without the `return` on the last expression. The syntax is checked with this one
   * (scripts/jsquery/syntax.ts).
   */
  plain: string
  /** Whether `run()` is called at the end: the code only declared `run` and did not call it itself. */
  callsRun: boolean
  /** Whether it uses a `db` it did not declare, that is, the database open in the console. */
  usesDb: boolean
  /**
   * Whether it uses as `db` what it set with `global.db = …`. The runner's `db` steps aside so that it does not shadow
   * it.
   */
  ownsDb: boolean
  /**
   * Modules and services that are loaded but not used. The code does not stop even though the runner does not have them
   * (codeIdle.ts).
   */
  idle: string[]
  /**
   * Names assigned without a declaration (`count = 0`, `count += 1`). The runner does not provide the pipeline function
   * of the same name.
   */
  assigned: string[]
  /** Whether it opens an app. If not, `admin.app()` is the console's project. */
  opensApp: boolean
  /** Whether the code should first be tried without sending requests (scripts/jsquery/rehearsal.ts). */
  rehearses: boolean
}

type Edit = { from: number; to: number; text: string }

export function shapeJsQueryCode(code: string): JsQueryCodeShape {
  // `#!/usr/bin/env node` is a comment only on the first line of a file.
  const plain = rewriteModules(withEndedArrows(withoutSeparators(code.replace(/^#!/, '//'))))
  const top = javascriptLanguage.parser.parse(plain).topNode
  const run = runOf(plain, top)
  const callsRun = run !== null && needsRunCall(plain, top, run)
  const usesDb = usesOpenDb(plain, top)

  return {
    // INFO: Whether `const run = withRetry(…)` is a function is only known by running it. If there is a last
    // expression, its value is returned.
    code: callsRun && run.isFunction ? plain : returnLastExpression(plain, top),
    plain,
    callsRun,
    usesDb,
    ownsDb: globalDbWritesOf(plain, top).length > 0,
    idle: idleNamesOf({ code: plain, top }),
    assigned: assignedNames(plain, top),
    opensApp: OPENS_APP.test(plain),
    rehearses: mayOpenTwo({ code: plain, top }, usesDb),
  }
}

// The words that open a project. Code without them uses only the console's project.
const OPENS_APP = /\binitializeApp\b/
const OPENS_CLIENT = /@google-cloud\/firestore|\bnew\s+(?:[\w$]+\.)*Firestore\b/
const ACCOUNT = /project_?id|key_?file|credential|\bcert\b/i

/**
 * Whether the code may open two projects. Common code opens one just once, outside functions and loops, and that runs
 * right away without a rehearsal. For the rest there is no attempt to tell from the text; it is tried out, since only
 * running it shows what is opened and how many times.
 */
function mayOpenTwo(source: Source, usesDb: boolean): boolean {
  const opensClient = OPENS_CLIENT.test(source.code)

  if ((!opensClient && !OPENS_APP.test(source.code)) || !ACCOUNT.test(source.code)) {
    return false
  }

  const [only, ...others] = nodesOf(source.top, /^(?:Call|New)Expression$/).filter((call) =>
    /^(?:initializeApp|Firestore)$/.test(lastName(textOf(source, calleeOf(call)))),
  )

  return (
    usesDb ||
    only === undefined ||
    others.length > 0 ||
    callableAround(only) !== null ||
    isInLoop(only) ||
    // `initializeApp({…}, 'prod')`: `admin.firestore()` called without a name is the console's project.
    argsOf(only).length > 1 ||
    // Two ways to open: `new Firestore(…)` and `getFirestore()`.
    (opensClient && /firebase-admin|initializeApp|getFirestore|\badmin\b/.test(source.code))
  )
}

function isInLoop(node: SyntaxNode): boolean {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (/^(?:For|While|Do)Statement$/.test(at.name)) {
      return true
    }
  }

  return false
}

/**
 * U+2028 and U+2029 are line breaks only to V8, not to the editor or the parser. Those inside strings become escapes
 * and the rest become line breaks the parser knows too, so in text whose lines are separated by them (code pasted from
 * a notes app) both comments and statements end there. In the editor it is a single line, so the error lines after it
 * are shifted.
 */
function withoutSeparators(code: string): string {
  if (!/[\u2028\u2029]/.test(code)) {
    return code
  }

  const strings = nodesOf(javascriptLanguage.parser.parse(code).topNode, /^(?:String|TemplateString)$/)

  return code.replace(/[\u2028\u2029]/g, (mark, at: number) =>
    strings.some(({ from, to }) => from < at && at < to) ? `\\u${mark.charCodeAt(0).toString(16)}` : '\n',
  )
}

/**
 * An arrow function with a body cannot be called directly, so it ends at the line break: after
 * `const load = async () => {…}`, a `(async () => {…})()` on the next line is a new statement. The parser reads it as a
 * call of the function before it, so a `;` is written in.
 */
function withEndedArrows(code: string): string {
  if (!/\}[^\S\n]*(?:\/[/*][^\n]*)?\n\s*[([`]/.test(code)) {
    return code
  }

  const ends = nodesOf(javascriptLanguage.parser.parse(code).topNode, /^ArrowFunction$/).filter((arrow) => {
    let next = arrow.nextSibling

    while (next !== null && COMMENT.test(next.name)) {
      next = next.nextSibling
    }

    return (
      arrow.lastChild?.name === 'Block' &&
      /^(?:Call|Member|TaggedTemplate)Expression$/.test(arrow.parent?.name ?? '') &&
      next !== null &&
      code.slice(arrow.to, next.from).includes('\n')
    )
  })

  return applyEdits(
    code,
    ends.map(({ to }) => ({ from: to, to, text: ';' })),
  )
}

/**
 * The places that assign to `global.db`, only for code that does not declare its own `db` at the top level. In Node a
 * bare `db` refers to it.
 */
function globalDbWritesOf(code: string, top: SyntaxNode): SyntaxNode[] {
  if (!/\bglobal(?:This)?\s*\.\s*db\b/.test(code) || outerUsesOf(code, top, 'db').isDeclared) {
    return []
  }

  return nodesOf(top, /^MemberExpression$/).filter(
    (node) => /^global(?:This)?\s*\.\s*db$/.test(code.slice(node.from, node.to)) && isAssigned(code, node),
  )
}

/**
 * Whether it uses the `db` given by the runner (the database open in the console). If the code assigns to `db` or
 * `global.db`, only uses before that count.
 */
function usesOpenDb(code: string, top: SyntaxNode): boolean {
  const { uses, isDeclared } = outerUsesOf(code, top, 'db')
  const [first] = [...globalDbWritesOf(code, top), ...uses.filter((use) => isAssigned(code, use))].sort(
    (a, b) => a.from - b.from,
  )

  if (isDeclared) {
    return false
  }

  if (first === undefined) {
    return uses.length > 0
  }

  const home = callableAround(first)

  /**
   * Whether it is inside a function called before the assignment: `await wipe('users')` followed by
   * `db = new Firestore(…)`.
   */
  const isCalledBefore = (use: SyntaxNode) => {
    let callable = callableAround(use)

    while (callable !== null && callableAround(callable)?.from !== home?.from) {
      callable = callableAround(callable)
    }

    const name = callable && nameOf(callable)

    return (
      callable !== null &&
      (name === null
        ? callable.from < first.from && isFunctionCall(callable.parent?.parent ?? null)
        : outerUsesOf(code, top, code.slice(name.from, name.to)).uses.some(
            (site) => site.from < first.from && !isInside(site, callable) && isCalled(site),
          ))
    )
  }

  return uses.some(
    (use) =>
      use.from !== first.from &&
      (callableAround(use)?.from === home?.from
        ? // The right-hand side of `global.db = db` also counts as a use before it.
          use.from < first.from || (first.parent !== null && isInside(use, first.parent))
        : isCalledBefore(use)),
  )
}

function isAssigned(code: string, { from, parent }: SyntaxNode): boolean {
  return (
    parent !== null &&
    (parent.name === 'AssignmentExpression'
      ? parent.from === from
      : /^(?:Unary|Postfix)Expression$/.test(parent.name) &&
        /^(?:\+\+|--)|(?:\+\+|--)$/.test(code.slice(parent.from, parent.to)))
  )
}

/** Top-level names assigned without a declaration. */
function assignedNames(code: string, top: SyntaxNode): string[] {
  const names = nodesOf(top, /^VariableName$/)
    .filter((node) => isAssigned(code, node))
    .map(({ from, to }) => code.slice(from, to))

  return [...new Set(names)].filter((name) => {
    const { uses, isDeclared } = outerUsesOf(code, top, name)

    return !isDeclared && uses.some((use) => isAssigned(code, use))
  })
}

/**
 * The position of an unmatched `}` (line and column start at 1). The user's text is a function body, so V8 takes the
 * function to end at that `}` and reports the perfectly fine characters after it as the error. The screen points here
 * instead (runner.ts).
 */
export function strayBraceOf(code: string): { line: number; column: number } | null {
  const node = strayOf(
    javascriptLanguage.parser.parse(code).topNode,
    (found) => code.slice(found.from, found.to) === '}',
  )

  if (node === null) {
    return null
  }

  const before = code.slice(0, node.from).split('\n')

  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 }
}

function strayOf(top: SyntaxNode, matches: (node: SyntaxNode) => boolean): SyntaxNode | null {
  let found: SyntaxNode | null = null

  top.cursor().iterate((ref) => {
    if (found === null && ref.type.isError && matches(ref.node)) {
      found = ref.node
    }
  })

  return found
}

/**
 * Turns top-level `import` and `export` into text that is allowed in a function body. The replacement keeps the
 * original line breaks.
 */
function rewriteModules(code: string): string {
  if (!/\b(?:import|export)\b|[#@]\s*sourceURL/.test(code)) {
    return code
  }

  // INFO: `import type` and `import { type A }` are TypeScript syntax, so the JS tree does not read them as imports.
  // The length in between is capped: on long text that has `import` but no quotes (a pasted CSV) it would take time
  // proportional to the square of the length.
  const language = /\bimport\b[^'"]{0,2000}\btype\b/.test(code) ? typescriptLanguage : javascriptLanguage
  const edits: Edit[] = []
  const top = language.parser.parse(code).topNode

  // INFO: The runner's name of the same length does the lookup with `require` (env.ts), so columns do not shift either.
  // `import.meta` becomes a property of that name.
  for (const { from } of nodesOf(top, /^(?:DynamicImport|ImportMeta)$/)) {
    edits.push({ from, to: from + 'import'.length, text: DYNAMIC_IMPORT })
  }

  for (const comment of nodesOf(top, COMMENT)) {
    // INFO: This comment changes the address in the stack, so the line in the editor could not be found.
    const url = /^(\/[/*])[#@](?=\s*sourceURL)/.exec(code.slice(comment.from, comment.to))

    if (url !== null) {
      edits.push({ from: comment.from + 2, to: comment.from + 3, text: ' ' })
    }
  }

  const bare = blanked(code, nodesOf(top, COMMENT))

  // INFO: With `const require = createRequire(import.meta.url)`, `require` is a name that cannot be used until that
  // line.
  const load = /\brequire\s*=/.test(bare) ? `${DYNAMIC_IMPORT}.require` : 'require'

  for (let node = top.firstChild; node !== null; node = node.nextSibling) {
    if (node.name === 'ImportDeclaration') {
      const found = importOf(bare.slice(node.from), load)

      if (found !== null) {
        edits.push({
          from: node.from,
          to: node.from + found.length,
          text: found.text + '\n'.repeat(code.slice(node.from, node.from + found.length).split('\n').length - 1),
        })
      }
    } else if (node.name === 'ExportDeclaration') {
      edits.push(...exportOf(code, node))
    }
  }

  return applyEdits(code, edits)
}

const COMMENT = /^(?:Line|Block)Comment$/

/** Blanks out those ranges with the same number of spaces (line breaks stay). */
function blanked(code: string, ranges: { from: number; to: number }[]): string {
  return applyEdits(
    code,
    ranges.map(({ from, to }) => ({ from, to, text: code.slice(from, to).replace(/[^\n]/g, ' ') })),
  )
}

const IMPORT =
  /^import\b(?:(?<clause>[^'"]*?)\bfrom\b)?\s*(?<specifier>'[^'\n]*'|"[^"\n]*")(?:\s*(?:with|assert)\s*\{[^}]*\})?;?/

const IMPORT_CLAUSE =
  /^(?<name>[\p{ID_Start}$_][\p{ID_Continue}$]*)?\s*,?\s*(?:\*\s*as\s+(?<all>[\p{ID_Start}$_][\p{ID_Continue}$]*)|\{(?<names>[^}]*)\})?$/u

/**
 * One `import` statement → a `const … = require(…);` that does the same thing. One without a value (side effect, types)
 * becomes empty text.
 */
function importOf(text: string, load: string): { text: string; length: number } | null {
  const match = IMPORT.exec(text)

  if (match === null) {
    return null
  }

  const clause = match.groups?.clause?.trim() ?? ''
  const module = `${load}(${match.groups?.specifier})`
  const parts = IMPORT_CLAUSE.exec(clause)
  const length = match[0].length

  if (clause === '' && runsFile(match.groups?.specifier?.slice(1, -1) ?? '')) {
    return { text: `${module};`, length }
  }

  // INFO: `import type from 'm'` is a default import named `type`.
  if (clause === '' || (/^type\b/.test(clause) && clause !== 'type' && !/^type\s*,/.test(clause))) {
    return { text: ';', length }
  }

  if (parts === null) {
    return null
  }

  const { name, all, names } = parts.groups ?? {}
  const bindings = [
    ...(name === undefined ? [] : [`${name} = ${defaultOf(module)}`]),
    ...(all === undefined ? [] : [`${all} = ${module}`]),
    ...(names === undefined ? [] : namedBindings(names, module)),
  ]

  return { text: bindings.length === 0 ? ';' : `const ${bindings.join(', ')};`, length }
}

/**
 * The default import of an ES module is the whole CommonJS module, or its `default` if the module exports one
 * separately.
 */
function defaultOf(module: string): string {
  return `((m) => m.default ?? m)(${module})`
}

function namedBindings(names: string, module: string): string[] {
  const entries = names
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '' && !/^type\s+(?!as\b)/.test(name))
    .map((name) => {
      const [from = '', to] = name.split(/\s+as\s+/)

      return { from, to }
    })
  const plain = entries.filter(({ from }) => from !== 'default')

  return [
    ...entries.filter(({ from }) => from === 'default').map(({ to }) => `${to} = ${defaultOf(module)}`),
    ...(plain.length === 0
      ? []
      : [`{ ${plain.map(({ from, to }) => (to === undefined ? from : `${from}: ${to}`)).join(', ')} } = ${module}`]),
  ]
}

/**
 * Removes `export` (`default`) in front of a declaration, and drops `export { a }` and `export * from`, which have no
 * declaration, entirely.
 */
function exportOf(code: string, node: SyntaxNode): Edit[] {
  const isDefault = node.getChild('default') !== null
  let value = node.firstChild?.nextSibling ?? null

  while (
    value !== null &&
    (value.name === 'default' || value.name === 'LineComment' || value.name === 'BlockComment')
  ) {
    value = value.nextSibling
  }

  const isDeclaration = /^(?:Function|Class|Variable)Declaration$/.test(value?.name ?? '')

  // INFO: In code without semicolons, simply dropping it would join the lines before and after (`(async () => {…})()`
  // after `() => 'f'`).
  if (value === null || (!isDefault && !isDeclaration)) {
    return [{ from: node.from, to: node.to, text: `;${keepLines(code.slice(node.from, node.to))}` }]
  }

  // INFO: An unnamed `export default function () {}` and `export default expression` become statements only when
  // assigned to something.
  // In `export const { a } = …` the name is not a direct child, and for an unnamed `class extends X {}` the tree reads
  // `X` as the name.
  const isNamed =
    !isDefault ||
    (isDeclaration &&
      value.getChild('VariableDefinition') !== null &&
      !/^class\s+extends\b/.test(code.slice(value.from, value.to)))

  const keyword = { from: node.from, to: value.from, text: keepLines(code.slice(node.from, value.from)) }

  if (isNamed) {
    return [keyword]
  }

  return [
    { ...keyword, text: `${keyword.text}module.exports=` },
    // A declaration ends by itself, but once it is an expression it would continue into a `(…)` on the next line.
    ...(value.name === 'FunctionDeclaration' ? [{ from: value.to, to: value.to, text: ';' }] : []),
  ]
}

function keepLines(text: string): string {
  return text.replace(/[^\n]/g, '')
}

function applyEdits(code: string, edits: Edit[]): string {
  const parts: string[] = []
  let at = 0

  for (const edit of [...edits].sort((a, b) => a.from - b.from)) {
    parts.push(code.slice(at, edit.from), edit.text)
    at = edit.to
  }

  return parts.join('') + code.slice(at)
}

type Run = { from: number; to: number; isFunction: boolean }

/**
 * Whether `run` is only declared at the top level; if so, it is called at the end. If the code uses `run` anywhere,
 * whether to call it is the code's own decision too: a loop over an empty list, a condition on `--execute`,
 * `setInterval(run, 1000)`. Only exporting it (`module.exports = { run }`) is not a use.
 *
 * Running twice is worse than not running, so when in doubt it is not called.
 */
function needsRunCall(code: string, top: SyntaxNode, own: Run): boolean {
  const others = outerUsesOf(code, top, 'run').uses.filter((use) => use.from < own.from || use.to > own.to)

  if (
    !others.every((use) => isExported(code, use)) ||
    (others.length > 0 && readsExports(code, top, others)) ||
    startsItself({ code, top }) ||
    needsArgument({ code, top }, own) ||
    repeatsStartedWork({ code, top }, own)
  ) {
    return false
  }

  // INFO: If the tree has an error, a name may have been missed. `run` is called only if it does not appear again in
  // the text with the known places blanked out.
  if (strayOf(top, () => true) !== null) {
    const rest = blanked(code, [...inertRanges(top), ...others])

    return !/\brun\b/.test(`${rest.slice(0, own.from)} ${rest.slice(own.to)}`)
  }

  return true
}

/**
 * Whether the code itself decided what to run: it calls `main()` or has `if (require.main === module)`. A `run` not
 * called there is a function that is not meant to run.
 */
function startsItself(source: Source): boolean {
  return nodesOf(source.top, /^(?:CallExpression|IfStatement)$/).some(
    (node) =>
      callableAround(node) === null &&
      (node.name === 'CallExpression'
        ? textOf(source, node.firstChild) === 'main'
        : /\brequire\s*\.\s*main\b|\.\s*meta\b/.test(textOf(source, node.getChild('ParenthesizedExpression')))),
  )
}

/**
 * Whether `run` takes an argument and uses it: calling `run(dryRun)` with nothing would really delete. If it takes one
 * but does not use it, it is called.
 */
function needsArgument(source: Source, own: Run): boolean {
  const body = bodyOf(source.top, own)
  const param = body?.getChild('ParamList')?.getChild('VariableDefinition') ?? null

  return (
    body !== null &&
    param !== null &&
    !/^(?:Equals|Spread)$/.test(param.nextSibling?.name ?? '') &&
    param.prevSibling?.name !== 'Spread' &&
    nodesOf(body, /^(?:VariableName|PropertyDefinition)$/).some(
      (use) =>
        textOf(source, use) === textOf(source, param) && (use.name === 'VariableName' || use.nextSibling === null),
    )
  )
}

function bodyOf(top: SyntaxNode, own: Run): SyntaxNode | null {
  return (
    nodesOf(top, /^(?:FunctionDeclaration|FunctionExpression|ArrowFunction)$/).find((node) => node.to === own.to) ??
    null
  )
}

/**
 * Whether `run` calls again work already started at the top level (`main()`): `run` is a Lambda handler, and
 * `main().catch(…)` is the code that runs this file. Sharing a helper such as `log('start')` does not count: only
 * functions with something to await are looked at.
 */
function repeatsStartedWork(source: Source, own: Run): boolean {
  const { top } = source
  const bodies = new Map<string, SyntaxNode>()

  for (const node of nodesOf(top, /^(?:FunctionDeclaration|FunctionExpression|ArrowFunction|ClassDeclaration)$/)) {
    const name = textOf(source, nameOf(node))

    if (name !== 'run' && /\b(?:async|await|Promise)\b|\.then\(/.test(textOf(source, node))) {
      bodies.set(name, node)
    }
  }

  /** The functions reachable from `nodes`. */
  function reachedFrom(nodes: SyntaxNode[]): Set<string> {
    const reached = new Set<string>()
    const queue = [...nodes]

    for (const node of queue) {
      for (const use of nodesOf(node, /^VariableName$/)) {
        const name = textOf(source, use)
        const body = bodies.get(name)

        if (body !== undefined && !reached.has(name)) {
          reached.add(name)
          queue.push(body)
        }
      }
    }

    return reached
  }

  if (bodies.size === 0) {
    return false
  }

  // What is called only when something happens (`process.on('SIGINT', shutdown)`, `.catch(report)`) has not been
  // called. A helper that takes arguments and only reads or waits (`sleep(10)`, `count('users')`) may be called again.
  const started = new Set(
    nodesOf(top, /^(?:Call|New)Expression$/)
      .filter((call) => callableAround(call) === null)
      .flatMap((call) => {
        const callee = calleeOf(call)
        const isListener = /^(?:on|once|addListener|catch)$/.test(lastName(textOf(source, callee)))
        const reached = callee === null ? [] : [...reachedFrom(isListener ? [callee] : [call])]

        return argsOf(call).length === 0 || reached.some((name) => WRITES.test(textOf(source, bodies.get(name))))
          ? reached
          : []
      }),
  )
  const body = bodyOf(top, own)

  return body !== null && [...reachedFrom([body])].some((name) => started.has(name))
}

const WRITES = /\.(?:set|add|update|delete|create|commit)\(|\b(?:recursiveDelete|bulkWriter|runTransaction)\b/

/**
 * Text that is clearly not a use of a variable: comments, strings, regular expressions, the property in `a.run`, object
 * keys.
 */
function inertRanges(top: SyntaxNode): { from: number; to: number }[] {
  return nodesOf(
    top,
    /^(?:LineComment|BlockComment|String|TemplateString|RegExp|PropertyName|PropertyDefinition)$/,
  ).flatMap((node) => {
    // `{ run }` is a use of the name.
    if (node.name === 'PropertyDefinition' && node.nextSibling === null) {
      return []
    }

    const ranges = []
    let { from } = node

    for (const inner of node.getChildren('Interpolation')) {
      ranges.push({ from, to: inner.from })
      from = inner.to
    }

    return [...ranges, { from, to: node.to }]
  })
}

/**
 * The top-level `run`, from its name to the end of the function. For a declaration without a value (`let run`), only
 * the name.
 */
function runOf(code: string, top: SyntaxNode): Run | null {
  let found: Run | null = null

  for (let node = top.firstChild; node !== null; node = node.nextSibling) {
    const isDeclaration = node.name === 'FunctionDeclaration'

    if (!isDeclaration && node.name !== 'VariableDeclaration') {
      continue
    }

    const name = node.getChildren('VariableDefinition').find((item) => code.slice(item.from, item.to) === 'run')

    if (name !== undefined) {
      // INFO: `const run = …, x = run()`: the declaration next to it is not part of its body.
      const value = isDeclaration ? node : name.nextSibling?.name === 'Equals' ? name.nextSibling.nextSibling : null
      const body = ownBody(value)

      found = {
        from: name.from,
        to: body?.to ?? name.to,
        isFunction: /^(?:FunctionDeclaration|FunctionExpression|ArrowFunction)$/.test(body?.name ?? ''),
      }
    }
  }

  return found
}

/**
 * When the line breaks after `const run = () => {}`, V8 ends the statement, but the parser goes on and reads a `(…)` or
 * `[…]` on the next line as part of a call expression. Its own body is only up to the function.
 */
function ownBody(value: SyntaxNode | null): SyntaxNode | null {
  let inner = value

  while (inner !== null && inner.name !== 'ArrowFunction') {
    inner = inner.firstChild
  }

  return inner ?? value
}

const EXPORTS = /^(?:module\s*\.\s*)?exports\b/

function isExported(code: string, use: SyntaxNode): boolean {
  // `__export(script_exports, { run: () => run })` of esbuild.
  if (use.parent?.name === 'ArrowFunction' && use.parent.parent?.name === 'Property') {
    return /^__export$/.test(textOf({ code, top: use }, use.parent.parent.parent?.parent?.prevSibling))
  }

  for (let node = use.parent; node !== null; node = node.parent) {
    if (node.name === 'AssignmentExpression') {
      return EXPORTS.test(code.slice(node.from, node.to))
    }

    if (!/^(?:Property|ObjectExpression)$/.test(node.name)) {
      return false
    }
  }

  return false
}

/**
 * The names `run` is exported under: `main` in `exports.main = run`, `start` in `module.exports = { start: run }`,
 * `jobs` and `daily` in `exports.jobs.daily = run`. null if the whole module is `run` (`module.exports = run`) or a
 * name cannot be read.
 */
function exportedNames(code: string, top: SyntaxNode, others: SyntaxNode[]): Set<string> | null {
  const text = (node: SyntaxNode | null) => (node === null ? '' : code.slice(node.from, node.to))
  const names: string[] = []

  for (const use of others) {
    const count = names.length

    for (let node = use.parent; node !== null; node = node.parent) {
      if (node.name === 'Property' || node.name === 'AssignmentExpression') {
        names.push(...targetNames(code, node))
      }
    }

    if (names.length === count) {
      return null
    }
  }

  // A name that re-exports an export also reaches run: `exports.handler = exports.run`,
  // `{ run, main() { this.run() } }`.
  for (const node of nodesOf(top, /^(?:AssignmentExpression|Property)$/)) {
    let value = node.lastChild

    // The first line of compiled TypeScript (`exports.a = exports.b = void 0`) assigns the value at the very end.
    while (value?.name === 'AssignmentExpression') {
      value = value.lastChild
    }

    if (/\b(?:exports|this)\b/.test(text(value)) && (node.name === 'Property' || EXPORTS.test(text(node)))) {
      names.push(...targetNames(code, node))
    }
  }

  return names.every((name) => PLAIN_NAME.test(name)) ? new Set(names) : null
}

/**
 * The names being assigned to. For `exports.jobs.run = …` they are `jobs` and `run`; for an object key, that key. A
 * name that cannot be read (`exports[name]`) stays as its text.
 */
function targetNames(code: string, node: SyntaxNode): string[] {
  const text = (item: SyntaxNode) => code.slice(item.from, item.to)
  const names: string[] = []

  if (node.name === 'Property') {
    // The first child of `{ async main() {} }` is `async`. A spread (`...exports`) has no name.
    const key = node.getChild('PropertyDefinition') ?? node.firstChild

    return key === null || key.name === 'Spread' ? [] : [text(key).replace(/^['"]|['"]$/g, '')]
  }

  for (let target = node.firstChild; target?.name === 'MemberExpression'; target = target.firstChild) {
    if (!/^module\s*\.\s*exports$/.test(text(target)) && target.lastChild !== null) {
      names.push(text(target.lastChild).replace(/^['"]|['"]$/g, ''))
    }
  }

  return names
}

const PLAIN_NAME = /^[\w$]+$/

/**
 * Whether it is only tested for existence: `typeof exports`, `if (typeof module !== 'undefined' && module.exports)`.
 */
function isOnlyTested(code: string, node: SyntaxNode): boolean {
  let at = node

  while (/^(?:Binary|Unary|Parenthesized)Expression$/.test(at.parent?.name ?? '') && at.parent !== null) {
    at = at.parent

    if (/^typeof\b/.test(code.slice(at.from, at.to)) && at.name === 'UnaryExpression') {
      return true
    }
  }

  return at.parent?.name === 'IfStatement'
}

/**
 * Whether the exported `run` is used again (`module.exports.run()`, `const job = module.exports = { run }`): `run` can
 * be called that way.
 */
function readsExports(code: string, top: SyntaxNode, others: SyntaxNode[]): boolean {
  const text = (node: SyntaxNode | null) => (node === null ? '' : code.slice(node.from, node.to))
  const names = exportedNames(code, top, others)

  return nodesOf(top, /^(?:VariableName|PropertyName)$/).some((name) => {
    // `const self = module`, `module['exports']`: what happens after that is not followed. `require.main === module`
    // and `typeof module` only test for existence.
    if (name.name === 'VariableName' && text(name) === 'module') {
      return !EXPORTS.test(text(name.parent)) && !/^(?:Binary|Unary)Expression$/.test(name.parent?.name ?? '')
    }

    if (text(name) !== 'exports') {
      return false
    }

    // If it is not `module.exports`, it belongs to another object. `require.main.exports` is this module.
    if (name.name === 'PropertyName' && !EXPORTS.test(text(name.parent))) {
      return /^require\s*\.\s*main\b/.test(text(name.parent))
    }

    let node = name.name === 'PropertyName' && name.parent !== null ? name.parent : name
    const { parent } = node

    if (parent?.name === 'MemberExpression' && parent.from === node.from) {
      const member = text(parent.lastChild)

      // `exports.COLLECTION`: a name that does not export run does not reach run.
      if (names !== null && PLAIN_NAME.test(member) && !names.has(member)) {
        return false
      }
    } else if (
      isOnlyTested(code, node) ||
      // `module.exports = { ...module.exports, run }`
      (parent?.firstChild?.name === 'Spread' && isExported(code, node))
    ) {
      return false
    }

    while (node.parent?.name === 'MemberExpression') {
      node = node.parent
    }

    while (node.parent?.name === 'AssignmentExpression' && EXPORTS.test(text(node.parent))) {
      node = node.parent
    }

    const isWritten = node.name === 'AssignmentExpression' && node.parent?.name === 'ExpressionStatement'
    // The first line of compiled TypeScript.
    const isDefined = /^Object\.defineProperty\(/.test(text(node.parent?.parent ?? null))

    return !isWritten && !isDefined
  })
}

/**
 * The places that use the top-level `name` (the name given by the runner if there is no declaration). The same name
 * newly declared in an inner function or block is a different one.
 */
function outerUsesOf(code: string, top: SyntaxNode, name: string): { uses: SyntaxNode[]; isDeclared: boolean } {
  const uses: SyntaxNode[] = []
  const scopes: SyntaxNode[] = []

  top.cursor().iterate((ref) => {
    if (ref.to - ref.from !== name.length || code.slice(ref.from, ref.to) !== name) {
      return
    }

    if (ref.name === 'VariableDefinition') {
      scopes.push(scopeOf({ code, top }, ref.node))
    }

    // INFO: `{ run }` is a use of the name, while in `{ run() {} }` and `{ run: 1 }` it is only a key of that object.
    if (ref.name === 'VariableName' || (ref.name === 'PropertyDefinition' && ref.node.nextSibling === null)) {
      uses.push(ref.node)
    }
  })

  const inner = scopes.filter((scope) => scope.parent !== null)

  return {
    uses: uses.filter((use) => !inner.some((scope) => scope.from <= use.from && use.to <= scope.to)),
    isDeclared: inner.length < scopes.length,
  }
}

/**
 * Names where the call itself is the work and the value is not worth seeing. Code that ends with such a call is code
 * without a value.
 */
const VALUELESS_CALLS =
  /^(?:forEach|push|pop|shift|unshift|splice|fill|set|add|delete|update|create|commit|close|flush|clear|recursiveDelete|setTimeout|setInterval|setImmediate|queueMicrotask|terminate|end|on|once|emit|write)$/

/**
 * If the code returns nothing and ends with an expression, puts a `return` on that expression. Function declarations
 * after the expression are hoisted, so they are skipped (code that has `main` below `main()`).
 */
function returnLastExpression(code: string, top: SyntaxNode): string {
  if (hasReturn(top)) {
    return code
  }

  let last = top.lastChild

  while (last !== null && /^(?:LineComment|BlockComment|FunctionDeclaration|;)$/.test(last.name)) {
    last = last.prevSibling
  }

  if (last?.name !== 'ExpressionStatement') {
    return code
  }

  let expression = last.firstChild

  while (expression?.name === 'LineComment' || expression?.name === 'BlockComment') {
    expression = expression.nextSibling
  }

  if (expression === null || !hasValue(code, expression)) {
    return code
  }

  return applyEdits(code, [
    { from: expression.from, to: expression.from, text: 'return (' },
    { from: expression.to, to: expression.to, text: ')' },
  ])
}

/**
 * Whether the top-level function has a `return` with a value. Those of inner functions do not count. One without a
 * value (`if (snap.empty) return`) only ends early.
 */
function hasReturn(top: SyntaxNode): boolean {
  let found = false

  top.cursor().iterate((ref) => {
    found ||= ref.name === 'ReturnStatement' && ref.node.getChild('Expression') !== null

    // INFO: An object method (`{ a() { return 1 } }`) is, in the tree, a Property with a parameter list.
    return !(
      /^(?:FunctionDeclaration|FunctionExpression|ArrowFunction|ClassBody)$/.test(ref.name) ||
      (ref.name === 'Property' && ref.node.getChild('ParamList') !== null)
    )
  })

  return found
}

function hasValue(code: string, expression: SyntaxNode): boolean {
  const text = (node: SyntaxNode) => code.slice(node.from, node.to)

  switch (expression.name) {
    case 'AssignmentExpression':
      return false

    case 'PostfixExpression':
      return !/(?:\+\+|--)$/.test(text(expression))

    case 'UnaryExpression':
      return !/^(?:\+\+|--|delete\b|void\b)/.test(text(expression)) && !isFunctionCall(expression.lastChild)

    case 'String':
      return !/^['"]use \w+['"]$/.test(text(expression))

    case 'AwaitExpression':
    case 'ParenthesizedExpression': {
      const inner = expression.getChild('Expression')

      return inner === null || hasValue(code, inner)
    }

    case 'CallExpression': {
      const callee = expression.firstChild

      if (callee === null) {
        return true
      }

      const name = callee.name === 'MemberExpression' ? callee.lastChild : callee
      const object = callee.name === 'MemberExpression' ? callee.firstChild : null

      if (object !== null && text(object) === 'console') {
        return false
      }

      // INFO: The value of `ref.delete().then(() => …)` is decided by the call before it.
      if (object !== null && name !== null && /^(?:then|catch|finally)$/.test(text(name))) {
        return hasValue(code, object)
      }

      // `update()` called without an object is the user's own function.
      const isValueless = object === null ? /^(?:set(?:Timeout|Interval|Immediate)|queueMicrotask)$/ : VALUELESS_CALLS

      return name === null || !isValueless.test(text(name)) || isPipeline(code, expression)
    }
  }

  return true
}

/**
 * Whether it is a function called right where it is written: the `!` of `!async function () {…}()` is not there to look
 * at the value.
 */
function isFunctionCall(expression: SyntaxNode | null): boolean {
  let callee = expression?.name === 'CallExpression' ? expression.firstChild : null

  while (callee?.name === 'ParenthesizedExpression') {
    callee = callee.getChild('Expression')
  }

  return /^(?:FunctionExpression|ArrowFunction)$/.test(callee?.name ?? '')
}

/**
 * `db.pipeline()…delete()`: a pipeline on which `execute()` was not called. Nothing was deleted, so its label is shown.
 */
function isPipeline(code: string, expression: SyntaxNode): boolean {
  for (let node: SyntaxNode | null = expression; node !== null; node = node.firstChild) {
    if (node.name === 'MemberExpression' && code.slice(node.from, node.to).endsWith('.pipeline')) {
      return true
    }
  }

  return false
}
