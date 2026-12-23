// Pure helpers of the console contract snapshot harness.
//
// Every function here is pure (none reads a file: the caller passes the text in). The transport cannot be proven
// without a browser, but nearly everything in this file is called directly by test/console.probe.test.ts and
// test/console.authProbe.test.ts.
//
// Biome does **not** process this file. files.includes in biome.json only lists the globs for .ts, .tsx and .json, so
// .mjs and .d.mts are not processed (measured: `biome check scripts/console-contract.mjs` → "No files were processed in
// the specified paths"). Called on the whole directory it is not 0 files: `biome check scripts/` checks the .ts files
// under scripts/jsquery. Match the style by hand.

/* --------------------------------------------------------------- Exit codes */

// "The contract is broken" and "could not check" **never** share a code. Lumped together, a broken harness looks like a
// pass. That is the only way this tool really fails.
export const EXIT = {
  /** The snapshot was captured completely and equals the baseline (or --write updated the baseline). */
  OK: 0,
  /** A trustworthy snapshot was captured but it differs from the baseline. It means Google changed something. */
  DRIFT: 1,
  /** Could not check because of the environment. A person fixes the environment and runs it again. */
  CANNOT_CHECK: 2,
  /** The harness was called wrongly, or the harness itself is wrong. CI must treat this differently from 2. */
  MISUSE: 3,
}

// Failures where the world is the problem. All of them are exit 2.
//
// **This array is not for Tier 1 alone. It is the registry of every tool that uses this transport.** Tier 2 inherits it
// (EXPORT_ENVIRONMENT_ERROR_CODES goes on top), and dev-advanced.mjs also throws with a name from here:
// NO_EXTENSION_TARGET. If each tool kept its own list of "environment failure = exit 2", there would be as many rules
// as tools. No tool removes a name from here because it does not throw it itself.
//
// **It is exported for one test only.** Runtime code only uses exitCodeForErrorCode below. The "classification guard"
// in test/console.export.test.ts compares this list with the `new HarnessError('CODE'` list taken from the script
// sources, to see that no name is left that nothing throws.
export const ENVIRONMENT_ERROR_CODES = [
  'PORT_CLOSED',
  'PORT_UNREACHABLE',
  'NOT_CHROME',
  'DEVTOOLS_HTTP',
  'SESSION_EXPIRED',
  'NO_CONSOLE_TAB',
  'WRONG_VIEW',
  'DEVTOOLS_ATTACHED',
  'CONNECT_TIMEOUT',
  'WS_FAILED',
  'WS_CLOSED',
  'CMD_TIMEOUT',
  'CDP_ERROR',
  'NOT_READY',
  'NAVIGATED_AWAY',
  'OFFLINE',
  // Thrown by dev-advanced.mjs, when there is no background target of the extension (the service worker is down) or
  // there are several and it cannot choose. Both mean "the flag could not be checked", not that the flag is wrong, and
  // that run writes nothing.
  'NO_EXTENSION_TARGET',
]

/** Maps HarnessError.code to an exit code. An unknown code is treated as a harness bug. */
export function exitCodeForErrorCode(code) {
  return ENVIRONMENT_ERROR_CODES.indexOf(code) >= 0 ? EXIT.CANNOT_CHECK : EXIT.MISUSE
}

/* --------------------------------------------------------------- Surfaces */

/**
 * The screens that Tier 1 captures. Each surface has its own baseline file. Mixed in one file, the --write of one
 * screen would erase the reference of the other, or both screens would always have to be open together.
 *
 * Only **pure data** lives here (file names and the commands to show in messages). The functions that differ per
 * surface (picking the tab, waiting for readiness, the probe) are paired up by the runner (console-snapshot.mjs). This
 * file knows neither CDP nor the page.
 *
 *  - `firestore` (default): the query builder data view. Since 2026-08-26.
 *  - `auth`: Authentication > Users (2026-09-30). The text that the Export of that screen (auth/) relies on.
 */
export const SNAPSHOT_SURFACES = {
  firestore: {
    baselineFile: 'console-contract.baseline.json',
    checkCommand: 'pnpm console:check',
    snapshotCommand: 'pnpm console:snapshot',
  },
  auth: {
    baselineFile: 'console-contract.auth.baseline.json',
    checkCommand: 'pnpm console:check --surface auth',
    snapshotCommand: 'pnpm console:snapshot --surface auth',
  },
}

