// Seed: Firestore documents.
//
// What is planted is exactly what we want to check. The `why` of each collection states which known bug, or which of
// the things the tools cannot prove, it corresponds to. Dummy data without a reason is not added: it would turn the
// export green while asking nothing.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { SeedError, api, chunk } from './seed-http.mjs'

/** The only mark that tells what we made from what we did not. It is also the boundary of `--drop`. */
export const PREFIX = 'fx_'

// In Firestore REST, a Value has its type name as the key. **Types are not inferred from values**: whether `1` is an
// integer or a double, and whether `null` is a nullValue or a missing field, is exactly the kind of distinction this
// repository's tests are meant to catch, and if the seed guessed at it, what we want to check would be blurred.
export const v = {
  str: (s) => ({ stringValue: s }),
  int: (n) => ({ integerValue: String(n) }),
  dbl: (n) => ({ doubleValue: n }),
  bool: (b) => ({ booleanValue: b }),
  nul: () => ({ nullValue: null }),
  ts: (rfc3339) => ({ timestampValue: rfc3339 }),
  geo: (lat, lng) => ({ geoPointValue: { latitude: lat, longitude: lng } }),
  bytes: (b64) => ({ bytesValue: b64 }),
  ref: (projectId, path, database) => ({ referenceValue: docName(projectId, path, database) }),
  arr: (...values) => ({ arrayValue: { values } }),
  map: (fields) => ({ mapValue: { fields } }),
}

/**
 * The wire name of a document. Without `database` it is `(default)` (before 2026-09-24 that was the only one). A named
 * database is chosen with `--database`: to see the query editor of the Enterprise edition in the real console, that
 * database needs data. **References point to the same database too**: if references to documents of another database
 * were mixed into that database's results, what we want to check would be blurred.
 */
export function docName(projectId, path, database = DEFAULT_DATABASE) {
  return `projects/${projectId}/databases/${database}/documents/${path}`
}

/** The wire id of the default database. In console URLs it is `-default-` (consoleDatabaseSegment). */
export const DEFAULT_DATABASE = '(default)'

/**
 * The database segment of a console URL. The default is `-default-`; a named one is its name as it is (measured
 * 2026-09-24).
 */
export function consoleDatabaseSegment(database = DEFAULT_DATABASE) {
  return database === DEFAULT_DATABASE ? '-default-' : encodeURIComponent(database)
}

export const base = (p, database = DEFAULT_DATABASE) =>
  `https://firestore.googleapis.com/v1/projects/${p}/databases/${encodeURIComponent(database)}/documents`

