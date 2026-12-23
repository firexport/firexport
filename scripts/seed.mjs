// The console seed runner: plants **data in the shapes we want to check** in a Firebase project for testing.
//
// Why it exists: to check this extension in the real console, the console needs data. If a person makes that data by
// hand, (1) nothing records what was planted and why, (2) once deleted there is no way to restore it, and (3) an agent
// cannot make it at all. This file removes all three at once.
//
//   FIREXPORT_SEED_PROJECT=<project> pnpm seed                  seeds everything
//   … pnpm seed --service firestore,auth                       only the chosen ones
//   … pnpm seed --dry-run                                      writes nowhere, only prints the plan
//   … pnpm seed:drop                                           deletes only what we seeded
//   … pnpm seed --json                                         machine-readable output
//   … pnpm seed --service firestore --database enerprise-mode  into a named database (Firestore services only)
//   pnpm seed:emulator                                         into the local emulator (`pnpm emulators` must be up)
//                                                              the project is always demo-firexport; no gcloud call
//
// What it does not do:
//  - **It does not sign in.** It only takes a one-hour token from the credentials `gcloud` already has. (Signing in is
//    for a person to do.)
//  - **It does not print the token.** Not in stdout, stderr, `--json` or error messages.
//  - **It does not delete what we did not seed.** `drop` receives the list given by `plan()` only as an argument.
//  - **It does not write to just any project.** If the name does not look like a test project, it refuses.
//
// Biome does not cover this file (.mjs is outside files.includes). The style is kept by hand.

import {
  EMULATOR_HOSTS,
  EMULATOR_PROJECT,
  EMULATOR_TOKEN,
  EMULATOR_UI,
  SeedError,
  getAccessToken,
  redact,
} from './seed-http.mjs'
import { DEFAULT_SERVICES, MARKERS, SERVICES, runsOnEmulator, serviceByName } from './seed-registry.mjs'
import { DEFAULT_DATABASE } from './seed-firestore.mjs'

const EXIT = { OK: 0, VERIFY_FAILED: 1, CANNOT: 2, BAD_CALL: 3 }

// 'Seeding failed' and 'could not even try to seed' never use the same code. Lumped together, a run that did nothing
// would look like a pass. This is the same rule as in the Tier 1/Tier 2 harnesses.
const EXIT_FOR = {
  NO_TOKEN: EXIT.CANNOT,
  FORBIDDEN: EXIT.CANNOT,
  NOT_PROVISIONED: EXIT.CANNOT,
  API_ERROR: EXIT.BAD_CALL,
  BAD_ARGS: EXIT.BAD_CALL,
  BAD_ENV: EXIT.BAD_CALL,
  VERIFY_FAILED: EXIT.VERIFY_FAILED,
}

// Whether the name looks like a test project. This has **only a veto**, not the power to approve: passing does not mean
// the project is safe, but being caught means it definitely stops.
const LOOKS_LIKE_TEST = /(^|[-_])(test|tests|dev|sandbox|demo|staging|스테이징)([-_]|$)/i

function parseArgs(argv) {
  const out = { services: null, drop: false, dryRun: false, json: false, emulator: false, database: DEFAULT_DATABASE }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--drop') out.drop = true
    else if (a === '--emulator') out.emulator = true
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--json') out.json = true
    else if (a === '--service' || a === '-s') out.services = String(argv[++i] ?? '').split(',').filter(Boolean)
    else if (a.startsWith('--service=')) out.services = a.slice('--service='.length).split(',').filter(Boolean)
    else if (a === '--database') out.database = String(argv[++i] ?? '')
    else if (a.startsWith('--database=')) out.database = a.slice('--database='.length)
    else throw new SeedError('BAD_ARGS', `Unknown argument: ${a}`)
  }
  // INFO: A database id is lowercase letters, digits and hyphens (Firestore's rule). If it does not have that form, we
  // stop before inserting it into a URL.
  if (out.database !== DEFAULT_DATABASE && !/^[a-z][a-z0-9-]{2,62}$/.test(out.database)) {
    throw new SeedError('BAD_ARGS', `Not a database id: ${JSON.stringify(out.database)}`)
  }
  return out
}

/**
 * Only the Firestore services know named databases (2026-09-24, the Enterprise edition). Auth, Storage and Data Connect
 * have no databases, and silently seeding those three in their default place would make "seeded with --database"
 * untrue. So if even one of the chosen services does not support it, we do nothing and stop.
 */
