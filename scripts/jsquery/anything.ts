// The fields of a document that the rehearsal (rehearsal.ts) made up. Nobody knows what is in it, so it can be used as
// anything: `data.name.trim()`, `data.tags.map(…)`, `data.at.toDate()`, `data.price * 2`. Without the field the code
// would end there with an error, and the projects it opens after that point would never be seen.

import { FS } from './sdk'
import { isRehearsal, scope } from './state'

declare const require: (name: string) => any

const { Serializer } = require('FS_DIR/serializer.js')

/** Used as text, it is this. A name that contains this is a made-up one. */
const TEXT = 'fx-rehearsal'
/** Used as a number, it is this. It gets past `if (count < 5) throw`. */
const NUMBER = 1000
/** Nothing exists deeper than this, so code that walks a tree all the way down also ends. */
const DEEPEST = 8

const made = new WeakSet<object>()
const methods = new Set([
  ...[String, Number, Array, Date].flatMap((type) => Object.getOwnPropertyNames(type.prototype)),
  // `data.at.toDate()`, `data.owner.get()`
  ...['toDate', 'toMillis', 'isEqual', 'get', 'set', 'update', 'create', 'delete', 'data', 'doc', 'collection'],
  ...['listCollections', 'catch', 'finally', 'hasOwnProperty'],
])

/** With `method` it can also be called: `data.at` may be a field, or it may be the `at()` of an array. */
export function anything(depth = 0, method?: string): any {
  const target: any = method === undefined ? {} : () => undefined
  const next = () => anything(depth + 1)
  const proxy = new Proxy(target, {
    get(_, key) {
      switch (key) {
        case Symbol.toPrimitive:
          return (hint: string) => (hint === 'string' ? TEXT : NUMBER)
        case Symbol.iterator:
          return () => (depth < DEEPEST ? [next()] : [])[Symbol.iterator]()
        case 'constructor':
          return Object
        case 'length':
        case 'size':
          return 1
        case 'then':
        case 'toJSON':
          return undefined
      }

      // What the code put in: `data.total = 3`.
      return Object.hasOwn(target, key)
        ? target[key]
        : typeof key === 'symbol' || depth >= DEEPEST
          ? undefined
          : anything(depth + 1, methods.has(key) ? key : undefined)
    },
    has: () => true,
    apply(_, __, args) {
      if (method === 'toString') {
        return TEXT
      }

      return typeof args[0] === 'function' && method !== undefined && method in Array.prototype
        ? (depth < DEEPEST ? [next()] : ([] as any))[method](...args)
        : next()
    },
  })

  made.add(proxy)

  return proxy
}

/** Whether this is a made-up value or text built from one. */
export function isAnything(value: unknown): boolean {
  return typeof value === 'string' ? value.includes(TEXT) : made.has(Object(value))
}

/** The SDK checks for strings and numbers, so a made-up value is replaced with whatever fits that place. */
function replaces(holder: any, name: string, replacement: unknown) {
  const original = holder[name]

  holder[name] = function (this: unknown, ...args: unknown[]) {
    return original.apply(
      this,
      args.map((arg) => (made.has(Object(arg)) ? replacement : arg)),
    )
  }
}

if (isRehearsal) {
  const { Firestore, CollectionReference, DocumentReference, DocumentSnapshot, Query, Timestamp } = FS
  const { PipelineResult } = FS.Pipelines ?? {}

  for (const type of [DocumentSnapshot, PipelineResult]) {
    if (type !== undefined) {
      type.prototype.data = function () {
        return this.exists === false ? undefined : anything()
      }
      type.prototype.get = function () {
        return this.exists === false ? undefined : anything(1)
      }
    }
  }

  replaces(Firestore.prototype, 'doc', `${TEXT}/${TEXT}`)
  replaces(Firestore.prototype, 'collection', TEXT)
  replaces(Firestore.prototype, 'collectionGroup', TEXT)
  replaces(CollectionReference.prototype, 'doc', TEXT)
  replaces(DocumentReference.prototype, 'collection', TEXT)
  replaces(Query.prototype, 'limit', NUMBER)
  replaces(Query.prototype, 'limitToLast', NUMBER)
  replaces(Query.prototype, 'offset', NUMBER)
  replaces(Timestamp, 'fromDate', new Date())

  replaces(Serializer.prototype, 'encodeValue', null)

  const { parse } = JSON

  JSON.parse = (text, reviver) => {
    try {
      return parse(text, reviver)
    } catch (error) {
      if (isAnything(text)) {
        return anything()
      }

      throw error
    }
  }

  const { structuredClone } = scope

  scope.structuredClone = (value: unknown, ...rest: unknown[]) =>
    isAnything(value) ? value : structuredClone(value, ...rest)
}
