// Builds the sandbox page of the script runner and the SDK bundle (2026-12-16, stage 1 of scripts).
//
//   jsquery/jsquery.html  — `sandbox.pages` in the manifest. The content script opens it in a hidden iframe.
//   jsquery/sandbox.js    — the script of that page (scripts/jsquery/sandbox.ts).
//   jsquery/firestore.js  — the bundle that a new blob Worker loads for every run. `@google-cloud/firestore`
//                           (preferRest) + the Worker runtime (scripts/jsquery/worker.ts). **It is not run, only
//                           exposed as a function** (`self.__fxBundle`): the page takes its text, turns it into a blob
//                           URL and gives that to the Worker. The reason is in the header comment of sandbox.ts.
//
// **WXT calls this function first in both dev and build** (the `build:publicAssets` hook in wxt.config.ts): the result
// goes into `.wxt/jsquery/`, and those files are copied to `jsquery/` in the extension output. This way the dev server
// never serves the sandbox script from localhost, where CORS would block it because the sandbox's origin is null (a
// trap found by experiment). It is included only in the Chrome build, because Firefox has no sandbox pages. If the
// input is the same, it does not bundle again (`.hash`).
//
// By hand: `node scripts/jsquery-build.mjs [--out <dir>] [--no-minify] [--meta]`
//
// What is replaced so that it runs in a browser (shims/):
//  - google-auth-library → a substitute. It does not look for ADC, service accounts or a metadata server, and provides
//    the Worker's proxy authentication (`ProxyAuth` in transport.ts).
//  - google-gax → `fallback.js` (REST) and the few names Firestore reads. Taking all of it would pull in @grpc/grpc-js
//    (`exports` in gax's package.json overrides the `browser` field). The one line that rejects server streaming
//    outside Node is removed by a pnpm patch (patches/google-gax@….patch). If the patch was not applied, the build
//    stops here.
//  - @google-cloud/firestore-api root → `v1.FirestoreClient` only. Its static protos (≈0.9 MB) are replaced with
//    reflection over protos.json, which is already included, and gax's static protos for IAM, Locations and LRO become
//    empty modules.
//  - Node built-in modules → polyfills (stream, buffer, events, string_decoder, querystring, util, url, crypto, assert,
//    process) or empty modules.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { packageDirOf } from './third-party-notices.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'scripts/jsquery')
const SHIMS = path.join(SRC, 'shims')
const PROTOCOL = path.join(ROOT, 'entrypoints/app.content/firestore/jsQuery/protocol.ts')

/** The location WXT uses. `.wxt` is gitignored. */
export const JSQUERY_CACHE_DIR = path.join(ROOT, '.wxt/jsquery')
/**
 * The folder inside the extension output. It must match `sandbox.pages` and web_accessible_resources in the manifest.
 */
export const JSQUERY_OUTPUT_DIR = 'jsquery'
export const JSQUERY_FILES = ['jsquery.html', 'sandbox.js', 'firestore.js']

/**
 * The folder of a package: resolves the package's entry point and cuts the path at `node_modules/<name>` (gax does not
 * list package.json in `exports`).
 */
function packageDir(require, name) {
  const entry = require.resolve(name)
  const marker = `${path.sep}node_modules${path.sep}${name.split('/').join(path.sep)}${path.sep}`
  return entry.slice(0, entry.lastIndexOf(marker) + marker.length - 1)
}

const rootRequire = createRequire(path.join(ROOT, 'package.json'))
const firestoreDir = packageDir(rootRequire, '@google-cloud/firestore')
const firestoreRequire = createRequire(path.join(firestoreDir, 'package.json'))
const gaxDir = packageDir(firestoreRequire, 'google-gax')
const gaxRequire = createRequire(path.join(gaxDir, 'package.json'))
const firestoreApiDir = packageDir(firestoreRequire, '@google-cloud/firestore-api')
const serializerDir = packageDir(gaxRequire, 'proto3-json-serializer')

