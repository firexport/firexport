// Puts `LICENSE` (GPL) and `THIRD-PARTY-NOTICES.txt` into the distribution. The copyright notices of the packages in
// the bundle must go along with every copy (MIT, ISC, BSD, Apache-2.0).
//
// The list is made from the **modules actually in the bundle**, not from the lockfile: the lockfile's prod list lacks
// the runtime WXT adds and has packages that are not shipped.
//   - Vite bundles (content script, background, popup …): `collectNoticesPlugin` collects the package folders of
//     modules whose size is not 0.
//   - The script runner's SDK bundle: scripts/jsquery-build.mjs extracts them from the esbuild metafile.
// If a new package without a notice comes in, the build stops, so that nothing is left out silently.

import fs from 'node:fs'
import path from 'node:path'

const MARKER = `${path.sep}node_modules${path.sep}`
const RULE = `\n\n${'-'.repeat(80)}\n\n`

/** Packages whose npm tarball has no license file. The text is the LICENSE of each repository. */
const MIT = (copyright) => `MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

const MISSING_TEXT = {
  wxt: MIT('Copyright (c) 2023 Aaron'),
  '@webext-core/isolated-element': MIT('Copyright (c) 2022 Aaron'),
}

/**
 * Other people's code copied into the source: [license text, name]. The comments where it was copied also state the
 * source.
 */
const PORTED = [
  [
    MIT('Copyright (c) 2015 Firebase'),
    'firebase-tools (MIT) - parts of lib/firestore/api.js and api-sort.js, ported to utils/firestoreIndexes.ts, https://github.com/firebase/firebase-tools',
  ],
  [MIT('Copyright (c) GitHub Inc.'), 'Octicons (MIT) - the GitHub mark, https://github.com/primer/octicons'],
  [MIT('Copyright (c) Temani Afif'), 'CSS loaders by Temani Afif (CodePen licence, MIT) - two spinners, https://css-loaders.com/spinner/'],
]

/** Module path → the folder of its package. null if outside node_modules (our code, virtual modules). */
export function packageDirOf(id) {
  const file = id.replace(/^\0/, '').split('?')[0]
  const at = file.lastIndexOf(MARKER)

  if (at < 0) {
    return null
  }

  const [scope, name] = file.slice(at + MARKER.length).split(path.sep)

  return file.slice(0, at + MARKER.length) + (scope.startsWith('@') ? path.join(scope, name) : scope)
}

/**
 * A plugin that collects the folders of the packages in the Vite bundle into `dirs`. WXT builds each group of entries
 * separately, so the same Set is filled several times.
 */
export function collectNoticesPlugin(dirs) {
  return {
    name: 'firexport-collect-notices',
    apply: 'build',
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') {
          continue
        }

        for (const [id, module] of Object.entries(chunk.modules)) {
          const dir = module.renderedLength > 0 ? packageDirOf(id) : null

          if (dir) {
            dirs.add(dir)
          }
        }
      }
    },
  }
}

function licenseName(manifest) {
  const { license, licenses } = manifest

  // Some have the old form (`licenses: [{ type }]`), such as querystring-es3.
  return typeof license === 'string' ? license : (license?.type ?? licenses?.[0]?.type ?? 'see below')
}

/**
 * Builds the notices text. Packages with the same license text form one group. The order is by name, so the same bundle
 * gives the same text.
 * @param {Iterable<string>} dirs the package folders
 * @param {string[]} patched `name@version`: those shipped with changes from patches/ (Apache-2.0 4(b) requires stating
 * that they were changed)
 */
export function noticesText(dirs, patched = []) {
  const missing = []
  // The icons and the copied code are in the source, not in a package, so they are not picked up as modules.
  const apache = fs.readFileSync(new URL('./apache-2.0.txt', import.meta.url), 'utf8').trim()
  const groups = new Map([
    [apache, new Set(['Material Symbols and Material Icons, Copyright Google LLC (Apache-2.0) - icon paths, https://github.com/google/material-design-icons'])],
    ...PORTED.map(([text, name]) => [text, new Set([name])]),
  ])

  for (const dir of dirs) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    const files = fs.readdirSync(dir).filter((name) => /^(licen[cs]e|notice|copying)/i.test(name)).sort()
    const text = files.map((name) => fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n').trim()).join('\n\n') || MISSING_TEXT[manifest.name]

    if (!text) {
      missing.push(`${manifest.name}@${manifest.version}`)
      continue
    }

    const license = licenseName(manifest)
    const modified = patched.includes(`${manifest.name}@${manifest.version}`) ? ' - modified by Firexport, see patches/ in the source repository' : ''

    groups.set(text, (groups.get(text) ?? new Set()).add(`${manifest.name} ${manifest.version} (${license})${modified}`))
  }

  if (missing.length > 0) {
    throw new Error(
      `THIRD-PARTY-NOTICES: no licence text for ${missing.join(', ')}. Add it to MISSING_TEXT in scripts/third-party-notices.mjs.`,
    )
  }

  const sections = [...groups].map(([text, names]) => `${[...names].sort().join('\n')}\n\n${text}`).sort()

  return [
    'Firexport is licensed under the GNU GPL v3 or later (see LICENSE.txt).\nIt includes the third-party software below, each under its own licence.',
    ...sections,
    'Google Sans Flex, Google Sans Code (OFL-1.1)\nThe licence is in fonts/OFL.txt.',
  ].join(RULE) + '\n'
}

/** Writes the two files to `outDir`. */
export function writeNotices({ root, outDir, dirs }) {
  const { pnpm } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

  fs.writeFileSync(path.join(outDir, 'THIRD-PARTY-NOTICES.txt'), noticesText(dirs, Object.keys(pnpm?.patchedDependencies ?? {})))
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(outDir, 'LICENSE.txt'))
}
