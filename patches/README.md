# Patches

pnpm applies these to the installed packages (`pnpm.patchedDependencies` in `package.json`). Each patch is offered under the license of the package it changes.

| Patch | License | What it changes |
|---|---|---|
| `@google-cloud__firestore@9.4.1.patch` | Apache-2.0 | Pipeline results keep `explainStats` when a query returns no rows |
| `domutils@4.1.2.patch` | BSD-2-Clause | Exports `isTag` and the other node checks again, as version 3 did. `cheerio-select` 2 and `css-select` 5 (used by `web-ext lint`) call them there |
| `google-gax@6.18.1.patch` | Apache-2.0 | Allows server streaming over REST outside Node.js, matches IDs that contain line breaks, and reports a streaming request that cannot be built as a stream error |
| `proto3-json-serializer@4.2.0.patch` | Apache-2.0 | Decodes wrapper types such as `StringValue` inside `Any`, and reads byte arrays that start in the middle of a buffer |
| `wxt@0.21.4.patch` | MIT | The location watcher reports a URL change after the navigation has succeeded, and polls every 100 ms where the Navigation API is missing |