const shim = (name) => path.join(SHIMS, name)

/**
 * Node built-ins → polyfills. Built-ins not in this table (fs, http, net, zlib …) are empty modules: they are reached
 * only on the Node path (behind the `isNodeJS()` check).
 */
const BUILTINS = {
  stream: rootRequire.resolve('readable-stream/lib/ours/browser.js'),
  buffer: rootRequire.resolve('buffer/index.js'),
  events: rootRequire.resolve('events/events.js'),
  string_decoder: rootRequire.resolve('string_decoder/lib/string_decoder.js'),
  querystring: rootRequire.resolve('querystring-es3/index.js'),
  process: shim('process.cjs'),
  util: shim('util.cjs'),
  url: shim('url.cjs'),
  crypto: shim('crypto.cjs'),
  assert: shim('assert.cjs'),
}

const shimPlugin = {
  name: 'jsquery-shims',
  setup(build) {
    // Exact package names only. Subpaths (firestore-api/build/src/v1/firestore_client_config.json …) resolve as usual.
    const packages = {
      'google-gax': shim('gax.cjs'),
      'google-auth-library': shim('google-auth-library.cjs'),
      '@google-cloud/firestore-api': shim('firestore-api.cjs'),
    }
    build.onResolve({ filter: /^(google-gax|google-auth-library|@google-cloud\/firestore-api)$/ }, (a) => ({ path: packages[a.path] }))
    // Static protos (≈0.9 MB) → reflection over protos.json, which is already included
    // (shims/firestore-api-protos.cjs).
    build.onResolve({ filter: /^@google-cloud\/firestore-api\/build\/protos\/protos$/ }, () => ({ path: shim('firestore-api-protos.cjs') }))
    build.onResolve({ filter: /^(GAX_DIR|FSAPI_DIR|FS_DIR)\// }, (a) => ({
      path: a.path
        .replace('GAX_DIR', path.join(gaxDir, 'build/src'))
        .replace('FSAPI_DIR', path.join(firestoreApiDir, 'build/src'))
        .replace('FS_DIR', path.join(firestoreDir, 'build/src')),
    }))
    // shims/gax.cjs requires dependencies of gax. With pnpm they are not visible from the shims folder.
    build.onResolve({ filter: /^google-logging-utils$/ }, () => ({ path: gaxRequire.resolve('google-logging-utils') }))
    // shims/firestore-api-protos.cjs must use the same protobufjs as gax (the reflection types must come from the same
    // module).
    build.onResolve({ filter: /^protobufjs$/ }, (a) => (a.importer.startsWith(SHIMS) ? { path: gaxRequire.resolve('protobufjs') } : undefined))
    // gax's static protobuf modules for IAM, Locations and LRO (≈2 MB): fallback.js exports them, but Firestore does
    // not use them.
    build.onResolve({ filter: /\/protos\/(iam_service|locations|operations)$/ }, (a) =>
      a.resolveDir.includes('google-gax') ? { path: shim('empty.cjs') } : undefined,
    )
    const names = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])
    build.onResolve({ filter: /^[a-z_:/0-9]+\/?$/ }, (a) => {
      const bare = a.path.replace(/^node:/, '').replace(/\/$/, '')
      if (!names.has(a.path.replace(/\/$/, '')) && !names.has(bare)) return undefined
      // `util/` (with a trailing slash) is the npm package. shims/util.cjs requires it by that name.
      if (a.path === 'util/') return { path: rootRequire.resolve('util/util.js') }
      return { path: BUILTINS[bare] ?? shim('empty.cjs') }
    })
  },
}

/**
 * The names of the pipeline functions the bundle exposes. workerSource.ts puts them in front of the user's code as
 * names (`field(…)` … from the console's query editor).
 */
export function pipelineNames() {
  const { Pipelines } = rootRequire('@google-cloud/firestore')
  return Object.keys(Pipelines ?? {}).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name)).sort()
}