/**
 * Reads the runner's arguments. **Does not throw**: a refusal is `{ ok: false, reason }`, which the runner turns into
 * BAD_ARGS (exit 3), the same shape as parseTimeoutMs of Tier 2. It lives here because the runner attaches and reads
 * the moment it is imported, so a test could not call it there.
 *
 * Both `--surface auth` and `--surface=auth` are accepted. Without it, firestore: the old command still does the old
 * job.
 */
export function parseSnapshotArgs(argv) {
  const options = { write: false, json: false, surface: 'firestore' }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]

    if (arg === '--write') {
      options.write = true
    } else if (arg === '--json') {
      options.json = true
    } else if (arg === '--surface' || arg.startsWith('--surface=')) {
      const value = arg === '--surface' ? argv[(i += 1)] : arg.slice('--surface='.length)

      // Asks with hasOwnProperty. With `in`, a name like 'toString' would pass as a surface.
      if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(SNAPSHOT_SURFACES, value)) {
        return {
          ok: false,
          options: null,
          // The value is wrapped in JSON.stringify. It is text given by a person, so a line break in it would slip a
          // line we did not write into the refusal message.
          reason:
            `Wrong value for --surface: ${JSON.stringify(value ?? null)}\n` +
            `Allowed values: ${Object.keys(SNAPSHOT_SURFACES).join(', ')} (firestore if omitted).`,
        }
      }

      options.surface = value
    } else {
      return {
        ok: false,
        options: null,
        reason: `Unknown option: ${JSON.stringify(arg)}\nThe only options are --write, --json and --surface <firestore|auth>.`,
      }
    }
  }

  return { ok: true, options, reason: null }
}

/* --------------------------------------------------------------- Parsing style.scss */

/**
 * Extracts every CSS custom property that style.scss refers to.
 *
 * There is one reason not to hard-code the list of names: when the stylesheet changes, the harness would silently go on
 * checking the old list. Then a variable we newly rely on would stay unwatched forever.
 *
 * It reads by walking the parentheses. A regular expression alone cannot tell whether the outer one of
 * `var(--a, var(--b))` has a fallback, and that distinction feeds straight into the hard/soft decision below.
 *
 * Host-owned and extension-owned names are told apart by machine, not by eye. **A name declared in this file belongs to
 * the extension, and the definition of a name that is only read can only be inherited from the host page.** (One such
 * declaration is `--_m`, the mask of `.loader`: the same rule declares it and uses it.)
 */
