// English: the source. The other language files follow the shape of this file (`Messages`) exactly (see the header
// comment of utils/i18n/messages/index.ts).
//
// Rules:
// - A text that contains a number is a **function**, because plural forms and digit grouping differ by language
//   (`n()`). Where a component goes in the middle of a sentence (`{column}`, `{target}`, `{limit}`), the placeholder
//   stays in the text and the component splits the text there: word order differs by language, so the text cannot be
//   cut into a before and an after.
// - Not translated: brand and plan names (Firexport, Advanced, Basic), file formats (CSV, JSON), Firestore's column
//   name `Document ID` (the same text as the header in the file), telemetry values, file contents, and the text used to
//   find console DOM (docs/i18n-language-selection.md, "What is not translated"). The condition pills of the quick
//   queries (`order by …`, `limit …`) and the builder's operator symbols (`==`, `<`) are also close to code, so they
//   stay as they are.
// - **Names of other products are not used** (2026-10-10). A choice is described by its shape (`users/u1`), not by
//   whose it is. test/i18n.messages.test.ts checks all nine tables.
// - `intl` is the `Intl` tag used for numbers and dates when drawing with this table: the sentence and its digit
//   grouping must be in the same language (formerly `toLocaleString('en-US')`).
// - `Messages` is the type of this object (`typeof en`). A function that returns one of two texts declares its return
//   type as `string`. Otherwise the type becomes the union of the two English texts, and the text of another language
//   is rejected by the type.

const INTL = 'en-US'

/** A number with digit grouping. */
const n = (value: number) => value.toLocaleString(INTL)

