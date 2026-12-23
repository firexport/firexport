// The "Authentication > Users probe" of the Firebase Console contract snapshot harness (2026-09-30,
// `pnpm console:check --surface auth`).
//
// The counterpart of console-probe.mjs (the query builder's data view). The rules are **all the same**, so read the
// header comment of that file first.
//  - This file exports **exactly one function, and it must be self-contained.** The runner serializes it with
//    toString() and puts it into the page with CDP Runtime.evaluate. If it captures anything from module scope, it dies
//    in the page with a ReferenceError. That is why there are no imports, and every constant and helper is inside the
//    function. test/console.authProbe.test.ts pins this property by reassembling the function the same way the runner
//    does.
//  - contracts holds only what comes out the same when it is captured again on a day Google changed nothing: booleans,
//    counts of chrome elements (UI, not data), and enumerated values. observed is for diagnosis and is not compared.
//  - "Could not check" is not false. It is recorded as a third value such as 'no-rows' / 'no-icons' / 'no-chips' /
//    'no-entries'.
//
// **This screen has one more rule of its own: end-user values go into neither of the two.** The cells of this table are
// the **app's users** of that project (email, phone number, UID, display name). Header text, row counts and the numbers
// of the range label stay out too, because the row count is the size of that app's user base (console-probe.mjs keeps
// bodyRowCount in observed; this file does not). The aria-labels of the console's buttons also contain emails
// (observed: the copy and more buttons of a row say, in Korean, "copy the user UID of <email>"). So **aria-labels are
// read only from the provider icons, and even there only the shape is kept (is it ASCII, is it empty), not the text.**
// A provider name can be an OIDC or SAML name chosen by the project owner.
//
// What it looks at is exactly the text the product code relies on:
//  - The anchor `user-search-bar [data-test-id="reload-user-button"]` and the host `firexport-auth-users-app` attached
//    before it (auth/checkAndRender.tsx, append: 'before').
//  - The table `user-table table` and the cell classes `cdk-column-*`, `.identifier-text`, the disabled badge
//    `.mat-cell-wrapper > fire-chip`, and the provider `auth-provider-icon[aria-label]` (auth/users.ts).
//  - The paginator. streamQueryResult is used as is, so the selectors are those of util.ts. **moveTo in util.ts watches
//    the first `table tbody` of the document**, and on this screen that must be the users table.
//  - The request `identitytoolkit.clients6.google.com` + `/v1/projects/{p}/accounts:query` (auth.interceptor.ts),
//    through resource timing only.
//  - The host CSS variables. It is the same style.scss. This host inherits them inside `.fire-card-action-bar` (a
//    different chain from the query builder).

/**
 * Runs once inside the Authentication > Users page and reads the whole contract.
 *
 * @param cssVarNames Names of the CSS custom properties that style.scss inherits from the host page. The runner parses
 * style.scss and passes them in.
 */