export function extractCssVarNames(scssText) {
  const references = []

  for (let i = 0; i < scssText.length; i += 1) {
    if (!scssText.startsWith('var(', i)) {
      continue
    }

    let cursor = i + 4

    while (cursor < scssText.length && /\s/.test(scssText[cursor])) {
      cursor += 1
    }

    const matched = /^--[A-Za-z0-9_-]+/.exec(scssText.slice(cursor))

    if (!matched) {
      continue
    }

    // Walks to the matching closing parenthesis and watches for a comma at this var()'s own depth. That comma is the
    // fallback.
    let depth = 0
    let hasFallback = false

    for (let j = i + 3; j < scssText.length; j += 1) {
      const char = scssText[j]

      if (char === '(') {
        depth += 1
      } else if (char === ')') {
        depth -= 1

        if (depth === 0) {
          break
        }
      } else if (char === ',' && depth === 1) {
        hasFallback = true
      }
    }

    references.push({ name: matched[0], hasFallback })
  }

  const declared = []

  for (const match of scssText.matchAll(/(?:^|[;{\s])(--[A-Za-z0-9_-]+)\s*:/g)) {
    if (declared.indexOf(match[1]) < 0) {
      declared.push(match[1])
    }
  }

  const hostOwned = []
  // Read without a fallback even once, it is hard: if the name changes there, the property is painted with an invalid
  // value. A name that is always read with a fallback only changes the look a little when it disappears.
  const hardDependencies = []

  for (const reference of references) {
    if (declared.indexOf(reference.name) >= 0) {
      continue
    }

    if (hostOwned.indexOf(reference.name) < 0) {
      hostOwned.push(reference.name)
    }

    if (!reference.hasFallback && hardDependencies.indexOf(reference.name) < 0) {
      hardDependencies.push(reference.name)
    }
  }

  hostOwned.sort()
  hardDependencies.sort()
  declared.sort()

  return { hostOwned, hardDependencies, declared, referenceCount: references.length }
}

/**
 * Groups names into families by prefix. One missing name is a rename; a whole missing family is a Material major bump.
 */
const CSS_VAR_FAMILY_PREFIXES = [
  '--theme-color-',
  '--theme-opacity-',
  '--mat-sys-',
  '--mat-legacy-button-toggle-',
  '--mat-protected-button-',
  '--mat-app-',
  '--mdc-protected-button-',
  '--__-structure__',
  '--__-default__',
  '--__-canvas__',
  '--fire-color-',
]

export function rollupCssVarFamilies(names) {
  const rollup = {}

  for (const name of names) {
    let family = name

    for (const prefix of CSS_VAR_FAMILY_PREFIXES) {
      if (name.startsWith(prefix)) {
        family = `${prefix}*`
        break
      }
    }

    rollup[family] = (rollup[family] ?? 0) + 1
  }

  return rollup
}

/* --------------------------------------------------------------- Masking URLs */

/**
 * Strips identifiers and session state from a console URL that is shown to people.
 *
 * It is built as a list of what to **keep**, not of what to remove (gsessionid, SID, ...). A list of what to remove
 * starts leaking silently the moment Google adds a parameter, and nobody notices the leak.
 *
 * Three more places leak in the path: the `/u/0/` account index (which account the maintainer uses), the collection
 * path after data as in `data/~2Fusers`, and the identifiers after project / databases.
 */
const KEPT_PARAM_NAMES = ['view', 'scopeType']
const MASKED_PARAM_NAMES = ['scopeName', 'query']

export function redactUrl(raw) {
  const url = new URL(raw)
  const segments = url.pathname.split('/')

  if (segments[1] === 'u' && /^\d+$/.test(segments[2] ?? '')) {
    segments.splice(1, 2)
  }

  for (let i = 0; i < segments.length; i += 1) {
    if (segments[i] === 'project' && segments[i + 1]) {
      segments[i + 1] = '{project}'
    } else if (segments[i] === 'databases' && segments[i + 1]) {
      segments[i + 1] = '{database}'
    }
  }

  const dataIndex = segments.indexOf('data')

  if (dataIndex >= 0 && segments.length > dataIndex + 1) {
    segments.length = dataIndex + 1
    segments.push('{path}')
  }

  // Not assembled with URLSearchParams. That would encode even the braces of the placeholders as %7B, and a string made
  // for people to read would become unreadable. Only the values are encoded; the placeholders stay as they are.
  const kept = []

  for (const key of KEPT_PARAM_NAMES) {
    const value = url.searchParams.get(key)

    if (value !== null) {
      kept.push(`${key}=${encodeURIComponent(value)}`)
    }
  }

  for (const key of MASKED_PARAM_NAMES) {
    if (url.searchParams.has(key)) {
      kept.push(`${key}={${key}}`)
    }
  }

  return `${url.origin}${segments.join('/')}${kept.length > 0 ? `?${kept.join('&')}` : ''}`
}

/* --------------------------------------------------------------- Comparison */

/**
 * Flattens a nested object into single-line keys joined with dots. Arrays stay leaves (so that a rename is one line).
 */
export function flattenContracts(value, prefix = '', into = {}) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    into[prefix] = value
    return into
  }

  for (const key of Object.keys(value).sort()) {
    flattenContracts(value[key], prefix ? `${prefix}.${key}` : key, into)
  }

  return into
}

function sameValue(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => item === b[index])
  }

  return a === b
}

/**
 * Compares the contracts of the baseline with the contracts captured now.
 *
 * environment does not come in here. If a mere Chrome version caused a drift every time, people would start ignoring
 * exit 1, and real contract changes would be buried with it.
 */
export function diffContracts(baselineContracts, observedContracts) {
  const baseline = flattenContracts(baselineContracts)
  const observed = flattenContracts(observedContracts)

  const added = []
  const removed = []
  const changed = []

  for (const key of Object.keys(observed)) {
    if (!(key in baseline)) {
      added.push({ key, observed: observed[key] })
    } else if (!sameValue(baseline[key], observed[key])) {
      const entry = { key, baseline: baseline[key], observed: observed[key] }

      // Arrays are not listed whole. With a 43-item array like missingNames, one changed name would make a 43-line
      // diff, and from then on nobody reads it.
      if (Array.isArray(baseline[key]) && Array.isArray(observed[key])) {
        entry.addedItems = observed[key].filter((item) => baseline[key].indexOf(item) < 0)
        entry.removedItems = baseline[key].filter((item) => observed[key].indexOf(item) < 0)
      }

      changed.push(entry)
    }
  }

  for (const key of Object.keys(baseline)) {
    if (!(key in observed)) {
      removed.push({ key, baseline: baseline[key] })
    }
  }

  return { added, removed, changed, hasDrift: added.length > 0 || removed.length > 0 || changed.length > 0 }
}