function requireDatabaseSupport(services, database) {
  if (database === DEFAULT_DATABASE) return
  const unsupported = services.filter((s) => !s.supportsDatabase).map((s) => s.name)
  if (unsupported.length > 0) {
    // INFO: The supporting services are read from the registry, so that this message does not go stale each time a
    // service is added (2026-09-30; indexes are the third).
    const supporting = SERVICES.filter((s) => s.supportsDatabase).map((s) => s.name)
    throw new SeedError(
      'BAD_ARGS',
      `--database applies only to Firestore services (not supported by: ${unsupported.join(', ')}). Nothing was done.\n` +
        `  Choose from these with \`--service\`: ${supporting.join(', ')}.`,
    )
  }
}

function resolveServices(names) {
  // INFO: The default list has no optIn services (seed-registry.mjs). This keeps `pnpm seed` without arguments from
  // planting the one with 66,000 writes. Deleting follows the same rule, so `seed:drop` does not touch them either.
  if (!names) return DEFAULT_SERVICES
  const picked = names.map((n) => {
    const s = serviceByName(n)
    if (!s) throw new SeedError('BAD_ARGS', `Unknown service: ${n} (available: ${SERVICES.map((x) => x.name).join(', ')})`)
    return s
  })
  return picked
}

/**
 * Services the emulator does not have (2026-10-03). When called without arguments, they are not dropped silently: we
 * **print what was left out**. If the default seed ended with 2 every time because of Data Connect alone, the fact that
 * everything else was seeded would be buried. If one was named explicitly, we do nothing and stop, the same rule as for
 * `--database`.
 */
function splitForEmulator(services, named) {
  const skipped = services.filter((s) => !runsOnEmulator(s)).map((s) => s.name)
  if (named && skipped.length > 0) {
    throw new SeedError(
      'BAD_ARGS',
      `The emulator does not have: ${skipped.join(', ')}. Nothing was done.\n` +
        `  Services that run on the emulator: ${SERVICES.filter(runsOnEmulator).map((s) => s.name).join(', ')}.`,
    )
  }
  return { services: services.filter(runsOnEmulator), skipped }
}

