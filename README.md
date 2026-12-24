<p align="center">
  <img src="public/icon/128.png" width="72" height="72" alt="">
</p>

<h1 align="center">Firexport</h1>

<p align="center">
  The missing toolkit for the Firebase Console.<br>
  A browser extension that adds export, import, editing and query tools to the console itself.
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/jffbbophhgjoholadeeehbkecddgajhc">Chrome Web Store</a> ·
  <a href="https://firexport.dev">Website</a> ·
  <a href="https://firexport.dev/changelog/">Changelog</a> ·
  <a href="https://github.com/firexport/firexport/issues/new/choose">Feedback</a>
</p>

![Firexport's buttons inside the Firestore panel view of the Firebase Console](docs/images/screenshot.jpg)

## What it does

**Firestore**

- Export query results as CSV, JSON, JSON Lines or YAML, and import CSV and JSON
- Edit a whole document in one form, copy it as JSON, restore an older version
- Change a document or collection ID and move everything inside it
- Save quick queries, build Enterprise queries in a form, chart the results
- Run Admin SDK scripts in a sandbox, read-only by default
- Export rules, indexes and query insights
- See how many reads, writes and deletes the console itself causes

**Authentication**

- Export users, import them, and add or edit one with every field
- See custom claims, second factors and exact times

It follows the language of your console: English, Spanish, Portuguese, Japanese, Korean, French, German, and Simplified and Traditional Chinese.

## Install

Get it from the [Chrome Web Store](https://chromewebstore.google.com/detail/jffbbophhgjoholadeeehbkecddgajhc), or build it yourself.

You need Node.js 22.18 or later and [pnpm](https://pnpm.io) 10.

```bash
git clone https://github.com/firexport/firexport.git
cd firexport
pnpm install
pnpm build
```

Then open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick `.output/chrome-mv3`.

For Firefox, run `pnpm build:firefox` and load `.output/firefox-mv2/manifest.json` from `about:debugging`.

### How your own build differs

Without the maintainer's configuration you get an unofficial build. It is named "Firexport (unofficial build)", has its own extension ID, and does not contact any of Firexport's servers. It sends no analytics.

It also has no Google sign-in, because that needs an OAuth client tied to the official extension. Importing, document history, ID changes, adding or editing users with every field, and scripts depend on it, so those are hidden. To use them in a fork, create your own OAuth client and extension key: see [CONTRIBUTING.md](CONTRIBUTING.md#forks).

## Free and Pro

Everything is in this repository, including Pro. Both plans have the same features: the free plan works in one active project at a time, and Pro is a one-time license for all of your projects. The check is in the code and stays there. Buying Pro is what pays for the work on Firexport.

## Privacy

The official build sends usage analytics, including the email address signed in to the Firebase Console and the address of the console page. [docs/analytics.md](docs/analytics.md) lists every item with the code that sends it, and the [privacy policy](https://firexport.dev/privacy/) covers the rest. Exported files are made in your browser and are not uploaded. If an export from the query builder fails its own check, the usage event carries a few document IDs and field names, but no values. Version 2.0.8 and earlier [sent more](docs/analytics.md#what-earlier-versions-sent).

If you sign in with Google, your settings and quick queries, including filter values, are saved to Firexport's server.

## Questions and feedback

[Open an issue](https://github.com/firexport/firexport/issues/new/choose) to report a bug, suggest an idea or ask a question. You can write in any language. If someone already asked for the same thing, add a 👍 to that issue.

Issues are public. For a purchase or a license key, write to jerry@firexport.dev, and report vulnerabilities [privately](SECURITY.md).

## Contributing

Pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); [docs/architecture.md](docs/architecture.md) explains how the parts fit together.

## License

Copyright (C) 2024-2026 Jerry Baba

Firexport is free software: you can redistribute it and/or modify it under the terms of the [GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but without any warranty.

These parts have their own terms:

- `public/fonts`: Google Sans Flex and Google Sans Code, under the [SIL Open Font License 1.1](public/fonts/OFL.txt)
- icon paths from [Material Symbols](https://github.com/google/material-design-icons), under Apache-2.0
- the GitHub mark from [Octicons](https://github.com/primer/octicons), under the MIT License
- `patches`: each under the license of [the package it changes](patches/README.md)
- `test/fixtures`: [captures of the Firebase Console](test/fixtures/README.md), which belong to Google
- parts of `utils/firestoreIndexes.ts` and `scripts/seed-firestore-indexes.mjs`, ported from [firebase-tools](https://github.com/firebase/firebase-tools), and two loading spinners by [Temani Afif](https://css-loaders.com), under the MIT License

Every build includes `THIRD-PARTY-NOTICES.txt`, which lists the third-party code in it.

The GPL gives no trademark rights in the Firexport [name and logo](TRADEMARKS.md).

Firebase is a trademark of Google LLC. Firexport is not affiliated with or endorsed by Google.