/** Turns the diff into lines for people. It must show which selector moved without opening the JSON. */
export function formatDiffLines(diff) {
  const lines = []

  for (const entry of diff.changed) {
    if (entry.addedItems || entry.removedItems) {
      const parts = []

      // The marker and the value are not joined directly. The arrays here hold only CSS custom property names, which
      // already start with '--'. Putting `-` straight in front gives '---theme-color-42', and the eye cannot tell where
      // the marker ends and the name begins.
      if (entry.addedItems?.length) {
        parts.push(entry.addedItems.map((item) => `+ ${item}`).join(' '))
      }

      if (entry.removedItems?.length) {
        parts.push(entry.removedItems.map((item) => `- ${item}`).join(' '))
      }

      lines.push(`  ~ ${entry.key}: ${parts.join(' ') || '(only the order differs)'}`)
      continue
    }

    lines.push(`  ~ ${entry.key}: ${JSON.stringify(entry.baseline)} → ${JSON.stringify(entry.observed)}`)
  }

  for (const entry of diff.added) {
    lines.push(`  + ${entry.key}: ${JSON.stringify(entry.observed)} (key not in the baseline)`)
  }

  for (const entry of diff.removed) {
    lines.push(`  - ${entry.key}: ${JSON.stringify(entry.baseline)} (missing from this snapshot)`)
  }

  return lines
}

/* --------------------------------------------------------------- Diagnosis */

/**
 * Folds several red lights into one line.
 *
 * When the console UI language is not English, the paginator aria-labels and the 'Document ID' header go missing **at
 * the same time**. That is not "Google renamed it" but "this run is invalid". Raised as three separate alarms, it would
 * have someone looking three days for a rename that does not exist.
 */
export function diagnoseHints(contracts, surface = 'firestore') {
  const hints = []
  const paginator = contracts?.paginator ?? {}
  const table = contracts?.table ?? {}
  const extension = contracts?.extension ?? {}
  const lang = contracts?.document?.lang ?? ''

  const languageSuspect =
    paginator.buttonLabelLanguage === 'non-english' || (lang !== '' && !lang.toLowerCase().startsWith('en'))

  // **Only for the query builder surface.** The paginator of Authentication > Users was English in Korean, German and
  // Japanese consoles too (even the label, measured 2026-09-30), and there is no 'Document ID' header. A non-English
  // aria-label there does not mean "this run is invalid" but a real change that kills the product's paging. This hint
  // would cover it up with "it is a translation, run it again".
  if (surface === 'firestore' && languageSuspect && (paginator.prevButtonCount === 0 || table.hasDocumentIdHeader === false)) {
    hints.push(
      `The console UI language is not English (lang=${JSON.stringify(lang)}, ${paginator.buttonCount ?? 0} buttons). ` +
        'The aria-labels and the Document ID header are missing together because of a translation, not a rename by Google. ' +
        'Treat this run as invalid, switch the console language to English and run it again.',
    )
  }

  if (paginator.rootCount === 0 && paginator.anyPaginatorLikeElement === true) {
    hints.push('There is no mat-paginator, but there is an element that looks like a paginator. Material probably renamed the element.')
  }

  if (contracts?.rangeLabel?.count === 0 && contracts?.rangeLabel?.anyRangeLabelLike === true) {
    hints.push('The range label element is still there and only its class name changed. Fixing PAGE_RANGE_SELECTOR in util.ts is enough.')
  }

  if (extension.fetchPatched === false) {
    hints.push(
      'The extension did not load in this tab (fetch is not patched). This has nothing to do with the Google contract: ' +
        'web-ext may have swallowed an Extensions.loadUnpacked failure and restarted with --load-extension. ' +
        "Look for 'falling back to old method' in the dev server log.",
    )
  }

  if (contracts?.listen?.status === 'no-entries') {
    hints.push('Resource timing is empty. Read everything about Listen/channel as not checked.')
  }

  if ((contracts?.listen?.xhrCount ?? 0) > 0) {
    hints.push('Listen/channel took the XHR path. That path has never been tested so far. Look at this first.')
  }

  // What follows belongs to the Authentication > Users surface. It looks at keys that only exist in that contract, so
  // it does not trigger for a query builder snapshot.
  const accountsQuery = contracts?.accountsQuery
  const anchor = contracts?.anchor
  const mount = contracts?.mount

  if (accountsQuery?.status === 'no-entries') {
    hints.push('Resource timing is empty. Read everything about accounts:query as not checked.')
  }

  if (Array.isArray(accountsQuery?.initiatorTypes) && accountsQuery.initiatorTypes.indexOf('fetch') >= 0) {
    hints.push(
      'accounts:query came through fetch. The fetch branch of auth.interceptor.ts has never been seen in the real console. Look at this first: ' +
        'export two or more pages with advanced and check that the records are attached.',
    )
  }

  if (
    accountsQuery?.status === 'observed' &&
    accountsQuery.sawPath === true &&
    Array.isArray(accountsQuery.initiatorTypes) &&
    accountsQuery.initiatorTypes.length === 0
  ) {
    hints.push(
      'The accounts:query path is there, but nothing came from identitytoolkit.clients6.google.com. The host has changed: ' +
        'ACCOUNTS_QUERY_HOST in auth.interceptor.ts no longer matches, so advanced stops on the first page with no_capture.',
    )
  }

  if (anchor?.count === 0 && (anchor.searchBarCount ?? 0) > 0) {
    hints.push(
      'The action bar (user-search-bar) is there, but the Refresh button is not found. data-test-id="reload-user-button" has probably changed: ' +
        'fix AUTH_USERS_ANCHOR in auth/checkAndRender.tsx. Until then Export silently does not appear.',
    )
  }

  if (anchor?.count === 1 && mount?.hostCount === 0 && extension.fetchPatched === true) {
    hints.push(
      "The anchor is there and the extension loaded, but the Export host is missing. This is not Google's doing: look at the product's gate (auth/checkAndRender.tsx) or the mount. " +
        'The runner waited 10 more seconds after the table was drawn.',
    )
  }

  return hints
}