export const en = {
  intl: INTL,

  common: {
    cancel: 'Cancel',
    close: 'Close',
    back: 'Back',
    save: 'Save',
    saving: 'Saving…',
    settings: 'Settings',
    remove: 'Remove',
    tryAgain: 'Try again',
    /**
     * The label before the document path in a dialog's header: document history, editing, and ID change (2026-11-02).
     */
    document: 'Document',
    collection: 'Collection',
    permissions: { firestore: 'Firestore', identityToolkit: 'Authentication', projects: 'Project list' },
    /**
     * The line to the right of the allow-access button: which account to allow with for this to work (since the night
     * of 2026-11-06).
     */
    allowWith: (account: string) => `Allow with ${account}`,
  },

  /** The Export control of the query view and the query editor (firestore/App.tsx, ui/ExportButton.tsx). */
  export: {
    poweredBy: (advanced: boolean): string => (advanced ? 'Powered by Firexport Pro' : 'Powered by Firexport'),
    label: 'Export',
    noResults: 'No results to export',
    toCsv: 'Export to CSV',
    toJson: 'Export to JSON',
    settings: 'Settings',
    upgrade: '🚀 Upgrade',
    /**
     * The gray line shown on a paid plan where `upgrade` used to be (ExportMenuPlan in ui/ExportButton.tsx,
     * 2026-10-01). It is a plan name, so it is not translated.
     */
    plan: 'Firexport Pro',
    moreActions: 'More export actions',
    /**
     * The tag next to the CSV and JSON items when fields are turned off in the console's column picker (2026-10-10,
     * firestore/columnSelection.ts). Those fields are left out of the whole file.
     */
    hiddenColumnsTag: (count: number) => `${n(count)} hidden`,
  },

  /** The alert texts while an export runs (firestore/useApp.tsx, app.content/index.ts). */
  alert: {
    noData: 'No data to export',
    failed: 'fail to export',
    /**
     * Advanced export of the editor: values the console did not send in full went into the file cut short (`cutValues`
     * in firestore/pipeline.ts, 2026-12-14). The file was saved.
     */
    cutValues: (count: number) =>
      `${count === 1 ? '1 value was' : `${n(count)} values were`} exported cut short. The console’s query editor doesn’t send long values in full.`,
    rowWarning: (count: number, expected: number) =>
      `Exported ${n(count)} of ${n(expected)} rows. Some pages may have been skipped — please try exporting again.`,
    /**
     * While turning pages, the console skipped a page or went back (PageJumped in firestore/util.ts, 2026-10-22). No
     * file was saved.
     */
    pageJumped: (previousEnd: number, start: number) =>
      `Export stopped: the console jumped from row ${n(previousEnd)} to row ${n(start)} while turning pages, so the file would have missing or repeated rows. Please export again.`,
    /**
     * The browser's translator changed the screen (PageTranslated in firestore/util.ts, 2026-11-02). No file was saved.
     */
    pageTranslated:
      'Export stopped: your browser is translating this page, so the file would have translated text instead of the original values. Turn off translation (show the original), then export again.',
    runAgain: 'Run the query again, then export. Firexport exports the results of the last run in this tab.',
    initFailed: 'fail to init firexport',
    /**
     * The JSON map export could not decide on a key (JsonMapKeyError in firestore/util.ts, 2026-10-08). No file was
     * saved.
     */
    mapKeyMissing:
      'Couldn’t export as a JSON map: some rows have no document ID to use as the key. Pick another JSON format in Settings.',
    mapKeyDuplicate:
      'Couldn’t export as a JSON map: two rows have the same document ID, so one would overwrite the other. Pick another JSON format in Settings.',
    /**
     * The type-preserving JSON (2026-10-14, firestore/typedJson.ts) could not hold everything. `missing` counts
     * documents that are not in the cache and so not in the file; `partial` counts documents that may lack fields the
     * console drew. The paths are in the .txt downloaded with it. The sentence of a branch whose count is 0 is not
     * written.
     */
    typedIncomplete: (missing: number, partial: number, total: number): string =>
      [
        missing > 0
          ? `${n(missing)} of ${n(total)} documents aren’t in this JSON file: this tab never received their Firestore data, so their types are unknown.`
          : '',
        partial > 0 ? `${n(partial)} documents may be missing fields the console showed.` : '',
        'Their paths are in the .txt file saved with it. Reload the page, run the query again, then export again.',
      ]
        .filter((sentence) => sentence !== '')
        .join(' '),
    /** Type-preserving JSON was asked for, but no document was in the cache. No file was saved. */
    typedNone:
      'No JSON file was saved: this tab never received the Firestore data of these documents. Reload the page, run the query again, then export again.',
  },

  /** The progress card (ui/ExportProgress.tsx). */
  progress: {
    canceling: 'Canceling…',
    exportingToFile: 'Exporting to your file…',
    exporting: 'Exporting…',
    rows: (rows: number) => `${n(rows)} rows`,
    rowsOf: (rows: number, expected: number) => `${n(rows)} / ${n(expected)} rows`,
    pages: (pages: number) => ` · ${n(pages)} pages`,
    noExtraReadsPage: 'No extra Firestore reads — the console already read this page when it ran your query.',
    noExtraReads: (expected: number) =>
      `No extra Firestore reads — the console already read these ${n(expected)} documents when it ran your query.`,
    streaming: 'Rows leave this tab page by page, so the export never has to fit in its memory.',
    cancel: 'Cancel',
  },

  /**
   * The Export control of Authentication > Users (auth/App.tsx, 2026-09-29). It shares the rest of its text with
   * `export`, `alert` and `progress`.
   */
  authExport: {
    noUsers: 'No users to export',
    progressNote: "Firexport turns the console's pages for you — each page loads just as it does when you click Next.",
    notReceived:
      "Firexport hasn't received this users list yet. Click the refresh button above the table, then export again.",
  },

  /**
   * The Export control of Firestore > Rules (rules/App.tsx, 2026-09-30). The file name `firestore.rules` is not
   * translated (it is a file name). It shares the rest of its text with `export` and `alert`.
   */
  rulesExport: {
    toFile: 'Export to firestore.rules',
    noRules: 'No rules to export',
    unreadable: "Firexport couldn't read the whole rules editor. Reload the page, then export again.",
  },

  /**
   * The Export control of Firestore > Indexes (indexes/App.tsx, 2026-09-30). The file name `firestore.indexes.json` is
   * not translated. It uses the console's word (for indexes, `색인` in ko). It does not mention the manual/automatic
   * toggle, because Enterprise databases do not have that toggle. It shares the rest of its text with `export`, `alert`
   * and `progress`.
   */
  indexesExport: {
    noIndexes: 'No indexes to export',
    progressNote: "Firexport turns the table's pages for you — nothing is read from your database.",
    notReceived: "Firexport hasn't received this database's indexes yet. Reload the page, then export again.",
    toIndexesJson: 'Export to firestore.indexes.json',
    /**
     * The mark and card shown next to Export **right after** indexes are exported on basic
     * (indexes/TableFileNotice.tsx, decided 2026-09-30). They say that the basic file is a copy of the console's table
     * and so cannot be used with `firebase deploy`, and that the deployable `firestore.indexes.json` comes with
     * Advanced. The text is **kept separate** from `notice.pitch` of the Firestore card (that one talks about Firestore
     * values). The hide button shares `notice.hide`. `firebase deploy` (a command) and `firestore.indexes.json` (a file
     * name) are not translated. `badge` is the mark and the name of its group; `title` is the first line of the card
     * and the card's name.
     */
    notice: {
      badge: 'Not for firebase deploy',
      title: 'This file is the console table',
      body: "It lists the indexes as the console shows them, so it can't be used with firebase deploy. Pro exports firestore.indexes.json — the file the Firebase CLI reads.",
      cta: 'Get firestore.indexes.json',
    },
  },

  /**
   * Export of Firestore > Query insights (queryInsights/, 2026-11-09). The file items share `export.toCsv` and
   * `export.toJson`.
   */
  queryInsightsExport: {
    noQueries: 'No queries to export',
    progressNote: "Firexport turns the table's pages for you — nothing is read from your database.",
    notReceived: "Firexport hasn't received this database's query insights yet. Reload the page, then export again.",
  },

  /**
   * The user details icon and card on each row of Authentication > Users (auth/UserDetails.tsx, 2026-09-30). The field
   * names are in the same order as the columns of the file (Admin SDK names).
   */
  authUserDetails: {
    open: 'User details',
    ariaLabel: (identifier: string) => `User details for ${identifier}`,
    /**
     * The copy icon in the card's header (2026-09-30). The copy notices use the same `panelDoc.copied`, `copiedBy` and
     * `copyFailed` as the copy in Panel view.
     */
    copy: 'Copy this user as JSON',
    notReceived: "Firexport doesn't have this user's current record yet. Click the refresh button above the table.",
    displayName: 'Display name',
    email: 'Email',
    emailVerified: 'Email verified',
    phoneNumber: 'Phone number',
    photoURL: 'Photo URL',
    providers: 'Providers',
    creationTime: 'Created',
    lastSignInTime: 'Last signed in',
    lastRefreshTime: 'Last token refresh',
    tokensValidAfterTime: 'Tokens valid after',
    passwordUpdatedTime: 'Password changed',
    expirationTime: 'Expires',
    customClaims: 'Custom claims',
    multiFactor: 'Second factors',
    yes: 'Yes',
    no: 'No',
    none: 'None',
    factorPhone: 'SMS',
    factorTotp: 'Authenticator app',
    factorEmail: 'Email',
  },

  /**
   * The "Columns" box and the widen button of the Authentication > Users table (2026-12-10,
   * auth/table/AuthTableTools.tsx). The column header names are those of `authUserDetails`.
   */
  authTable: {
    columns: 'Columns',
    expand: 'Widen table',
    collapse: 'Restore table width',
  },

  // The rows of custom claims (auth/claims/ClaimRows.tsx, 2026-10-24). The edit user dialog (`authEditUser`) and the
  // advanced add user dialog (`authAddUser`) share them. From 2026-10-24 to 10-26 this also held the text of a dialog
  // that edited claims only (title, connection, halts …); when that dialog became the edit user dialog, the text moved
  // to `authEditUser`. **Type names (string, number …) and the text of booleans are not translated**: they are JSON's
  // own text.
  authClaims: {
    claim: 'Claim',
    key: 'Key',
    type: 'Type',
    value: 'Value',
    addClaim: 'Add claim',
    addKey: 'Add key',
    addItem: 'Add item',
    remove: 'Delete',
    restore: 'Undo delete',
    empty: 'This user has no custom claims.',
    tokenNote:
      'The user gets the new claims the next time their ID token refreshes — within an hour, or when they sign in again.',
    bytes: (bytes: number, limit: number) => `${n(bytes)} / ${n(limit)} bytes`,
    tooLarge: (bytes: number, limit: number) =>
      `Custom claims can be at most ${n(limit)} bytes. These are ${n(bytes)} bytes.`,
    problems: {
      name_empty: 'Enter a name',
      name_duplicate: 'This name is already used here',
      name_reserved: 'Firebase reserves this name for its own token fields',
      number: 'Enter a number such as 2, -1 or 0.5',
    },
  },

  // "Edit user", inserted in the row menu (the console's ⋮) of Authentication > Users, and its dialog (auth/editUser/,
  // 2026-10-26). It reads and writes only with the Google account (scope `identityToolkit`); if the console's account
  // is not connected with that scope, the button that allows access (`allow`) is shown. Field labels, field headers and
  // field problems are shared with `authAddUser` (only what is unique to this dialog is here). The keys of `failures`
  // and `readFailures` are the same as in `docEdit.google.failures` (`googleFailureKind` in
  // firestore/edit/googleWrite.ts).
  authEditUser: {
    menuItem: 'Edit user',
    title: 'Edit user',
    /**
     * Button: allows access and does this feature's action. To its right is `common.allowWith` (access must be allowed
     * with that account), since the night of 2026-11-06.
     */
    allow: 'Allow access and edit the user',
    user: 'User',
    providersTitle: 'Linked sign-in providers',
    fields: {
      password: 'New password',
    },
    placeholders: {
      keepPassword: 'Leave empty to keep the current one',
      noPassword: 'Leave empty to keep no password',
    },
    passwordNote:
      'Firebase keeps only a hash of the current password, so it isn’t shown. Enter a new one to replace it.',
    noPasswordNote: 'This user has no password. Enter one to let them sign in with their email and a password.',
    emailChangedNote: 'A changed email is saved as unverified unless “Email is verified” is checked.',
    sessionNote:
      'Changing the email or password, or disabling the account, signs this user out within the hour, when their current ID token expires.',
    unlink: (provider: string) => `Unlink ${provider}`,
    keepLinked: (provider: string) => `Keep ${provider} linked`,
    oneLinkNote: 'To link another provider, save this one first.',
    claimsNotObject:
      'This user’s custom claims aren’t a JSON object, so they can’t be edited here. They stay as they are.',
    problems: {
      email_required: 'An email can be changed here, not removed',
      provider_linked: 'This provider is already linked — unlink it and save first',
    },
    conflicts: {
      email: 'Another user already has this email. Nothing was saved.',
      phone: 'Another user already has this phone number. Nothing was saved.',
      provider: 'Another user is already linked to this provider account. Nothing was saved.',
    },
    missing: 'This user no longer exists in this project. Nothing was changed.',
    stale: 'This user changed after you opened this. Nothing was saved.',
    readLatest: 'Read the latest values',
    readAgain: 'Read again',
    checkFailed: 'Firexport couldn’t check this user before saving. Nothing was saved.',
    failures: {
      consent: 'You need to allow access. Nothing was saved.',
      permission: 'This Google account can’t change users in this project. Nothing was saved.',
      unavailable: 'Saving with a Google account isn’t available in this build. Nothing was saved.',
      uncertain:
        'Firexport couldn’t tell whether the save reached Google. The user list has been reloaded — check this user there.',
      other: 'Google rejected the save. Nothing was saved.',
    },
    readFailures: {
      consent: 'You need to allow access.',
      permission: 'This Google account can’t read users in this project.',
      unavailable: 'Reading with a Google account isn’t available in this build.',
      uncertain: 'Firexport couldn’t read this user. Try again.',
      other: 'Google rejected reading this user.',
    },
    accountUnknown:
      'Firexport couldn’t tell which account is signed in to the console. Refresh the page, then try again.',
    unavailable: 'Editing users needs a Google account, which isn’t available in this build.',
    reading: 'Reading this user…',
    saving: 'Saving…',
    noChanges: 'No changes yet',
    changed: 'Changed',
    fixFirst: 'Fix the highlighted fields first',
    doneToast: (who: string) => `Saved ${who}.`,
  },

  /**
   * The "Add user" split button of Authentication > Users and the advanced add user dialog (auth/addUser/, 2026-10-26).
   */
  authAddUser: {
    button: 'Add user',
    moreActions: 'More ways to add users',
    consoleDisabled:
      'Email/Password sign-in is off, so the console’s Add user form isn’t available. Turn it on in Authentication > Sign-in method.',
    options: {
      basic: { title: 'Basic', hint: 'Email and password — the console’s form' },
      advanced: { title: 'Advanced', hint: 'UID, phone, custom claims, providers and more' },
      bulk: { title: 'Several at once', hint: 'Import a CSV or JSON file' },
    },
    title: 'Add user — advanced',
    /**
     * Button: allows access and does this feature's action. To its right is `common.allowWith` (access must be allowed
     * with that account), since the night of 2026-11-06.
     */
    allow: 'Allow access and add the user',
    sections: {
      signIn: 'Sign-in',
      profile: 'Profile',
      providers: 'Linked sign-in providers',
      claims: 'Custom claims',
    },
    fields: {
      uid: 'UID',
      email: 'Email',
      password: 'Password',
      phoneNumber: 'Phone number',
      emailVerified: 'Email is verified',
      displayName: 'Display name',
      photoUrl: 'Photo URL',
      disabled: 'Disable this account',
      providerId: 'Provider ID',
      rawId: 'User ID at the provider',
      providerEmail: 'Email (optional)',
    },
    placeholders: {
      uid: 'Leave empty to generate one',
      password: 'At least 6 characters',
    },
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    passwordNote:
      'A password needs an email. Leave it empty to create the user without one — they can sign in with an email link or reset the password.',
    passwordProviderOff:
      'Email/Password sign-in is off in this project, so this password won’t sign in until you turn it on in Sign-in method.',
    addProvider: 'Link a provider',
    removeProvider: 'Remove',
    anonymousNote:
      'With no email, phone number or provider, this user is created as anonymous. Depending on the project’s settings, anonymous users can be deleted after 30 days.',
    problems: {
      uid_spaces: 'Remove the spaces at the start or end',
      uid_too_long: 'A UID can be at most 128 characters',
      email_invalid: 'Enter an email such as name@example.com',
      password_short: 'Use at least 6 characters',
      password_long: 'Use at most 4,096 characters',
      password_needs_email: 'A password needs an email',
      phone_invalid: 'Enter the number with its country code, such as +15555550100',
      photo_invalid: 'Enter an http or https URL',
      provider_empty: 'Enter a provider ID such as google.com',
      provider_invalid: 'A provider ID has no spaces',
      provider_reserved: 'Firebase sets this one itself — use the email, password and phone fields above',
      provider_duplicate: 'This provider is already linked above',
      raw_id_empty: 'Enter this person’s ID at the provider',
    },
    conflicts: {
      uid: 'Another user already has this UID. Nothing was created.',
      email: 'Another user already has this email. Nothing was created.',
      phone: 'Another user already has this phone number. Nothing was created.',
      provider: 'Another user is already linked to this provider account. Nothing was created.',
    },
    rejected: 'Google rejected this user. Nothing was created.',
    failures: {
      consent: 'You need to allow access. Nothing was created.',
      permission: 'This Google account can’t create users in this project. Nothing was created.',
      unavailable: 'Creating users with a Google account isn’t available in this build. Nothing was created.',
      uncertain: 'Firexport couldn’t tell whether the user was created. Check the user list — it has been reloaded.',
      other: 'Google rejected the request. Nothing was created.',
    },
    accountUnknown:
      'Firexport couldn’t tell which account is signed in to the console. Refresh the page, then try again.',
    unavailable: 'Advanced add user needs a Google account, which isn’t available in this build.',
    fixFirst: 'Fix the highlighted fields first',
    creating: 'Creating…',
    create: 'Add user',
    doneToast: (who: string) => `Added ${who}.`,
  },

  /**
   * The mark and card that point out the cells where the basic file differs from the original (ui/ExportNotice.tsx).
   */
  notice: {
    groupLabel: 'Cells that differ from Firestore',
    badge: (cells: number) => (cells === 1 ? '1 cell differs' : `${n(cells)} cells differ`),
    dialogLabel: "Values that don't match Firestore",
    title: (cells: number) =>
      cells === 1
        ? "1 cell in this file doesn't match Firestore"
        : `${n(cells)} cells in this file don't match Firestore`,
    /**
     * The column name is shown in a `<code>` in place of `{column}`. `others` is the result of `otherColumns` or an
     * empty string.
     */
    what: ({ count, noun, others, predicate }: { count: number; noun: string; others: string; predicate: string }) =>
      `${n(count)} ${noun} in {column}${others} ${predicate}`,
    otherColumns: (others: number) => ` and ${n(others)} ${others === 1 ? 'other column' : 'other columns'}`,
    noun: {
      timestamp: (one: boolean): string => (one ? 'date' : 'dates'),
      reference: (one: boolean): string => (one ? 'document path' : 'document paths'),
      geopoint: (one: boolean): string => (one ? 'location' : 'locations'),
      string: (one: boolean): string => (one ? 'text value' : 'text values'),
      array: (one: boolean): string => (one ? 'array' : 'arrays'),
      map: (one: boolean): string => (one ? 'map' : 'maps'),
      blank: (one: boolean): string => (one ? 'cell' : 'cells'),
      other: (one: boolean): string => (one ? 'value' : 'values'),
    },
    predicate: {
      savedAsDisplayText: (one: boolean) => `${one ? 'was' : 'were'} saved as display text`,
      shortened: (one: boolean) => `${one ? 'was' : 'were'} shortened`,
      flattened: 'lost line breaks, tabs, or repeated spaces',
      savedEmpty: (one: boolean) => `${one ? 'was' : 'were'} saved empty`,
      doesNotMatch: (one: boolean): string => (one ? "doesn't match" : "don't match"),
    },
    yourFile: 'Your file',
    firestore: 'Firestore',
    empty: '(empty)',
    moreKinds: (hidden: number) =>
      `+ ${n(hidden)} ${hidden === 1 ? 'more kind of difference' : 'more kinds of differences'}`,
    pitch: 'Pro exports the values stored in Firestore.',
    hide: 'Hide until next export',
    cta: 'Get original values',
    /**
     * Fields left out of the file because the console did not draw them (2026-10-10, ui/ExportNotice.tsx). When there
     * are any, the mark, title, closing sentence and button use this text. After `what`, the field names are listed in
     * `<code>`.
     */
    missingFields: {
      badge: (count: number) => (count === 1 ? '1 field missing' : `${n(count)} fields missing`),
      title: (count: number) => (count === 1 ? "1 field isn't in this file" : `${n(count)} fields aren't in this file`),
      what: (count: number): string =>
        count === 1
          ? "The console table didn't show this field, so it wasn't exported:"
          : "The console table didn't show these fields, so they weren't exported:",
      more: (count: number) => `+ ${n(count)} more`,
      pitch: 'Pro exports every field, with the values stored in Firestore.',
      cta: 'Get all fields',
    },
  },

  /**
   * The export settings (utils/exportOptions.ts), shared by the settings dialog in the console and the settings view in
   * the popup.
   */
  exportOptions: {
    /**
     * Until 2026-12-13 the description ended with a 'Without Pro, …' sentence (without Pro, maps holding geopoints or
     * timestamps stay as text). It was removed because the free plan now also uses original values in the active
     * project.
     */
    flattenCsv: {
      label: 'Flatten maps & arrays',
      tag: 'Flatten',
      description: (limit: number) =>
        'CSV only. A map becomes columns like address.city, an array tags.0, tags.1, … ' +
        `A field that would need more than ${n(limit)} columns stays as JSON in one cell.`,
    },
    jsonLayout: {
      label: 'JSON format',
      description:
        'What Export to JSON saves. A map keys each document by its ID. JSON Lines puts one document per line, for tools that read line by line (BigQuery, DuckDB, jq).',
      array: 'JSON array (.json)',
      map: 'JSON map (.json)',
      lines: 'JSON Lines (.jsonl)',
      yaml: 'YAML (.yaml)',
      /** The tag next to `Export to JSON` in the menu. An array (the default) has none. */
      tag: { map: 'Map', lines: 'JSONL', yaml: 'YAML' },
    },
    /**
     * The CSV delimiter (2026-10-10, utils/exportOptions.ts). The description says **when to pick it in terms of the
     * symptom**: the person who looks for this row has just seen Excel open a whole row in one cell. `tag` is the tag
     * next to `Export to CSV` in the menu, and a comma (the default) has none. It is the literal character, so it is
     * the same in all nine languages.
     */
    csvDelimiter: {
      label: 'CSV delimiter',
      description:
        'Pick semicolon if Excel opens each row in a single column — Excel expects it where decimals use a comma ' +
        '(much of Europe and Latin America).',
      comma: 'Comma (,)',
      semicolon: 'Semicolon (;)',
      tag: { semicolon: ';' },
    },
    documentPath: {
      label: 'Include document path',
      tag: 'Path',
      description: 'Adds a "Document Path" column (e.g. users/u1/orders/o9) right after Document ID, in CSV and JSON.',
    },
    /**
     * The document time columns (2026-10-10, utils/exportOptions.ts). The column names `Create Time` and `Update Time`
     * are headers in the file, so they are not translated (like `Document Path`). The reason for this row is that the
     * console does not draw them. It is advanced only, but the text does not say so: since the evening of 2026-10-14
     * basic did not have this row, so everyone who read it was on advanced (before that it said 'With Advanced only').
     * Since 2026-12-13 the popup's settings view shows the row on every plan. `tag` is the tag next to the two items in
     * the menu, shown only when the setting applies on the current plan (never on basic).
     */
    documentTimes: {
      label: 'Include create & update times',
      tag: 'Times',
      description:
        'Adds "Create Time" and "Update Time" columns after Document ID — when Firestore created each document and last changed ' +
        'it, which the console doesn’t show. They use the timestamp format under Values. MongoDB-compatible ' +
        'databases don’t have them.',
    },
    /**
     * The three groups of the settings screen (2026-10-10; columns joined the two value formats the same day). Four
     * file shapes, two columns, two value formats. Each text is both the group's title and the shortcut in the header
     * row; before 2026-10-14 they were tab labels (and the key was named `tabs`). `display` is a fourth group that has
     * appeared only in the popup's settings view since 2026-11-20 (display settings, see `displayOptions` below). The
     * settings dialog in the console does not have it. **The four shortcuts must fit in the popup's header row (400px)
     * together with the title.** On advanced, 'Pantalla' (es) and 'Exibição' (pt) overflowed, so they were shortened to
     * 'Vista' and 'Tela' (measured the same day; es, the tightest, has 9px to spare). Measure again if you change the
     * text.
     */
    sections: { file: 'File', columns: 'Columns', values: 'Values', display: 'Display' },
    /**
     * The "Reset to defaults" button of both settings screens (2026-10-10, `ResetSettingsButton` in
     * ui/ValueFormatSettings.tsx) and its tooltip. It resets all eight settings of the three groups at once (seven
     * before 2026-10-14) and changes **only the draft**; the tooltip says both things (all settings, and nothing
     * applies until you save). In the popup it shares a row with Save, so keep it short (400px; German is the longest).
     */
    reset: 'Reset to defaults',
    resetHint: 'Puts every setting back to its default. Nothing changes until you save.',
    /**
     * The two value formats (2026-10-10, utils/exportOptions.ts). `tag` is the tag next to `Export to CSV` and
     * `Export to JSON` in the menu, shown only when at least one format that applies on the current plan is not the
     * default (never on basic). The text of `path` uses the same words as the 'Document Path' column of `documentPath`:
     * having the same shape is the reason for this choice. The paragraph does not mention the plan, because basic has
     * not had this group since the evening of 2026-10-14 (before that its second sentence was 'These apply with
     * Advanced — without it, the file keeps the text the console shows.').
     */
    valueFormats: {
      description:
        'How timestamps and references are written in CSV and every JSON format. ' +
        'MongoDB-compatible databases are exported as they are. Auth user exports use the timestamp format. JSON that keeps Firestore types (under File) doesn’t use them.',
      tag: 'Formats',
      timestampFormat: {
        label: 'Timestamps',
        iso: 'ISO 8601, UTC',
        spreadsheet: 'Spreadsheet, local time',
        unixMillis: 'Unix milliseconds',
      },
      referenceFormat: {
        label: 'References',
        name: 'Full name (projects/…)',
        path: 'Document path (users/u1)',
      },
    },
    /**
     * The type-preserving JSON (2026-10-14, `jsonTypes` in utils/exportOptions.ts). It is the fourth row (a checkbox)
     * of the file group, moved from the values group the same day. It alone in that group is advanced only, but the
     * text does not say so (as with the document times: basic has not had this row since the evening of 2026-10-14, and
     * before that it said 'With Advanced only.'). The value formats are in another group, so the text refers to them as
     * the formats under Values (the paragraph of the values group uses the same words). `{"integerValue": "1"}` is
     * exactly what goes into the file, so it is not translated. `tag` is the tag next to `Export to JSON` in the menu.
     */
    jsonTypes: {
      label: 'Keep Firestore types in JSON',
      tag: 'Types',
      description:
        'Saves each document as Firestore’s REST API returns it ({"integerValue": "1"}), so every type stays distinct. The timestamp and reference formats under Values then apply to CSV only.',
    },
  },

  /**
   * The `Display` group of the popup's settings view (2026-11-20, utils/displayOptions.ts, popup/SettingsView.tsx). The
   * group's title and shortcut text is `exportOptions.sections.display`. Each row is only a name, with no description
   * (the rule: on-screen text is names, states, buttons and errors only). `popupTheme` is the color theme of the popup
   * and the Console usage page, and `device` is the earlier behavior (follows the browser and OS). `hideLogo` hides
   * only the logo images inside the console, and the words "in the console" say where (the logo in the popup's header
   * stays, so without those words it would look as if the switch did nothing).
   */
  displayOptions: {
    popupTheme: { label: 'Popup theme', device: 'Device', light: 'Light', dark: 'Dark' },
    hideLogo: 'Hide the Firexport logo in the console',
  },

  /**
   * The `Gemini` group of the popup's settings view (2026-12-11, utils/geminiOptions.ts, popup/SettingsView.tsx). It
   * makes "Ask Gemini" in the quick query form not only write the question but also press send. It has no shortcut (the
   * header row has no room for a fifth; see `exportOptions.sections`). The row is only a name.
   */
  geminiOptions: {
    title: 'Gemini',
    autoSend: 'Send questions automatically',
  },

  /**
   * The `Cut values` group of the popup's settings view (2026-12-14, utils/cutValueOptions.ts, popup/SettingsView.tsx).
   * Whether to load the originals of cut values in query editor results: ask every time, always, or never. Like the
   * Gemini group, it has no shortcut. The row is only a name.
   */
  cutValueOptions: {
    title: 'Cut values',
    originals: { label: 'Load originals', ask: 'Ask every time', always: 'Always', never: 'Never' },
  },

  /**
   * The cut values dialog (2026-12-14, firestore/CutValuesDialog.tsx). It appears before the export when a query editor
   * result has cut values. The second sentence varies: `ready` is for when Google access is granted (only the documents
   * with cut values are read), and `permission` is for when it is not (access is needed, and it is used to read only
   * the documents with cut values). `allow`, `accountUnknown` and `unavailable` are the text of the line that suggests
   * access (`ConnectHintTexts` in edit/GoogleHints.tsx).
   */
  cutValues: {
    title: (count: number) => (count === 1 ? '1 cut value' : `${n(count)} cut values`),
    intro: 'The console’s query editor doesn’t send long values in full.',
    ready: (documents: number) =>
      `Firexport reads only the ${documents === 1 ? '1 document' : `${n(documents)} documents`} with cut values, using your Google access, and fills in the originals.`,
    permission: (documents: number) =>
      `Filling in the originals needs Google access. It is used to read only the ${documents === 1 ? '1 document' : `${n(documents)} documents`} with cut values.`,
    /**
     * Button: allows access and does this feature's action. To its right is `common.allowWith` (access must be allowed
     * with that account).
     */
    allow: 'Allow access and export with originals',
    accountUnknown:
      'Firexport couldn’t tell which account is signed in to the console. Refresh the page, then try again.',
    unavailable: 'Loading originals needs a Google account, which isn’t available in this build.',
    withOriginals: 'Export with originals',
    asIs: 'Export as is',
    dontShowAgain: 'Don’t show again',
  },

  /** The settings dialog in the console (ui/ExportSettingsDialog.tsx). */
  settingsDialog: {
    title: 'Settings',
    saveError: 'Couldn’t save your settings. Try again.',
  },

  /**
   * `upgrade`, below `googleProject`: the pricing dialog and the license dialog (ui/UpgradeDialogs.tsx,
   * ui/useUpgrade.ts).
   */
  /**
   * On Basic, features that use Google access work in one project only (2026-11-18, utils/googleProject.ts,
   * ui/ProjectGate.tsx). `free` is the line for the free project: in another project's dialog it comes before the
   * switch and upgrade buttons, and in the free project's dialog it stands alone.
   */
  googleProject: {
    limit: (projectId: string) => `The free plan works only in the active project (${projectId}).`,
    activateAll: 'Activate all projects',
    /**
     * When there is no active project yet: the confirmation line of the dialog (2026-11-20,
     * app.content/ui/ProjectGate.tsx).
     */
    claimLimit: 'The free plan can activate only one project.',
    /**
     * The confirmation dialog that a blocked feature opens when there is no active project yet: its title, question and
     * button (2026-12-15, app.content/plan/ClaimProjectDialog.tsx). `claimLimit` follows the question.
     */
    claimTitle: 'Activate project',
    claimConfirm: (projectId: string) => `Activate this project (${projectId})?`,
    activate: 'Activate',
    activateProject: (projectId: string) => `Activate this project (${projectId})`,
    activating: 'Activating…',
    /**
     * When a free user picks another project in the popup's select: the warning before switching, and its button
     * (2026-11-20, popup/AccountView.tsx). The warning is a single line that also gives the reason, by design.
     */
    switchWarning: 'Changing the active project deletes your settings.',
    switchTo: (projectId: string) => `Activate ${projectId}`,
    /**
     * The active project field in the popup, only on Basic when no account has been granted the project list permission
     * (`projects`), so the project cannot be changed (2026-11-20, popup/AccountView.tsx).
     */
    listPermissionNeeded: 'Allow Project list access to change the active project.',
    activeLabel: 'Active project',
    none: 'None',
    allProjects: 'All projects',
    activateFailed: 'Couldn’t activate. Try again.',
    listFailed: 'Couldn’t load the project list.',
  },

  upgrade: {
    pricingTitle: 'Firexport License Pricing',
    /**
     * The names of the terms. Since 2026-11-23 only the lifetime license is sold, so the pricing dialog (next to the
     * price of personal Pro) and the popup's pricing view (in personal Pro's price list row) draw only `lifetime`.
     * Before that the dialog's term toggle was 3-day pass, 5-pass pack and lifetime; the toggle is now `audience`.
     * `pass` and `pass_5` are no longer sold but stay, because the popup's active card for keys already bought draws
     * them, like 'Pro · 5 passes' (`tierLabel` in popup/HomeView.tsx). Before 2026-10-06 the terms were 1 month and 1
     * year. The one-line descriptions of the two passes (`termNote`, 2026-10-07 to 11-23) were removed along with the
     * passes.
     */
    term: {
      pass: '3-day pass',
      pass_5: '5 passes',
      lifetime: 'Lifetime',
    },
    /**
     * The plan names are Free and Pro (decided 2026-11-23, changed together with the landing site's new pricing
     * section). Before that they were Basic and Advanced. Only the on-screen text changed: the key names (`basicName`,
     * `advancedFeatures` …) and the `basic` and `advanced` of the code, storage and events are the same. The price on
     * the Free card is `$0` (the text `free`, which repeated the name, was removed).
     */
    basicName: 'Free',
    currentPlan: 'Current Plan',
    /**
     * **Since 2026-12-13 the free plan has a single limit, 1 active project** (the same for every feature; see the
     * header comment of utils/googleProject.ts). The first line of Free is that limit, and the rest are feature names
     * **without numbers**: the first line, 1 active project, covers the other limits too, so the list does not say how
     * many quick queries there are or that they are unlimited in one project. Pro has two lines, `Everything in Free`
     * and `All projects` (followed by the refund and activation limit lines). Before that, Pro unlocked original
     * values, firestore.indexes.json, the full document history, unlimited quick queries and all projects, and the
     * indexes line of Free was JSON copied from the on-screen table.
     *
     * The order of the lines is that of the landing site's pricing section (decided 2026-11-23): the limit → moving
     * data in and out (import, export, rules, indexes) → tools for looking around (go to ID, JSON copy, document
     * history, ID change, user edits, quick queries, the Enterprise builder, user details, Console usage) → design. The
     * lines that use the Google account (import, document history …) are not here; utils/planFeatures.ts inserts them
     * in their places. The text is the same as in the landing site's two lists: if you change one side, change the
     * other too.
     *
     * The file names of rules and indexes (`firestore.rules`, `firestore.indexes.json`) are not translated.
     * test/i18n.messages.test.ts pins this in all nine languages.
     */
    /**
     * The import line (2026-10-13). It has the same text as the import line of the landing site's Free card. It went up
     * on the landing site before import shipped (Google's OAuth verification checks whether the home page says what the
     * permission is used for). To fit on one line in the dialog's text box (268px), fr and pt were made shorter than
     * their first text, and the landing site was changed to match.
     *
     * **It is kept outside `basicFeatures`** (2026-10-14): the pricing dialog inserts this line only in builds that
     * show the import icon (`identity` in the manifest; the gate is `hasGoogleApiPermission`). Since 2026-12-13 it goes
     * right after the limit line (utils/planFeatures.ts). On 2026-10-14 import and the Google connection were hidden
     * until OAuth verification finished (`GOOGLE_API_RELEASE` in scripts/google-api-release.mjs).
     */
    importFeature: 'Import CSV & JSON into Firestore & Auth',
    /**
     * The line for looking-around tools that use the Google account (2026-12-13): document history, document ID change
     * and user edits. For the same reason and behind the same gate as the import line, it is kept outside
     * `basicFeatures` and inserted after the JSON copy line. Before that there were four lines: the latest 1 entry of
     * document history (Free) and all of it (Pro), and these features in 1 project (Free) and in all projects (Pro).
     * The numbers moved to the active project line, so one name is left (its text is the first half of the earlier Free
     * line).
     */
    googleFeature: 'History, ID changes & user edits',
    basicFeatures: [
      '1 active project',
      'Export Firestore & Auth to CSV & JSON',
      'Export rules to firestore.rules',
      'Export indexes to firestore.indexes.json',
      'Go to a document by ID',
      'Copy a document as JSON',
      'Quick queries',
      'Query builder for Enterprise databases',
      'Auth user details',
      'Console usage for Firestore',
      'Console-aligned design',
    ],
    advancedName: 'Pro',
    viaLicense: 'Upgrade via license',
    advancedFeatures: ['Everything in Free', 'All projects'],
    /**
     * Refunds are for the lifetime license only (decided 2026-10-06; the 3-day pass and 5-pass pack sold at the time
     * had none, and Team has none either). So the line is not in `advancedFeatures`; it follows that list only when the
     * toggle is on lifetime (`refundable` in ui/useUpgrade.ts). The popup's pricing view has no toggle, so there it is
     * shown small under the lifetime row of the price list (2026-11-20; before that it was the last line of the popup's
     * list, 'Lifetime: 7-day refund policy').
     */
    refundPolicy: '7-day refund policy',
    /** The number is shown in bold in place of `{limit}`. */
    activateUpTo: 'Activate up to {limit} browser-linked account(s) across devices',
    /**
     * The two sides of pricing, personal and team (2026-11-23; the same text as the Personal / Team switch in the
     * landing site's pricing section, `home.pricing.audience`). The toggles in the pricing dialog and in the popup's
     * pricing view switch the Pro card between personal (lifetime) and Team Pro (`team`). Free is the same for both.
     */
    audience: { personal: 'Personal', team: 'Team' },
    /**
     * Team Pro (decided 2026-11-23; the same text as Team in the landing site's pricing section). It is not sold yet:
     * when the toggle (`audience`) in the pricing dialog or the popup's pricing view is on team, the Pro card draws
     * this, and the dialog's button is disabled with `comingSoon`. The price is `TEAM_PRICE_USD` in
     * background/analytics/pricing.ts. `features` is the landing site's `home.pricing.pro.teamFeatures` as is,
     * including the license management line (Team Pro manages the team's licenses).
     */
    team: {
      perMember: 'per member / month',
      comingSoon: 'Coming soon',
      features: [
        'Everything in Pro, for each member',
        'License management for your team',
        'Billed monthly, per member',
      ],
    },
    licenseInfo: 'You’ll receive the license key through email after purchase.',
    licenseKey: 'License Key',
    pasteKey: 'Paste a license key',
    getLicense: 'Get a license',
    later: 'Do this later',
    activate: 'Activate',
    invalidKey: 'Invalid license key',
    activated:
      '🎉 Your license has been successfully activated. Enjoy the enhanced features and seamless exporting experience!',
    unknownError: 'An unknown error occurred. Please try again later',
  },

  /**
   * The two links to My Orders, Lemon Squeezy's page for buyers (2026-10-08, to make managing a license easy). Signing
   * in with the email used for the purchase shows the orders, receipts, license keys and their activations. `manage` is
   * at the end of the `License` row of the popup's license card (not on the cards of the 5-pass pack: deleting an
   * activation on that page would bring a used pass back). `findKey` is at the end of the key field's label row in the
   * two places where a key is entered (the popup's activation view and the license dialog in the console). Both sit on
   * label rows that already existed, so they add no height (the popup is fixed at 600px, the dialog at 348px). `hint`
   * is the `title` of both links. The name of the LS page (My Orders) is not mentioned: if LS draws that page in the
   * buyer's language, the name would not match.
   */
  orders: {
    manage: 'Manage on Lemon Squeezy',
    findKey: 'Find your key on Lemon Squeezy',
    hint: 'Sign in with the email you bought with to see your license key, receipts and activations.',
  },

  /**
   * The flow of the 5-pass pack (2026-10-07), shared by the popup (HomeView, ActivateView) and the license dialog in
   * the console (ui/UpgradeDialogs.tsx). `ends` is the date and time text that the drawing side makes in its language
   * (`formatPassTime` in utils/pass.ts). The popup's height is a contract (600px), so keep the text no longer than the
   * deactivation confirmation: `switchWarning` takes the place of `popup.deactivateConfirm`.
   */
  pass: {
    confirm: (number: number, total: number) =>
      `Start pass ${n(number)} of ${n(total)} now? It lasts 72 hours in this browser profile.`,
    /**
     * The `confirm` for when the key's expiry comes before the 72 hours are up, so the pass ends early (`PassCheck` in
     * utils/pass.ts).
     */
    confirmUntil: (number: number, total: number, ends: string) =>
      `Start pass ${n(number)} of ${n(total)} now? It runs until ${ends} in this browser profile.`,
    start: 'Start pass',
    running: (ends: string) => `This pass is already running in this browser profile until ${ends}.`,
    usedUp: (total: number) => `All ${n(total)} passes used`,
    /**
     * The button on a used-up card (popup/HomeView.tsx, 2026-10-08). It removes the key from this browser profile. It
     * is not an LS deactivation, so used passes stay used.
     */
    removeKey: 'Remove this key',
    label: 'Pass',
    ofEnds: (number: number, total: number, ends: string) => `${n(number)} of ${n(total)} · ends ${ends}`,
    useBy: 'Use passes by',
    ended: (number: number, total: number) => `Pass ${n(number)} of ${n(total)} ended`,
    startNext: (left: number) => `Start next pass (${n(left)} left)`,
    noDeactivate: 'Passes can’t be deactivated — a pass is used once it starts.',
    /**
     * The warning before 'Use another key'. It says that **there is no way back**: switching keys ends this profile's
     * pass right there, and entering the same key again starts a new pass (the next one) (2026-10-07 review: the
     * earlier text, 'keeps counting down', read as if you could come back and continue).
     */
    switchWarning: 'Switching keys ends this pass here. Using this key again starts a new pass.',
  },

  /** The document copy icon in Panel view (firestore/PanelDocCopy.tsx). */
  panelDoc: {
    copy: 'Copy this document as JSON',
    copied: 'Copied by Firexport',
    /** The notice. The logo and `Firexport` follow this text. */
    copiedBy: 'Copied by',
    /**
     * The notice and done state when the logo (and the name) is hidden in the display settings: only that it was
     * copied, without the name (2026-11-20, ui/FirexportLogo.tsx).
     */
    copiedPlain: 'Copied',
    readError: 'Could not read this document — refresh the page and try again',
    copyFailed: 'fail to copy',
  },

  /**
   * Editing a whole document at once in Panel view (firestore/edit/, 2026-10-14). The field names (`field`, `type`,
   * `string`, `value`, `date`, `time`, `latitude`, `longitude`) and the two boolean texts follow what the console in
   * that language uses in the same form. **Type names (string, int64 …) are not translated**: the console draws them in
   * English in every language (observed in the real console).
   */
  docEdit: {
    button: 'Edit all fields of this document',
    title: 'Edit document',
    notCached: "Firexport hasn't received this document yet. Refresh the page, then open it again.",
    field: 'Field',
    type: 'Type',
    string: 'String',
    value: 'Value',
    date: 'Date',
    time: 'Time',
    latitude: 'Latitude',
    longitude: 'Longitude',
    true: 'true',
    false: 'false',
    referencePlaceholder: 'collection/document',
    addField: 'Add field',
    remove: 'Delete field',
    restore: 'Undo delete',
    bytes: "The console can't edit bytes. You can only delete this field.",
    kindLocked:
      "The console can't change the type of a map, array or bytes field. Delete it and add a new field instead.",
    problems: {
      name_empty: 'Enter a field name',
      name_reserved: 'Names that start and end with __ are reserved',
      name_duplicate: 'This name is already used here',
      name_too_long: 'Field names can be at most 1,500 bytes',
      int64: 'Enter a whole number between -2^63 and 2^63-1',
      double: 'Enter a number',
      latitude: 'Enter a latitude between -90 and 90',
      longitude: 'Enter a longitude between -180 and 180',
      timestamp: 'Enter a date and time',
      reference: 'Enter a document path such as collection/document',
    },
    noChanges: 'No changes yet',
    changes: (count: number): string =>
      count === 1 ? '1 change · 1 write' : `${n(count)} changes · ${n(count)} separate writes`,
    save: 'Save',
    saving: (done: number, total: number) => `Saving ${n(done)} of ${n(total)}…`,
    closeWhileRunning: 'Wait until saving finishes',
    stale: 'This document changed while you were editing it. Nothing was saved.',
    restart: 'Start over with the latest values',
    resume: (count: number): string =>
      count === 1 ? 'Continue with the remaining change' : `Continue with the remaining ${n(count)} changes`,
    failed: (done: number, total: number): string =>
      done === 0
        ? `Stopped before saving any of the ${n(total)} changes. Nothing was saved.`
        : `Stopped after ${n(done)} of ${n(total)} changes. The changes before that were saved.`,
    failedAt: (path: string) => `Stopped at: ${path}`,
    failure: {
      rejected: 'The console rejected this change:',
      timeout: "The console didn't confirm this change in time. Check the document before trying again.",
      noPanel: 'The document is no longer on screen.',
      formOpen: 'A field editor is open in the console. Close it, then save again.',
      other: "Firexport couldn't operate the console's field editor for this change.",
    },
    // Saving with the Google account (2026-10-20, edit/DocEditDialog.tsx). If the account signed in to the console is
    // connected, the save is a single `commit` with that account, with no choice to make. If not, it clicks through the
    // console, and when there are two or more changes, `google.allow` (`connectHint` until the night of 2026-11-06)
    // offers to allow access with that account and save in 1 write (N writes → 1).
    changesAtOnce: (count: number): string => (count === 1 ? '1 change · 1 write' : `${n(count)} changes · 1 write`),
    google: {
      allow: 'Allow access and save in 1 write',
      allowAccess: 'Allow access',
      connecting: 'Opening Google…',
      failures: {
        consent: 'You need to allow access. Nothing was saved.',
        permission: 'This Google account can’t write to this document. Nothing was saved.',
        unavailable: 'Saving with a Google account isn’t available in this build. Nothing was saved.',
        uncertain:
          "Firexport couldn't tell whether the save reached Google. Check the document, then start over with the latest values.",
        other: 'Google rejected the save. Nothing was saved.',
      },
    },
  },

  /** `panelGoTo`, further down: going to a document by ID in Panel view (firestore/PanelGoTo.tsx). */
  // Document ID change (2026-10-23, firestore/rename/): the item inserted in the row menu (⋮) of Panel view's document
  // list, and its dialog. It writes only with the Google account; if the console's account is not connected with the
  // `firestore` scope, the button that allows access (`allow`) is shown. The keys of `failures` are the same as in
  // `docEdit.google.failures` (edit/googleWrite.ts).
  docRename: {
    menuItem: 'Change document ID',
    title: 'Change document ID',
    /**
     * Button: allows access and does this feature's action. To its right is `common.allowWith` (access must be allowed
     * with that account), since the night of 2026-11-06.
     */
    allow: 'Allow access and change the document ID',
    newId: 'New document ID',
    problems: {
      empty: 'Enter a document ID',
      slash: 'A document ID can’t contain /',
      dots: 'A document ID can’t be . or ..',
      reserved: 'IDs that start and end with __ are reserved',
      too_long: 'A document ID can be at most 1,500 bytes',
    },
    change: 'Change ID',
    scanning: (count: number): string =>
      `Reading this document and its subcollections… ${count === 1 ? '1 document' : `${n(count)} documents`}`,
    renaming: 'Changing ID…',
    moveSummary: (documents: number, collections: number): string =>
      `This moves ${n(documents)} documents: this one and everything in its ${collections === 1 ? 'subcollection' : `${n(collections)} subcollections`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} writes · ${reads === 1 ? '1 read' : `${n(reads)} reads`} to check`,
    confirm: 'Move',
    stops: {
      missing:
        'This document doesn’t exist — it was deleted, or only its subcollections are left. Nothing was changed.',
      tooMany: (limit: number) =>
        `More than ${n(limit)} documents would move. Firexport moves at most ${n(limit)} in one write, so nothing was changed.`,
      tooLarge: 'The documents to move are larger than one write can carry (10 MiB), so nothing was changed.',
      exists: 'A document already exists at the new ID (or under it). Nothing was changed.',
      stale: 'The documents changed after Firexport read them. Nothing was changed — try again.',
    },
    scanFailed: 'Firexport couldn’t read this document and its subcollections. Nothing was changed.',
    failures: {
      consent: 'You need to allow access. Nothing was changed.',
      permission: 'This Google account can’t move this document. Nothing was changed.',
      unavailable: 'Writing with a Google account isn’t available in this build. Nothing was changed.',
      uncertain: 'Firexport couldn’t tell whether the change reached Google. Check the console before trying again.',
      other: 'Google rejected the change. Nothing was changed.',
    },
    accountUnknown:
      'Firexport couldn’t tell which account is signed in to the console. Refresh the page, then try again.',
    unavailable: 'Changing a document ID needs a Google account, which isn’t available in this build.',
  },

  // `docHistory`, the group after `collectionRename`: document history and restore (2026-10-23, firestore/history/),
  // the clock icon in Panel view's document header and its dialog. It relies on Firestore's PITR reads (`readTime`), so
  // it reads and writes only with the Google account. The connection comes first (`allow`). Since 2026-12-13 Free has
  // all of it in the active project too. `olderLocked` and `unlockOlder` (the button to the pricing dialog) are for
  // when the plan of the project is not known: then only the latest past version is shown. The dialog makes the time
  // texts (`time`, `from`, `to`) with `t.intl` and passes them in. The keys of `failures` and `readFailures` are the
  // same as in `docEdit.google.failures` (`googleFailureKind` in edit/googleWrite.ts).
  collectionRename: {
    menuItem: 'Change collection ID',
    title: 'Change collection ID',
    /** Button: allows access and does this feature's action (same as docRename.allow). */
    allow: 'Allow access and change the collection ID',
    newId: 'New collection ID',
    problems: {
      empty: 'Enter a collection ID',
      slash: 'A collection ID can’t contain /',
      dots: 'A collection ID can’t be . or ..',
      reserved: 'IDs that start and end with __ are reserved',
      too_long: 'A collection ID can be at most 1,500 bytes',
    },
    change: 'Change ID',
    scanning: (count: number): string =>
      `Reading this collection… ${count === 1 ? '1 document' : `${n(count)} documents`}`,
    renaming: 'Changing ID…',
    /**
     * The confirmation for moving in one go. There are always two or more documents (a single one is moved without
     * asking).
     */
    moveSummary: (documents: number, collections: number): string =>
      collections === 0
        ? `This moves ${n(documents)} documents.`
        : `This moves ${n(documents)} documents, including those in ${collections === 1 ? '1 subcollection' : `${n(collections)} subcollections`}.`,
    cost: (writes: number, reads: number): string =>
      `${n(writes)} writes · ${reads === 1 ? '1 read' : `${n(reads)} reads`} to check`,
    confirm: 'Move',
    /** It does not fit in one commit: the question about moving in batches (kept because this cannot be undone). */
    batched: (limit: number): string =>
      `There are more than ${n(limit)} documents, so they move in batches. If it stops partway, some documents stay under the old ID.`,
    confirmBatched: 'Move in batches',
    moving: (count: number): string => `${count === 1 ? '1 document' : `${n(count)} documents`} moved…`,
    stop: 'Stop',
    stopping: 'Stopping…',
    halted: (count: number): string => `Stopped after moving ${count === 1 ? '1 document' : `${n(count)} documents`}.`,
    resume: 'Continue moving',
    merge: 'Merge',
    stops: {
      missing: 'This collection has no documents. Nothing was changed.',
      exists: 'The collection at the new ID already has documents. Nothing was changed.',
      stale: 'The documents changed after Firexport read them. Nothing was changed — try again.',
    },
    /** Why a move in batches stopped. The earlier ones have already moved, so 'nothing was changed' is not added. */
    halts: {
      exists: 'A document with the same ID already exists under the new ID.',
      stale: 'Documents kept changing after Firexport read them.',
      scan: 'Firexport couldn’t read the rest of the collection.',
      consent: 'You need to allow access.',
      permission: 'This Google account can’t move this collection.',
      unavailable: 'Writing with a Google account isn’t available in this build.',
      uncertain: 'Firexport couldn’t tell whether the last write reached Google.',
      other: 'Google rejected the change.',
    },
    scanFailed: 'Firexport couldn’t read this collection. Nothing was changed.',
    failures: {
      consent: 'You need to allow access. Nothing was changed.',
      permission: 'This Google account can’t move this collection. Nothing was changed.',
      unavailable: 'Writing with a Google account isn’t available in this build. Nothing was changed.',
      uncertain: 'Firexport couldn’t tell whether the change reached Google. Check the console before trying again.',
      other: 'Google rejected the change. Nothing was changed.',
    },
    accountUnknown:
      'Firexport couldn’t tell which account is signed in to the console. Refresh the page, then try again.',
    unavailable: 'Changing a collection ID needs a Google account, which isn’t available in this build.',
  },

  docHistory: {
    button: 'Document history — view and restore past versions',
    title: 'Document history',
    /**
     * Button: allows access and does this feature's action. To its right is `common.allowWith` (access must be allowed
     * with that account), since the night of 2026-11-06.
     */
    allow: 'Allow access and view document history',
    accountUnknown:
      'Firexport couldn’t tell which account is signed in to the console. Refresh the page, then try again.',
    unavailable: 'Document history needs a Google account, which isn’t available in this build.',
    olderLocked: 'There are older versions.',
    unlockOlder: 'View with Pro',
    pitr: {
      enabled: 'You can restore from the last 7 days.',
      disabled: 'You can only restore from the last hour.',
    },
    enablePitr: 'Turn on 7 days',
    loading: 'Reading versions…',
    searching: 'Looking for the last version before it was deleted…',
    now: 'Now',
    deletedNow: 'Doesn’t exist now',
    perMinute: 'per minute',
    perMinuteNote: 'Older than an hour, Firestore keeps one version per minute — the last write in that minute.',
    created: (time: string) => `Created ${time}`,
    noOlder: 'No older versions are kept.',
    loadMore: 'Load older versions',
    jumpLabel: 'Go to a time',
    jump: 'Go',
    jumped: (time: string) => `Versions at ${time} and before`,
    jumpMissing: 'The document didn’t exist at that time.',
    jumpOutOfRange: 'That time is outside the kept history.',
    deletedBetween: (from: string, to: string) => `Deleted between ${from} and ${to}.`,
    deletedNotFound:
      'Firexport couldn’t find this document in the kept history. If you know roughly when it existed, go to that time.',
    pickVersion: 'Pick a version to compare it with the document now.',
    sameAsNow: 'Same as now.',
    changeKinds: {
      added: 'Comes back',
      removed: 'Goes away',
      changed: 'Changes',
    },
    changes: (count: number): string =>
      count === 1 ? 'Restoring this version changes 1 field' : `Restoring this version changes ${n(count)} fields`,
    showJson: 'This version as JSON',
    restoreDocument: 'Restore this version',
    recreate: 'Recreate from this version',
    restoreFields: (count: number): string => (count === 1 ? 'Restore 1 field' : `Restore ${n(count)} fields`),
    confirmDocument: (time: string) =>
      `Replace the whole document with the version from ${time}? Fields that version didn’t have are removed.`,
    confirmFields: (count: number, time: string): string =>
      count === 1
        ? `Restore 1 field to the version from ${time}? Other fields stay as they are.`
        : `Restore ${n(count)} fields to the version from ${time}? Other fields stay as they are.`,
    confirmRecreate: (time: string) => `Create this document again from the version from ${time}?`,
    keeps: 'Subcollections aren’t touched. A restore is a new version, so you can undo it from this history.',
    confirm: 'Restore',
    restoring: 'Restoring…',
    restored: 'Restored. The console updates by itself.',
    reads: (count: number): string => (count === 1 ? '1 read' : `${n(count)} reads`),
    stale: 'The document changed after Firexport read it. Nothing was restored — reload the history.',
    reload: 'Reload history',
    failures: {
      consent: 'You need to allow access. Nothing was restored.',
      permission: 'This Google account can’t write to this document. Nothing was restored.',
      unavailable: 'Writing with a Google account isn’t available in this build. Nothing was restored.',
      uncertain: 'Firexport couldn’t tell whether the restore reached Google. Check the document before trying again.',
      other: 'Google rejected the restore. Nothing was restored.',
    },
    readFailures: {
      consent: 'You need to allow access.',
      permission: 'This Google account can’t read this document’s history.',
      unavailable: 'Reading with a Google account isn’t available in this build.',
      uncertain: 'Firexport couldn’t read the history of this document.',
      other: 'Firexport couldn’t read the history of this document.',
    },
  },

  panelGoTo: {
    button: (collectionId: string) => `Go to a document in ${collectionId} by ID`,
    title: 'Go to document',
    placeholder: 'Paste or type a document ID',
    enterHint: 'Press Enter to go to that ID, listed below or not.',
    loaded: 'Loaded in this collection',
    loadedCount: (count: string) => `Loaded in this collection (${count})`,
    loadedOf: (shown: number, count: string) => `Loaded in this collection (${n(shown)} of ${count})`,
    noMatch: 'Nothing loaded matches — Enter still goes there.',
    openToPreview: 'Open this collection to preview its IDs.',
  },

  /** "Fields in list" in Panel view's collection header (2026-12-10, firestore/listFields/PanelListFields.tsx). */
  panelListFields: {
    button: (collectionId: string) => `Show field values in the ${collectionId} list`,
    title: 'Fields in list',
    /** Number picked / maximum. */
    count: (selected: number, max: number) => `${n(selected)}/${n(max)}`,
    placeholder: 'Find a field',
    noFields: 'No fields loaded',
    noMatch: 'No matching fields',
  },

  /**
   * Quick queries (2026-10-23, firestore/quickQuery/): the two rows in the panel's filter card, the box in the query
   * builder and the query editor, and the create and edit form. The text of operators and types (`==`, `string`) and
   * the condition pills (`order by …`, `limit …`) are close to code, so they are not translated (the same rule as the
   * old query history and the builder). `block` is why it cannot run in that place (`QuickBlock` in support.ts), and
   * `failed` is why a run failed (`QuickRunFailure` in run.ts).
   */
  quickQuery: {
    title: 'Quick queries',
    newTitle: 'New quick query',
    editTitle: 'Edit quick query',
    edit: 'Edit',
    editNamed: (name: string) => `Edit ${name}`,
    collection: 'Collection',
    run: 'Run',
    value: 'Value',
    listPlaceholder: 'a, b, c',
    badValue: 'That value doesn’t fit this filter’s type.',
    freeUsed: (used: number, limit: number) => `${n(used)} of ${n(limit)} free`,
    failed: {
      blocked: 'This quick query can’t run here.',
      panel: 'Couldn’t fill in the console’s filter. Try again, or set it by hand.',
      noScope: 'Run the query builder on a collection first.',
      noCollection: 'Enter the collection to run it on.',
      editorWrite: 'Couldn’t write into the query editor.',
      runButton: 'The query is in the editor, but the console’s Run button wasn’t found. Run it there.',
      runDisabled:
        'The query is in the editor, but the console’s Run button is disabled. Run it there once it’s enabled.',
    },
    block: {
      panel_no_field: 'The panel filter needs a field to filter or sort by.',
      panel_many: 'The panel filter takes one field, with one condition or one sort.',
      panel_null: 'The panel filter can’t compare with null.',
      panel_sort: 'The panel filter can’t sort with this condition.',
      panel_values: 'The panel filter takes up to 10 values.',
      panel_document_id: 'The panel filter can’t filter by document ID.',
      builder_values:
        'The query builder takes up to 10 not-in values and up to 30 in / array-contains-any combinations.',
      builder_combo:
        'The query builder takes one not-in or != filter, and not-in can’t go with in, array-contains-any or !=.',
      mongo_array: 'Not in MongoDB compatibility mode (no array-contains).',
      mongo_dollar: 'Not in MongoDB compatibility mode (field names can’t start with $).',
    },
    worksIn: 'Works in',
    surfaces: { panel: 'Panel view filter', builder: 'Query builder', editor: 'Query editor' },
    name: 'Name',
    namePlaceholder: 'Newest first',
    /**
     * "Ask Gemini" (2026-12-11, quickQuery/QuickQueryDialog.tsx): opens the console's Gemini panel and writes the
     * question below into it.
     */
    askGemini: 'Ask Gemini',
    /**
     * The question written into the console's Gemini (`namingPrompt` in quickQuery/autoName.ts). The user reads it in
     * the panel and sends it (with automatic sending, we send it). `query` is the lines of the query (in English as
     * they are, a `- ` list; a known collection is the first line). On 2026-12-11 it was rewritten so that the names
     * are not mechanical but short, easy and understood at a glance: 1 to 3 easy words a person would choose; the
     * meaning of the conditions instead of field names, operators or words like ascending; no collection name (the
     * button is shown only in that collection); and examples as 'condition → name' pairs. Answers measured the same day
     * in the console (ko, translated here). Earlier text: 'updated descending' → 'By latest edit' or 'By latest
     * update'. This text: 'Latest updates', 'price > 1000, price descending' → 'Most expensive products', 'active ==
     * false' → 'Inactive members', 'role == admin, createdAt descending, 20' → '20 new admins', 'status in [pending,
     * processing]' → 'In progress', a `name` condition whose value is asked for at run time → 'Find by name'.
     */
    geminiPrompt: (query: string) =>
      `Name this Firestore quick query for its shortcut button. Anyone glancing at the button should know right away what it shows, so use plain words a person would pick — 1 to 3 words. Don’t spell out field names, operators or words like ascending, descending, sort or filter; say what the condition means, naturally. The button only shows in that collection, so leave the collection name out. For example: updatedAt descending → Recently edited, createdAt descending with limit 10 → Latest 10, qty < 5 → Low stock, deletedAt != null → Deleted, status == "paid" → Paid, an email typed each time it runs → Find by email. Reply with the name only.\n\n${query}`,
    /**
     * The status under the name field: waiting for the answer (also while the panel opens); Gemini has to be turned on
     * (the panel draws the console's setup screen; once it is on, the question goes ahead); no permission to use it or
     * turn it on in this project; the panel could not be opened (the console changed, or an error); the answer is not a
     * name; the name was given by Gemini.
     */
    geminiWaiting: 'Waiting for Gemini…',
    geminiSetup: 'Set up Gemini in Firebase',
    geminiNoPermission: 'No permission to use Gemini in this project',
    geminiFailed: 'Couldn’t open Gemini',
    nameFailed: 'Couldn’t name it',
    nameByAi: 'Named by Gemini',
    /**
     * The question that suggests turning on automatic sending (2026-12-11: it is asked while the user is using Ask
     * Gemini, and if declined, tells where to turn it on). When automatic sending is off and the question has not been
     * asked yet, it is shown under the name field from the moment the question is written in until the user presses
     * send. 'Yes' turns it on and also sends this question. 'No' tells where to turn it on, which must use the same
     * words as `popup.settings` › `geminiOptions.title` in the popup. Either way it is not asked again
     * (`GEMINI_AUTO_SEND_ASKED_KEY` in utils/geminiOptions.ts).
     */
    geminiAutoSendOffer: 'Send questions automatically?',
    geminiAutoSendYes: 'Yes',
    geminiAutoSendNo: 'No',
    geminiAutoSendWhere: 'You can turn it on in the Firexport popup under Settings › Gemini',
    /**
     * The natural language field above the list (2026-12-11). It asks the console's Gemini to turn the words into a
     * query and runs the answer right there (quickQuery/questionStore.ts). These are the field's text, the names of the
     * send and stop buttons (screen reader, tooltip), and the one line saying that the answer could not be turned into
     * a query.
     */
    questionPlaceholder: 'What are you looking for?',
    questionSend: 'Ask Gemini',
    questionStop: 'Stop',
    questionFailed: 'Couldn’t turn that into a query',
    /**
     * "Save current filter" (2026-12-11): the button that opens a new quick query form filled with the filter currently
     * applied there (quickQuery/currentFilter.ts).
     */
    saveCurrent: 'Save current filter',
    /**
     * The lines of the question written into the console's Gemini, joined by `questionPrompt` in quickQuery/question.ts
     * (the example JSON that shows the shape belongs to that file and is not translated). The user reads it in the
     * panel and sends it. `panel` and `mongo` are rules added only in those places (the same meaning as `blockOf` in
     * support.ts), and `documentId` is left out in the panel. JSON keys, operators and `null` are code, so they stay as
     * they are. Do not use backticks (see the header comment of question.ts: the answer could not be found).
     */
    questionPrompt: {
      intro: 'Turn the request below into one Firestore query.',
      collection: (id: string) => `Collection: ${id}`,
      fields: (list: string) => `Fields seen in this collection: ${list}`,
      shape: 'Reply with one JSON object in a code block, shaped like this:',
      ops: 'op is one of ==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any. For in, not-in and array-contains-any, value is a list.',
      values: 'A value can only be a string, a number, true, false or null — dates and times can’t be used.',
      documentId: (field: string) => `The document ID is the field ${field}.`,
      omit: 'Leave out filters, sorts or limit you don’t need. All filters are joined with AND.',
      panel:
        'Use only one field: one filter on it, or one sort on it. A filter with ==, !=, in, not-in, array-contains or array-contains-any can’t be sorted. null and the document ID can’t be used.',
      mongo: 'array-contains and array-contains-any can’t be used, and a field name can’t start with $.',
      decline: 'If the request can’t be written this way, reply with one sentence saying why instead of JSON.',
      request: (text: string) => `Request: ${text}`,
    },
    filters: 'Filters',
    field: 'Field',
    operator: 'Operator',
    type: 'Type',
    askedValue: 'Asked when you run it',
    ask: 'Ask',
    askHint: 'Leave the value out and type it each time you run this quick query',
    addFilter: 'Add filter',
    removeFilter: 'Remove filter',
    sorts: 'Sort',
    direction: 'Direction',
    asc: 'Ascending',
    desc: 'Descending',
    addSort: 'Add sort',
    removeSort: 'Remove sort',
    limit: 'Limit',
    /**
     * When left empty, the query builder and the query editor read this many (run.ts, the console's default). The panel
     * has no limit.
     */
    limitPlaceholder: (count: number) => `Default ${n(count)}`,
    emptyDraft: 'Add a filter, a sort or a limit.',
    fixMarked: 'Fill in the marked fields.',
    saveError: 'Couldn’t save. Try again.',
    /**
     * The quick query being edited was deleted in another tab (`QuickQueryGoneError` in utils/quickQuery.ts). Pressing
     * again gives the same result, so the text does not say to try again.
     */
    goneError: 'Another tab deleted this quick query, so it wasn’t saved.',
    /**
     * The free quick queries are used up, so `+` opened the pricing dialog (decided 2026-10-27): the problem line of
     * the row and the box. `elsewhere` adds the ones in other places.
     */
    freeFull: (limit: number) =>
      limit === 1 ? 'Your 1 free quick query is in use.' : `All ${n(limit)} free quick queries are in use.`,
    /**
     * Quick queries in other places, as `name (project · database · collection)` items. Those that do not fit are given
     * as a number.
     */
    elsewhere: (list: string, more: number) => `Elsewhere: ${list}${more > 0 ? ` and ${n(more)} more` : ''}.`,
    /**
     * The text that joins the list in `elsewhere`: the code joins the `name (project · database)` items with it and
     * passes them in.
     */
    listJoiner: ', ',
    /**
     * The title of the group of other places in the box. It is shown only without a license (the free count includes
     * those too).
     */
    elsewhereTitle: 'In other collections, projects and databases',
    /**
     * A quick query that cannot run anywhere in this database is not saved (decided 2026-10-27: it took up a free slot
     * and only stood there dimmed).
     */
    runsNowhere: 'It can’t run anywhere in this database, so it can’t be saved. Fix what “Works in” marks.',
    remove: 'Delete',
    removeConfirm: 'Delete it?',
  },

  /**
   * The `Console usage` tab at the end of the Firestore tab row (firestore/ReadMeterTab.tsx; `Read meter` until
   * 2026-12-11).
   */
  readMeterTab: {
    label: 'Console usage — Firestore reads, writes and deletes from this console (opens in a new tab)',
    text: 'Console usage',
  },

  /**
   * The summary card at the top of the query builder's "Query explain" tab (firestore/QueryExplainCard.tsx,
   * 2026-10-22). The field names and the names inside `billing_details` are the same text as in the console's JSON
   * right below, so they are not translated. The `__name__`, `ASC`/`DESC` and `query_scope` of the indexes used have
   * been spelled out since the same day (`documentId`, `ascending`, `descending`). The card keeps the original text in
   * a tooltip (`title`). The column names of the index table (`collectionId` … `indexKind`) follow the headers of the
   * console's "Indexes" tab, and the help texts (`help*`) are written in our own words with the console's help popovers
   * as reference.
   */
  queryExplain: {
    title: 'Query explain summary',
    returned: 'Returned',
    reads: 'Billed reads',
    serverTime: 'Server time',
    milliseconds: (ms: number) =>
      `${ms < 1 ? ms.toLocaleString(INTL, { maximumFractionDigits: 1 }) : n(Math.round(ms))} ms`,
    readsEquals: (reads: number) => `${n(reads)} ${reads === 1 ? 'read' : 'reads'} =`,
    documents: (count: number) => `${n(count)} ${count === 1 ? 'document' : 'documents'}`,
    indexEntries: (entries: number, reads: number) =>
      `${n(entries)} index ${entries === 1 ? 'entry' : 'entries'} (${n(reads)} ${reads === 1 ? 'read' : 'reads'}, 1 per ${n(1000)})`,
    minimumCharge: (count: number) => `minimum charge ${n(count)}`,
    billingDetails: 'Billing details',
    billingItem: (key: string, value: number) => `${key} ${n(value)}`,
    indexEntriesScanned: 'Index entries scanned',
    documentsScanned: 'Documents scanned',
    perResult: (ratio: number) =>
      `${ratio.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} index entries scanned per result`,
    indexesUsed: 'Indexes used',
    collectionId: 'Collection ID',
    indexedFields: 'Fields indexed',
    queryScope: 'Query scope',
    indexKind: 'Type',
    kindAutomatic: 'Automatic',
    kindComposite: 'Composite',
    helpAbout: (topic: string) => `Learn more about ${topic}`,
    helpFields:
      'Each field is sorted ↑ ascending or ↓ descending. Document ID (__name__) is added to the end of an index automatically so every entry is unique.',
    helpScope:
      'A collection-scope index serves queries in one collection. A collection-group-scope index serves queries across every collection with the same ID.',
    helpAutomatic:
      'Firestore creates a single-field index for every field automatically. These have no index ID and are managed in the automatic index settings on the console’s Indexes tab.',
    documentId: 'Document ID',
    ascending: 'ascending',
    descending: 'descending',
    scopeCollection: 'Collection',
    scopeCollectionGroup: 'Collection group',
    scopeIncludesAncestors: 'Includes ancestors',
    usedTogether: (count: number) => `${n(count)} indexes were used together`,
  },

  /**
   * The summary card at the top of the "Query explain" tab of the Enterprise query editor (Native and
   * MongoDB-compatible) (firestore/PipelineExplainCard.tsx, 2026-10-22). The node names (`TableScan` …) and their
   * attributes are the same text as in the console, so they are not translated. `nodes` holds descriptions written in
   * our own words with the official 'Query execution reference' document as reference.
   */
  pipelineExplain: {
    readUnits: 'Read units',
    latency: 'Latency',
    dataRead: 'Data read',
    rowsScanned: 'Rows scanned',
    tree: 'Execution tree',
    node: 'Node',
    recordsReturned: 'Rows returned',
    localTime: 'Own time',
    scanned: (count: number) => `${n(count)} scanned`,
    helpTree:
      'Leaf nodes at the bottom read from storage, and rows flow up to the top node, which returns the result. Own time is the time spent in that node alone, excluding the nodes below it.',
    helpReadUnits:
      'Enterprise edition bills reads in read units — one for each 4 KiB of data read. Index entries and documents are counted separately.',
    nodes: {
      TableScan: 'Scans the whole collection without an index. Its cost grows with the size of the collection.',
      SequentialScan: 'Reads one continuous range of an index.',
      SeekingScan: 'Reads several separate ranges of an index.',
      UniqueScan: 'Reads a range of an index and removes duplicates in memory.',
      IndexSeek: 'Looks up index ranges using values known only at run time.',
      Fetch: 'Reads the full documents for the index entries it receives.',
      Filter: 'Passes on only the rows that match an expression.',
      Compute: 'Evaluates expressions and stores the results in variables.',
      MajorSort: 'Sorts all rows in memory. With a limit, it keeps only the top rows.',
      HashAggregate: 'Groups and aggregates rows in memory.',
      StreamAggregate: 'Aggregates rows one group at a time as they arrive grouped.',
      Limit: 'Passes on only the first rows, up to the limit.',
      Offset: 'Skips a set number of rows.',
    },
  },

  /**
   * The buttons that choose how to view a query explain (firestore/ExplainViewSelect.tsx, 2026-10-23): raw text, split,
   * visualization. They follow the code, split and preview of Notion's Mermaid block.
   */
  explainView: {
    title: 'View',
    raw: 'Raw',
    split: 'Split',
    visual: 'Visual',
    rawHint: 'See the console’s output as is',
    splitHint: 'See the summary card above the raw output',
    visualHint: 'See only the summary card',
    current: (view: string) => `View: ${view}`,
  },

  /**
   * The query result chart (2026-12-15, firestore/chart/; in the result header of the query builder and the Enterprise
   * query editor). Names, states, buttons and errors only: there is no explanatory text (a rule for on-screen text).
   * Field names and `limit` are not translated (they are words of the query). `Gemini` is a brand.
   */
  resultChart: {
    /** The icon button in the result header: its tooltip and aria-label. */
    button: 'Chart',
    kindsTitle: 'Chart type',
    kinds: {
      bar: 'Bar',
      line: 'Line',
      area: 'Area',
      donut: 'Donut',
      scatter: 'Scatter',
      kpi: 'Number',
      histogram: 'Histogram',
    },
    /** The names of the alternative chips: a kind with a shape added. */
    stackedArea: 'Stacked area',
    stackedBar: 'Stacked bar',
    groupedBar: 'Grouped bar',
    reset: 'Reset',
    /** The items of the save menu. The button's name is `common.save`. */
    copyPng: 'Copy PNG',
    savePng: 'Save PNG',
    saveSvg: 'Save SVG',
    copyData: 'Copy data',
    /** The basis line: the number of results and the time of the run (`clock` looks like `14:03`). */
    basis: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'result' : 'results'} · ran at ${clock}`,
    /**
     * The basis line of a "Real-time results" run. The chart is redrawn when the results change, and `clock` is the
     * time the results now drawn came in.
     */
    basisUpdated: (count: number, clock: string): string =>
      `${n(count)} ${count === 1 ? 'result' : 'results'} · updated at ${clock}`,
    limitReached: (limit: number) => `limit ${n(limit)} reached`,
    /**
     * The pieces of the aggregation chip ("Sum of amount · by month"): row count, the aggregation of a column, and what
     * it is grouped by.
     */
    rowCount: 'Count',
    aggOf: {
      sum: (column: string) => `Sum of ${column}`,
      avg: (column: string) => `Average of ${column}`,
      count: (column: string) => `Count of ${column}`,
      countDistinct: (column: string) => `Distinct count of ${column}`,
      min: (column: string) => `Min of ${column}`,
      max: (column: string) => `Max of ${column}`,
    },
    by: {
      hour: 'by hour',
      day: 'by day',
      week: 'by week',
      month: 'by month',
      quarter: 'by quarter',
      year: 'by year',
    },
    byColumn: (column: string) => `by ${column}`,
    histogramOf: (column: string) => `Count by ${column}`,
    bins: (count: number): string => `${n(count)} ${count === 1 ? 'bin' : 'bins'}`,
    /**
     * The title of the chart (used by the saved image and by screen readers). It joins the values and the basis:
     * `Sum of amount, by month`.
     */
    titleOf: (values: string, by: string) => `${values}, ${by}`,
    countBasis: 'By count',
    /** Top N: the rest were grouped into "Other" / left out. */
    topGrouped: (shown: number, rest: number) => `Top ${n(shown)} · ${n(rest)} more in Other`,
    topCut: (shown: number, rest: number) => `Top ${n(shown)} · ${n(rest)} more left out`,
    downsampled: (points: number) => `Reduced to ${n(points)} points per series`,
    sampled: (points: number) => `Reduced to ${n(points)} points`,
    excluded: (count: number): string => `${n(count)} ${count === 1 ? 'value' : 'values'} of another type left out`,
    negatives: (count: number): string => `${n(count)} negative ${count === 1 ? 'value' : 'values'} left out`,
    /** After a new run, a chosen field is not in the result. */
    dropped: {
      x: (column: string) => `No ${column} field — X axis cleared`,
      y: (column: string) => `No ${column} field — value cleared`,
      series: (column: string) => `No ${column} field — split cleared`,
    },
    nothing: 'No fields to chart',
    emptyValue: '(no value)',
    other: 'Other',
    /** The total line of the tooltip. */
    total: 'Total',
    /** The quarter: axis ticks and the title of the tooltip. */
    quarter: (quarter: number) => `Q${quarter}`,
    quarterOfYear: (year: number, quarter: number) => `Q${quarter} ${year}`,
    /** The items and choices of the settings panel. The label of the chart type item is `kindsTitle`. */
    panel: {
      x: 'X axis',
      timeUnit: 'Time unit',
      value: 'Value',
      agg: 'Aggregation',
      series: 'Split',
      sort: 'Sort',
      top: 'Show',
      stack: 'Stacking',
      bins: 'Bins',
      /** The mark of a value chosen by the rules, and also the first choice of the time unit. */
      auto: 'Auto',
      none: 'None',
      units: { hour: 'Hour', day: 'Day', week: 'Week', month: 'Month', quarter: 'Quarter', year: 'Year' },
      aggs: {
        sum: 'Sum',
        avg: 'Average',
        count: 'Count',
        countDistinct: 'Distinct count',
        min: 'Min',
        max: 'Max',
      },
      sorts: { x: 'X order', xDesc: 'X order, reversed', asc: 'Value ascending', desc: 'Value descending' },
      topOf: (count: number) => `Top ${n(count)}`,
      stacks: { stacked: 'Stacked', percent: '100% stacked' },
      axis: 'Axis',
      orientation: 'Direction',
      vertical: 'Vertical',
      horizontal: 'Horizontal',
      logScale: 'Log scale',
      zeroBase: 'Start at 0',
      display: 'Display',
      showValues: 'Value labels',
      legend: 'Legend',
      legends: { top: 'Top', right: 'Right', hidden: 'Hidden' },
      title: 'Title',
      axisNames: 'Axis names',
    },
    /**
     * The Gemini suggestion: the name of the toolbar button and the alternative chip, the undo after applying it, and
     * the text for when the answer could not be read (trying again is `common.tryAgain`).
     */
    gemini: 'Gemini suggestion',
    geminiUndo: 'Undo',
    geminiFailed: 'Couldn’t read the Gemini suggestion',
    /**
     * The buttons of the cut values dialog (firestore/CutValuesDialog.tsx) for when the values the chart uses are cut
     * (firestore/chart/originals.ts). The title and body are those of `cutValues` as they are.
     */
    originals: {
      allow: 'Allow access and chart with originals',
      withOriginals: 'Chart with originals',
      asIs: 'Chart as is',
    },
    /**
     * The question written into the console's Gemini (firestore/chart/gemini.ts). The user reads it in the input and
     * sends it, so it is in the user's language. Column names and JSON keys are not translated. Values (field values,
     * filter values, rows) are not included.
     */
    prompt: {
      intro: 'Suggest the best chart for this Firestore query result.',
      collection: (collectionId: string) => `Collection: ${collectionId}`,
      query: (outline: string) => `Query: ${outline}`,
      question: (text: string) => `The query came from this request: ${text}`,
      rows: (count: number) => `Rows: ${n(count)}`,
      columns: 'Columns (name | type | meaning | values | distinct | empty):',
      candidates: 'Charts picked by rules:',
      shape: 'Answer with one JSON object in a code block, in this shape:',
      useColumns: 'Use only the column names listed above.',
      pick: 'Set candidateId to the ID of one of the charts above when it is the best; otherwise set it to null.',
      rationale: 'Write rationale as one short sentence in English.',
    },
  },

  /** `popup`, further down: the toolbar popup (entrypoints/popup/). */
  /** The console toasts of cloud save (2026-11-03, app.content/cloudBackupVisit.ts). */
  cloudBackup: {
    restored: (count: number): string =>
      count === 1 ? 'Restored 1 quick query from the cloud.' : `Restored ${n(count)} quick queries from the cloud.`,
    restoredAndOn: (count: number): string =>
      `Signed in · restored ${count === 1 ? '1 quick query' : `${n(count)} quick queries`} and your settings`,
    turnedOn: 'Signed in · restored your settings',
    /** For when on-by-default (2026-11-04) turned it on for the first time and there was no remote backup. */
    startedSaving: 'Signed in · remembering your settings',
    /**
     * The single button of the sign-in row (ui/CloudSaveLine.tsx and the popup's settings view). It is always shown
     * when not signed in (since 2026-11-06).
     */
    allowButton: 'Sign in and remember settings',
    allowing: 'Opening Google…',
    allowFailed: 'Couldn’t sign in. Try again.',
  },

  /**
   * News (2026-12-13, utils/news.ts), shared by the three places that announce new features and notices: a line in the
   * completion toast, the dot on buttons with the `New` mark, and the line in the popup with its news view. `title` is
   * the header of the popup's news view and the link in the footer of the first screen; `kinds` are the pills before a
   * news item; `view` is the toast's link (it goes to that version in the landing site's changelog); `unseen` is the
   * screen reader text of the dot. `items` holds the news texts, with keys that `NEWS` in utils/news.ts points to.
   * **Each is a name that fits on one line** (not spelled out as a sentence; the explanation is in the changelog).
   * `queryInWords` is the feature for **querying in plain words** (the natural language field,
   * firestore/quickQuery/QuickQuestion.tsx). That field only happens to be inside the quick query box; it does not find
   * or create quick queries, so the text does not say 'quick query' (2026-12-13).
   */
  news: {
    title: 'News',
    kinds: { feature: 'New', notice: 'Notice' },
    view: 'View',
    unseen: 'Unread',
    items: {
      featureSwitches: 'Turn each feature on or off',
      explainGemini: 'Ask Gemini about a query explain',
      scriptExplain: 'See each Script query’s reads and indexes',
      jsQuery: 'Run scripts in the console',
      resultChart: 'Chart your query results',
      freePlanOneProject: 'Free now has every feature in 1 active project',
      queryInWords: 'Query in plain words',
      consoleUsage: 'Console usage counts writes and deletes too',
      quickQueryAutoName: 'Quick queries name themselves',
    },
  },

  popup: {
    settings: 'Settings',
    readMeter: 'Console usage',
    changelog: 'Changelog',
    /**
     * The version button in the header (popup/VersionButton.tsx, 2026-11-19). Clicking it checks for a new version, and
     * if there is one, downloads it and reloads the extension. `version` looks like `v1.4.18` and is not translated.
     * `checkForUpdates` is the button's tooltip. The text sits on the single line of the header, so keep it short: what
     * overflows is cut off.
     */
    checkForUpdates: 'Check for updates',
    updateChecking: 'Checking…',
    upToDate: (version: string) => `${version} · Up to date`,
    /** An empty string comes in when the browser does not give the new version. */
    updating: (version: string) => (version ? `Updating to ${version}…` : 'Updating…'),
    updateThrottled: 'Try again later',
    updateFailed: 'Couldn’t check',
    /**
     * The button in the footer and the title of the feedback view (popup/FeedbackView.tsx, 2026-10-06). The feedback
     * texts are the same as the landing site's `nav.feedback` and `feedback.*`.
     */
    feedback: 'Send feedback',
    feedbackLead: 'A bug, an idea or a question? It goes straight to the developer.',
    feedbackKindLegend: 'Topic',
    /** By the code that is stored (FEEDBACK_KINDS in utils/feedback.ts). */
    feedbackKinds: { bug: 'Bug', idea: 'Idea', question: 'Question', other: 'Other' },
    feedbackMessage: 'Message',
    feedbackMessagePlaceholder: 'What happened, or what would help?',
    feedbackEmailLabel: 'Your email, only if you’d like a reply',
    feedbackEmailPlaceholder: 'you@example.com',
    /**
     * Says what is sent along (background/message/feedback.message.ts). If technical data was declined in Firefox, the
     * install ID is left out but the text is the same: that is better than saying too little.
     */
    feedbackAttached: 'Your Firexport version, browser and install ID are sent with it.',
    feedbackSend: 'Send',
    feedbackSending: 'Sending…',
    feedbackThanksTitle: 'Thank you',
    feedbackThanksBody: 'Your message went to the developer. If you left an email, you’ll hear back there.',
    /** The address is shown as a mail link in place of `{email}`. */
    feedbackFailed: 'Your message wasn’t sent. Try again, or email {email}.',
    /**
     * The address is shown as a mail link in place of `{email}`. The last line of the feedback view: email is still a
     * way to reach us.
     */
    feedbackOrEmail: 'Prefer email? {email}',
    /**
     * The buttons added to the console (2026-11-20, popup/consoleFeatures.tsx): the title above the rows on the first
     * screen, and the title of the view those rows open. The button texts use the same text keys that appear in the
     * console; here are only the names of the places, and the names of the copy buttons, which are icon-only in the
     * console. Product names (Firestore, Authentication) are not translated.
     */
    features: {
      title: 'Added to the Firebase console',
      copyJson: 'Copy as JSON',
      /**
       * The right end of the buttons view's header. It is shown only when something is turned off (2026-12-20,
       * utils/featureSwitches.ts).
       */
      turnAllOn: 'Turn all on',
      /**
       * The rows on the first screen and in settings: every feature of that screen is turned off. It is shown in place
       * of the icons.
       */
      off: 'Off',
      /**
       * Rules, indexes and query insights: the name of that place in the buttons view (joined with ` · `), and the
       * toggle in that export's preview.
       */
      pages: { rules: 'Rules', indexes: 'Indexes', insights: 'Query insights' },
      spots: {
        query: 'Query builder · Query editor',
        viewSwitch: 'View switch',
        tabs: 'Tabs',
        users: 'User list',
      },
    },
    openConsole: 'Open Firebase Console',
    plan: 'Plan',
    seePlans: 'See plans',
    activateKey: 'Activate a key',
    checkingLicense: 'Checking license',
    errorOccurred: 'An error has occurred.',
    /**
     * The one line on the Free card of the popup's first screen when there is no license (popup/HomeView.tsx). Before
     * 2026-12-13 it said that Free exports what the console shows and Pro exports original values (changed when the
     * free limit became one active project).
     */
    basicBlurb: 'All features in 1 active project. Pro works in every project.',
    advancedTier: (tier: string) => `Pro · ${tier}`,
    subscription: 'Subscription',
    lifetime: 'Lifetime',
    license: 'License',
    activations: 'Activations',
    activationsOf: (used: number, limit: number) => `${n(used)} of ${n(limit)}`,
    /**
     * A key with no activation limit: LS's `activation_limit` is null (measured 2026-11-07, on a lifetime license
     * bought in 2024-12).
     */
    activationsUnlimited: (used: number) => `${n(used)} (unlimited)`,
    expires: 'Expires',
    never: 'Never',
    activated: 'Activated',
    deactivateConfirm: 'Deactivate this license on this browser? You can reactivate it anytime before it expires.',
    keepIt: 'Keep it',
    deactivating: 'Deactivating…',
    deactivate: 'Deactivate',
    useAnotherKey: 'Use another key',
    getLicense: 'Get a license',
    haveKey: 'I have a key',
    activateTitle: 'Activate a license',
    activateBlurb: 'You’ll receive the license key through email after purchase.',
    licenseKey: 'License key',
    pasteKey: 'Paste a license key',
    activating: 'Activating…',
    activate: 'Activate',
    invalidKey: 'Invalid license key',
    saved: 'Saved',
    saveError: 'Couldn’t save your settings. Try again.',
    /**
     * The Google account button in the header (2026-10-12) and the title of its view (popup/AccountView.tsx). It is
     * visible only when the manifest has the `identity` permission, which every build has had since 2026-10-21 (1.4.14)
     * (`GOOGLE_API_RELEASE` in scripts/google-api-release.mjs).
     */
    googleAccount: 'Google account',
    googleConnect: 'Sign in',
    googleConnectAnother: 'Sign in with another account',
    googleConnecting: 'Opening Google…',
    /**
     * For when the OAuth client ID is empty (entrypoints/background/google/clientId.ts). The connect button is
     * disabled.
     */
    googleUnavailable: 'Not available in this build.',
    googleDisconnect: 'Sign out',
    googleDisconnecting: 'Signing out…',
    googleCancelled: 'Sign-in cancelled.',
    googleConnectError: 'Couldn’t sign in. Try again.',
    googleDisconnectError: 'Couldn’t sign out. Try again.',
    googleLoadError: 'Couldn’t read connected accounts. Try again.',
    googleSignedOut: 'Not signed in',
    googleAllowAccess: 'Allow access',
    privacy: 'Privacy policy',
    accountProjects: (count: number): string => (count === 1 ? '1 project' : `${n(count)} projects`),
    /** What stops saving, per account (CLOUD_BACKUP_ISSUES in utils/cloudBackup.ts). */
    backupIssues: {
      reconnect: 'You need to sign in.',
      deleted_elsewhere: 'What was saved was deleted on another computer, so this computer was signed out.',
      schema_newer: 'A newer version of Firexport saved this. Update Firexport to keep saving.',
      too_large: 'A project’s quick queries are too large to save.',
      unreachable: 'Couldn’t reach the cloud. Firexport tries again after your next change.',
      rejected: 'The cloud refused to save. Firexport tries again after you restart the browser.',
    },
  },

  /**
   * The Console usage page (entrypoints/meter/; its name was "Read meter" until 2026-12-11). The name and the kinds
   * (reads, writes, deletes) follow **the words of the console's Firestore "Usage" tab** (2026-12-11, measured in the
   * console for each language). Descriptions are **one short line each**: they are not spelled out at length, but they
   * help, so they are not all removed either.
   */
  meter: {
    crumb: 'Console usage',
    hideTab: 'Hide tab in console',
    showTab: 'Show tab in console',
    hideTabHint:
      'Hide the Console usage tab from the Firestore tabs in the Firebase console. The Firexport toolbar button still opens this page.',
    tabHidden:
      'The Console usage tab is hidden in the Firebase console. Open this page anytime from the Firexport button in your browser’s toolbar.',
    tabShown: 'The Console usage tab is back at the end of the Firestore tabs in the Firebase console.',
    tabToggleError: 'Couldn’t save this. Try again.',
    title: 'Console usage',
    subtitle: 'Firestore reads, writes and deletes from the Firebase console and Firexport in this browser.',
    database: 'Database',
    /** The name of the row of buttons that choose the period (screen reader). */
    period: 'Period',
    noUsage: 'No usage yet.',
    noUsageHint: 'Open Firestore data in the Firebase console and it shows up here.',
    thisTab: 'This tab',
    today: 'Today',
    yesterday: 'Yesterday',
    last7Days: 'Last 7 days',
    last30Days: 'Last 30 days',
    /**
     * Exactly the names of the console's "Usage" tab (`Reads`, `Writes`, `Deletes`). Read units are the Enterprise
     * unit.
     */
    kind: {
      reads: 'Reads',
      writes: 'Writes',
      deletes: 'Deletes',
      readUnits: 'Read units',
    },
    since: (clock: string) => `Since ${clock}`,
    /**
     * When that console tab was reloaded or closed (the session ended). This page holds on to the session it was opened
     * with.
     */
    ended: (clock: string) =>
      `The console tab closed or reloaded at ${clock}. Open this page from that tab again to see new usage.`,
    /** This tab did not use the chosen database: this is the database the tab used last. */
    otherDatabase: (label: string) => `This tab used ${label}.`,
    watching: (count: number) => `${n(count)} live ${count === 1 ? 'query' : 'queries'} — each change is one more read`,
    liveUpdates: (count: number) => `${n(count)} reads from live updates`,
    trimmed: (clock: string) => `Some records before ${clock} were removed to save space.`,
    bySource: 'By source',
    collections: 'Collections',
    collection: 'Collection',
    databaseLevel: 'Database-wide',
    moreCollections: (count: number) => `${n(count)} more`,
    /** The names of the cause rows, shown under a kind (`kind`). */
    source: {
      listen: 'Documents loaded & updated',
      run_query: 'Query builder runs',
      document_list: 'Document ID lists',
      panel_filter: 'Panel view filters',
      collection_list: 'Collection lists',
      kind_query: 'Collection picker',
      write_check: 'Checks before saving or deleting',
      firexport_read: 'Firexport',
      script: 'Script',
      pipeline: 'Query editor runs',
      script_units: 'Script',
      write: 'Console',
      firexport_write: 'Firexport',
      script_write: 'Script',
      delete: 'Console',
      firexport_delete: 'Firexport',
      script_delete: 'Script',
    },
    /** The short line under a cause row: what makes up that number. */
    sourceHint: {
      listen: 'Each document shown, then each change',
      run_query: 'Each result document, at least 1 per run',
      document_list: 'Each ID the panel view lists',
      panel_filter: 'Each matching document, up to 301 per filter',
      collection_list: 'One subcollection check per document',
      kind_query: 'The query builder’s collection list',
      write_check: 'The document before saving, subdocuments before deleting',
      firexport_read: 'Document history, edits and ID changes',
      script: 'Each document the code reads',
      pipeline: 'Read units reported by Firestore',
      script_units: 'Read units reported by Firestore',
      write: 'Saving documents and fields, deleting fields',
      firexport_write: 'Imports, edits and ID changes',
      script_write: 'Each document the code writes',
      delete: 'Deleting documents, subdocuments included',
      firexport_delete: 'ID changes',
      script_delete: 'Each document the code deletes',
    },
    howCounted: 'How it’s counted',
    notes: {
      estimate: 'An estimate using Firestore billing rules.',
      scope: 'Only this browser’s console tabs and Firexport — not your apps or other devices.',
      period: 'By source and Collections include every console tab used in the period, start to end.',
      local: 'These records stay on this device.',
    },
    /** The name of the group of bars (screen reader): kind and period. */
    chart: (metric: string, period: string) => `${metric}, ${period}`,
    barValue: (label: string, value: number) => `${label}: ${n(value)}`,
  },

  /**
   * The import dialog in the console: the fields shared by both surfaces (Firestore and Authentication) (import/*.tsx,
   * 2026-10-12). Moved from `importPage` of the old extension page. Google's codes (`ALREADY_EXISTS`) are not
   * translated. `id` in `rowLine` is a document ID or a UID, or null when there is none.
   */
  importDialog: {
    unavailable: 'Import isn’t available in this build.',
    accountTitle: 'Google account',
    connecting: 'Opening Google…',
    // The account that writes is the one signed in to the console, and only that one (2026-10-23,
    // import/useGoogleAccount.ts). It is checked on opening (`googleCheck`), and a notice is shown if something is
    // wrong (import/AccountNotice.tsx). `account` is the text of that account.
    account: {
      checking: 'Checking the Google account…',
      unknownLabel: 'The account signed in to the console',
      unknown: 'Couldn’t tell which Google account the console is signed in with. Reload the page.',
      fixAbove: 'Allow access above first.',
    },
    allowAccess: 'Allow access',
    allowAndImport: 'Allow access and import',
    accountErrors: {
      load: 'Couldn’t read connected accounts. Reload the page.',
      cancelled: 'Access request cancelled.',
      connect: 'Couldn’t allow access. Try again.',
      other_account: 'You chose an account other than the console’s.',
    },
    // The data field: a file (picked or dragged in) or pasted text (2026-10-13). Pasted text has no name, so its
    // summary is `pastedText`.
    dataTitle: 'Data',
    sourceFile: 'File',
    sourceText: 'Paste text',
    chooseFile: 'Choose a file',
    reading: 'Reading…',
    dropHint: 'or drop a CSV, JSON or JSON Lines file here. Files exported by Firexport work as they are.',
    pasteLabel: 'Text to import',
    pasteHint: 'Paste CSV, a JSON array or object, or JSON Lines. The format is recognized from the text.',
    readText: 'Read',
    pastedText: 'Pasted text',
    formats: { csv: 'CSV', json: 'JSON array', 'json-map': 'JSON keyed by document ID', jsonl: 'JSON Lines' },
    fileErrors: {
      read: 'Couldn’t read this file.',
      noRows: 'This file has no documents.',
      empty: 'This file is empty.',
      tooLarge: (megabytes: number) =>
        `Files over ${n(megabytes)} MB can’t be imported here. Split the file and import each part.`,
      json: 'This isn’t valid JSON.',
      jsonShape: 'Expected a list of objects, or an object whose values are objects keyed by document ID.',
      jsonRow: (item: number) => `Item ${n(item)} isn’t an object.`,
      jsonlLine: (line: number) => `Line ${n(line)} isn’t a JSON object.`,
      csvUnterminated: 'A quoted cell never ends.',
      csvHeaderEmpty: (column: number) => `Column ${n(column)} has no name in the first row.`,
      csvHeaderDuplicate: (column: string) => `Two columns are named ${column}.`,
      csvRowWidth: (row: number) => `Row ${n(row)} has more cells than the header row.`,
    },
    targetTitle: 'Destination',
    runTitle: 'Import',
    runPending: 'Once the data is read, you can import it here.',
    stop: 'Stop',
    stopping: 'Stopping after this batch…',
    progressLabel: 'Import progress',
    progress: (done: number, total: number) => `${n(done)} of ${n(total)}`,
    written: (count: number) => `${n(count)} written`,
    failed: (count: number) => `${n(count)} failed`,
    done: 'Import finished.',
    // Everything was sent, but there are failures: the first text when nothing was written, the second when some were
    // (`EndStatus` of RunSection, 2026-10-13). The number counts only the failures.
    doneNone: (failed: number) => `Nothing was imported — ${n(failed)} failed.`,
    doneWithFailures: (failed: number) => `Import finished, but ${n(failed)} failed.`,
    resume: (count: number) => `Resume (${n(count)} left)`,
    downloadReport: 'Download report (CSV)',
    another: 'Import other data',
    moreInReport: (count: number) => `${n(count)} more in the report.`,
    skippedRows: (count: number) => `${n(count)} ${count === 1 ? 'row' : 'rows'} won’t be imported`,
    rowLine: (row: number, id: string | null, reason: string): string =>
      id === null ? `Row ${n(row)}: ${reason}` : `Row ${n(row)} (${id}): ${reason}`,
    runErrors: {
      consent: 'You need to allow access.',
      other: (detail: string) => `Google returned an error: ${detail}`,
    },
    closeWhileRunning: 'Stop the import before closing.',
  },

  /**
   * Firestore import: the icon on a Panel view collection (firestore/import/PanelImport.tsx) and the body of its dialog
   * (FirestoreImport.tsx). Field and type names (`Document ID`, `Firestore`) are not translated.
   */
  firestoreImport: {
    button: (collectionId: string) => `Import a file into ${collectionId}`,
    title: 'Import into Firestore',
    fileSummary: (documents: number, fields: number) =>
      `${n(documents)} ${documents === 1 ? 'document' : 'documents'} · ${n(fields)} ${fields === 1 ? 'field' : 'fields'}`,
    fieldsTitle: 'Fields',
    fieldsPending: 'Once the data is read, choose a type for each field here.',
    idSource: 'Document IDs',
    idAuto: 'New random IDs',
    idKey: 'Keys of the JSON object',
    idAutoNote: 'Every row becomes a new document.',
    idPathNote: 'IDs written as paths, like /users/u1, use their last segment.',
    field: 'Field',
    type: 'Type',
    example: 'Example',
    issues: 'Issues',
    typeOf: (field: string) => `Type of ${field}`,
    types: {
      auto: 'As in file',
      string: 'String',
      integer: 'Integer',
      double: 'Number (double)',
      boolean: 'Boolean',
      timestamp: 'Timestamp',
      reference: 'Reference',
      geopoint: 'Geopoint',
      bytes: 'Bytes (base64)',
      skip: 'Don’t import',
    },
    fieldNameNotAllowed: 'Firestore doesn’t allow this field name',
    usedAsId: 'Used as document ID',
    invalidValues: (count: number) => `${n(count)} ${count === 1 ? 'value doesn’t' : 'values don’t'} fit this type`,
    typesNote:
      'Suggested types come from the values in the file. Timestamps can be ISO 8601, “2026-08-24 13:16:09” in this ' +
      'browser’s time zone, or milliseconds. References can be paths or full names and point into the destination ' +
      'database. Values inside maps and arrays keep their JSON types.',
    modeTitle: 'If a document already exists',
    modes: {
      create: {
        label: 'Leave it',
        description: 'Only create new documents. Rows whose ID already exists fail and are listed.',
      },
      overwrite: {
        label: 'Replace it',
        description: 'The document gets exactly the fields in the file. Its other fields are removed.',
      },
      merge: {
        label: 'Merge into it',
        description: 'Write the fields in the file, including inside maps, and keep the document’s other fields.',
      },
    },
    modeAutoId: 'New random IDs never match an existing document.',
    previewTitle: (row: number) => `Document from row ${n(row)}`,
    previewId: 'Document ID',
    valueKinds: {
      string: 'string',
      integer: 'integer',
      double: 'double',
      boolean: 'boolean',
      null: 'null',
      timestamp: 'timestamp',
      reference: 'reference',
      geopoint: 'geopoint',
      bytes: 'bytes',
      map: 'map',
      array: 'array',
    },
    problems: {
      valueInvalid: (field: string, type: string) => `${field} isn’t a valid ${type}`,
      nestedArray: (field: string) => `${field} has an array directly inside an array, which Firestore doesn’t allow`,
      idMissing: 'no document ID',
      idInvalid: 'Firestore doesn’t allow this document ID',
      idDuplicate: 'same document ID as an earlier row',
    },
    billingNote: 'Each document is one Firestore write, billed to the destination project.',
    // How it writes (2026-10-23, see the header comment of FirestoreImport.tsx). If the console's account is connected
    // as a Google account, it uses that account's batchWrite; if not, it clicks the console's "Add document" for the
    // user (up to `limit` documents). Why the console way is not possible is `consoleLimits`, and why the console way
    // stopped is `runErrors.console*`.
    billingNoteConsole:
      'Each document is one Firestore write, plus a few reads the console makes itself to check the ID and open the new ' +
      'document. It takes about a second per document.',
    consoleLimits: {
      count: (limit: number, count: number) =>
        `Through the console, Firexport creates up to ${n(limit)} documents; this data has ${n(count)}.`,
      mode: 'Through the console, Firexport only creates new documents.',
      value: (row: number, field: string, reason: string) =>
        `Row ${n(row)}, ${field}: ${reason}. The console can’t enter it exactly.`,
      reasons: {
        bytes: 'bytes',
        precision: 'a time with fractions of a second',
        number: 'NaN, Infinity or -0',
      },
    },
    start: (count: number) => `Import ${n(count)} ${count === 1 ? 'document' : 'documents'}`,
    cancelled: (remaining: number) =>
      `Import stopped. ${n(remaining)} ${remaining === 1 ? 'document was' : 'documents were'} not written.`,
    stopped: (remaining: number) =>
      `Import paused. ${n(remaining)} ${remaining === 1 ? 'document was' : 'documents were'} not written.`,
    failedTitle: (count: number) => `${n(count)} ${count === 1 ? 'document' : 'documents'} failed`,
    doneToast: (count: number) =>
      `Imported ${n(count)} ${count === 1 ? 'document' : 'documents'}. Reload the page if they don’t show up in the console.`,
    failures: {
      alreadyExists: 'a document with this ID already exists',
      notFound: 'the document doesn’t exist',
      consoleRejected: 'the console didn’t accept these values',
    },
    runErrors: {
      permission: 'This account can’t write to this database.',
      notFound: 'This project or database wasn’t found.',
      consoleNoPanel: 'This collection isn’t open in the console anymore. Open it again, then resume.',
      consoleBusy: 'A console dialog or editor is open. Close it, then resume.',
      consoleDriver: (detail: string) =>
        `Firexport couldn’t fill in the console’s “Add document” (${detail}). Resume to try again.`,
      consoleIdCheck: 'The console didn’t finish checking the document ID, so nothing was saved. Resume to try again.',
      consoleWriteFailed: (detail: string): string =>
        detail
          ? `The console couldn’t create the document (“${detail}”). Resume to try again.`
          : 'The console couldn’t create the document. Resume to try again.',
      consoleTimeout:
        'The console didn’t confirm the new document in time. Resume to continue — if it was created, it fails as an existing ' +
        'ID instead of being written twice.',
    },
    // Measured 2026-10-13: a new collection was not in the console's root list after closing the dialog, nor after
    // clicking another collection and coming back. It appeared after reloading the page, or after going to the Rules
    // tab and back to the Data tab. In the document list of the collection that was open, new documents appeared by
    // themselves. So the text 'they show when you open it again' was removed, and it gives only the way that always
    // works (reload).
    refreshNote: 'If the new documents or a new collection don’t show up in the console, reload the page.',
  },

  /**
   * Authentication import: the body of the dialog (auth/import/AuthImport.tsx, opened by "Several at once" in the "Add
   * user" split button; on 2026-10-26 the icon to the right of Export and its label `button` were removed). The key
   * names of the fields (`uid`, `email`, `customClaims` …) are the column names of the file, so they are not
   * translated; `fields` holds the descriptions next to them. `field` in `problems.valueInvalid` is also one of those
   * key names.
   */
  authImport: {
    title: 'Import users into Authentication',
    formatMap: 'JSON keyed by UID',
    fileSummary: (users: number, columns: number) =>
      `${n(users)} ${users === 1 ? 'user' : 'users'} · ${n(columns)} ${columns === 1 ? 'column' : 'columns'}`,
    fileErrors: {
      noUsers: 'This file has no users.',
      jsonShape: 'Expected a list of users, an object of users keyed by UID, or an object with a users list.',
    },
    columnsTitle: 'Columns',
    columnsPending: 'Once the data is read, choose what each column is imported as here.',
    column: 'Column in file',
    example: 'Example',
    field: 'Imported as',
    issues: 'Issues',
    fieldOf: (column: string) => `Field for ${column}`,
    fields: {
      uid: 'User UID',
      email: 'Email',
      emailVerified: 'Email verified',
      displayName: 'Display name',
      phoneNumber: 'Phone number',
      photoURL: 'Photo URL',
      disabled: 'Disabled',
      creationTime: 'Created',
      lastSignInTime: 'Last sign-in',
      customClaims: 'Custom claims',
      providerData: 'Sign-in providers',
      multiFactor: 'Phone second factors',
      identifier: 'Email or phone number',
    },
    skip: 'Don’t import',
    skipReasons: {
      derived: 'Set by Firebase',
      password_hash: 'Password hashes aren’t imported',
      console_date: 'Console date without a time',
      unknown: 'Not a user field',
    },
    foldedColumns: (count: number) => `${n(count)} flattened ${count === 1 ? 'column' : 'columns'}`,
    invalidValues: (count: number) => `${n(count)} ${count === 1 ? 'value isn’t' : 'values aren’t'} valid`,
    notices: {
      passwords:
        'Passwords aren’t imported. Users who signed in with email and password will need to reset their password.',
      passwordHash: 'This file has password hashes. They aren’t imported.',
      droppedFactors: (count: number) =>
        `${n(count)} ${count === 1 ? 'user has' : 'users have'} an authenticator app or email second factor. ` +
        'Only phone second factors are imported.',
      anonymous: (count: number) =>
        `${n(count)} ${count === 1 ? 'user has' : 'users have'} no email, phone number or provider and will be ` +
        'created as anonymous. Depending on the project’s settings, anonymous users can be deleted after 30 days.',
      localTime: 'Times like “2026-08-24 13:16:09” are read in this browser’s time zone.',
      phone: (count: number) =>
        `${n(count)} ${count === 1 ? 'user has' : 'users have'} a phone number. A number another user in this project ` +
        'already has isn’t blocked — the import creates a second user with the same number.',
      flattenedClaims:
        'Custom claims from a flattened CSV can lose their types (“2” becomes 2, “true” becomes true). Export as JSON to keep them.',
      missingUid: 'Choose the column that holds the user UID.',
    },
    previewTitle: (row: number) => `User from row ${n(row)}, as it will be sent`,
    problems: {
      uidMissing: 'no UID',
      uidInvalid: 'the UID must be 1 to 128 characters',
      valueInvalid: (field: string) => `${field} isn’t valid`,
      duplicateUid: 'same UID as an earlier row',
      duplicateEmail: 'same email as an earlier row',
      duplicatePhone: 'same phone number as an earlier row',
      duplicateProvider: 'same provider account as an earlier row',
      mfaNeedsVerifiedEmail: 'a phone second factor needs a verified email',
      claimsReserved: (claim: string) => `custom claims can’t use the reserved name ${claim}`,
      claimsTooLarge: 'custom claims are over 1,000 bytes',
    },
    createOnlyNote: 'Only new users are created. If a UID already exists, that user is skipped and listed as failed.',
    start: (count: number) => `Import ${n(count)} ${count === 1 ? 'user' : 'users'}`,
    cancelled: (remaining: number) =>
      `Import stopped. ${n(remaining)} ${remaining === 1 ? 'user was' : 'users were'} not created.`,
    stopped: (remaining: number) =>
      `Import paused. ${n(remaining)} ${remaining === 1 ? 'user was' : 'users were'} not created.`,
    failedTitle: (count: number) => `${n(count)} ${count === 1 ? 'user' : 'users'} failed`,
    doneToast: (count: number) => `Created ${n(count)} ${count === 1 ? 'user' : 'users'}.`,
    failures: {
      uidExists: 'a user with this UID already exists',
      emailExists: 'another user already has this email',
      providerExists: 'another user already has this provider account',
      maybeImported: 'may have been created by an earlier attempt',
    },
    runErrors: {
      scope: 'This account doesn’t have the Authentication permission.',
      permission: 'This account can’t create users in this project.',
      serviceDisabled: 'Google says the Identity Toolkit API is turned off for the project this request was billed to.',
      userProject:
        'This account can’t use the project this request was billed to. It needs permission to use services there ' +
        '(serviceusage.services.use).',
      notFound: 'This project wasn’t found, or Authentication isn’t set up in it.',
    },
    refreshNote:
      'The users list reloads when you close this window. If new users don’t show up, click refresh above the table.',
  },

  /**
   * The builder of the Enterprise query editor (firestore/EditorBuilder.tsx, and the labels of
   * firestore/editorQuery.ts).
   */
  builder: {
    openTitle: 'Firexport query builder',
    open: 'Query builder',
    title: 'Query builder',
    mongoSyntax: 'MongoDB syntax',
    pipelineSyntax: 'Pipeline syntax',
    source: 'Source',
    collection: 'Collection',
    everyCollection: 'Every collection in this database',
    collectionId: 'Collection ID',
    collectionPath: 'Collection path',
    collectionPlaceholder: 'collection',
    collectionIdPlaceholder: 'collection ID',
    pathPlaceholder: 'collection or a/b/c path',
    chooseCollection: 'Choose a collection',
    stages: 'Stages',
    generatedQuery: 'Generated query',
    chooseToSee: 'Choose a collection to see the query',
    fixToSee: (hint: string) => `${hint} — fix it above to see the query`,
    insertError: "Couldn't write to the editor. Close the builder and edit the query directly.",
    undoHint: (shortcut: string) => `Replaces the query in the editor — undo with ${shortcut}`,
    insert: 'Insert into editor',
    dragToReorder: 'Drag to reorder',
    moveUp: 'Move stage up',
    moveDown: 'Move stage down',
    removeStage: 'Remove stage',
    addStage: 'Add stage',
    match: 'Match',
    matchAll: 'Match all conditions',
    matchAny: 'Match any condition',
    addCondition: 'Add condition',
    sortField: 'Sort field',
    direction: 'Direction',
    ascending: 'Ascending',
    descending: 'Descending',
    removeSortField: 'Remove sort field',
    addSortField: 'Add sort field',
    documentsToSkip: 'Documents to skip',
    maximumDocuments: 'Maximum documents',
    documentsSkipped: 'documents skipped',
    documentsAtMost: 'documents at most',
    percentageOfDocuments: 'Percentage of documents',
    numberOfDocuments: 'Number of documents',
    sampleUnit: 'Sample unit',
    unit: {
      documents: 'documents',
      percent: 'percent',
    },
    fieldsToKeep: 'Fields to keep',
    fieldsToRemove: 'Fields to remove',
    fields: 'Fields',
    summary: 'Summary',
    allMatchingDocuments: 'All matching documents',
    ofField: (fn: string) => `${fn} of field`,
    removeSummary: 'Remove summary',
    addSummary: 'Add summary',
    groupBy: 'Group by',
    groupByFields: 'Group by fields',
    arrayField: 'Array field',
    eachElementInPlace: 'each element in place of the array',
    as: 'as',
    elementField: 'Element field',
    elementFieldPlaceholder: 'element field',
    indexAs: 'index as',
    indexField: 'Index field (optional)',
    optionalPlaceholder: 'optional',
    numberPlaceholder: 'number',
    fieldPlaceholder: 'field',
    field: 'Field',
    operator: 'Operator',
    valueType: 'Value type',
    removeCondition: 'Remove condition',
    listRule: 'Separate values with commas. Wrap a value in double quotes to keep commas or spaces: "a, b", c',
    values: 'Values',
    value: 'Value',
    localTime: (zone: string) => `Local time (${zone}) — written to the query as UTC`,
    hexPlaceholder: '24 hex digits',
    emptyStringPlaceholder: 'empty string',
    leftOutDollar: "Left out of the query — a field name can't start with $",
    removeValue: (value: string) => `Remove ${value}`,
    addField: 'Add field',
    hint: {
      emptySegment: 'Empty part in the path',
      documentPath: "That's a document path",
      useCollectionId: 'Use a collection ID',
      dollar: "Field names can't start with $",
      addCondition: 'Add a condition',
      conditionsLeftOut: (count: number) => (count === 1 ? '1 condition left out' : `${n(count)} conditions left out`),
      chooseSortField: 'Choose a field to sort by',
      enterNumber: 'Enter a number',
      wholeNumberFrom0: 'Use a whole number, 0 or more',
      wholeNumberFrom1: 'Use a whole number, 1 or more',
      mongoSamplesCount: 'MongoDB samples a number of documents, not a percentage',
      percentageRange: 'Use a percentage above 0, up to 100',
      addField: 'Add a field',
      addSummary: 'Add a summary',
      chooseSummaryField: 'Choose a field for each summary',
      nameElementField: 'Name the element field',
      chooseArrayField: 'Choose an array field',
      stagesLeftOut: (count: number) =>
        count === 1 ? '1 stage left out of the query' : `${n(count)} stages left out of the query`,
      partsLeftOut: (count: number) =>
        count === 1 ? 'Part of 1 stage left out of the query' : `Parts of ${n(count)} stages left out of the query`,
    },
    sourceKind: {
      collection: 'Collection',
      collection_group: 'Collection group',
      database: 'All collections',
    },
    aggregate: {
      count: 'Count',
      sum: 'Sum',
      avg: 'Average',
      min: 'Min',
      max: 'Max',
    },
    stage: {
      where: 'Where',
      sort: 'Sort',
      offset: 'Offset',
      limit: 'Limit',
      select: 'Select fields',
      remove: 'Remove fields',
      summarize: 'Summarize',
      distinct: 'Distinct',
      sample: 'Sample',
      unnest: 'Unnest array',
    },
    stageDescription: {
      where: 'Keep documents that match conditions',
      sort: 'Order documents by fields',
      offset: 'Skip a number of documents',
      limit: 'Keep at most a number of documents',
      select: 'Keep only the chosen fields',
      remove: 'Drop the chosen fields',
      summarize: 'Count, sum, average, min or max, optionally by group',
      distinct: 'One row per unique combination of fields',
      sample: 'Pick random documents, by count or percentage',
      sampleMongo: 'Pick random documents',
      unnest: 'One row per array element, as a new field',
      unnestMongo: 'One document per array element, in place of the array',
    },
    /** Condition operators: the symbols (`==`, `<`) stay as they are, and only the ones in words are translated. */
    op: {
      eq: '==',
      ne: '!=',
      lt: '<',
      lte: '<=',
      gt: '>',
      gte: '>=',
      in: 'in',
      not_in: 'not in',
      array_contains: 'array-contains',
      array_contains_any: 'array-contains-any',
      array_contains_all: 'array-contains-all',
      exists: 'exists',
      not_exists: 'does not exist',
      starts_with: 'starts with',
      ends_with: 'ends with',
      contains: 'contains',
      regex: 'matches regex',
    },
  },
  /**
   * Script (2026-12-16, firestore/jsQuery/): the slot at the end of the view switcher, the toolbar, and the result
   * card.
   */
  jsQuery: {
    entry: 'Script',
    readOnly: 'Read-only',
    run: 'Run',
    stop: 'Stop',
    allowAndRun: 'Allow access and run',
    status: {
      running: 'Running',
      done: 'Done',
      stopped: 'Stopped',
      /** The elapsed time while running and when stopped, with one decimal (`2.1s`). */
      elapsed: (value: number) =>
        `${value.toLocaleString(INTL, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}s`,
      /** The elapsed time of a finished run, with two decimals (`0.61s`). */
      took: (value: number) => `${value.toLocaleString(INTL, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}s`,
      reads: (count: number): string => `${n(count)} ${count === 1 ? 'read' : 'reads'}`,
      readUnits: (count: number): string => `${n(count)} ${count === 1 ? 'read unit' : 'read units'}`,
      writes: (count: number): string => `${n(count)} ${count === 1 ? 'write' : 'writes'}`,
      writesUnknown: 'writes unknown',
    },
    errors: {
      syntax: 'Syntax error',
      line: (line: number) => `line ${n(line)}`,
      error: 'Error',
      index: 'An index is required',
      createIndex: 'Create index',
      permission: 'Permission denied',
      readOnly: 'Read-only, so nothing was written',
      rerunWritable: 'Turn off read-only and run again',
      unavailable: (name: string) => `${name} is not available`,
      fix: 'Fix',
      unsettled: 'An await never finishes',
      outdated: 'The extension was updated. Reload the page',
      unreachable: 'Could not reach Google',
      inactiveProject: 'Not the active project',
      crashed: 'The script runner stopped',
      indexBuilding: 'The index is being built',
      viewIndex: 'View index',
    },
    /**
     * Code that Gemini changed and that has not been run yet (2026-12-17, editing in the code): the status slot of the
     * toolbar.
     */
    change: {
      lines: (count: number): string => `${n(count)} ${count === 1 ? 'line' : 'lines'} changed`,
      isNew: 'New code',
      undo: 'Undo',
    },
    /**
     * The counts of the places that were read: under an empty result (`specialties 0 documents`) and in the previous
     * run given in the question to Gemini.
     */
    sources: {
      documents: (count: number): string => `${n(count)} ${count === 1 ? 'document' : 'documents'}`,
      matching: (count: number): string => `${n(count)} matching ${count === 1 ? 'document' : 'documents'}`,
      aggregates: (count: number): string => `${n(count)} ${count === 1 ? 'aggregation' : 'aggregations'}`,
    },
    tabs: {
      result: 'Results',
      log: 'Logs',
      explain: 'Query explain',
    },
    // The Query explain tab (jsQuery/JsQueryExplain.tsx). The names of the fields and the words of the expanded content
    // come from queryExplain and pipelineExplain.
    explain: {
      title: 'Query explain',
      requests: (count: number) => `${n(count)} ${count === 1 ? 'request' : 'requests'}`,
      none: 'No queries sent',
      query: 'Query',
      total: 'Total',
      omitted: (count: number) => `${n(count)} more not shown`,
      entriesScanned: (count: number) => `${n(count)} index ${count === 1 ? 'entry' : 'entries'} scanned`,
      times: (count: number) => `×${n(count)}`,
      copy: 'Copy query explain',
      kinds: {
        query: 'Query',
        count: 'Count',
        aggregate: 'Aggregation',
        pipeline: 'Pipeline',
        document: 'Document',
        documentList: 'Document list',
        collectionList: 'Collection list',
      },
    },
    count: (count: number) => n(count),
    resultTitle: 'Run results',
    rows: (count: number): string => `${n(count)} ${count === 1 ? 'row' : 'rows'}`,
    rowsCut: (shown: number, total: number) => `${n(shown)} / ${n(total)} rows`,
    views: {
      table: 'Table',
    },
    documentId: 'Document ID',
    missingDocument: 'No such document',
    noValue: 'No return value',
    noLogs: 'No logs',
    droppedLogs: (count: number): string => `${n(count)} more ${count === 1 ? 'line' : 'lines'} dropped`,
    /**
     * The Gemini field (2026-12-16, jsQuery/JsQueryGemini.tsx). The line shown while asking reuses the quick query
     * texts (`quickQuery.gemini*`).
     */
    gemini: {
      placeholder: 'What should it do?',
      tooLong: 'The code is too long to send to Gemini',
      failed: 'Couldn’t write the code',
      /** The lines selected in the editor, attached before the field. Only those lines are changed. */
      lines: (from: number, to: number): string => (from === to ? `Line ${n(from)}` : `Lines ${n(from)}–${n(to)}`),
      clearLines: 'Clear selected lines',
      declined: 'Answered without code',
      same: 'No lines changed',
      structure: 'Reading structure…',
      /**
       * The question written into the console's Gemini (`jsGeminiPrompt` in jsQuery/gemini.ts). Do not use backticks
       * (for the same reason as quickQuery/question.ts).
       */
      prompt: {
        intro: 'Write code with the Firestore Node.js Admin SDK (@google-cloud/firestore) that does the request below.',
        body: 'Write only the body of an async function. db (the current database), FieldValue, FieldPath, Filter, AggregateField, Timestamp and GeoPoint can be used directly.',
        pipeline: 'This is an Enterprise database, so db.pipeline() can be used too.',
        result: 'Return the value to show.',
        parents:
          'To go through subcollections parent by parent, list the parents with listDocuments(), not get(). get() skips IDs that only have subcollections and no document. Include parents with no subdocuments as 0.',
        absent:
          'where and orderBy leave out documents that lack the field, and != and not-in also leave out documents whose value is null. To count what something is not, or to sort or group everything by a field marked "missing in some documents", read the documents and do it in code; unless the request says to leave them out, keep the documents without the field, at the end of the order or in a group of their own.',
        types:
          'A field with more than one type (for example integer|string) matches only one type in where, orderBy and sum or average aggregations. Read the documents and convert to one type in code (number-like text with Number; dates from Timestamp, text or numbers all to Date). Leave documents with no value or null out of sums, averages and their denominators.',
        keyedMaps:
          'A map written with {key} in the structure has keys that are values such as regions, dates or IDs, and they differ from document to document. Don’t fix the keys; go through them with Object.entries.',
        copies:
          'The same thing may be copied in several places (a top-level collection, subcollections under other documents, map fields). To count it, count one collection of it; when combining places, remove duplicates by ID. collectionGroup mixes every path with the same ID.',
        objects:
          'Timestamps and references are objects. To compare or subtract them, or use them as object keys or in a Set, convert them with toMillis(), ref.id or ref.path.',
        timeZone: (zone: string) =>
          `The code runs in the user’s browser, in the ${zone} time zone. Build date boundaries and per-day groups in this time zone (new Date(2026, 10, 1), getDate()). Don’t build or cut dates with a Z time, a date-only string or toISOString().`,
        index:
          'Queries that need a composite index (several equality conditions plus ordering by another field, conditions on collectionGroup) fail without one. Read with one equality condition and do the other conditions and the ordering in code.',
        blocked: 'require, import, fetch and onSnapshot can’t be used.',
        answer: 'Reply with one JavaScript code block only.',
        change:
          'If the request is about the current code, write the whole code with only the necessary lines changed and every other line exactly as it is. If it is something else, write new code.',
        selectedOnly:
          'Change only the selected lines of the current code, and write the whole code with the other lines unchanged.',
        decline:
          'If the result of the last run is correct and nothing needs fixing, reply with the reason only, without a code block.',
        current: 'Current code:',
        selected: 'Selected lines:',
        lastRun: 'Last run (only for fixing the current code):',
        asked: (text: string) => `Earlier request: ${text}`,
        returned: (text: string) => `Result: ${text}`,
        failed: (text: string) => `Error: ${text}`,
        read: (text: string) => `Read: ${text}`,
        wrote: (count: number): string => `Written: ${n(count)} ${count === 1 ? 'document' : 'documents'}`,
        fixError: 'Fix the error',
        shapes: {
          emptyText: 'empty text',
          value: (type: string) => `one value (${type})`,
          noRows: 'table with 0 rows',
          rows: (count: number): string => `table with ${n(count)} ${count === 1 ? 'row' : 'rows'}`,
          emptyArray: 'empty array',
          array: (count: number, types: string): string =>
            `array of ${n(count)} ${count === 1 ? 'item' : 'items'} (${types})`,
          emptyObject: 'empty object',
          object: (count: number, types: string): string =>
            `object with ${n(count)} ${count === 1 ? 'key' : 'keys'} (values are ${types})`,
        },
        request: (text: string) => `Request: ${text}`,
        structure:
          'Structure of this database (each line is collection path: field(type); {id} stands for a document ID, {key} for a map key that differs between documents, a[] for an element of array a; seen in a few documents, so some fields may be missing):',
        groups: (ids: string) => `Collection groups with unknown paths: ${ids}`,
        noDocuments: 'no documents, only subcollections',
        missing: 'missing in some documents',
        keyedMap: (keys: string) => `keys are values, e.g. ${keys}`,
      },
    },
    scan: {
      name: 'Scan',
      grant: 'Allow access and scan',
      what: 'Reads a few documents in each collection to tell Gemini the structure',
      last: (count: number, time: string) => `${n(count)} ${count === 1 ? 'collection' : 'collections'} · ${time}`,
      scanning: (count: number) => `Scanning ${n(count)}`,
      stop: 'Stop scan',
    },
  },
  // Asking Gemini about a query explanation (firestore/explainGemini/) — the ✦ on every Query explain.
  explainGemini: {
    asking: 'Waiting for the answer',
    fix: 'Fix it this way',
    fixed: 'Fixed',
    index: {
      create: 'Create index',
      allowCreate: 'Allow access and create index',
      building: 'Creating index',
      buildingPercent: (percent: number) => `Creating index · ${percent}%`,
      built: 'Index created',
      rerun: 'Run again',
      exists: 'Already exists',
      used: 'Used the new index',
      unused: 'Did not use the new index',
      remove: 'Delete index',
      removing: 'Deleting index',
      removed: 'Index deleted',
      openTab: 'Open Indexes tab',
      array: 'Array',
      notAllowed: 'Access needs to be allowed. Nothing was created.',
      notAllowedRemove: 'Access needs to be allowed. Nothing was deleted.',
      noRole: "This Google account can't create indexes in this project. Nothing was created.",
      noRoleRemove: "This Google account can't delete indexes in this project. Nothing was deleted.",
    },
    more: 'Follow up',
    noAnswer: "Couldn't read the answer",
    prompt: {
      heads: {
        script: 'Below is the query explanation of one Firestore request the code sent.',
        builder: 'Below is the query explanation of a query builder query.',
        editor: 'Below is the query explanation of a query editor query.',
      },
      easy: 'Explain it really simply, so that someone seeing a query explanation for the first time understands it.',
      first:
        'No preamble. First, in three sentences or fewer, what it did and why the reads and time came out that way. Spell out technical terms and include the numbers.',
      reduce: 'If it can be reduced, then how, in one sentence.',
      fixes: {
        script:
          'If the code can reduce it, add the whole code with only the needed lines changed, as one JavaScript code block.',
        editor: 'If the query can reduce it, add the whole fixed query as one code block.',
      },
      enough: 'If it already reads only what it needs, just say so.',
      index:
        'If creating an index would reduce it, add that index as one line of JSON: collection, fields and directions only.',
      indexShape:
        'Shape: {"indexes":[{"collectionGroup":"collection ID","fields":[{"fieldPath":"field","order":"ASCENDING"}]}]} — order is ASCENDING or DESCENDING; for a field filtered by values inside an array, use "arrayConfig":"CONTAINS" instead of order.',
      sdk: 'The code is the body of an async function written with the Firestore Node.js Admin SDK (@google-cloud/firestore).',
      code: 'Current code:',
      query: 'Query:',
      request: (text: string) => `Request asked about: ${text}`,
      explain: (text: string) => `Google's query explanation: ${text}`,
      firstRun: (text: string) => `first run: ${text}`,
      times: (count: number) => (count === 1 ? 'once' : `${n(count)} times`),
      sum: (label: string) => `${label} total`,
    },
  },
}

export type Messages = typeof en
