import {
  argsOf,
  calleeOf,
  callableAround,
  isCallable,
  isInside,
  lastName,
  nameOf,
  nodesOf,
  scopeOf,
  textOf,
} from './codeTree'
import type { Source, SyntaxNode } from './codeTree'
import { DYNAMIC_IMPORT, SERVICE_GETTER } from './protocol'

// Things that are loaded but not used (2026-12-17). Code pasted together with its whole init file also creates and
// exports `getAuth` and `getStorage` (`export const adminAuth = getAuth(app)`, `this.auth = getAuth(app)`), and its
// first line is `dotenv`. It only reads documents, yet it would stop there. If nothing uses them, the runner hands out
// an empty stub (env.ts).
//
// If they are used, the code stops at the line that loads them, as before. If it stopped only at
// `getAuth().deleteUser(uid)`, after deleting the document, the work would be left half done.

const SERVICE = /^(?:appCheck|auth|database|messaging|remoteConfig|storage)$/
/**
 * Functions that only wrap an imported module: the text `import x from 'm'` is turned into (codeShape.ts), and what
 * TypeScript compiles to.
 */
const MODULE_WRAPPER = /^(?:\(\(m\) => m\.default \?\? m\)|(?:[\w$]+\.)?__import(?:Default|Star))$/
const MODULE_EXPORTS = /^(?:module\s*\.\s*)?exports$/

/**
 * Whether it is one of the user's own files that is only called: with `import './backup-users'` the call is the work
 * itself, so it is not skipped and the code stops. Files that only prepare things, such as `./env`, do not count.
 */
export function runsFile(specifier: string): boolean {
  return (
    specifier.startsWith('.') && !/(?:env|config|firebase|admin|init|setup|polyfill|instrument)[^/]*$/i.test(specifier)
  )
}

/**
 * Whether it is only called and its value is not used: `require('./seed')`, `await import('./seed.js')`,
 * `isLocal && require('./seed')`.
 */
function isStatement({ parent }: SyntaxNode): boolean {
  return (
    parent !== null &&
    (parent.name === 'ExpressionStatement' ||
      (/^(?:Await|Binary|Conditional|Parenthesized)Expression$/.test(parent.name) && isStatement(parent)))
  )
}

/**
 * The names for which the runner may hand out an empty stub. They are the same names that errors carry
 * (`require('firebase-admin/auth')`, `admin.auth()`).
 */
