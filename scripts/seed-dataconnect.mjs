// Seed: Data Connect rows (the console calls it SQL Connect).
//
// This is the surface measured in docs/console-export-survey.md: a whole table comes in one request with its types
// preserved, there are 0 native exports, and even the `view=` gate has the same structure as Firestore, so it is the
// cheapest place to verify the multi-surface plumbing. To do that verification, **the tables need rows.**
//
// The schema is not hardcoded. A Data Connect schema is decided by the project, so if the service does not have the
// tables we know (`product`, `user`), it **writes nothing and exits with 2.** Making up rows to fit an unknown schema
// would be planting a shape we invented in someone else's database.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { SeedError, api } from './seed-http.mjs'

/**
 * The UUID prefix of our rows. `--drop` deletes exactly this list with `id: {in: […]}`. It starts with `fc5eed` (=
 * fc-seed) so that the prefix can be read by eye.
 */
export const UUID_PREFIX = 'fc5eed00-0000-4000-8000-'
const uuid = (n) => `${UUID_PREFIX}${String(n).padStart(12, '0')}`

/** A GraphQL string literal. Its escaping rules are the same as JSON's, so stringify is enough. */
const gs = (s) => JSON.stringify(String(s))
const gv = (x) => (x === null ? 'null' : typeof x === 'number' ? String(x) : gs(x))

async function findService(ctx) {
  if (ctx.dcService) return ctx.dcService
  const res = await api(ctx, `https://firebasedataconnect.googleapis.com/v1/projects/${ctx.projectId}/locations/-/services`)
  const svc = (res.services ?? [])[0]?.name
  if (!svc) {
    throw new SeedError(
      'NOT_PROVISIONED',
      `Project ${ctx.projectId} has no Data Connect service. Nothing was written.\n` +
        '  It exists only after SQL Connect has been created once in the console. That decides the schema, so a person does it.',
    )
  }
  ctx.dcService = svc
  return svc
}

async function graphql(ctx, query) {
  const svc = await findService(ctx)
  const res = await api(ctx, `https://firebasedataconnect.googleapis.com/v1/${svc}:executeGraphql`, {
    method: 'POST',
    body: { query },
  })
  if (res.errors?.length) {
    throw new SeedError('API_ERROR', `Data Connect rejected the request: ${res.errors[0]?.message ?? '?'}`, JSON.stringify(res.errors).slice(0, 400))
  }
  return res.data ?? {}
}

/** Checks that the tables we rely on really exist in the service. If not, nothing is written. */
async function requireTables(ctx, tables) {
  const data = await graphql(ctx, 'query{__schema{mutationType{fields{name}}}}')
  const have = new Set((data.__schema?.mutationType?.fields ?? []).map((f) => f.name))
  const missing = tables.filter((t) => !have.has(`${t}_upsert`))
  if (missing.length) {
    throw new SeedError(
      'NOT_PROVISIONED',
      `The Data Connect schema has no table named ${missing.join(', ')}. Nothing was written.\n` +
        '  This seeder fits only the schema measured in docs/console-export-survey.md (product, user).\n' +
        '  If the schema differs, add its tables to this file by hand. It does not write by guessing.',
    )
  }
}

