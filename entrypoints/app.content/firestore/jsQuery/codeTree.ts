import type { javascriptLanguage } from '@codemirror/lang-javascript'

// Looks at the syntax tree of the user's code. Shared by codeShape.ts (shape) and codeIdle.ts (things not used).
// It knows nothing about meaning: the functions here look only at one node and what surrounds it.

export type SyntaxNode = ReturnType<typeof javascriptLanguage.parser.parse>['topNode']

/** The user's text and its tree. */
export type Source = { code: string; top: SyntaxNode }

const CALLABLE = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunction|MethodDeclaration)$/

/** `top` and the nodes inside it whose name matches, in text order. */
export function nodesOf(top: SyntaxNode, name: RegExp): SyntaxNode[] {
  const nodes: SyntaxNode[] = []

  top.cursor().iterate((ref) => {
    if (name.test(ref.name)) {
      nodes.push(ref.node)
    }
  })

  return nodes
}

export function textOf({ code }: Source, node: SyntaxNode | null | undefined): string {
  return node ? code.slice(node.from, node.to) : ''
}

/** An object method (`{ open(key) {} }`) is a Property with a parameter list. */
export function isCallable(node: SyntaxNode): boolean {
  return CALLABLE.test(node.name) || (node.name === 'Property' && node.getChild('ParamList') !== null)
}

/** The enclosing function. null at the top level. */
export function callableAround(node: SyntaxNode): SyntaxNode | null {
  let at = node.parent

  while (at !== null && !isCallable(at)) {
    at = at.parent
  }

  return at
}

export function isInside(node: SyntaxNode, outer: SyntaxNode): boolean {
  return outer.from <= node.from && node.to <= outer.to
}

const BLOCK_SCOPE = /^(?:Block|ForStatement|CatchClause|SwitchBody|ClassExpression)$/

/** The scope a declared name lives in. At the top level, the root of the tree. */
export function scopeOf({ code }: Source, definition: SyntaxNode): SyntaxNode {
  const declaration = definition.parent
  // The name of a function or class declaration belongs to the scope outside it.
  const isOwnName = /^(?:Function|Class)Declaration$/.test(declaration?.name ?? '')
  const isVar =
    /^(?:VariableDeclaration|For\w*Spec)$/.test(declaration?.name ?? '') &&
    /\bvar\b/.test(code.slice(declaration?.from, definition.from))
  let node = (isOwnName ? declaration?.parent : declaration) ?? definition

  while (node.parent !== null) {
    if (isCallable(node) || node.name === 'StaticBlock' || (!isVar && BLOCK_SCOPE.test(node.name))) {
      return node
    }

    node = node.parent
  }

  return node
}

export function argsOf(call: SyntaxNode): SyntaxNode[] {
  return call.getChild('ArgList')?.getChildren('Expression') ?? []
}

export function calleeOf(call: SyntaxNode): SyntaxNode | null {
  return call.name === 'NewExpression' ? (call.getChild('new')?.nextSibling ?? null) : call.firstChild
}

/**
 * `(0, app_1.initializeApp)(…)` is compiled TypeScript, so the last name is taken. Only a short stretch at the end is
 * looked at: for a function called where it is written (`(() => {…})()`) the text is the whole code, and on a long
 * string in it (base64) the regular expression would take time proportional to the square of the length.
 */
export function lastName(text: string): string {
  return /([\p{ID_Continue}$]+)[^\p{ID_Continue}$]*$/u.exec(text.slice(-100))?.[1] ?? ''
}

/** The node of the name by which a function or class is called. null if there is none. */
export function nameOf(node: SyntaxNode): SyntaxNode | null {
  if (node.prevSibling?.name === 'Equals') {
    const target = node.prevSibling.prevSibling

    return target?.name === 'MemberExpression' ? target.lastChild : target
  }

  return (
    (/^(?:FunctionExpression|ArrowFunction)$/.test(node.name) && node.parent?.name === 'Property'
      ? node.parent.getChild('PropertyDefinition')
      : null) ??
    node.getChild('VariableDefinition') ??
    node.getChild('PropertyDefinition') ??
    node.getChild('PrivatePropertyDefinition')
  )
}

/** Whether it is being called here. Passing it without calling it (`keys.map(open)`) does not count. */
export function isCalled({ from, parent }: SyntaxNode): boolean {
  return parent !== null && /^(?:Call|New)Expression$/.test(parent.name) && calleeOf(parent)?.from === from
}
