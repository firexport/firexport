// The "probe" of the Firebase Console contract snapshot harness.
//
// This file exports **exactly one function, and it must be self-contained**, because the runner serializes it with
// `Function.prototype.toString()` and puts it into the page with CDP `Runtime.evaluate`. toString only gives the source
// text; closures do not come along. If it refers to even one module-scope constant, the harness looks fine but the
// function dies in the page with a ReferenceError. That is why there are no imports, every constant is inside the
// function, and the helpers are inside too.
//
// test/console.probe.test.ts calls the same function **directly** in happy-dom. That is the reason for this structure:
// the CDP transport cannot be proven without a browser, but the logic that judges the contract can.
//
// Rules for the values that go out:
//  - contracts holds only stable values: booleans, counts of chrome elements (UI, not data), enumerated values, and
//    results of regular expressions. Only this is compared with the baseline. There is one criterion: **does the same
//    value come out when it is captured again on a day Google changed nothing?** A value that depends on the OS dark
//    mode, on whether the tab is a collection or a collection_group, or on whether this collection has more than 1000
//    rows is not a contract. With such values in it, a false exit 1 appears two or three times, and after that nobody
//    reads exit 1. That is how this tool dies.
//  - observed holds only what is for diagnosis. Never compared. Values that change with the query, such as the row
//    count, go here.
//  - Neither of them holds **document content, field names, collection names, project/database identifiers, session
//    parameters, response bodies or page HTML.** Whenever it is tempting to keep a string as is, first ask whether it
//    is the maintainer's data or Google's structure.
//  - "Could not check" is not false. Such places get a third value like 'unreachable' / 'skipped' / 'no-*'. Writing
//    false for something that was not seen makes the harness accuse Google wrongly.

/**
 * Runs once inside the console page and reads the whole contract.
 *
 * @param cssVarNames Names of the CSS custom properties that style.scss inherits from the host page. The runner parses
 * style.scss and passes them in (hard-coded, they would silently drift from the stylesheet).
 */
