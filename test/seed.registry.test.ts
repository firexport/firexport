// Pins the safety properties of the seed harness. **These are regression tests, not characterization tests**: the
// assertions here say "it must be this way", not "this is how it happens to be now".
//
// They protect one thing. **`--drop` cannot delete data we did not seed.** Two things hold up that property.
//   1. Every item ID starts with the mark of its service (below).
//   2. `drop(ctx, items)` receives the list to delete **only as an argument**. There is no code that scans the project.
//      (One exception: the server decides the IDs of indexes, so only the lists of the `fx_` groups in items are read.
//      seed.firestoreIndexes.test.ts protects that.)
// 2 is already enforced by the types, but 1 can be broken by a person every time an item is added, so a test protects
// it.

import { describe, expect, it } from 'vitest'

import { DEFAULT_SERVICES, MARKERS, SERVICES, serviceByName } from '../scripts/seed-registry.mjs'

const PROJECT = 'unit-test-project'

/** Takes a service from the registry. Throws if it is missing, because this repository's lint forbids `!`. */
function svc(name: string) {
  const found = serviceByName(name)
  if (!found) throw new Error(`the registry has no service named ${name}`)
  return found
}
const plans = SERVICES.map((s) => ({ service: s, plan: s.plan({ projectId: PROJECT }) }))

describe('seed registry', () => {
  it('every service fills in the whole contract', () => {
    for (const s of SERVICES) {
      expect(s.name, 'name').toBeTruthy()
      expect(s.why.length, `${s.name}: one sentence on why it is seeded`).toBeGreaterThan(10)
      expect(s.requires.length, `${s.name}: required APIs`).toBeGreaterThan(0)
      expect(s.consoleUrl(PROJECT), `${s.name}: console address`).toContain(PROJECT)
      expect(typeof s.apply, `${s.name}: apply`).toBe('function')
      expect(typeof s.drop, `${s.name}: drop`).toBe('function')
    }
  })

  it('finds a service by name and gives undefined for an unknown name', () => {
    expect(serviceByName('firestore')?.name).toBe('firestore')
    expect(serviceByName('no-such-service')).toBeUndefined()
  })

  it('one mark is registered for every service', () => {
    expect(Object.keys(MARKERS).sort()).toEqual(SERVICES.map((s) => s.name).sort())
  })

  it('optIn services are not in the list of seed and seed:drop without arguments', () => {
    // The 66,000 writes (firestore-bulk) and the long-running operations (firestore-indexes) run only when named
    // explicitly.
    const optIn = SERVICES.filter((s) => s.optIn).map((s) => s.name)
    expect(optIn.sort()).toEqual(['firestore-bulk', 'firestore-indexes'])
    // What a run without arguments seeds is still the four of 2026-09-01.
    expect(DEFAULT_SERVICES.map((s) => s.name)).toEqual(['firestore', 'auth', 'storage', 'dataconnect'])
  })
})

describe('drop boundary, the most important property of this harness', () => {
  it.each(plans)('$service.name: every item ID starts with the mark', ({ service, plan }) => {
    const marker = MARKERS[service.name] ?? '(no mark in the registry)'
    const strays = plan.items.filter((i) => !String(i.id).startsWith(marker))
    expect(
      strays.map((i) => i.id),
      `items without the mark (${marker})`,
    ).toEqual([])
  })

  it.each(plans)('$service.name: IDs are unique, since a duplicate makes one disappear when seeding', ({ plan }) => {
    const ids = plan.items.map((i) => String(i.id))
    expect(ids.length - new Set(ids).size, 'number of duplicate IDs').toBe(0)
  })

  it.each(plans)('$service.name: drop receives the list to delete as an argument', ({ service }) => {
    // A drop that takes no argument would choose its targets by itself, and from that moment the boundary is gone.
    expect(service.drop.length, '(ctx, items)').toBe(2)
  })

  it.each(plans)('$service.name: plan is pure and gives the same result when called twice', ({ service }) => {
    const a = service.plan({ projectId: PROJECT })
    const b = service.plan({ projectId: PROJECT })
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })
})

