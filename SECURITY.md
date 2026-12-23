# Security

Please do not open a public issue for a vulnerability.

Report it with GitHub's **Report a vulnerability** button on the Security tab, or by email to jerry@firexport.dev. Include the version, the browser and the steps. Please leave out real document contents and tokens.

Only the latest release in the Chrome Web Store is supported.

## What matters most here

Firexport runs inside `console.firebase.google.com` and can hold Google OAuth tokens for the account you connect. Reports in these areas are especially useful:

- a web page or another extension getting hold of a token, a document or an exported file
- a write or delete that reaches a different project, database, document or account than the one shown on screen
- data leaving the device that [docs/analytics.md](docs/analytics.md) does not list
- code in the script runner escaping its sandbox

## Known limits

- The page and the content script talk through window messages, so code that already runs inside the Firebase Console page can forge them. For most handlers, a comment in the source says what such a message could do.
- The Pro check runs in the extension. Being able to remove it from your own build is expected under the GPL and is not a vulnerability.