/** The pnpm patches (patches/) for packages in the bundle, and the text that shows whether they were applied. */
const PATCHES = [
  // Without this patch, every `get()` fails with "only supported in Node.js".
  { patch: 'google-gax@', file: path.join(gaxDir, 'build/src/fallback.js'), without: 'Server streaming over the REST transport is only supported in Node.js' },
  // Requests below a document ID that contains a line break, and the error of a streaming request that cannot be built.
  { patch: 'google-gax@', file: path.join(gaxDir, 'build/src/transcoding.js'), has: "'$', 's');" },
  { patch: 'google-gax@', file: path.join(gaxDir, 'build/src/fallbackServiceStub.js'), has: 'StreamArrayParser(rpc).destroy(err)' },
  // The `Any<StringValue>` that `explainStats` carries. If it cannot be decoded, a pipeline that received a 2xx becomes
  // an error.
  { patch: 'proto3-json-serializer@', file: path.join(serializerDir, 'build/src/any.js'), has: "'google.protobuf.StringValue'" },
  // A `Uint8Array` that views a buffer from the middle (`subarray`). Reading from the start would store different
  // bytes.
  { patch: 'proto3-json-serializer@', file: path.join(serializerDir, 'build/src/bytes.js'), has: 'obj.byteOffset' },
  // The `explainStats` of a response without results (`mode: 'explain'`).
  { patch: '@google-cloud__firestore@', file: path.join(firestoreDir, 'build/src/pipelines/pipeline-util.js'), has: 'output.explainStats = new' },
]

function assertPatched() {
  for (const { patch, file, has, without } of PATCHES) {
    const text = fs.readFileSync(file, 'utf8')
    if ((has && !text.includes(has)) || (without && text.includes(without))) {
      throw new Error(`jsquery: the patch was not applied (patches/${patch}….patch). Run \`pnpm install\` again.`)
    }
  }
}

/** A hash of the input: this script, scripts/jsquery, protocol.ts, the versions of the SDK and gax, and the patches. */
function inputHash(minify) {
  const hash = createHash('sha256')
  const add = (file) => hash.update(file).update(fs.readFileSync(file))
  add(fileURLToPath(import.meta.url))
  add(PROTOCOL)
  for (const file of fs.readdirSync(SRC, { recursive: true }).sort()) {
    const full = path.join(SRC, String(file))
    if (fs.statSync(full).isFile()) add(full)
  }
  for (const dir of [firestoreDir, gaxDir, firestoreApiDir, serializerDir]) add(path.join(dir, 'package.json'))
  for (const file of fs.readdirSync(path.join(ROOT, 'patches')).filter((f) => PATCHES.some(({ patch }) => f.startsWith(patch))).sort()) {
    add(path.join(ROOT, 'patches', file))
  }
  hash.update(minify ? 'min' : 'raw')
  return hash.digest('hex')
}

/**
 * Creates the three files in `outDir`. If the input is the same as last time, it does not bundle again (with `force` it
 * does). Returns the absolute paths of the files, whether it bundled again, and the folders of the packages in the
 * Worker bundle (the input for the notices file, third-party-notices.mjs).
 * @param {{ outDir?: string, minify?: boolean, force?: boolean, meta?: boolean }} [options]
 */