export const dataconnect = {
  name: 'dataconnect',
  why: 'A whole table comes in one request as type-preserving JSON, and there is no native export.',
  requires: ['firebasedataconnect.googleapis.com'],
  consoleUrl: (p) => `https://console.firebase.google.com/project/${p}/dataconnect`,

  plan() {
    const products = [
      { n: 1, name: 'Ordinary product', price: 12000, stock: 10, desc: 'Has a description', cat: 'basic' },
      { n: 2, name: 'Name, with a comma', price: 9900.5, stock: 3, desc: 'a,b,c', cat: 'quoting' },
      { n: 3, name: 'Name with "quotes"', price: 0, stock: 0, desc: 'she said "hi"', cat: 'quoting' },
      { n: 4, name: 'Description with a line break', price: 100, stock: 1, desc: 'line1\nline2', cat: 'quoting' },
      { n: 5, name: '=1+1', price: 1, stock: 1, desc: '+SUM(A1)', cat: 'injection' },
      { n: 6, name: '🔥 이모지 · مرحبا', price: 55.55, stock: 7, desc: '유니코드', cat: 'unicode' },
      { n: 7, name: 'No description', price: 300, stock: 2, desc: null, cat: 'empty value' },
      { n: 8, name: 'No category', price: 400, stock: 0, desc: 'category is null', cat: null },
      { n: 9, name: 'Very long description', price: 1, stock: 999, desc: 'long'.repeat(200), cat: 'length' },
      { n: 10, name: 'Decimal precision', price: 0.1 + 0.2, stock: 3, desc: 'does it become 0.30000000000000004', cat: 'number' },
      { n: 11, name: 'Large number', price: 1e9, stock: 2147483647, desc: 'Int upper limit', cat: 'number' },
      { n: 12, name: 'Negative number', price: -5.5, stock: -1, desc: 'negative numbers are accepted too', cat: 'number' },
    ]

    const users = [
      { n: 101, email: 'dc01@fx-seed.invalid', name: 'Ordinary user', phone: '+15005550101', addr: '1 Example Street, Seoul' },
      { n: 102, email: 'dc02@fx-seed.invalid', name: 'Name, with a comma', phone: '+15005550102', addr: 'Address, with a comma' },
      { n: 103, email: 'dc03@fx-seed.invalid', name: 'No address', phone: '+15005550103', addr: null },
      { n: 104, email: 'dc04@fx-seed.invalid', name: 'No phone', phone: null, addr: '4 Example Street, Seoul' },
      { n: 105, email: 'dc05@fx-seed.invalid', name: '🔥 이모지', phone: '+15005550105', addr: '유니코드 주소' },
      { n: 106, email: 'dc06@fx-seed.invalid', name: 'Line break\nin the name', phone: '+15005550106', addr: 'line1\nline2' },
    ]

    return {
      groups: [
        { name: 'product, 12 rows', why: 'Quoting, injection, Unicode, null, numeric precision. Every place where type-preserving JSON breaks on its way down to CSV.' },
        { name: 'user, 6 rows', why: 'A second table with some null columns. The path of switching tables and changing the set of columns.' },
      ],
      items: [
        ...products.map((p) => ({
          id: uuid(p.n),
          table: 'product',
          fields: {
            name: p.name,
            price: p.price,
            stockQuantity: p.stock,
            description: p.desc,
            imageUrl: `https://example.invalid/${p.n}.png`,
            category: p.cat,
          },
        })),
        ...users.map((u) => ({
          id: uuid(u.n),
          table: 'user',
          fields: { email: u.email, displayName: u.name, phoneNumber: u.phone, address: u.addr },
        })),
      ],
    }
  },

  async apply(ctx, items) {
    await requireTables(ctx, [...new Set(items.map((i) => i.table))])
    const sel = items
      .map((it, i) => {
        const data = [`id: ${gs(it.id)}`, ...Object.entries(it.fields).map(([k, val]) => `${k}: ${gv(val)}`)].join(', ')
        // **No selection set is attached.** The return type of `*_upsert` is a scalar (`Product_KeyOutput`), not an
        // object, so adding `{ id }` is rejected (measured 2026-09-01).
        return `  a${i}: ${it.table}_upsert(data: {${data}})`
      })
      .join('\n')
    const data = await graphql(ctx, `mutation {\n${sel}\n}`)
    return { created: Object.keys(data).length }
  },

  async drop(ctx, items) {
    await requireTables(ctx, [...new Set(items.map((i) => i.table))])
    let deleted = 0
    for (const table of [...new Set(items.map((i) => i.table))]) {
      const ids = items.filter((i) => i.table === table).map((i) => gs(i.id)).join(', ')
      const data = await graphql(ctx, `mutation { ${table}_deleteMany(where: {id: {in: [${ids}]}}) }`)
      deleted += Number(data[`${table}_deleteMany`] ?? 0)
    }
    return { deleted }
  },

  async verify(ctx, items) {
    const ids = items.filter((i) => i.table === 'product').map((i) => gs(i.id)).join(', ')
    const data = await graphql(ctx, `query { products(where: {id: {in: [${ids}]}}) { id } }`)
    return { checked: items.filter((i) => i.table === 'product').length, found: (data.products ?? []).length }
  },
}