export function idleNamesOf(source: Source): string[] {
  const text = (node: SyntaxNode | null | undefined) => textOf(source, node)
  const idle = new Map<string, boolean>()
  /**
   * Names of the properties being checked. If one is met again (`{ bucket: storage().bucket() }`), the outer check
   * gives the answer.
   */
  const checking = new Set<string>()

  function loadedName(call: SyntaxNode): string | null {
    const callee = calleeOf(call)
    const name = lastName(text(callee))

    if (name === 'require' || name === DYNAMIC_IMPORT) {
      const module = call.getChild('ArgList')?.getChild('String')

      return module ? `require('${text(module).slice(1, -1)}')` : null
    }

    return callee?.name === 'MemberExpression' && SERVICE.test(name) ? `admin.${name}()` : null
  }

  /**
   * Whether the value of this expression is used nowhere. Depth is counted because a name can lead back to itself
   * (`var auth = auth()`).
   */
  function isIdle(node: SyntaxNode, depth = 0): boolean {
    const { parent } = node

    if (depth > 12) {
      return false
    }

    switch (parent?.name) {
      case 'ExpressionStatement':
        return true

      case 'ParenthesizedExpression':
      case 'AwaitExpression':
        return isIdle(parent, depth + 1)

      // Only checks that it exists: `if (!cached) cached = getAuth(app)`
      case 'IfStatement':
        return true

      case 'UnaryExpression':
        return text(parent).startsWith('!')

      // `isLocal && require('dotenv').config()`, `isLocal ? require('dotenv').config() : null`
      case 'BinaryExpression':
      case 'ConditionalExpression':
        return parent.firstChild?.from !== node.from && isIdle(parent, depth + 1)

      case 'ArgList': {
        const call = parent.parent

        return call !== null && MODULE_WRAPPER.test(text(call.firstChild)) && isIdle(call, depth + 1)
      }

      case 'CallExpression':
        return SERVICE_GETTER.test(importedName(node)) && isIdle(parent, depth + 1)

      // `new Storage()`
      case 'NewExpression':
        return calleeOf(parent)?.from === node.from && isIdle(parent, depth + 1)

      case 'MemberExpression':
        return parent.firstChild?.from === node.from && isMemberIdle(parent, depth + 1)

      // `exports.auth = …`, `this.auth = …`, `let auth; … auth = …`
      case 'AssignmentExpression': {
        const target = parent.firstChild

        if (target?.name === 'VariableName') {
          return target.from === node.from || (isIdle(parent, depth + 1) && isNameIdle(target, depth + 1, source.top))
        }

        return (
          target?.name === 'MemberExpression' &&
          isIdle(parent, depth + 1) &&
          (MODULE_EXPORTS.test(text(target)) ? isModuleUnread() : isKeyIdle(target.lastChild, depth + 1))
        )
      }

      // `module.exports = { db, auth }`, `return { db, auth: getAuth(app) }`
      case 'Property':
        return isKeyIdle(parent.firstChild, depth + 1)

      case 'PropertyDeclaration':
        return isKeyIdle(nameOf(parent) ?? parent.firstChild, depth + 1)

      // Returned by a function nobody calls: `export const adminAuth = () => getAuth(app)`
      case 'ArrowFunction':
      case 'ReturnStatement': {
        const callable = isCallable(parent) ? parent : callableAround(parent)
        const name = callable && nameOf(callable)

        return (
          name !== null &&
          (name.name === 'VariableDefinition' ? isNameIdle(name, depth + 1) : isKeyIdle(name, depth + 1))
        )
      }

      case 'VariableDeclaration': {
        const target = node.prevSibling?.name === 'Equals' ? node.prevSibling.prevSibling : null

        return (
          target !== null &&
          nodesOf(target, /^VariableDefinition$/).every((definition) => isNameIdle(definition, depth + 1))
        )
      }
    }

    return false
  }

  /**
   * The name being called. If it was renamed on import (`import { config as loadEnv } from 'dotenv'`), the original
   * name.
   */
  function importedName(callee: SyntaxNode): string {
    const name = lastName(text(callee))
    const renamed = nodesOf(source.top, /^PatternProperty$/).find(
      (item) => callee.name === 'VariableName' && text(item.getChild('VariableDefinition')) === name,
    )

    return renamed ? text(renamed.firstChild) : name
  }

  /** `dotenv.config()`, `admin.storage().bucket()`, and `(0, auth_1.getAuth)(app)` of compiled TypeScript. */
  function isMemberIdle(member: SyntaxNode, depth: number): boolean {
    const name = lastName(text(member))

    // `dotenv_1.default.config()`
    if (name === 'default') {
      return isIdle(member, depth + 1)
    }

    // `admin.initializeApp(functions.config().firebase)` of Cloud Functions: the project it runs in.
    if (name === 'firebase' && member.parent?.name === 'ArgList') {
      const call = member.parent.parent

      return lastName(text(call && calleeOf(call))) === 'initializeApp' && argsOf(call as SyntaxNode).length === 1
    }

    const group = member.parent?.parent?.name === 'ParenthesizedExpression' ? member.parent.parent : null
    const callee = group ?? member
    const call = callee.parent

    return call?.name === 'CallExpression' && call.firstChild?.from === callee.from && isIdle(callee, depth + 1)
  }

  /**
   * Whether nobody uses that name. If this is not where it was declared, there is no telling where it belongs, so the
   * whole code is looked at.
   */
  function isNameIdle(definition: SyntaxNode, depth: number, scope = scopeOf(source, definition)): boolean {
    return nodesOf(scope, /^(?:VariableName|PropertyDefinition)$/).every(
      (use) =>
        text(use) !== text(definition) ||
        // `auth` in `{ auth: 1 }` is only a key.
        (use.name === 'PropertyDefinition' && use.nextSibling !== null) ||
        isInside(use, definition) ||
        isIdle(use, depth + 1),
    )
  }

  /**
   * Whether nobody uses the property of that name (`x.auth`, `const { auth } = x`). Whose property it is is unknown;
   * only the name is looked at.
   */
  function isKeyIdle(key: SyntaxNode | null, depth: number): boolean {
    const name = text(key).replace(/^['"]|['"]$/g, '')

    if (checking.has(name)) {
      return true
    }

    checking.add(name)

    const isUnused =
      /^[\w$#]+$/.test(name) &&
      isModuleUnread() &&
      nodesOf(source.top, /^(?:(?:Private)?PropertyName|PatternProperty)$/).every(
        (use) =>
          text(use.name === 'PatternProperty' ? use.firstChild : use) !== name ||
          use.from === key?.from ||
          (use.name === 'PatternProperty' ? isBoundIdle(use, depth) : isKeyUseIdle(use, name, depth)),
      )

    checking.delete(name)

    return isUnused
  }

  /** `const { auth, db } = init()`: whether the extracted name is unused. */
  function isBoundIdle(pattern: SyntaxNode, depth: number): boolean {
    const bound = pattern.getChild('VariableDefinition')

    return bound !== null && isNameIdle(bound, depth + 1)
  }

  function isKeyUseIdle(use: SyntaxNode, name: string, depth: number): boolean {
    const member = use.parent
    const holder = member?.parent

    if (member?.name !== 'MemberExpression') {
      return false
    }

    // The place where it is assigned.
    if (holder?.name === 'AssignmentExpression' && holder.firstChild?.from === member.from) {
      return true
    }

    // `admin.auth()` is checked separately under its own name.
    const isService = holder?.name === 'CallExpression' && holder.firstChild?.from === member.from && SERVICE.test(name)

    return isService && /^\w*admin\w*(?:\.default)?$/i.test(text(member.firstChild)) ? true : isIdle(member, depth + 1)
  }

  /** Whether `module.exports` is never read back as a whole: `const { auth } = module.exports`. */
  function isModuleUnread(): boolean {
    return nodesOf(source.top, /^(?:VariableName|PropertyName)$/).every((use) => {
      const node = use.name === 'PropertyName' && use.parent !== null ? use.parent : use

      return (
        text(use) !== 'exports' ||
        node.parent?.name === 'MemberExpression' ||
        (node.parent?.name === 'AssignmentExpression' && node.parent.firstChild?.from === node.from) ||
        // The first line of compiled TypeScript.
        /^Object\.defineProperty$/.test(text(node.parent?.parent?.firstChild))
      )
    })
  }

  for (const call of nodesOf(source.top, /^CallExpression$/)) {
    const name = loadedName(call)

    if (name !== null && idle.get(name) !== false) {
      idle.set(name, isIdle(call) && !(isStatement(call) && runsFile(name.slice(9, -2))))
    }
  }

  return [...idle].filter(([, isUnused]) => isUnused).map(([name]) => name)
}