/* --------------------------------------------------------------- baseline */

/**
 * Builds the document that is **really written** to the baseline file. It is not the whole snapshot.
 *
 * diffContracts only reads `.contracts`. If the whole snapshot were written, observed (row counts, label shapes,
 * resource entry counts) and environment.capturedAt would be committed too. Then every legitimate --write would swell
 * the diff **by whatever query was on the screen at the time**, and the one line of a real contract change would be
 * buried in that noise. A person must read the diff of a --write, and a diff that is not readable is a diff that is not
 * read.
 *
 * The diagnostic values are not thrown away. observed still goes to stdout and --json. It is only kept out of the file.
 */
export function toBaselineDocument(snapshot) {
  const environment = {}
  const source = snapshot?.environment ?? {}

  for (const key of Object.keys(source)) {
    // The time of the run is not part of the contract. Because of this alone, even a --write where "nothing changed"
    // would leave a line.
    if (key !== 'capturedAt') {
      environment[key] = source[key]
    }
  }

  return { environment, contracts: snapshot?.contracts ?? null }
}

/**
 * Whether this is a baseline that has not been filled with a real observation yet.
 *
 * The repository carries a committed skeleton that explicitly says "empty". Unlike a file that does not exist at all, a
 * skeleton is visible in the tree, and the diff of the first --write lays the whole content out for a person. Either
 * way, **a missing baseline must never be treated as "everything matches".**
 */
export function isUninitializedBaseline(baseline) {
  return baseline === null || typeof baseline !== 'object' || baseline.uninitialized === true || !baseline.contracts
}

/**
 * Decides how this run ends. **A pure function**: it neither reads nor writes files.
 *
 * This is the entire policy of the harness. Mixed with file I/O, testing this decision would mean overwriting the real
 * baseline, and then nobody would write the test. The caller writes the file only when writeBaseline is true.
 */