export function probeAuthUsersContract(cssVarNames) {
  const names = Array.isArray(cssVarNames) ? cssVarNames.slice() : []

  // Replaces the identifiers in a console path with placeholders. The `/u/N/` account index is removed (for the same
  // reason as in console-probe.mjs: it is the state of the profile that day).
  const redactConsolePath = (pathname, literals) => {
    const parts = pathname.replace(/^\/u\/\d+(?=\/|$)/, '').split('/')
    const out = []

    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]
      const prev = parts[i - 1]

      if (part === '') {
        out.push(part)
      } else if (prev === 'project' || prev === 'projects') {
        out.push('{project}')
      } else if (literals.indexOf(part) >= 0) {
        out.push(part)
      } else {
        out.push('{seg}')
      }
    }

    return out.join('/')
  }

  // The RPC path of identitytoolkit is Google's structure, so it stays. Only what follows `projects/` and `tenants/` is
  // an identifier.
  const redactRpcPath = (pathname) => {
    const parts = pathname.split('/')
    const out = []

    for (let i = 0; i < parts.length; i += 1) {
      const prev = parts[i - 1]

      if (prev === 'projects') {
        out.push('{project}')
      } else if (prev === 'tenants') {
        out.push('{tenant}')
      } else {
        out.push(parts[i])
      }
    }

    return out.join('/')
  }

  const countOf = (selector) => document.querySelectorAll(selector).length

  // Tells "every row / some / none / no rows" apart for a kind of cell. The count is not kept because the row count is
  // the size of the user base.
  const coverageOf = (matched, total) =>
    total === 0 ? 'no-rows' : matched === total ? 'every-row' : matched === 0 ? 'none' : 'some-rows'

  /* ------------------------------------------------------------------ URL gate */

  const url = new URL(location.href)
  const segments = url.pathname.split('/')
  const projectIndex = segments.indexOf('project')

  // Uses the expression of the product code (isAuthUsersPage in auth/checkAndRender.tsx) **as is**. With a corrected
  // check, the harness would test a gate that does not exist instead of the one that really runs.
  const passesProductGate =
    location.host === 'console.firebase.google.com' &&
    projectIndex !== -1 &&
    Boolean(segments[projectIndex + 1]) &&
    segments[projectIndex + 2] === 'authentication' &&
    segments[projectIndex + 3] === 'users'

  // Only the names are kept, not the values. Something like hl is also just a circumstance of that day's tab.
  const paramNames = []

  for (const key of url.searchParams.keys()) {
    if (paramNames.indexOf(key) < 0) {
      paramNames.push(key)
    }
  }

  paramNames.sort()

  /* ------------------------------------------------------------------ Anchor and mount */

  const anchorEls = document.querySelectorAll('user-search-bar [data-test-id="reload-user-button"]')
  const anchor = anchorEls[0] ?? null
  const hostEls = document.querySelectorAll('firexport-auth-users-app')
  const host = hostEls[0] ?? null
  // From 2026-10-12 to 10-26 the host of our import icon (`firexport-auth-users-import`) was right after Export, and it
  // alone was skipped here. The icon was removed (import now opens from the menu of the "Add user" split button), and
  // so was the skip. The contract is what it was at first: "the next sibling of Export is Refresh".
  const hostNext = host === null ? null : host.nextElementSibling

  // The count alone cannot tell "missing" from "present but not visible" (same as titleVisibility in
  // console-probe.mjs).
  const anchorVisibility = anchor === null ? 'absent' : anchor.getClientRects().length > 0 ? 'visible' : 'hidden'

  /* ------------------------------------------------------------------ Table */

  const userTableEls = document.querySelectorAll('user-table table')
  const userTable = userTableEls[0] ?? null
  const firstTable = document.querySelector('table')
  const firstTbody = document.querySelector('table tbody')
  const rows = userTable === null ? [] : Array.from(userTable.querySelectorAll(':scope > tbody > tr'))

  // Whether every row has the cells that the product scrapes (`:scope > .cdk-column-*`). They must be **direct
  // children** of the row, because that is how scrapAuthUsersTable asks.
  const cellCoverage = (column) =>
    coverageOf(rows.filter((row) => row.querySelector(`:scope > .cdk-column-${column}`) !== null).length, rows.length)

  // `.identifier-text` may be **anywhere inside** the identifier cell (the product asks with querySelector). Only rows
  // that have an identifier cell are counted.
  const identifierCells = []

  for (const row of rows) {
    const cell = row.querySelector(':scope > .cdk-column-identifier')

    if (cell !== null) {
      identifierCells.push(cell)
    }
  }

  const identifierText = coverageOf(
    identifierCells.filter((cell) => cell.querySelector('.identifier-text') !== null).length,
    identifierCells.length,
  )

  // The disabled badge. The product only looks at whether the identifier cell **has** a `.mat-cell-wrapper > fire-chip`
  // (auth/users.ts). If the shape changes (the badge goes one level deeper), every disabled user is **silently**
  // exported as disabled: false. So this checks that all badges in the table have that shape. If this page has no
  // disabled user, the value is 'no-chips': the shape **was not seen**, which does not mean it is right.
  const chipsInTable = userTable === null ? 0 : userTable.querySelectorAll('fire-chip').length
  const chipsWhereProductReads =
    userTable === null
      ? 0
      : userTable.querySelectorAll(':scope > tbody > tr > .cdk-column-identifier .mat-cell-wrapper > fire-chip').length
  const disabledBadge =
    chipsInTable === 0
      ? 'no-chips'
      : chipsWhereProductReads === chipsInTable
        ? 'wrapper-child-in-identifier'
        : 'elsewhere'

  // Provider icons. The product writes the aria-label of the `auth-provider-icon` in the provider cell to the file. It
  // was measured (2026-09-29 and 30) to be English in Korean, German and Japanese consoles too (`Email`, `Phone`,
  // `Google`, `Github`, `Anonymous`). If it starts to be translated, the providers of a basic file will differ with the
  // console language. Non-ASCII text is the signal for that (a translation that is still ASCII, like the German
  // `E-Mail`, is not caught this way).
  const icons = userTable === null ? [] : Array.from(userTable.querySelectorAll('auth-provider-icon'))
  let iconsInProvidersCell = 0

  for (const row of rows) {
    iconsInProvidersCell += row.querySelectorAll(':scope > .cdk-column-providers auth-provider-icon').length
  }

  let unlabelledIcons = 0
  let nonAsciiIcons = 0

  for (const icon of icons) {
    const label = (icon.getAttribute('aria-label') ?? '').trim()

    if (label === '') {
      unlabelledIcons += 1
    } else if (!/^[\x20-\x7e]+$/.test(label)) {
      nonAsciiIcons += 1
    }
  }

  const providerIconPlacement =
    icons.length === 0 ? 'no-icons' : iconsInProvidersCell === icons.length ? 'providers-cell' : 'elsewhere'
  const providerIconLabels =
    icons.length === 0
      ? 'no-icons'
      : unlabelledIcons > 0
        ? 'some-unlabelled'
        : nonAsciiIcons > 0
          ? 'non-ascii'
          : 'all-ascii'

  /* ------------------------------------------------------------------ Paginator */

  // The same check as console-probe.mjs. This screen also turns pages with checkMovableTo and moveTo of util.ts.
  const paginatorButtons = document.querySelectorAll('mat-paginator button')
  const prevButton = document.querySelector('mat-paginator button[aria-label="Previous page"]')
  const nextButton = document.querySelector('mat-paginator button[aria-label="Next page"]')
  let buttonLabelLanguage = 'no-buttons'

  if (paginatorButtons.length > 0) {
    let allEnglish = true

    for (const button of paginatorButtons) {
      const label = button.getAttribute('aria-label') ?? ''

      if (!/^(First|Previous|Next|Last) page$/.test(label) && !/^Items per page/.test(label)) {
        allEnglish = false
        break
      }
    }

    buttonLabelLanguage = allEnglish ? 'english' : 'non-english'
  }

  const attrPresence = (el, attribute) =>
    el === null ? 'no-button' : el.hasAttribute(attribute) ? 'present' : 'absent'

  const paginatorEl = document.querySelector('mat-paginator')

  /* ------------------------------------------------------------------ Range label */

  const rangeEl = document.querySelector('mat-paginator .mat-mdc-paginator-range-label')
  const rangeText = rangeEl !== null && typeof rangeEl.innerText === 'string' ? rangeEl.innerText.trim() : null

  // Reimplements readQueryResultCount (util.ts) **as is** (the same expression as console-probe.mjs). The export of
  // this screen uses the labels at the start and at the end to see whether rows are missing (auth/useApp.tsx). When you
  // change the parsing in util.ts, change it here too.
  const rangeGroups = rangeText === null ? null : rangeText.match(/\d+(?:[.,    ]\d{3})*/g)
  let parsedTotal = null

  if (rangeGroups !== null && rangeGroups.length >= 3) {
    const n = Number.parseInt(rangeGroups[rangeGroups.length - 1].replace(/\D/g, ''), 10)
    parsedTotal = Number.isFinite(n) ? n : null
  }

  // Measured (2026-09-30): the label of this screen was `1 – 50 of 67` in Korean, English, German and Japanese consoles
  // alike. Unlike the label of the query builder, it is not translated. So the separator here tells the **format**, not
  // the locale.
  const rangeLabelSeparator =
    rangeText === null ? 'absent' : rangeText.includes('/') ? 'slash' : /\bof\b/.test(rangeText) ? 'of-word' : 'other'

  /* ------------------------------------------------------------------ Extension load signal */

  // Same as console-probe.mjs (it walks down the chain of delegates that Zone.js wraps; see the 2026-08-27 measurement
  // in that file).
  const findFirexportFlag = (fn) => {
    let cursor = fn

    for (let depth = 0; typeof cursor === 'function' && depth < 8; depth += 1) {
      if (cursor.isModifiedByFirexport === true) {
        return true
      }

      const next = cursor.__zone_symbol__OriginalDelegate

      if (next === cursor) {
        return false
      }

      cursor = next
    }

    return false
  }

  const fetchPatched = typeof fetch === 'function' ? findFirexportFlag(fetch) : 'unreachable'
  const xhrPatched =
    typeof XMLHttpRequest === 'function' ? XMLHttpRequest.prototype.isModifiedByFirexport === true : 'unreachable'

  /* ------------------------------------------------------------------ accounts:query */

  // The response body is not touched (it is the list of end users). entry.name does not leave this function either:
  // only the host and the path are taken out, and the project ID is masked. Measured (2026-09-30, a freshly opened
  // tab): this request goes out twice (one that only counts, and the list), and both were xmlhttprequest.
  let accountsStatus = 'unreachable'
  let sawAccountsHost = false
  let sawAccountsPath = false
  let accountsEntryCount = 0
  let resourceEntryCount = 0
  const accountsInitiatorTypes = []
  const identitytoolkitPaths = []

  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    const entries = performance.getEntriesByType('resource')
    resourceEntryCount = entries.length
    accountsStatus = entries.length === 0 ? 'no-entries' : 'observed'

    for (const entry of entries) {
      let parsed

      try {
        parsed = new URL(entry.name)
      } catch {
        continue
      }

      if (parsed.host.includes('identitytoolkit')) {
        const redacted = redactRpcPath(parsed.pathname)

        if (identitytoolkitPaths.indexOf(redacted) < 0) {
          identitytoolkitPaths.push(redacted)
        }
      }

      const hostMatches = parsed.host === 'identitytoolkit.clients6.google.com'
      // The same expression as ACCOUNTS_QUERY_PATH in auth.interceptor.ts (tenant paths are not accepted).
      const pathMatches = /^\/v1\/projects\/[^/]+\/accounts:query$/.test(parsed.pathname)

      if (hostMatches) {
        sawAccountsHost = true
      }

      if (pathMatches) {
        sawAccountsPath = true
      }

      if (hostMatches && pathMatches) {
        accountsEntryCount += 1

        const initiatorType = entry.initiatorType ?? 'unknown'

        if (accountsInitiatorTypes.indexOf(initiatorType) < 0) {
          accountsInitiatorTypes.push(initiatorType)
        }
      }
    }
  }

  accountsInitiatorTypes.sort()
  identitytoolkitPaths.sort()

  /* ------------------------------------------------------------------ Host CSS variables */

  // If the host is attached, read from the host; otherwise from the place where it would attach (the anchor's parent,
  // `.fire-card-action-bar`). It is the same inheritance chain. Measured (2026-09-30): the names that yield no value
  // here were the same eight as at the h2.title of the query builder.
  const cssAnchor = host ?? (anchor === null ? null : anchor.parentElement)
  const cssProbeAnchor = host !== null ? 'mount-element' : cssAnchor !== null ? 'anchor-parent' : 'none'
  const cssMissingNames = []

  if (cssAnchor !== null) {
    const computed = getComputedStyle(cssAnchor)

    for (const name of names) {
      if (computed.getPropertyValue(name).trim() === '') {
        cssMissingNames.push(name)
      }
    }
  }

  cssMissingNames.sort()

  const colorScheme =
    typeof matchMedia === 'function'
      ? matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : 'unknown'

  /* ------------------------------------------------------------------ Result */

  return {
    contracts: {
      urlGate: {
        hostIsFirebaseConsole: location.host === 'console.firebase.google.com',
        passesProductGate,
        pathTemplate: redactConsolePath(url.pathname, ['project', 'authentication', 'users']),
      },
      anchor: {
        // Must be 1. With 0, Export silently does not appear. With two or more, the product attaches before the first
        // one and says nothing.
        count: anchorEls.length,
        visibility: anchorVisibility,
        // Tells the cases of a 0 anchor apart: if the action bar is still there and only the anchor is 0, the
        // data-test-id is what changed.
        searchBarCount: countOf('user-search-bar'),
      },
      mount: {
        hostCount: hostEls.length,
        // With append: 'before', the **very next sibling** of the host must be the anchor (that is, right after
        // `Add user`; since 2026-10-26 that console button is hidden and our split button is shown just before it. The
        // place of Export is unchanged).
        hostBeforeAnchor: host !== null && anchor !== null && hostNext === anchor,
        shadowRootMode: host === null ? 'no-element' : host.shadowRoot ? 'open' : 'closed',
        // The Firestore app does not attach to this screen (the URL gate separates them). If it starts to, the gates
        // have been mixed up.
        firestoreAppCount: countOf('firexport-firestore-app'),
      },
      table: {
        // The table that scrapAuthUsersTable scrapes. There must be exactly one.
        userTableCount: userTableEls.length,
        // moveTo and waitForPageMove in util.ts watch **the first table of the document**. If another table appears
        // before it, they miss the page change.
        documentTableCount: countOf('table'),
        firstTableIsUsersTable: firstTable !== null && firstTable === userTable,
        firstTbodyIsInUsersTable: firstTbody !== null && userTable !== null && firstTbody.closest('table') === userTable,
        bodyRowCountPositive: rows.length > 0,
        // Six cells: the five that the product scrapes (identifier, providers, created date, last sign-in, UID) and the
        // action cell. The value is every-row/some-rows/none/no-rows.
        cells: {
          identifier: cellCoverage('identifier'),
          providers: cellCoverage('providers'),
          'created-at': cellCoverage('created-at'),
          'last-login': cellCoverage('last-login'),
          uid: cellCoverage('uid'),
          actions: cellCoverage('actions'),
        },
        identifierText,
        // 'no-chips' means "this page has no disabled user". A baseline taken on such a screen does not guard the shape
        // of the badge.
        disabledBadge,
        providerIconPlacement,
        providerIconLabels,
      },
      paginator: {
        rootCount: countOf('mat-paginator'),
        anyPaginatorLikeElement: document.querySelector('[class*="paginator"]') !== null,
        prevButtonCount: countOf('mat-paginator button[aria-label="Previous page"]'),
        nextButtonCount: countOf('mat-paginator button[aria-label="Next page"]'),
        buttonCount: paginatorButtons.length,
        buttonLabelLanguage,
        // A freshly opened tab is on page 1, so prev is disabled (it has aria-disabled). Captured from a tab on another
        // page, it is absent.
        prevAriaDisabledAttr: attrPresence(prevButton, 'aria-disabled'),
        prevDisabledAttr: attrPresence(prevButton, 'disabled'),
      },
      rangeLabel: {
        count: countOf('mat-paginator .mat-mdc-paginator-range-label'),
        anyRangeLabelLike: document.querySelector('mat-paginator [class*="range-label"]') !== null,
        separator: rangeLabelSeparator,
        parses: parsedTotal !== null && Number.isFinite(parsedTotal),
      },
      extension: {
        // decideReport uses this key to recognize "the extension did not load (exit 2)", so the name must be the same
        // as in console-probe.mjs.
        fetchPatched,
        xhrPatched,
        interceptorScriptTag: document.querySelector('script[src$="/interceptor.js"]') !== null,
      },
      accountsQuery: {
        status: accountsStatus,
        sawHost: sawAccountsHost,
        sawPath: sawAccountsPath,
        // The initiatorType of the requests where **both** the host and the path match. Measured: ['xmlhttprequest'].
        // If 'fetch' shows up, auth.interceptor.ts takes a branch that has never once been seen in the real console. If
        // it is [] (while the path was seen), the host has changed, and advanced stops with no_capture.
        initiatorTypes: accountsInitiatorTypes,
      },
      cssVars: {
        probeAnchor: cssProbeAnchor,
        status: cssAnchor === null ? 'no-anchor' : 'probed',
        probedCount: names.length,
        missingNames: cssMissingNames,
      },
    },

    observed: {
      // Not compared. **Row counts, user counts and the numbers of the label are not here either** (see the header
      // comment).
      urlParamNames: paramNames,
      documentLang: document.documentElement.lang,
      colorScheme,
      // absent unless this is the last page, so it moves with the number of users.
      nextAriaDisabledAttr: attrPresence(nextButton, 'aria-disabled'),
      // A whole group of digits is masked as a single # (the number of digits also reveals the size; console-probe.mjs
      // leaves one # per digit).
      rangeLabelShape:
        rangeText === null ? null : rangeText.replace(/\d+(?:[.,    ]\d{3})*/g, '#'),
      paginatorParentTag: paginatorEl?.parentElement?.tagName.toLowerCase() ?? null,
      // The number of requests, not of users. 2 in a freshly opened tab: the one that only counts, and the list.
      accountsQueryEntryCount: accountsEntryCount,
      identitytoolkitPaths,
      resourceEntryCount,
      onLine: typeof navigator === 'undefined' ? null : navigator.onLine,
      // document.title contains the project name. Only the fact that there is one is kept.
      hasDocumentTitle: typeof document.title === 'string' && document.title.length > 0,
      // The page ↔ content bridge keys (authUsersProject, authUsers) and the shape of the response can only be answered
      // by looking at the wire. Tier 1 does not look at the wire.
      bridgeCheck: 'skipped',
    },
  }
}