describe('what is seeded', () => {
  it.each(plans)('$service.name: has items, and every group states its reason', ({ plan }) => {
    expect(plan.items.length).toBeGreaterThan(0)
    for (const g of plan.groups) expect(g.why.length, `the why of ${g.name}`).toBeGreaterThan(10)
  })

  it('firestore: contains every path we want to check', () => {
    const ids = svc('firestore')
      .plan({ projectId: PROJECT })
      .items.map((i) => String(i.id))
    // Paging (console 100/page), collection_group, empty documents, column shift: each corresponds to a known bug.
    expect(ids.filter((p) => p.startsWith('fx_paging/')).length).toBeGreaterThan(100)
    expect(
      ids.some((p) => /^fx_parent\/[^/]+\/fx_group\//.test(p)),
      'collection_group subcollection',
    ).toBe(true)
    expect(ids).toContain('fx_empty/e1_no_fields')
    expect(ids).toContain('fx_sparse/s3_b')
  })

  it('firestore: really contains fields with spaces in their names, the place that asks about column names', () => {
    // A field name with a trailing space caused cache_partial (2026-09-23). The question is about the **name**, not the
    // value, so this is a different collection from fx_quoting.
    const names = svc('firestore')
      .plan({ projectId: PROJECT })
      .items.filter((i) => String(i.id).startsWith('fx_fieldnames/'))
      .flatMap((i) => Object.keys(i.fields ?? {}))

    expect(names.some((name) => name !== name.trim())).toBe(true)
    expect(names.some((name) => /\s\s/.test(name))).toBe(true)
    // We have not checked whether Firestore accepts tabs and line breaks. One bad item kills the whole batch, so they
    // are not included.
    expect(names.some((name) => /[\t\n\r]/.test(name))).toBe(false)
  })

  it('firestore: has no array inside an array, since Firestore rejects it', () => {
    // Measured 2026-09-01: the whole commit gets a 400 with "Nested arrays are not allowed". One bad item kills the
    // whole batch, so we pin the property, not the values.
    const items = svc('firestore').plan({ projectId: PROJECT }).items
    const hasNestedArray = (val: unknown): boolean => {
      const value = val as { arrayValue?: { values?: unknown[] }; mapValue?: { fields?: Record<string, unknown> } }
      if (value?.arrayValue)
        return (value.arrayValue.values ?? []).some((x) => !!(x as { arrayValue?: unknown }).arrayValue)
      if (value?.mapValue) return Object.values(value.mapValue.fields ?? {}).some(hasNestedArray)
      return false
    }
    const bad = items.filter((i) => Object.values(i.fields ?? {}).some(hasNestedArray))
    expect(bad.map((i) => i.id)).toEqual([])
  })

  it('firestore: integers beyond 2^53 are inside maps and arrays that read as JSON, the place that asks about the map and array cells of basic', () => {
    // 2026-10-09. If a map or array cell also holds a timestamp, reference or geopoint, basic's parse cannot read it as
    // JSON and that case is not seen. So there must be a map and an array whose inner values are only integers and
    // strings, one of which exceeds the safe integers.
    type V = {
      integerValue?: string
      stringValue?: string
      arrayValue?: { values?: V[] }
      mapValue?: { fields?: Record<string, V> }
    }
    const leaves = (value: V): V[] =>
      value.arrayValue
        ? (value.arrayValue.values ?? []).flatMap(leaves)
        : value.mapValue
          ? Object.values(value.mapValue.fields ?? {}).flatMap(leaves)
          : [value]
    const isJsonFriendly = (value: V) =>
      leaves(value).every((leaf) => leaf.integerValue !== undefined || leaf.stringValue !== undefined)
    const hasBig = (value: V) =>
      leaves(value).some((leaf) => leaf.integerValue !== undefined && !Number.isSafeInteger(Number(leaf.integerValue)))
    const values = svc('firestore')
      .plan({ projectId: PROJECT })
      .items.filter((i) => String(i.id).startsWith('fx_int64/'))
      .map((i) => i.fields?.v as V)

    expect(
      values.some((value) => value.mapValue && isJsonFriendly(value) && hasBig(value)),
      'map',
    ).toBe(true)
    expect(
      values.some((value) => value.arrayValue && isJsonFriendly(value) && hasBig(value)),
      'array',
    ).toBe(true)
    // Both ends of int64 are there.
    const tops = values.map((value) => value.integerValue).filter((text) => text !== undefined)
    expect(tops).toEqual(expect.arrayContaining(['9223372036854775807', '-9223372036854775808']))
  })

  it('firestore: really contains values that break CSV', () => {
    const items = svc('firestore').plan({ projectId: PROJECT }).items
    const quoting = items.filter((i) => String(i.id).startsWith('fx_quoting/'))
    const values = quoting.map((i) => {
      const field = i.fields?.v as { stringValue?: string } | undefined
      return field?.stringValue ?? ''
    })
    expect(values.some((s) => s.includes(','))).toBe(true)
    expect(values.some((s) => s.includes('"'))).toBe(true)
    expect(values.some((s) => s.includes('\n'))).toBe(true)
    expect(values.some((s) => s.startsWith('='))).toBe(true) // CSV injection
  })

  it('auth: exceeds one console page (50), so that the paginator appears', () => {
    expect(svc('auth').plan({ projectId: PROJECT }).items.length).toBeGreaterThan(50)
  })

  it('storage: folders are at least three levels deep, since recursion is the only tricky part', () => {
    const ids = svc('storage')
      .plan({ projectId: PROJECT })
      .items.map((i) => String(i.id))
    expect(Math.max(...ids.map((n) => n.split('/').length))).toBeGreaterThanOrEqual(5)
  })

  it('dataconnect: writes only to tables it knows', () => {
    const items = svc('dataconnect').plan({ projectId: PROJECT }).items
    const tables = new Set(items.map((i) => i.table))
    expect([...tables].sort()).toEqual(['product', 'user'])
  })
})

// 2026-09-24: `--database` (a named database, for seeing the query editor of the Enterprise edition in the real
// console). These are regression tests. The default (`(default)`) must not change by a single character, and when a
// name is given, document names, references and console addresses must **all** point to that database: if only the
// references pointed to the default database, paths of another database would be mixed into that database's results.
describe('named database (--database)', () => {
  const refsOf = (plan: { items: Array<{ fields?: Record<string, unknown> }> }) =>
    plan.items.flatMap((i) =>
      Object.values(i.fields ?? {})
        .map((value) => (value as { referenceValue?: string }).referenceValue)
        .filter((ref): ref is string => typeof ref === 'string'),
    )

  it('only the three Firestore services know named databases', () => {
    const supporting = SERVICES.filter((s) => s.supportsDatabase).map((s) => s.name)
    expect(supporting.sort()).toEqual(['firestore', 'firestore-bulk', 'firestore-indexes'])
  })

  it('without database everything is as before: references are (default), the console is the query builder of -default-', () => {
    const plan = svc('firestore').plan({ projectId: PROJECT })
    expect(JSON.stringify(plan)).toBe(
      JSON.stringify(svc('firestore').plan({ projectId: PROJECT, database: '(default)' })),
    )
    expect(refsOf(plan).every((ref) => ref.startsWith(`projects/${PROJECT}/databases/(default)/documents/`))).toBe(true)
    expect(svc('firestore').consoleUrl(PROJECT)).toBe(
      `https://console.firebase.google.com/project/${PROJECT}/firestore/databases/-default-/data?view=query-view`,
    )
  })

  it('with database, references point to that database and the console is the data tab', () => {
    const plan = svc('firestore').plan({ projectId: PROJECT, database: 'enterprise-db' })
    const refs = refsOf(plan)

    expect(refs.length).toBeGreaterThan(0)
    expect(refs.every((ref) => ref.startsWith(`projects/${PROJECT}/databases/enterprise-db/documents/`))).toBe(true)
    // A named database (Enterprise) has no query builder, so view is not appended.
    expect(svc('firestore').consoleUrl(PROJECT, 'enterprise-db')).toBe(
      `https://console.firebase.google.com/project/${PROJECT}/firestore/databases/enterprise-db/data`,
    )
  })

  it('the seeded items (IDs) are the same for a different database, so the drop boundary does not change', () => {
    const ids = (database?: string) =>
      svc('firestore')
        .plan({ projectId: PROJECT, database })
        .items.map((i) => i.id)
    expect(ids('enterprise-db')).toEqual(ids())
  })
})