export const firestore = {
  name: 'firestore',
  why: 'The full path of a basic export. The only surface this extension is actually attached to right now.',
  requires: ['firestore.googleapis.com'],
  // INFO: A named database (Enterprise) has no query builder, so we send people to the data tab (Panel view and the
  // query editor toggle are there).
  supportsDatabase: true,
  consoleUrl: (p, database = DEFAULT_DATABASE) =>
    database === DEFAULT_DATABASE
      ? `https://console.firebase.google.com/project/${p}/firestore/databases/-default-/data?view=query-view`
      : `https://console.firebase.google.com/project/${p}/firestore/databases/${consoleDatabaseSegment(database)}/data`,

  plan({ projectId, database = DEFAULT_DATABASE }) {
    const groups = [
      {
        collection: 'fx_basic',
        why: 'The default path of Tier 2. One ordinary collection with every column filled and mixed types.',
        docs: [1, 2, 3, 4, 5, 6].map((i) => ({
          path: `fx_basic/b${i}`,
          fields: {
            name: v.str(`item ${i}`),
            qty: v.int(i * 3),
            price: v.dbl(i * 1000.5),
            active: v.bool(i % 2 === 0),
            updated: v.ts(`2026-08-2${i}T01:16:09Z`),
          },
        })),
      },
      {
        collection: 'fx_paging',
        why:
          'Pagination. The console\'s default page is 100, so 120 documents always make several pages: ' +
          'whether the `Previous page` aria-label and the range-label in util.ts still work, and whether the row count check ' +
          'is right, can never be seen with a one-page collection.',
        docs: Array.from({ length: 120 }, (_, i) => {
          const n = i + 1
          return {
            path: `fx_paging/p${String(n).padStart(3, '0')}`,
            fields: { n: v.int(n), label: v.str(`row ${n}`), page: v.int(Math.ceil(n / 100)) },
          }
        }),
      },
      {
        collection: 'fx_types',
        why:
          'One of each type. **The string the console draws** for each type is itself the output of a basic export ' +
          '(basic exports the text on the screen as it is). This is where locale-dependent text gets in, ' +
          'such as the timestamps of a Korean console.',
        docs: [
          { id: 't01_string', f: { v: v.str('ordinary string') } },
          { id: 't02_string_empty', f: { v: v.str('') } },
          { id: 't03_string_long', f: { v: v.str('a'.repeat(300)) } },
          { id: 't04_int', f: { v: v.int(42) } },
          { id: 't05_int_zero', f: { v: v.int(0) } },
          { id: 't06_int_negative', f: { v: v.int(-7) } },
          { id: 't07_int_big', f: { v: v.int('9007199254740993') } },
          { id: 't08_double', f: { v: v.dbl(3.14159) } },
          { id: 't09_double_zero', f: { v: v.dbl(0) } },
          { id: 't10_bool_true', f: { v: v.bool(true) } },
          { id: 't11_bool_false', f: { v: v.bool(false) } },
          { id: 't12_null', f: { v: v.nul() } },
          { id: 't13_timestamp', f: { v: v.ts('2026-08-24T04:16:09Z') } },
          { id: 't14_geopoint', f: { v: v.geo(37.5665, 126.978) } },
          { id: 't15_reference', f: { v: v.ref(projectId, 'fx_basic/b1', database) } },
          { id: 't16_bytes', f: { v: v.bytes('ZmlyZXhwb3J0') } },
          { id: 't17_array_flat', f: { v: v.arr(v.str('a'), v.int(1), v.bool(true)) } },
          { id: 't18_array_empty', f: { v: { arrayValue: {} } } },
          // **Firestore rejects an array inside an array** ("Nested arrays are not allowed", measured 2026-09-01). To
          // see nesting we have to go one level around: array → map → array. How the console draws this in one cell
          // becomes the output of a basic export.
          { id: 't19_array_of_maps', f: { v: v.arr(v.map({ k: v.str('nested'), n: v.arr(v.int(1), v.int(2)) })) } },
          { id: 't20_map', f: { v: v.map({ a: v.str('x'), b: v.int(2) }) } },
          { id: 't21_map_empty', f: { v: { mapValue: {} } } },
          { id: 't22_map_deep', f: { v: v.map({ a: v.map({ b: v.map({ c: v.str('deep') }) }) }) } },
          {
            // Everything in one document. Only this one row shows how a screen with 11 columns is drawn.
            id: 't23_all_in_one',
            f: {
              f_string: v.str('all'),
              f_int: v.int(1),
              f_double: v.dbl(1.5),
              f_bool: v.bool(false),
              f_null: v.nul(),
              f_ts: v.ts('2026-01-02T03:04:05Z'),
              f_geo: v.geo(0, 0),
              f_ref: v.ref(projectId, 'fx_basic/b2', database),
              f_bytes: v.bytes('AAEC'),
              f_array: v.arr(v.int(1), v.int(2)),
              f_map: v.map({ k: v.str('v') }),
            },
          },
        ].map((d) => ({ path: `fx_types/${d.id}`, fields: d.f })),
      },
      {
        collection: 'fx_int64',
        why:
          '**Integers beyond 2^53.** basic reads from the text of the table: number cells as numbers from `parse`, ' +
          'map and array cells as JSON from `parse` (this was the fifth place where data was lost). For a map or array cell to be read as JSON, it must not contain non-JSON text such as timestamp, reference or ' +
          'geopoint, so the map in the hand-made `types` (`t43`) cannot show that case. So ' +
          'there are maps and arrays that hold only large integers and values drawn as JSON (small integers, strings). The boundary (2^53 − 1, 2^53), both ends of int64, and ' +
          'a double drawn in the shape of an integer (1e20; basic cannot tell int64 from double) are asked about too.',
        docs: [
          { id: 'i01_maxsafe', f: { v: v.int('9007199254740991') } },
          { id: 'i02_pow53', f: { v: v.int('9007199254740992') } },
          { id: 'i03_beyond', f: { v: v.int('9007199254740993') } },
          { id: 'i04_neg_beyond', f: { v: v.int('-9007199254740993') } },
          { id: 'i05_int64_max', f: { v: v.int('9223372036854775807') } },
          { id: 'i06_int64_min', f: { v: v.int('-9223372036854775808') } },
          { id: 'i07_map', f: { v: v.map({ big: v.int('9007199254740993'), max: v.int('9223372036854775807'), small: v.int(1), s: v.str('x') }) } },
          { id: 'i08_array', f: { v: v.arr(v.int('9007199254740993'), v.int('-9223372036854775808'), v.int(7)) } },
          { id: 'i09_map_deep', f: { v: v.map({ a: v.map({ b: v.int('9223372036854775807') }) }) } },
          // Firestore rejects an array inside an array, so we go one level around: array → map → array.
          { id: 'i10_array_of_maps', f: { v: v.arr(v.map({ n: v.int('9007199254740995') })) } },
          { id: 'i11_map_of_array', f: { v: v.map({ list: v.arr(v.int('9007199254740993'), v.int('-9007199254740995')) }) } },
          { id: 'i12_double_big', f: { v: v.dbl(1e20) } },
          { id: 'i13_map_double_big', f: { v: v.map({ d: v.dbl(1e20), i: v.int('9007199254740993') }) } },
        ].map((d) => ({ path: `fx_int64/${d.id}`, fields: d.f })),
      },
      {
        collection: 'fx_quoting',
        why:
          'Every place where CSV breaks. RFC4180 quoting, Unicode after the BOM, and **CSV injection**: ' +
          'Excel reads cells starting with `=`/`+`/`-`/`@` as formulas. How we export ' +
          'those has not been checked by anyone yet.',
        docs: [
          { id: 'q01_comma', s: 'a,b,c' },
          { id: 'q02_dquote', s: 'she said "hi"' },
          { id: 'q03_squote', s: "it's fine" },
          { id: 'q04_newline_lf', s: 'line1\nline2' },
          { id: 'q05_newline_crlf', s: 'line1\r\nline2' },
          { id: 'q06_tab', s: 'a\tb' },
          { id: 'q07_semicolon', s: 'a;b' },
          { id: 'q08_all_at_once', s: 'x,"y"\nz' },
          { id: 'q09_injection_eq', s: '=1+1' },
          { id: 'q10_injection_plus', s: '+SUM(A1)' },
          { id: 'q11_injection_minus', s: '-2+3' },
          { id: 'q12_injection_at', s: '@cmd' },
          { id: 'q13_leading_space', s: '  leading and trailing  ' },
          { id: 'q14_hangul', s: '한글과 띄어쓰기' },
          { id: 'q15_emoji', s: '🔥📤 export' },
          { id: 'q16_rtl', s: 'مرحبا שלום' },
          { id: 'q17_zero_width', s: 'a​b' },
          { id: 'q18_looks_numeric', s: '0123' },
          { id: 'q19_looks_exponent', s: '1e5' },
          { id: 'q20_looks_bool', s: 'true' },
          { id: 'q21_looks_null', s: 'null' },
          { id: 'q22_looks_date', s: '2026-08-24' },
          { id: 'q23_bom_inside', s: 'a﻿b' },
        ].map((d) => ({ path: `fx_quoting/${d.id}`, fields: { v: v.str(d.s), note: v.str(d.id) } })),
      },
      {
        collection: 'fx_sparse',
        why:
          '**The source of `count_partial` and the place where the column shift bug lives.** When the documents have different sets of ' +
          'fields, the console draws the union as columns and leaves missing cells empty. Empty cell→0 was fixed ' +
          'on 2026-09-04, so there are now two things to look at here: ' +
          'whether an empty cell really goes out empty, and whether a document whose values are all 0, such as s6_ints, survives. ' +
          '**Nobody has yet seen with their own eyes whether the console really draws the union. This is where to look.** ' +
          'The key order is shuffled on purpose too.',
        docs: [
          { id: 's1_abc', f: { a: v.str('a1'), b: v.str('b1'), c: v.str('c1') } },
          { id: 's2_ac', f: { a: v.str('a2'), c: v.str('c2') } },
          { id: 's3_b', f: { b: v.str('b3') } },
          { id: 's4_cba', f: { c: v.str('c4'), b: v.str('b4'), a: v.str('a4') } },
          { id: 's5_d_only', f: { d: v.str('d5') } },
          { id: 's6_ints', f: { a: v.int(0), b: v.int(0), c: v.int(0) } },
          { id: 's7_empty_strings', f: { a: v.str(''), b: v.str(''), c: v.str('') } },
          { id: 's8_nulls', f: { a: v.nul(), b: v.nul(), c: v.nul() } },
        ].map((d) => ({ path: `fx_sparse/${d.id}`, fields: d.f })),
      },
      {
        collection: 'fx_empty',
        why:
          "Documents with no fields at all. The 'empty document' regression in `saveData.emptyFields.test.ts` pins this case " +
          'on a fake DOM, and it has not been seen in the real console yet. It is also where dropping empty rows ' +
          'raises the row count warning.',
        docs: [
          { path: 'fx_empty/e1_no_fields', fields: {} },
          { path: 'fx_empty/e2_no_fields', fields: {} },
          { path: 'fx_empty/e3_has_one', fields: { a: v.str('the only one with a value') } },
        ],
      },
      {
        collection: 'fx_fieldnames',
        why:
          '**Spaces in column names.** Plants a field name with a trailing space (`"suspended "`): ' +
          'if the header is read with `innerText.trim()`, that column never matches the key in the cached document, so advanced ' +
          'fails to restore just that column, and the column name in the file differs from the original. **This collection answered that question on ' +
          "2026-09-23**: the console draws a th as `' ' + name + ' '` and keeps the name's own spaces in between " +
          'as they are (a trailing space was drawn as `" #  "`). Running Tier 2 here also showed that the column names in the file equal the field ' +
          'names on the wire (PASS 24/FAIL 0). It plays the same role as `fx_idshapes` does for Document IDs, and ' +
          'if the console ever changes that template, it shows here first. The value of the field with the trailing space is a timestamp '
          + 'on purpose too: that way one screen also asks whether advanced restores **the column of that name** from the cache. '
          + 'Names with tabs or line breaks are not here: ' +
          'we have not checked whether Firestore accepts them, and one bad item kills the whole batch.',
        docs: [
          // Only the field with the trailing space has a timestamp value. **Whether the name matched and whether the
          // value was restored are different questions**, and with a string, basic and advanced would give the same
          // value, so the second question could not be asked.
          { path: 'fx_fieldnames/f1_trailing', fields: { nombre: v.str('trailing space'), 'suspended ': v.ts('2026-08-24T04:16:09Z') } },
          { path: 'fx_fieldnames/f2_leading', fields: { nombre: v.str('leading space'), ' leading': v.str('sí') } },
          { path: 'fx_fieldnames/f3_inner', fields: { nombre: v.str('two spaces inside'), 'a  b': v.str('sí') } },
          { path: 'fx_fieldnames/f4_plain', fields: { nombre: v.str('control without spaces'), plain: v.str('sí') } },
        ],
      },
      {
        collection: 'fx_idshapes',
        why:
          '**Document ID type bug.** We use the ID cell drawn by the console directly as the cache key, and ' +
          'if an ID that reads as a number, such as `007` or `1e5`, is flattened to a Number somewhere, the keys no longer match. ' +
          'From the second line on are candidates whose cell text may differ from the original: `000111` is a numeric ID with leading zeros, ' +
          'spaces, tabs, line breaks and NBSP ask whether the text on screen (`innerText.trim()`) departs from the wire ID, and ' +
          'quotes and brackets ask whether detect reads the ID as a value. ' +
          '`__.*__` and `.`/`..` are names Firestore rejects, so they are not here.',
        docs: [
          '007', '-1', '1e5', '0', '00', '1.0', 'true', 'null', 'NaN', 'Infinity',
          '0x10', '2026-08-24', 'a.b', 'a-b_c~d', 'UPPER', '가나다',
          'aB3xY9zQ1wE5rT7yU2iO',
          'z'.repeat(120),
          '000111', '+1', '-0', '2.50', '9007199254740993', '1234567890123456789012',
          '186 ', ' 186', 'a  b', 'a\tb', 'a\nb', '186\u00a0',
          '"q"', '[1]', '{a: 1}',
        ].map((id) => ({ path: `fx_idshapes/${id}`, fields: { v: v.str(`id=${id}`) } })),
      },
      {
        collection: 'fx_pagecols',
        why:
          '**Do the columns differ from page to page?** The console\'s default page is 50, so 60 documents make two pages, and only the second page (c51~c60) ' +
          'has a `late` field, a longer `tags` array and a `meta` map one level deeper. Before 2026-09-23 the first row decided the CSV header, ' +
          'so if the console draws its th separately for each page, the cells of the second page were shifted under the first page\'s header. ' +
          'Now the columns are the union of all rows (csv.ts), and flattening maps and arrays also decides the columns after ' +
          'looking at the whole file: this asks whether both are right with real data that spans several pages.',
        docs: Array.from({ length: 60 }, (_, i) => {
          const n = i + 1
          const isLate = n > 50
          const fields = {
            n: v.int(n),
            tags: isLate ? v.arr(v.str(`t${n}a`), v.str(`t${n}b`), v.str(`t${n}c`)) : v.arr(v.str(`t${n}a`)),
            meta: isLate ? v.map({ k: v.int(n), extra: v.map({ deep: v.bool(true) }) }) : v.map({ k: v.int(n) }),
          }

          if (isLate) {
            fields.late = v.str(`late ${n}`)
          }

          return { path: `fx_pagecols/c${String(n).padStart(2, '0')}`, fields }
        }),
      },
      {
        collection: 'fx_wide',
        why:
          '**Documents with more than 49 fields.** The console\'s result table makes the union of the page\'s fields into columns in alphabetical order and **by default draws only the first ' +
          '49** (console bundle, 2026-10-10). The rest appear in the DOM only when turned on in the column picker. ' +
          'basic scrapes only the drawn columns (scrapTable), so `f50`~`f60` are missing from the file, and the card after the export says so. advanced ' +
          'fills them in from the cache (withHiddenFields in merge.ts, fixed the same day). Those three are asked about here. With 60 documents there are two pages.',
        docs: Array.from({ length: 60 }, (_, i) => {
          const n = i + 1
          const fields = {}

          for (let k = 1; k <= 60; k += 1) {
            fields[`f${String(k).padStart(2, '0')}`] = v.int(n * 100 + k)
          }

          return { path: `fx_wide/w${String(n).padStart(2, '0')}`, fields }
        }),
      },
      {
        collection: 'fx_parent',
        why:
          '**`collection_group` scope.** A mismatch that has to be checked in a browser and ' +
          'has not been checked yet: the reading side uses the scraped Document ID cell directly ' +
          'as the key, so it matches the key on the writing side only if the console draws the **full path with a leading slash** in that column. ' +
          'The question can be asked only if two parents have a subcollection of the same name.',
        docs: [
          { path: 'fx_parent/pa', fields: { label: v.str('Parent A') } },
          { path: 'fx_parent/pb', fields: { label: v.str('Parent B') } },
          ...['pa', 'pb'].flatMap((p) =>
            [1, 2, 3, 4].map((i) => ({
              path: `fx_parent/${p}/fx_group/${p}_g${i}`,
              fields: { owner: v.str(p), n: v.int(i), label: v.str(`${p} child ${i}`) },
            })),
          ),
        ],
      },
    ]

    return {
      groups: groups.map((g) => ({ name: g.collection, why: g.why, count: g.docs.length })),
      items: groups.flatMap((g) => g.docs.map((d) => ({ id: d.path, fields: d.fields }))),
    }
  },

  async apply(ctx, items) {
    let created = 0
    for (const batch of chunk(items, 200)) {
      const writes = batch.map((d) => ({ update: { name: docName(ctx.projectId, d.id, ctx.database), fields: d.fields } }))
      const res = await api(ctx, `${base(ctx.projectId, ctx.database)}:commit`, { method: 'POST', body: { writes } })
      created += (res.writeResults ?? []).length
    }
    return { created }
  },

  async drop(ctx, items) {
    let deleted = 0
    for (const batch of chunk(items, 200)) {
      const writes = batch.map((d) => ({ delete: docName(ctx.projectId, d.id, ctx.database) }))
      const res = await api(ctx, `${base(ctx.projectId, ctx.database)}:commit`, { method: 'POST', body: { writes } })
      deleted += (res.writeResults ?? []).length
    }
    return { deleted }
  },

  /** Reads back whether what was seeded is really there. The runner calls it once after apply. */
  async verify(ctx, items) {
    const sample = items.filter((_, i) => i % 37 === 0).slice(0, 8)
    let found = 0
    for (const d of sample) {
      try {
        await api(ctx, `${base(ctx.projectId, ctx.database)}/${d.id.split('/').map(encodeURIComponent).join('/')}`)
        found++
      } catch (e) {
        if (!(e instanceof SeedError)) throw e
      }
    }
    return { checked: sample.length, found }
  },
}