function requireProject(emulator) {
  // INFO: The emulator writes only locally, so there is a default here: the reason for 'no default' below (writing to
  // the wrong project) does not apply. FIREXPORT_SEED_PROJECT is not looked at, so that even with a real test project
  // set in the shell, we do not diverge from the project the emulator was started with.
  if (emulator) return EMULATOR_PROJECT
  const p = process.env.FIREXPORT_SEED_PROJECT
  if (!p) {
    throw new SeedError(
      'BAD_ENV',
      'FIREXPORT_SEED_PROJECT is not set. Nothing was done.\n' +
        '  There is no default on purpose: writing to the wrong project is the only mistake with this tool\n' +
        '  that is hard to undo, and a default would make that mistake silent.',
    )
  }
  if (!LOOKS_LIKE_TEST.test(p) && process.env.FIREXPORT_SEED_FORCE !== '1') {
    throw new SeedError(
      'BAD_ENV',
      `The project name '${p}' does not look like a test project. Nothing was done.\n` +
        '  The name must contain one of test/dev/sandbox/demo/staging.\n' +
        '  If this really is the right project, also set FIREXPORT_SEED_FORCE=1.',
    )
  }
  return p
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const { emulator } = args
  const projectId = requireProject(emulator)
  let services = resolveServices(args.services)
  let skipped = []
  if (emulator) ({ services, skipped } = splitForEmulator(services, Boolean(args.services)))
  requireDatabaseSupport(services, args.database)
  const { database } = args

  const lines = []
  const log = (m) => {
    lines.push(m)
    if (!args.json) console.log(m)
  }

  const verb = args.drop ? 'delete' : 'seed'
  const project = emulator ? `emulator (${projectId})` : projectId
  const where = database === DEFAULT_DATABASE ? project : `${project}, database ${database}`
  log(`# Console seed — ${where}: ${verb}${args.dryRun ? ' (dry-run: nothing is written anywhere)' : ''}`)
  log(`  Targets: ${services.map((s) => s.name).join(', ')}`)
  if (skipped.length > 0) log(`  Left out because the emulator does not have them: ${skipped.join(', ')}`)

  // The plan is made without a token. That a dry-run works without credentials is a side effect of this.
  const plans = services.map((s) => ({ service: s, plan: s.plan({ projectId, database }) }))
  for (const { service, plan } of plans) {
    log(`\n## ${service.name} — ${plan.items.length} items`)
    log(`   Why: ${service.why}`)
    for (const g of plan.groups) log(`   - ${g.name}${g.count ? ` (${g.count})` : ''}: ${g.why}`)
  }

  if (args.dryRun) {
    log('\nThis is a dry-run, so it ends here. It would have written or deleted the numbers above.')
    return finish(args, lines, plans.map((p) => ({ service: p.service.name, planned: p.plan.items.length })), EXIT.OK)
  }

  const token = emulator ? EMULATOR_TOKEN : getAccessToken()
  const results = []
  let worst = EXIT.OK

  for (const { service, plan } of plans) {
    const ctx = { projectId, database, token, log, service: service.name, emulator }
    const row = { service: service.name, planned: plan.items.length }
    try {
      if (args.drop) {
        const { deleted } = await service.drop(ctx, plan.items)
        row.deleted = deleted
        log(`\n${service.name}: deleted ${deleted}.`)
      } else {
        const { created } = await service.apply(ctx, plan.items)
        row.created = created
        log(`\n${service.name}: seeded ${created}.`)
        if (service.verify) {
          const v = await service.verify(ctx, plan.items)
          row.verified = v
          const ok = v.found >= Math.min(v.checked, 1)
          log(`${service.name}: read back ${v.found}/${v.checked}${ok ? '' : ' — reported as seeded but not there'}`)
          if (!ok) worst = Math.max(worst, EXIT.VERIFY_FAILED)
        }
        log(
          emulator
            ? `${service.name}: emulator UI ${EMULATOR_UI}/${EMULATOR_HOSTS[service.requires[0]].ui}`
            : `${service.name}: console ${service.consoleUrl(projectId, database)}`,
        )
      }
    } catch (e) {
      const code = e instanceof SeedError ? e.code : 'API_ERROR'
      row.error = { code, message: redact(e.message) }
      // **One missing service does not make us skip the rest.** Each project has different things enabled, and 'there
      // is no Storage' has nothing to do with 'could not seed Firestore'. **The body is printed too.** A 400 from a
      // Google API says which field is wrong and why only in its body; without it, people would see a single 'HTTP 400'
      // line and have to dig through the source. redact removes the token.
      const detail = e instanceof SeedError && e.detail ? `\n  ${redact(String(e.detail)).slice(0, 500)}` : ''
      log(`\n${service.name}: failed [${code}]\n  ${redact(e.message).split('\n').join('\n  ')}${detail}`)
      worst = Math.max(worst, EXIT_FOR[code] ?? EXIT.BAD_CALL)
    }
    results.push(row)
  }

  if (!args.drop) {
    // INFO: seed:drop without arguments does not touch optIn services, so we append their names. Otherwise, after
    // planting 66,000 documents we would give the **wrong instruction** "to delete: pnpm seed:drop". The same rule
    // applies when seeding a named database. When names are appended, **all the chosen services** are: with only the
    // optIn names, seeding with `--service firestore,firestore-indexes` would give an instruction that deletes only the
    // indexes (fixed 2026-09-30, when there came to be two optIn services).
    const named = services.some((s) => s.optIn) || database !== DEFAULT_DATABASE
    const suffix = named ? ` --service ${services.map((s) => s.name).join(',')}` : ''
    const databaseSuffix = database === DEFAULT_DATABASE ? '' : ` --database ${database}`

    log(
      emulator
        ? `\nTo delete: pnpm seed:emulator --drop${suffix}${databaseSuffix}`
        : '\nTo delete: FIREXPORT_SEED_PROJECT=' + projectId + ' pnpm seed:drop' + suffix + databaseSuffix,
    )
  }
  return finish(args, lines, results, worst)
}

function finish(args, lines, results, code) {
  if (args.json) console.log(JSON.stringify({ ok: code === EXIT.OK, exit: code, results }, null, 2))
  process.exitCode = code
}

try {
  await main()
} catch (e) {
  const code = e instanceof SeedError ? e.code : 'API_ERROR'
  console.error(`Seed aborted [${code}]\n${redact(e.message)}`)
  process.exitCode = EXIT_FOR[code] ?? EXIT.BAD_CALL
}