export function probeConsoleContract(cssVarNames) {
  const names = Array.isArray(cssVarNames) ? cssVarNames.slice() : []

  // Replaces the identifiers in a console path with placeholders. If the committed snapshot differed per project, the
  // baseline could not be shared, and above all the project id would stay in the repository. The placeholder
  // replacement comes **before** the literal check: even if a database happens to be named 'data', it is an identifier,
  // not structure.
  const redactConsolePath = (pathname, literals) => {
    // INFO: the `/u/0/` account index prefix comes and goes depending on which account the browser is signed in with.
    // It is not Google's contract but the state of the profile that day. Left in, merely switching accounts would shift
    // the whole pathTemplate and give exit 1 (drift), so it is removed before the comparison.
    const parts = pathname.replace(/^\/u\/\d+(?=\/|$)/, '').split('/')
    const out = []

    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]
      const prev = parts[i - 1]

      if (part === '') {
        out.push(part)
      } else if (prev === 'project' || prev === 'projects') {
        out.push('{project}')
      } else if (prev === 'databases') {
        out.push('{database}')
      } else if (literals.indexOf(part) >= 0) {
        out.push(part)
      } else {
        out.push('{seg}')
      }
    }

    return out.join('/')
  }

  // Google's own RPC path is not data, so it stays as is. The name has to stay for "it changed to X" to be readable.
  // But what follows `projects/` and `databases/` and what is under `documents/` are identifiers and document paths.
  const redactRpcPath = (pathname) => {
    const parts = pathname.split('/')
    const out = []

    for (let i = 0; i < parts.length; i += 1) {
      const prev = parts[i - 1]

      if (prev === 'projects' || prev === 'project') {
        out.push('{project}')
      } else if (prev === 'databases') {
        out.push('{database}')
      } else {
        out.push(parts[i])
      }
    }

    const cut = out.indexOf('documents')

    if (cut >= 0 && out.length > cut + 1) {
      out.length = cut + 1
      out.push('{path}')
    }

    return out.join('/')
  }

  // In some environments innerText is not a string, and a plain .trim() would throw. The product code (`scrapTable` in
  // util.ts) just uses innerText, but if the probe throws, the whole snapshot is lost, so it is guarded only here.
  const readText = (el) => (el && typeof el.innerText === 'string' ? el.innerText.trim() : '')

  const countOf = (selector) => document.querySelectorAll(selector).length

  /* ------------------------------------------------------------------ URL gate */

  const url = new URL(location.href)
  const segments = url.pathname.split('/')
  const requiredSegments = ['project', 'firestore', 'databases', 'data']

  // Uses the expression of the product code (readDataTabGate in checkAndRender.tsx) **as is**, down to the property
  // that includes does not look at the order (a known bug). With a "corrected" check here, the harness would test a
  // gate that does not exist instead of the one that really runs.
  const allSegmentsPresent = requiredSegments.every((requiredPathSegment) => segments.includes(requiredPathSegment))

  // What the gate **should have looked at**. If only this one goes red, read it as "not renamed but reordered".
  let orderCursor = -1
  let segmentsInExpectedOrder = true

  for (const requiredPathSegment of requiredSegments) {
    const at = segments.indexOf(requiredPathSegment, orderCursor + 1)

    if (at < 0) {
      segmentsInExpectedOrder = false
      break
    }

    orderCursor = at
  }

  // The **list** of parameters is not a contract. A tab opened with a query differs from one opened without, and it
  // moves as soon as Google adds a parameter of its own. Two or three exit 1s of that kind and people start ignoring
  // exit 1, and that is the moment this tool dies. The list goes to observed, and only **the presence** of the names
  // the product code really reads (scopeType/scopeName/query) stays in contracts.
  const paramNames = []

  for (const key of url.searchParams.keys()) {
    if (paramNames.indexOf(key) < 0) {
      paramNames.push(key)
    }
  }

  paramNames.sort()

  // This value is not a contract either but **what is being looked at right now**. Capture on a collection tab and
  // again on a collection_group tab, and a drift appears although Google changed nothing. It goes to observed.
  const scopeTypeRaw = url.searchParams.get('scopeType')
  const scopeTypeValue =
    scopeTypeRaw === null
      ? 'absent'
      : scopeTypeRaw === 'collection' || scopeTypeRaw === 'collection_group'
        ? scopeTypeRaw
        : 'other'

  /* ------------------------------------------------------------------ Mount anchor */

  const titleEls = document.querySelectorAll('h2.title')
  const firstTitle = titleEls[0] ?? null
  const mountEls = document.querySelectorAll('firexport-firestore-app')
  const firstMount = mountEls[0] ?? null

  // The count alone cannot tell "missing" from "present but not visible". The first means Google removed it; the second
  // means the extension attaches somewhere invisible. They ask different things of the user.
  const titleVisibility = firstTitle === null ? 'absent' : firstTitle.getClientRects().length > 0 ? 'visible' : 'hidden'

  /* ------------------------------------------------------------------ Paginator */

  const paginatorButtons = document.querySelectorAll('mat-paginator button')
  const prevButton = document.querySelector('mat-paginator button[aria-label="Previous page"]')
  const nextButton = document.querySelector('mat-paginator button[aria-label="Next page"]')

  // This is the required "discriminator". prev/next can become 0 for two reasons with the same symptom.
  //  (a) Google rebuilt the paginator            → a real contract change
  //  (b) the console UI language is not English  → the extension is fine and this run is invalid
  // The two can only be told apart by recording separately how many buttons there are and whether their labels are
  // English.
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

  // checkMovableTo in util.ts reads the **absence** of aria-disabled as "may be clicked". If Angular Material switches
  // to a plain disabled, STEP1 clicks a dead button, the page move times out, and the export fails. So this looks at
  // whether the attribute is attached, not at its value (the value changes with the current page, so it cannot be
  // compared).
  const attrPresence = (el, attribute) =>
    el === null ? 'no-button' : el.hasAttribute(attribute) ? 'present' : 'absent'

  /* ------------------------------------------------------------------ Table */

  const tableEls = document.querySelectorAll('table')
  const firstTable = tableEls[0] ?? null
  const headerCells = firstTable === null ? [] : Array.from(firstTable.querySelectorAll('th'))
  const headerTexts = headerCells.map(readText)
  const bodyRows = firstTable === null ? [] : Array.from(firstTable.querySelectorAll('tbody tr'))

  let everyBodyRowHasAtLeastOneTd = bodyRows.length > 0

  for (const row of bodyRows) {
    if (row.querySelectorAll('td').length === 0) {
      everyBodyRowHasAtLeastOneTd = false
      break
    }
  }

  let allHeaderInnerTextNonEmpty = headerCells.length > 0

  for (const text of headerTexts) {
    if (text === '') {
      allHeaderInnerTextNonEmpty = false
      break
    }
  }

  // Since 2026-09-23 scrapTable reads **column names from the textContent of the th** and strips just the one template
  // space that the console puts on each side (readHeaderNames in util.ts). The reason is the same as for the Document
  // ID cell: innerText removes the leading and trailing spaces of the name itself and collapses consecutive spaces, so
  // such a field would never match the key of the cached document.
  //
  // So **this shape is the contract.** The product does not blindly trust the stripping: it measures again for every
  // table and falls back to innerText.trim() if the shape is not there, so the export does not go wrong even if the
  // shape changes. But names with spaces would silently stop matching again, and then this value says why.
  //
  // What is kept here is **only the shape of the spaces.** Header text is the user's field names, so it is never kept.
  // A column whose name itself has leading or trailing spaces deviates from this shape, but that is not Google's
  // contract but the data of that collection. So the template is decided by majority, and the number of deviations goes
  // to observed.
  let headerPaddedCount = 0
  let headerBareCount = 0
  let headerOtherCount = 0

  for (const cell of headerCells) {
    const raw = typeof cell.textContent === 'string' ? cell.textContent : ''
    const core = raw.trim()

    // Headers that cannot be measured are not counted: an empty header, or one whose textContent contains something
    // that innerText does not (such as icon text). On such a table the product code does not strip either but falls
    // back.
    if (core === '' || readText(cell) !== core) {
      continue
    }

    if (raw === ` ${core} `) {
      headerPaddedCount += 1
    } else if (raw === core) {
      headerBareCount += 1
    } else {
      headerOtherCount += 1
    }
  }

  const headerMeasurableCount = headerPaddedCount + headerBareCount + headerOtherCount
  let headerTextPadding = 'no-headers'

  if (headerCells.length > 0) {
    if (headerMeasurableCount === 0) {
      headerTextPadding = 'unmeasurable'
    } else if (headerPaddedCount * 2 > headerMeasurableCount) {
      headerTextPadding = 'one-space'
    } else if (headerBareCount * 2 > headerMeasurableCount) {
      headerTextPadding = 'none'
    } else {
      headerTextPadding = 'mixed'
    }
  }

  // The two shapes by which scrapTable in util.ts decides "this cell is a subcollection, skip it". They can
  // legitimately be false depending on what the query returned, so they are **only in observed**. To move them up to
  // contracts, the documentation would have to state that the URL the harness uses is a collection that always has both
  // shapes.
  let anyCellIsSingleCommentNode = false
  let anyCellContainsButton = false

  for (const row of bodyRows) {
    for (const cell of row.querySelectorAll('td')) {
      if (cell.childNodes.length === 1 && cell.childNodes[0]?.nodeType === Node.COMMENT_NODE) {
        anyCellIsSingleCommentNode = true
      }

      if (cell.querySelector('button') !== null) {
        anyCellContainsButton = true
      }
    }
  }

  const firstTbody = document.querySelector('table tbody')

  /* ------------------------------------------------------------------ Range label */

  const rangeEl = document.querySelector('mat-paginator .mat-mdc-paginator-range-label')
  const rangeText = rangeEl === null ? null : readText(rangeEl)

  // Reimplements readQueryResultCount (util.ts) **as is**. That there is a label and that the product code can read
  // that label are two different facts. If the two implementations diverge, this probe lies, so when you change the
  // parsing in util.ts, change it here too.
  //
  // Before 2026-09-06 it read what follows `/`, so only ko and ja gave a value. Now it reads the last group of digits.
  // With fewer than three groups the label has no place for a total, so it is null.
  const rangeGroups = rangeText === null ? null : rangeText.match(/\d+(?:[.,\u00a0\u202f\u2009 ]\d{3})*/g)

  let parsedTotal = null

  if (rangeGroups !== null && rangeGroups.length >= 3) {
    const n = Number.parseInt(rangeGroups[rangeGroups.length - 1].replace(/\D/g, ''), 10)
    parsedTotal = Number.isFinite(n) ? n : null
  }

  // The separator no longer decides the parsing. It is kept anyway: it is the value that reveals through the baseline
  // diff that Google changed the label format, and it also shows which locale the screen is in.
  const rangeLabelSeparator =
    rangeText === null ? 'absent' : rangeText.includes('/') ? 'slash' : /\bof\b/.test(rangeText) ? 'of-word' : 'other'

  // Looks only at the group of the total. It used to look at what follows the last `/`, but in locales without a slash
  // the whole label became the tail, and the separators of the start value were counted too.
  const rangeTail = rangeGroups === null || rangeGroups.length === 0 ? '' : rangeGroups[rangeGroups.length - 1]

  /* ------------------------------------------------------------------ Extension load signal */

  // True only in the MAIN world. The isolated world of a content script has a window.fetch of its own, so reading it
  // there always gives false, which means "looked at the wrong world", not "there is no extension". The runner passes
  // no contextId, so it runs in the default (main) world.
  //
  // **Looking only at the outermost function is not enough.** The console is Angular, and Zone.js patches window.fetch.
  // If our interceptor attaches first, Zone wraps it and our function moves one layer down, to
  // __zone_symbol__OriginalDelegate: the interception is still alive, only the flag is out of sight. Measured
  // 2026-08-27: window.fetch.isModifiedByFirexport was undefined while
  // window.fetch.__zone_symbol__OriginalDelegate.isModifiedByFirexport was true. Who patches last is a race of load
  // order, so this false negative is **intermittent**. The true in the baseline is there because we happened to be last
  // that time, not because that is the normal case. So it walks down the chain of delegates to find the flag. The depth
  // is limited (against cycles and self-references).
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

  /* ------------------------------------------------------------------ Listen/channel */

  // The response body is not touched. entry.name (the full URL) does not leave its variable either: gsessionid / SID /
  // RID / AID / zx / ci / TYPE are all in it. It is parsed, only host and pathname are used, and the rest is thrown
  // away.
  let listenStatus = 'unreachable'
  let sawListenHost = false
  let sawListenPath = false
  let listenXhrCount = 0
  let resourceEntryCount = 0
  const listenInitiatorTypes = []
  const firestoreHosts = []
  const firestorePaths = []

  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    const entries = performance.getEntriesByType('resource')
    resourceEntryCount = entries.length
    listenStatus = entries.length === 0 ? 'no-entries' : 'observed'

    for (const entry of entries) {
      let parsed

      try {
        parsed = new URL(entry.name)
      } catch {
        continue
      }

      const isFirestoreHost = parsed.host.includes('firestore')

      if (isFirestoreHost) {
        if (firestoreHosts.indexOf(parsed.host) < 0) {
          firestoreHosts.push(parsed.host)
        }

        const redacted = redactRpcPath(parsed.pathname)

        if (firestorePaths.indexOf(redacted) < 0) {
          firestorePaths.push(redacted)
        }
      }

      const hostMatches = parsed.host === 'firestore.clients6.google.com'
      const pathMatches = parsed.pathname === '/google.firestore.v1.Firestore/Listen/channel'

      if (hostMatches) {
        sawListenHost = true
      }

      if (pathMatches) {
        sawListenPath = true
      }

      if (hostMatches && pathMatches) {
        const initiatorType = entry.initiatorType ?? 'unknown'

        if (listenInitiatorTypes.indexOf(initiatorType) < 0) {
          listenInitiatorTypes.push(initiatorType)
        }

        if (initiatorType === 'xmlhttprequest') {
          listenXhrCount += 1
        }
      }
    }
  }

  listenInitiatorTypes.sort()
  firestoreHosts.sort()
  firestorePaths.sort()

  /* ------------------------------------------------------------------ Host CSS variables */

  // Not read from :root. createShadowRootUi attaches with anchor: 'h2.title', append: 'after', so the shadow host is a
  // **sibling** of h2.title and inherits from h2.title.parentElement. Names like --mat-* / --__-structure__* may be
  // declared on a container in between rather than on :root, so reading from :root would turn all 43 red on a healthy
  // console.
  const cssAnchor = firstMount ?? (firstTitle === null ? null : firstTitle.parentElement)
  const cssProbeAnchor = firstMount !== null ? 'mount-element' : cssAnchor !== null ? 'title-parent' : 'none'

  const cssMissingNames = []

  if (cssAnchor !== null) {
    const computed = getComputedStyle(cssAnchor)

    for (const name of names) {
      // Only "is it defined" is kept, not the value. The values are colors, fonts and shadows that Google keeps
      // adjusting and that differ between light and dark, so with committed values the baseline would go red at every
      // Material release.
      if (computed.getPropertyValue(name).trim() === '') {
        cssMissingNames.push(name)
      }
    }
  }

  cssMissingNames.sort()

  let anchorHasThemeAttr = false

  if (cssAnchor !== null && typeof cssAnchor.getAttributeNames === 'function') {
    for (const attributeName of cssAnchor.getAttributeNames()) {
      if (attributeName.includes('theme')) {
        anchorHasThemeAttr = true
        break
      }
    }
  }

  // A single OS dark mode switch flips it. In contracts, a snapshot taken at night would become "Google changed
  // something". It is useful for diagnosis (the missing CSS variables may differ per theme), so it stays in observed.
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
        allSegmentsPresent,
        segmentsInExpectedOrder,
        pathTemplate: redactConsolePath(url.pathname, requiredSegments),
        viewParamIsQueryView: url.searchParams.get('view') === 'query-view',
        // These three are **one name each**, not a list. They are the three names that useApp.tsx really reads, and all
        // three are always on a query view URL. They do not move when Google adds an unrelated parameter, and if one
        // becomes false, the product code really has fallen back to its default.
        hasScopeTypeParam: url.searchParams.has('scopeType'),
        hasScopeNameParam: url.searchParams.has('scopeName'),
        hasQueryParam: url.searchParams.has('query'),
      },
      mount: {
        titleAnchorCount: titleEls.length,
        titleVisibility,
        customElementCount: mountEls.length,
        // The count alone does not catch "attached in the wrong place". With append: 'after', the previous sibling of
        // the mount node must be h2.title.
        mountedAfterTitle:
          firstMount !== null && firstTitle !== null && firstMount.previousElementSibling === firstTitle,
        // WXT's contract, not Google's. If it changes to closed, every inner probe after it starts giving false, which
        // looks as if the console were broken.
        shadowRootMode: firstMount === null ? 'no-element' : firstMount.shadowRoot ? 'open' : 'closed',
      },
      paginator: {
        rootCount: countOf('mat-paginator'),
        // When it is 0, tells "Material renamed the element" from "this screen has no paginator".
        anyPaginatorLikeElement: document.querySelector('[class*="paginator"]') !== null,
        prevButtonCount: countOf('mat-paginator button[aria-label="Previous page"]'),
        nextButtonCount: countOf('mat-paginator button[aria-label="Next page"]'),
        buttonCount: paginatorButtons.length,
        buttonLabelLanguage,
        // Measured (2026-08-26, Chrome 151): Material adds aria-disabled **only when disabled**. On the first page prev
        // is present and next is absent. So only prev is compared: its being present is the evidence that "the
        // aria-disabled that util.ts reads is still there", and it is stable as long as the snapshot is taken on the
        // first page. next flips depending on whether the collection has a single page, so it was moved to observed.
        prevAriaDisabledAttr: attrPresence(prevButton, 'aria-disabled'),
        // If aria-disabled disappears and this one appears, that names exactly which Material migration it is.
        prevDisabledAttr: attrPresence(prevButton, 'disabled'),
      },
      table: {
        // scrapTable scrapes the **first** table of the document. If even one other table appears before it, a
        // plausible but wrong file goes out without an error.
        count: tableEls.length,
        tbodyCount: countOf('table tbody'),
        // If the first table has no tbody, the 'table tbody' selector silently moves on to a later table.
        tbodyIsInFirstTable: firstTbody !== null && firstTable !== null && firstTbody.closest('table') === firstTable,
        headerCellCountPositive: headerCells.length > 0,
        // Tells "the header was hidden" from "a column was renamed". Header **text** is the user's field names, so it
        // is never kept.
        allHeaderInnerTextNonEmpty,
        // Measured (2026-09-23, Chrome 153.0.8010.53, Korean console, `bigcoll` with 3 columns): the textContent of a
        // th is `' ' + name + ' '` and its only child is a single text node (the same shape as the Document ID cell of
        // a td). scrapTable strips that one space from each side to read the column name. If this changes to 'none' or
        // 'mixed', the product code falls back to innerText.trim(), and field names with spaces stop matching again.
        headerTextPadding,
        // The literal that bears the most weight in this repository. Without it the read key is built as
        // '/users/undefined'.
        hasDocumentIdHeader: headerTexts.indexOf('Document ID') >= 0,
        documentIdIsFirstHeader: headerTexts[0] === 'Document ID',
        bodyRowCountPositive: bodyRows.length > 0,
        everyBodyRowHasAtLeastOneTd,
      },
      rangeLabel: {
        count: countOf('mat-paginator .mat-mdc-paginator-range-label'),
        // Tells the case where Material only renamed the class (the element is still there) from the case where the
        // label is gone altogether.
        anyRangeLabelLike: document.querySelector('mat-paginator [class*="range-label"]') !== null,
        separator: rangeLabelSeparator,
        parses: parsedTotal !== null && Number.isFinite(parsedTotal),
      },
      extension: {
        // All three ask "did the extension load in this tab". Red here is not Google's doing: it is what you see when
        // web-ext swallowed an Extensions.loadUnpacked failure and restarted with --load-extension. The runner explains
        // this separately.
        fetchPatched,
        xhrPatched,
        interceptorScriptTag: document.querySelector('script[src$="/interceptor.js"]') !== null,
      },
      listen: {
        // One of 'unreachable' / 'no-entries' / 'observed'. Writing false when not a single request was seen would be
        // the false report "Google changed the host".
        status: listenStatus,
        sawListenHost,
        sawListenPath,
        initiatorTypes: listenInitiatorTypes,
        // According to the 2026-08-24 measurement it is always 0. The moment it stops being 0 is the red light most
        // worth acting on in this snapshot: it means the console moved to the XHR path, which has never been tested.
        xhrCount: listenXhrCount,
      },
      cssVars: {
        probeAnchor: cssProbeAnchor,
        status: cssAnchor === null ? 'no-anchor' : 'probed',
        probedCount: names.length,
        // With 43 separate keys the diff would be unreadable. As one array whose normal value is [], a single renamed
        // variable changes exactly one line, and that line names the culprit.
        missingNames: cssMissingNames,
        // Not the value but **whether an attribute with theme in its name is attached**. It does not move when the
        // value changes between light and dark (if it moves, the console's theme hook is gone).
        anchorHasThemeAttr,
      },
    },

    observed: {
      // The values here are not compared with the baseline. If they were, every change of query would give a drift, and
      // once people start ignoring exit 1, this tool is dead.
      //
      // The four below used to be in contracts. They were moved because all of them follow **the environment or the
      // query**, not Google's contract: they depend on whether the tab is a collection or a collection_group, whether
      // the OS is in dark mode, and whether this collection has more than 1000 rows. They are still useful for
      // diagnosis.
      urlParamNames: paramNames,
      urlScopeTypeValue: scopeTypeValue,
      // Follows the account language. The actual contract, "are the aria-labels still English", is checked by
      // buttonLabelLanguage above. Measured (2026-08-26): even with the console UI in Korean (lang=ko), the paginator
      // aria-labels were still English.
      documentLang: document.documentElement.lang,
      // absent unless this is the last page. That is, it moves with the size of the collection.
      nextAriaDisabledAttr: attrPresence(nextButton, 'aria-disabled'),
      // Whether the tail of the label contains /\d,\d/. Legitimately false in a collection with fewer than 1000 rows.
      rangeLabelUsesThousandsSeparator: /\d,\d/.test(rangeTail),
      colorScheme,
      headerCellCount: headerCells.length,
      // The number of headers that deviate from the template shape. **This is not Google's contract but the data of
      // this collection**: it catches fields whose name itself has leading or trailing spaces (like `"suspended "` in
      // the seed). If it is not 0, the collection has such a field; it does not mean the console changed.
      headerTextPaddingOutliers: headerOtherCount,
      bodyRowCount: bodyRows.length,
      // The original label text ("1 - 50 / 3000") is not kept, because the numbers are the size of the data. Keeping
      // only the shape with the digits masked as # makes a format change visible without leaking the values.
      rangeLabelShape: rangeText === null ? null : rangeText.replace(/\d/g, '#'),
      // The tag of the anchor's parent. The names of the custom elements Google generates change often and have nothing
      // to do with the contract, so the first baseline does not compare it. If two healthy runs give the same value, it
      // will be promoted then.
      anchorParentTag: firstTitle?.parentElement?.tagName.toLowerCase() ?? null,
      // The value depends on which page is being looked at. Only whether the attribute is attached is in contracts.
      prevAriaDisabledValue: prevButton === null ? null : prevButton.getAttribute('aria-disabled'),
      nextAriaDisabledValue: nextButton === null ? null : nextButton.getAttribute('aria-disabled'),
      anyCellIsSingleCommentNode,
      anyCellContainsButton,
      resourceEntryCount,
      firestoreHosts,
      firestorePaths,
      onLine: typeof navigator === 'undefined' ? null : navigator.onLine,
      // document.title contains the project name. Only the fact that there is one is kept.
      hasDocumentTitle: typeof document.title === 'string' && document.title.length > 0,
      // The oldest open question (do the read key and the write key of a collection_group match) can only be answered
      // by looking at the wire. Tier 1 does not look at the wire. What could not be done is not written down as a pass.
      readKeyCrossCheck: 'skipped',
    },
  }
}