export function decideReport({ snapshot, baseline, write, hardDependencies = [], baselinePath = '', surface = 'firestore' }) {
  const hints = diagnoseHints(snapshot.contracts, surface)
  const commands = SNAPSHOT_SURFACES[surface] ?? SNAPSHOT_SURFACES.firestore
  const hintLines = hints.map((hint) => `  · ${hint}`)

  // If the extension did not come up, the contract was not looked at. Both --write and a comparison end the same way,
  // with "could not check". This guard used to be only inside --write, so a console:check run without the extension saw
  // extension.* and mount.* flipped wholesale and reported exit 1 (drift, "Google changed something"). The exit code is
  // all this tool has, and "broken" and "not seen" were mixed up in it. There is one more reason to block --write
  // separately: once extension.* is fixed as false, it stays green forever even when the extension does not load, and
  // that is exactly where this harness becomes useless.
  if (snapshot.contracts?.extension?.fetchPatched === false) {
    return {
      code: EXIT.CANNOT_CHECK,
      writeBaseline: false,
      lines: write
        ? [
            'A baseline is not written from a run in which the extension did not load.',
            'With extension.* fixed as false, it would stay green forever even without the extension.',
            ...hintLines,
          ]
        : [
            'The extension did not load. The contract could not be checked (this does not mean it is broken).',
            'When loading the extension fails, web-ext does not throw but silently restarts with --load-extension.',
            'Look for "falling back to old method" in the log of terminal 1.',
            ...hintLines,
          ],
    }
  }

  if (write) {
    // A failed run does not write a baseline. Getting this far means the readiness gate passed and every contract value
    // was filled in, which is the definition of clean that this harness keeps.
    if (!isUninitializedBaseline(baseline) && !diffContracts(baseline.contracts, snapshot.contracts).hasDrift) {
      // mtime is left alone. Writing the file when nothing changed would put noise into the commit.
      return { code: EXIT.OK, writeBaseline: false, lines: ['No changes. The baseline was not touched.'] }
    }

    return {
      code: EXIT.OK,
      writeBaseline: true,
      lines: [
        `Updated the baseline: ${baselinePath}`,
        'Read the diff yourself before you commit. If --write silently absorbs a real contract change,',
        'that change is recorded as normal, and from then on this tool catches nothing.',
        ...hintLines,
      ],
    }
  }

  if (isUninitializedBaseline(baseline)) {
    // A missing reference is not treated as "everything matches". That is how this tool would die silently.
    return {
      code: EXIT.MISUSE,
      writeBaseline: false,
      lines: [
        'The baseline is still empty. There is nothing to compare against.',
        `Capture it once first: ${commands.snapshotCommand}   (--write)`,
        'Then review that snapshot with your own eyes before you commit it.',
      ],
    }
  }

  const diff = diffContracts(baseline.contracts, snapshot.contracts)

  if (!diff.hasDrift) {
    return {
      code: EXIT.OK,
      writeBaseline: false,
      lines: [
        `${Object.keys(snapshot.contracts).length} contract groups match the baseline.`,
        // Stated outright so that nobody trusts the green too much.
        ...(surface === 'auth'
          ? [
              'This only proves what was seen that day on that Users page (page 1 of a freshly opened tab). Tier 1 only looks at DOM selectors and labels,',
              'CSS variables, load signals and the host and path of requests. The page↔content bridge keys (authUsersProject·authUsers) and',
              'the shape of the accounts:query response are still outside it. If this page has no disabled user, so is the shape of the badge (disabledBadge).',
            ]
          : [
              'This only proves what was seen that day on that screen with that query. Tier 1 only looks at DOM selectors and labels,',
              'CSS variables and load signals. The page↔content bridge keys and cache key mismatches are still outside it.',
            ]),
        ...hintLines,
      ],
    }
  }

  return {
    code: EXIT.DRIFT,
    writeBaseline: false,
    lines: [
      `The contract differs from the baseline (${diff.changed.length} changed, ${diff.added.length} added, ${diff.removed.length} removed).`,
      ...formatDiffLines(diff),
      ...(hintLines.length > 0 ? ['', 'Diagnosis:'] : []),
      ...hintLines,
      '',
      `Note: missing CSS variable families = ${JSON.stringify(rollupCssVarFamilies(snapshot.contracts?.cssVars?.missingNames ?? []))}`,
      `      style.scss relies on ${hardDependencies.length} names without a fallback.`,
    ],
  }
}

/**
 * Checks that the snapshot was really filled in. Returns the list of keys whose value is null/undefined.
 *
 * When an exception is thrown in the page, the CDP response arrives as a "success" and only the value is undefined. Let
 * through as is, an all-null snapshot would be recorded as the baseline, and from then on it would be green forever.
 * That is exactly the point where the harness becomes worse than having none, so it is checked separately.
 */
export function findEmptyContractKeys(contracts) {
  const flat = flattenContracts(contracts ?? null)
  const empty = []

  for (const key of Object.keys(flat)) {
    if (flat[key] === null || flat[key] === undefined) {
      empty.push(key)
    }
  }

  return empty
}