export async function buildJsQuery(options = {}) {
  const outDir = options.outDir ?? JSQUERY_CACHE_DIR
  const minify = options.minify ?? true
  const files = JSQUERY_FILES.map((file) => path.join(outDir, file))
  const hashFile = path.join(outDir, '.hash')
  const packagesFile = path.join(outDir, '.packages.json')
  const hash = inputHash(minify)

  if (!options.force && [...files, hashFile, packagesFile].every((f) => fs.existsSync(f)) && fs.readFileSync(hashFile, 'utf8') === hash) {
    return { files, built: false, packages: readPackages(packagesFile) }
  }

  assertPatched()
  fs.mkdirSync(outDir, { recursive: true })

  // Everything is built in a temporary folder and then moved, so that when several test files bundle side by side none
  // reads a file another has only half written.
  const workDir = fs.mkdtempSync(path.join(outDir, '.build-'))

  try {
    const metafile = await bundle(workDir, minify)
    for (const file of JSQUERY_FILES) fs.renameSync(path.join(workDir, file), path.join(outDir, file))
    fs.writeFileSync(path.join(workDir, '.packages.json'), JSON.stringify(bundledPackages(metafile)))
    fs.renameSync(path.join(workDir, '.packages.json'), packagesFile)
    fs.writeFileSync(path.join(workDir, '.hash'), hash)
    fs.renameSync(path.join(workDir, '.hash'), hashFile)
    if (options.meta) printMeta(metafile)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }

  return { files, built: true, packages: readPackages(packagesFile) }
}

/**
 * The folders of the packages that take up size in the bundle (paths relative to the repository, so they stay right
 * even if a cache moves the folder).
 */
function bundledPackages(metafile) {
  const dirs = new Set()
  for (const [file, input] of Object.entries(Object.values(metafile.outputs)[0].inputs)) {
    const dir = input.bytesInOutput > 0 ? packageDirOf(path.resolve(file)) : null
    if (dir) dirs.add(path.relative(ROOT, dir))
  }
  return [...dirs].sort()
}

const readPackages = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).map((dir) => path.join(ROOT, dir))

/** Creates the three files in `dir`. Returns the esbuild metafile of the Worker bundle. */
async function bundle(dir, minify) {

  const esbuild = await import('esbuild')
  const common = {
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    minify,
    legalComments: 'none',
    logLevel: 'warning',
    tsconfigRaw: {},
  }

  const worker = await esbuild.build({
    ...common,
    entryPoints: [path.join(SRC, 'worker.ts')],
    outfile: path.join(dir, 'firestore.js'),
    // INFO: Names are kept: the Worker tells values apart by `constructor.name` (AggregateQuerySnapshot …), and error
    // names reach the screen.
    keepNames: true,
    metafile: true,
    inject: [shim('inject.mjs')],
    banner: { js: 'self.__fxBundle=function(){' },
    footer: { js: '}' },
    define: { global: 'globalThis' },
    plugins: [shimPlugin],
  })

  await esbuild.build({
    ...common,
    entryPoints: [path.join(SRC, 'sandbox.ts')],
    outfile: path.join(dir, 'sandbox.js'),
    define: { __JSQUERY_PIPELINE_NAMES__: JSON.stringify(pipelineNames()) },
  })

  fs.copyFileSync(path.join(SRC, 'jsquery.html'), path.join(dir, 'jsquery.html'))

  return worker.metafile
}

/** The size of each package in the bundle (`--meta`). */
function printMeta(metafile) {
  const byPackage = {}
  const output = Object.values(metafile.outputs)[0]
  for (const [file, input] of Object.entries(output.inputs)) {
    const match = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules)/)
    const key = match ? match[1] : file
    byPackage[key] = (byPackage[key] ?? 0) + input.bytesInOutput
  }
  for (const [key, bytes] of Object.entries(byPackage).sort((a, b) => b[1] - a[1]).slice(0, 25)) {
    console.log(`  ${`${Math.round(bytes / 1024)} KB`.padStart(8)} ${key}`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const at = args.indexOf('--out')
  const { files } = await buildJsQuery({
    outDir: at === -1 ? undefined : path.resolve(args[at + 1]),
    minify: !args.includes('--no-minify'),
    force: true,
    meta: args.includes('--meta'),
  })
  for (const file of files) {
    const bytes = fs.readFileSync(file)
    console.log(`${path.relative(ROOT, file)}: ${Math.round(bytes.length / 1024)} KB, gzip ${Math.round(gzipSync(bytes, { level: 9 }).length / 1024)} KB`)
  }
}
