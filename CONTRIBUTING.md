# Contributing

[Issues](https://github.com/firexport/firexport/issues/new/choose) are where bug reports, ideas and questions go, in any language. A 👍 on an existing issue counts too. Questions about a purchase or a license key go to jerry@firexport.dev, because issues are public.

Pull requests are welcome. For anything larger than a small fix, open an issue first so the idea can be settled before you write code.

Everything in the repository is in English: code comments, test names, documents, pull requests and commit messages. The exceptions are the translations of the interface and the localized console text that the code and its tests handle.

## Set up

You need Node.js 22.18 or later and pnpm 10.

```bash
pnpm install
pnpm check        # lint, types and tests
pnpm build        # .output/chrome-mv3
```

`pnpm test` watches while you work, and `pnpm build:firefox` makes the Firefox build in `.output/firefox-mv2`. No configuration is needed. See [`.env.example`](.env.example) for the few optional settings.

[docs/architecture.md](docs/architecture.md) describes the parts and the contracts between them.

## Run it in a browser

```bash
pnpm dev
```

This starts Chrome with the extension loaded and a separate profile in `.dev-profile`. Sign in to the Firebase Console there once; the profile keeps the session. Use a throwaway Google account and a test project, because Firexport can change and delete real data.

- `pnpm dev` uses port 4000 for the dev server and 9333 for Chrome's debugging port.
- `git clean -fdx` deletes `.dev-profile` and the session in it.
- `pnpm dev:advanced on` turns Pro on in the dev browser without a license key, `basic` forces the free plan, and `off` removes both. Reload the console tab afterwards.

## Test data and slower checks

| Command | What it does | Also needs |
|---|---|---|
| `pnpm emulators`, then `pnpm seed:emulator` | Local Firebase emulators with seed data | Firebase CLI, Java 21 |
| `pnpm seed` | Writes seed data to a real test project | `gcloud` signed in, `FIREXPORT_SEED_PROJECT` |
| `pnpm jsquery:smoke` | Runs the script runner's SDK bundle against the Firestore emulator | Firebase CLI, Java 21 |
| `pnpm console:check` | Compares the open console tab with the markup Firexport relies on | `pnpm dev` running, on a query view |
| `pnpm console:export` | Presses Export in the open console tab and checks the file | `pnpm dev` running, on a query view |

Firexport reads a console it does not control, so unit tests cannot prove that a change works there. If you touch how the console is read, please try it in the real one and say in the pull request which screen you used.

## Pull requests

- Keep one change per pull request, and add a test when behavior changes.
- `pnpm check` must pass. CI runs the same checks and builds both browsers.
- Text shown to users lives in `utils/i18n/messages`, in nine languages. Add new keys to every file; a rough translation is fine if you say so.
- A new permission, host or outgoing request needs a reason in the pull request, and [docs/analytics.md](docs/analytics.md) has to match what the code sends.

By submitting a contribution you agree to license it under the GPL, version 3 or later, like the rest of the project.

## Forks

You may build, change and redistribute Firexport under the GPL. Please use [your own name and icon](TRADEMARKS.md).

A build made without the maintainer's configuration is already separate from the official one: own name, own extension ID, no analytics, and none of Firexport's servers. `utils/officialBuild.ts` is the switch.

The features that use Google sign-in need your own OAuth client:

1. Create an extension key ([Chrome's guide](https://developer.chrome.com/docs/extensions/reference/manifest/key)) and note the extension ID it gives you.
2. In a Google Cloud project, enable the Firestore, Identity Toolkit and Firebase Management APIs, and create an OAuth client of type **Web application** with the redirect URI `https://<your extension ID>.chromiumapp.org/`.
3. Put both in `.env` and build:

   ```bash
   WXT_EXTENSION_PUBLIC_KEY=...
   WXT_GOOGLE_OAUTH_CLIENT_ID=...
   ```

These steps are for Chrome. A Firefox build has a different redirect URI (the value of `browser.identity.getRedirectURL()`) and no script runner.

To package a zip, run `WXT_COMMUNITY_ZIP=1 pnpm zip`.
