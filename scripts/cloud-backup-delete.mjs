// The operator's deletion of a cloud save (2026-11-03): it deletes the backup of one email when that person asks for it.
// The extension has no delete button. **Do not run it without verifying the person's identity**: accept the request only as mail from that address, and add `--yes` only after a
// confirmation mail sent to that address has been answered.
//
//   node scripts/cloud-backup-delete.mjs --project firexport---prod --email someone@example.com [--account owner@gmail.com]        (only shows what would be deleted)
//   node scripts/cloud-backup-delete.mjs --project firexport---prod --email someone@example.com [--account owner@gmail.com] --yes  (deletes it)
//
// What it deletes:
//  - Every document under `backups/{email}` in the named database `backups` (subcollections are found with
//    `listCollectionIds`; today there is only `projects`), and the settings document. Deleting a parent leaves its
//    subdocuments behind, so the subdocuments go first.
//  - That person's Firebase Auth records, **Google sign-in records only** (those with `google.com` in
//    `providerUserInfo`). They are looked up by email and also by the `owner` of the documents (the Google `sub`),
//    because for someone whose address changed, the record of the old address may now carry the new one. Records that
//    the backup did not create, such as email/password ones, are only shown and never deleted.
//
// The token comes from `gcloud auth print-access-token`, as in seed-http.mjs. It is an administrator's token and
// bypasses the rules. That is why the script is limited to two projects (prod and dev), checks the shape of the email,
// and only shows things by default. It adds no dependencies (Node's global fetch).
//
// Biome does not process this file (.mjs is outside files.includes). Match the style by hand.

import { execFileSync } from 'node:child_process'

const PROJECTS = ['firexport---prod', 'firexport---dev']
const DATABASE = 'backups'
const DELETES_PER_COMMIT = 400
const EMAIL = /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/

function parseArgs(argv) {
  const args = { project: '', email: '', account: '', yes: false }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]

    if (arg === '--yes') {
      args.yes = true
    } else if (arg === '--project' || arg === '--email' || arg === '--account') {
      args[arg.slice(2)] = argv[i + 1] ?? ''
      i += 1
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  args.email = args.email.trim().toLowerCase()

  if (!PROJECTS.includes(args.project)) {
    throw new Error(`--project must be ${PROJECTS.join(' or ')}`)
  }

  if (!EMAIL.test(args.email) || args.email.length > 320) {
    throw new Error('--email does not look like an email address')
  }

  return args
}

let args

try {
  args = parseArgs(process.argv.slice(2))
} catch (e) {
  console.error(e.message)
  process.exit(1)
}

const token = execFileSync(
  'gcloud',
  ['auth', 'print-access-token', ...(args.account ? [`--account=${args.account}`] : [])],
  { encoding: 'utf8' },
).trim()
const headers = {
  Authorization: `Bearer ${token}`,
  'x-goog-user-project': args.project,
  'Content-Type': 'application/json',
}
const DOCUMENTS = `projects/${args.project}/databases/${DATABASE}/documents`
const FIRESTORE = `https://firestore.googleapis.com/v1/${DOCUMENTS}`
const AUTH = `https://identitytoolkit.googleapis.com/v1/projects/${args.project}`
const settingsPath = `backups/${args.email}`
const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/')

async function call(url, init = {}) {
  const response = await fetch(url, { ...init, headers })
  const text = await response.text()
  const body = text ? JSON.parse(text) : {}

  if (!response.ok && response.status !== 404) {
    throw new Error(`${response.status} ${url}\n${text.slice(0, 500)}`)
  }

  return { status: response.status, body }
}

/** The paths of all documents under `backups/{email}`, and their `owner`s. */
async function listBackup() {
  const paths = []
  const owners = new Set()
  const settings = await call(`${FIRESTORE}/${encodePath(settingsPath)}?mask.fieldPaths=owner`)

  if (settings.status === 200) {
    paths.push(settingsPath)
    const owner = settings.body.fields?.owner?.stringValue
    if (owner) owners.add(owner)
  }

  const collections = await call(`${FIRESTORE}/${encodePath(settingsPath)}:listCollectionIds`, {
    method: 'POST',
    body: JSON.stringify({ pageSize: 100 }),
  })

  for (const collection of collections.body.collectionIds ?? []) {
    let pageToken = ''

    do {
      const query = new URLSearchParams({ pageSize: '300', 'mask.fieldPaths': 'owner', showMissing: 'false' })
      if (pageToken) query.set('pageToken', pageToken)
      const page = await call(`${FIRESTORE}/${encodePath(`${settingsPath}/${collection}`)}?${query}`)

      for (const doc of page.body.documents ?? []) {
        // Subdocuments are deleted first, so they go to the front.
        paths.unshift(doc.name.slice(doc.name.indexOf('/documents/') + '/documents/'.length))
        const owner = doc.fields?.owner?.stringValue
        if (owner) owners.add(owner)
      }

      pageToken = page.body.nextPageToken ?? ''
    } while (pageToken)
  }

  return { paths, owners: [...owners] }
}

/** The Auth records found by email and by Google `sub`. */
async function listUsers(owners) {
  const found = new Map()
  const lookups = [{ email: [args.email] }]

  if (owners.length > 0) {
    lookups.push({ federatedUserId: owners.map((rawId) => ({ providerId: 'google.com', rawId })) })
  }

  for (const lookup of lookups) {
    const result = await call(`${AUTH}/accounts:lookup`, { method: 'POST', body: JSON.stringify(lookup) })

    for (const user of result.body.users ?? []) {
      const providers = (user.providerUserInfo ?? []).map((info) => info.providerId)
      found.set(user.localId, { localId: user.localId, email: user.email ?? '', providers, google: providers.includes('google.com') })
    }
  }

  return [...found.values()]
}

async function main() {
  const { paths, owners } = await listBackup()
  const users = await listUsers(owners)

  console.log(`${args.project} / ${DATABASE} / ${settingsPath}`)
  console.log(`  Documents: ${paths.length}`)
  for (const path of paths) console.log(`    ${path}`)
  console.log(`  Auth records: ${users.length}`)
  for (const user of users) {
    console.log(`    ${user.localId} ${user.email} [${user.providers.join(', ')}]${user.google ? '' : ' (not a Google sign-in, will not be deleted)'}`)
  }

  if (!args.yes) {
    console.log('\nNothing was deleted, only shown. Once you have verified the identity, run it again with --yes.')
    return
  }

  for (let start = 0; start < paths.length; start += DELETES_PER_COMMIT) {
    const writes = paths.slice(start, start + DELETES_PER_COMMIT).map((path) => ({ delete: `${DOCUMENTS}/${path}` }))
    await call(`${FIRESTORE}:commit`, { method: 'POST', body: JSON.stringify({ writes }) })
  }

  for (const user of users.filter((item) => item.google)) {
    await call(`${AUTH}/accounts:delete`, { method: 'POST', body: JSON.stringify({ localId: user.localId }) })
  }

  const after = await listBackup()
  const left = (await listUsers(owners)).filter((user) => user.google)

  console.log(`\nDeleted. Documents left: ${after.paths.length}, Google sign-in records left: ${left.length}.`)

  if (after.paths.length > 0 || left.length > 0) {
    process.exitCode = 1
  }
}

main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
