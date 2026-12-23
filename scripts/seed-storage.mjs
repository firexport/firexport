// Seed: Cloud Storage files.
//
// The response of the Storage file list has 15 metadata fields (docs/console-export-survey.md). **The tricky parts are
// paging and folder recursion.** That trickiness shows only if files are scattered across folders.
//
// The bucket name is not hardcoded. It differs by project (`.firebasestorage.app` and `.appspot.com` are both in use),
// and writing to the wrong bucket means writing over someone else's data. It is looked up at runtime, and if none is
// found, it does nothing and exits with 2.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { SeedError, api } from './seed-http.mjs'

/** The mark of the objects we uploaded, and the boundary of `--drop`. They all fold into one folder. */
export const PREFIX = 'fx-seed/'

const enc = (name) => encodeURIComponent(name)

async function findBucket(ctx) {
  // INFO: The emulator has no bucket list API (404, measured 2026-10-03). A bucket is created when first used, and this
  // is the name of a demo project's default bucket.
  if (ctx.emulator) return `${ctx.projectId}.appspot.com`
  const res = await api(ctx, `https://storage.googleapis.com/storage/v1/b?project=${ctx.projectId}&fields=items(name)`)
  const names = (res.items ?? []).map((b) => b.name)
  if (!names.length) {
    throw new SeedError(
      'NOT_PROVISIONED',
      `Project ${ctx.projectId} has no Storage bucket. Nothing was uploaded.\n` +
        '  A bucket exists only after Storage has been started once in the console, and that is for a person to do.',
    )
  }
  // Picks the default bucket. If neither exists, uses the first one by name and prints which one it is.
  return (
    names.find((n) => n === `${ctx.projectId}.firebasestorage.app`) ??
    names.find((n) => n === `${ctx.projectId}.appspot.com`) ??
    names.sort()[0]
  )
}

// A 1x1 transparent PNG. These are real image bytes, so the console draws a thumbnail; text with only its contentType
// changed would not open that path.
const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const BOUNDARY = 'fx-seed-boundary'

/**
 * One emulator upload: puts the metadata (contentType, custom) and the body in a single `uploadType=multipart` request.
 * The emulator discards the Content-Type of `uploadType=media` (everything becomes `application/octet-stream`), does
 * not respond when the body is JSON, and gives a 501 for a metadata PATCH (v1) (measured 2026-10-03, firebase-tools
 * 15.12.0). The path for the real GCS is left as it is.
 */
export function multipartUpload(o, body) {
  const meta = { name: o.id, contentType: o.contentType, ...(o.meta ? { metadata: o.meta } : {}) }
  return {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${BOUNDARY}` },
    body: Buffer.concat([
      Buffer.from(
        `--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
          `--${BOUNDARY}\r\nContent-Type: ${o.contentType}\r\n\r\n`,
      ),
      Buffer.from(body),
      Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
    ]),
  }
}

export const storage = {
  name: 'storage',
  why: 'Each file comes with 15 metadata fields in the response. The tricky parts of this surface are paging and folder recursion.',
  requires: ['storage.googleapis.com'],
  consoleUrl: (p) => `https://console.firebase.google.com/project/${p}/storage`,

  plan() {
    const t = (name, body, contentType, meta) => ({
      id: `${PREFIX}${name}`,
      body,
      contentType,
      meta,
    })

    return {
      groups: [
        { name: 'root files', why: 'How the console varies icons and previews by contentType.' },
        { name: 'folder recursion', why: '`nested/a/b/`, three levels. The list API is flat but the console draws it folded into folders: that boundary is the hard part of the export.' },
        { name: 'name quoting', why: 'File names with commas, spaces, Hangul and emoji. The place that breaks on the way out to CSV.' },
      ],
      items: [
        t('root/plain.txt', 'This is an ordinary text file.\nSecond line.\n', 'text/plain; charset=utf-8'),
        t('root/data.csv', 'a,b,c\n1,2,3\n"x,y",2,3\n', 'text/csv; charset=utf-8'),
        t('root/data.json', JSON.stringify({ hello: 'world', n: 1 }, null, 2), 'application/json'),
        t('root/pixel.png', PNG_1PX, 'image/png'),
        t('root/empty.bin', '', 'application/octet-stream'),
        t('root/with-metadata.txt', 'This file has custom metadata.', 'text/plain; charset=utf-8', {
          seededBy: 'firexport',
          note: 'a comma in the value, and "quotes"',
        }),
        t('nested/a/1.txt', 'one level', 'text/plain; charset=utf-8'),
        t('nested/a/b/2.txt', 'two levels', 'text/plain; charset=utf-8'),
        t('nested/a/b/c/3.txt', 'three levels', 'text/plain; charset=utf-8'),
        t('nested/a/b/c/4-long-name-to-wrap-the-column.txt', 'long name', 'text/plain; charset=utf-8'),
        t('naming/쉼표, 있는 이름.txt', 'comma and space in the name', 'text/plain; charset=utf-8'),
        t('naming/한글 파일명.txt', 'Hangul', 'text/plain; charset=utf-8'),
        t('naming/emoji-🔥.txt', 'emoji', 'text/plain; charset=utf-8'),
        t('naming/quote-"double".txt', 'quotes', 'text/plain; charset=utf-8'),
        t('naming/UPPER.TXT', 'uppercase extension', 'text/plain; charset=utf-8'),
      ],
    }
  },

  async apply(ctx, items) {
    const bucket = ctx.bucket ?? (ctx.bucket = await findBucket(ctx))
    ctx.log(`  storage: bucket ${bucket}`)
    let created = 0
    for (const o of items) {
      // The upload is uploadType=media, so the body becomes the object as it is. Only the PNG is decoded from base64.
      const isPng = o.contentType === 'image/png'
      const body = isPng ? Buffer.from(o.body, 'base64') : o.body
      if (ctx.emulator) {
        await api(ctx, `https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=multipart`, multipartUpload(o, body))
        created++
        continue
      }
      await api(ctx, `https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${enc(o.id)}`, {
        method: 'POST',
        body,
        headers: { 'Content-Type': o.contentType },
      })
      if (o.meta) {
        await api(ctx, `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${enc(o.id)}`, {
          method: 'PATCH',
          body: { metadata: o.meta },
        })
      }
      created++
    }
    return { created }
  },

  async drop(ctx, items) {
    const bucket = ctx.bucket ?? (ctx.bucket = await findBucket(ctx))
    let deleted = 0
    for (const o of items) {
      try {
        await api(ctx, `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${enc(o.id)}`, {
          method: 'DELETE',
          expect: 'text',
        })
        deleted++
      } catch (e) {
        // Something already gone is not a failure. Anything else is rethrown as it is.
        if (!(e instanceof SeedError) || e.code !== 'NOT_PROVISIONED') throw e
      }
    }
    return { deleted }
  },

  async verify(ctx, items) {
    const bucket = ctx.bucket ?? (ctx.bucket = await findBucket(ctx))
    const res = await api(
      ctx,
      `https://storage.googleapis.com/storage/v1/b/${bucket}/o?prefix=${enc(PREFIX)}&fields=items(name)`,
    )
    return { checked: items.length, found: (res.items ?? []).length }
  },
}
