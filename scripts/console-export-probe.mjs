// The probes that Tier 2 (export verification) runs inside the page.
//
// This file is separate from the runner for **exactly the same** reason that console-probe.mjs is separate from
// console-snapshot.mjs. The probes have to be run against a DOM in happy-dom, and next to the runner that test would
// drag in the whole CDP transport. From here, test/console.export.test.ts can call them **directly** in happy-dom, and
// it does.
// (The runner itself can be imported by now: its entry point is behind the isEntrypoint gate. The probes still do not
// move back, because the reason above still holds.)
//
// Every function here **must be self-contained**, because the runner serializes it with Function.prototype.toString()
// and puts it into the page with CDP Runtime.evaluate. toString only gives the source text; closures do not come along.
// If a function refers to even one module-scope constant, the harness looks fine but the function dies in the page with
// a ReferenceError. That is why there are no imports, and every constant and helper is inside its function.
//
// The rules for the values that go out are those of the header comment of console-probe.mjs. In particular, **cell text
// does not leave the page**: the collection_group probe takes only a few booleans per cell, rolls them up inside the
// page and returns a single enumerated value. The exception is th text. It is needed to check the header subsequence,
// so it is received, but it **never goes to stdout** (the report uses indexes).
//
// Biome does not process this file (.mjs is outside files.includes). Match the style by hand.

//
// All of them are self-contained. They must not capture anything from the outer scope: they are serialized with
// toString, so closures do not come along (the same rule as console-probe.mjs).

/**
 * The preflight before the click. What it returns is the whole statement of this run's scope.
 *
 * scrapableRowCount **reimplements as is** the discard rules of scrapTable in util.ts. When you change util.ts, change
 * it here too. If they diverge, that is itself a finding (the same approach as Tier 1's reimplementation of
 * readQueryResultCount).
 */
export function firexportPreflightProbe() {
  const host = document.querySelector('firexport-firestore-app')

  if (host === null) {
    return { status: 'no-host' }
  }

  const root = host.shadowRoot

  if (!root) {
    return { status: 'closed-shadow' }
  }

  const norm = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim()
  const buttons = Array.from(root.querySelectorAll('button'))
  const buttonTexts = buttons.map(norm)
  const wrapper = root.querySelector('.wrapper')

  // Start of the scrapTable reimplementation -------------------------------------------------
  const table = document.querySelector('table')

  // **Reimplements as is** readHeaderNames of util.ts (2026-09-23). A column name is the textContent of the th with
  // just one template space stripped from each side, and on a table where that shape is broken it falls back to
  // innerText.trim(). If this diverges, the harness lies: headerTexts is what verify **compares directly with the CSV
  // header** (header.subsequence), so a single field name with a space in it would show a perfectly good file as FAIL.
  const headerCells = table ? Array.from(table.querySelectorAll('th')) : []
  const headerRaws = headerCells.map((th) => (typeof th.textContent === 'string' ? th.textContent : ''))
  const headerInnerTexts = headerCells.map((th) => th.innerText.trim())
  const collapseSpaces = (text) => text.replace(/\s+/g, ' ').trim()
  const unpad = (raw) =>
    raw.length >= 2 && raw.charAt(0) === ' ' && raw.charAt(raw.length - 1) === ' ' ? raw.slice(1, -1) : raw

  let headerMeasurable = 0
  let headerIntact = 0
  let headerPaddingIntact = true

  for (let i = 0; i < headerRaws.length; i += 1) {
    const raw = headerRaws[i]

    if (collapseSpaces(unpad(raw)) !== collapseSpaces(headerInnerTexts[i] || '')) {
      headerPaddingIntact = false
      break
    }

    const core = raw.trim()

    if (core === '') {
      continue
    }

    headerMeasurable += 1

    if (raw === ` ${core} `) {
      headerIntact += 1
    }
  }

  if (headerPaddingIntact) {
    headerPaddingIntact = headerMeasurable > 0 && headerIntact * 2 >= headerMeasurable
  }

  const headerTexts = headerPaddingIntact ? headerRaws.map(unpad) : headerInnerTexts
  let scrapableRowCount = 0
  let lastRowKeyCount = -1
  let lastRowOnlyDocumentId = false

  if (table) {
    const rowEls = Array.from(table.querySelectorAll('tbody tr'))

    for (const rowEl of rowEls) {
      const cells = Array.from(rowEl.querySelectorAll('td'))
      const keys = []
      let hasContent = false

      for (let i = 0; i < cells.length; i += 1) {
        const cell = cells[i]

        // Skips subcollection cells and cells that contain a button.
        if (
          (cell.childNodes.length === 1 && cell.childNodes[0] && cell.childNodes[0].nodeType === 8) ||
          cell.querySelector('button') !== null
        ) {
          continue
        }

        // A column with no header or an empty name has no name to export under, so it is skipped.
        if (!headerTexts[i]) {
          continue
        }

        keys.push(headerTexts[i])
        // detect/parse are not reimplemented. The discard rule only needs "is the raw cell text empty", and the
        // original (scrapTable in util.ts) also looks at the raw text, not the parsed value. The point is to look at
        // the same thing.
        if (cell.innerText.trim() !== '') {
          hasContent = true
        }
      }

      // A row where no cell contributes is discarded here too: hasContent stays false.
      if (!hasContent) {
        continue
      }

      scrapableRowCount += 1
      lastRowKeyCount = keys.length
      lastRowOnlyDocumentId = keys.length === 1 && keys[0] === 'Document ID'
    }

    // If a single row is empty or has nothing but a Document ID, the whole thing is discarded.
    if (scrapableRowCount === 1 && (lastRowKeyCount === 0 || lastRowOnlyDocumentId)) {
      scrapableRowCount = 0
    }
  }
  // End of the scrapTable reimplementation ---------------------------------------------------

  const labelEl = document.querySelector('mat-paginator .mat-mdc-paginator-range-label')
  const label = labelEl ? labelEl.textContent.trim() : null
  // **The same rule** as readQueryResultCount in util.ts. The last group of digits is the total, and with fewer than
  // three groups the label has no place for a total, so it is null. (Before 2026-09-06 it read what follows `/`, so
  // only ko and ja gave a value.) If the implementations in the three places diverge, Tier 2 lies.
  const labelGroups = label === null ? null : label.match(/\d+(?:[.,\u00a0\u202f\u2009 ]\d{3})*/g)
  let labelTotal = null

  if (labelGroups !== null && labelGroups.length >= 3) {
    const n = Number.parseInt(labelGroups[labelGroups.length - 1].replace(/\D/g, ''), 10)
    labelTotal = Number.isFinite(n) ? n : null
  }

  const prevButton = document.querySelector('mat-paginator button[aria-label="Previous page"]')
  const nextButton = document.querySelector('mat-paginator button[aria-label="Next page"]')

  return {
    status: 'ok',
    buttonCount: buttons.length,
    buttonTexts,
    // With a license, firestore/App.tsx puts a plan line (`[data-item="plan"]`, 2026-10-01) where `🚀 Upgrade` is in
    // the more menu, and the wrapper's title becomes 'Powered by Firexport Pro' (it differs per language, but all nine
    // languages contain 'Firexport Pro'; builds before the plan was renamed on 2026-11-23 have 'Powered by Advanced
    // Firexport', with 'Advanced' in all nine languages). It is drawn by ui/ExportButton.tsx. The plan line does not
    // depend on the language, so it is the main signal of the three. The menu is in the DOM even when it is closed.
    // `wrapperTitleAdvanced` keeps its old name, because the runner and the tests read it by that name.
    planLine: root.querySelector('.dropdown [data-item="plan"]') !== null,
    // Builds before 2026-10-01 added ✨ after the label of the left half instead of a plan line. Kept so that browsers
    // running an old build are filtered out too.
    licensedLabel: buttonTexts.some((t) => t.indexOf('✨') >= 0),
    wrapperTitleAdvanced:
      wrapper !== null &&
      ((wrapper.getAttribute('title') || '').indexOf('Firexport Pro') >= 0 ||
        (wrapper.getAttribute('title') || '').indexOf('Advanced') >= 0),
    // The number of export settings that are on (2026-09-23; JSON Lines since 2026-10-08, a `jsonLines` tag on the JSON
    // item). It counts the tags next to `Export to CSV` and `Export to JSON` in the more menu (`.tag[data-option]` in
    // ui/ExportButton.tsx) by name, because the path tag is on both items and counting elements would give two. The
    // menu is in the DOM even when it is closed. If it is not 0, the runner does not click: this harness only checks
    // files made with the settings off.
    exportOptionsOn: new Set(
      Array.from(root.querySelectorAll('.dropdown .tag[data-option]')).map((tag) => tag.getAttribute('data-option')),
    ).size,
    overlayActive: root.querySelector('.background.active') !== null,
    headerTexts,
    scrapableRowCount,
    rangeLabel: label,
    labelTotal,
    // If prev is aria-disabled and next is aria-disabled too, there is only one page.
    singlePage:
      prevButton !== null &&
      nextButton !== null &&
      prevButton.getAttribute('aria-disabled') === 'true' &&
      nextButton.getAttribute('aria-disabled') === 'true',
    prevAriaDisabled: prevButton === null ? null : prevButton.getAttribute('aria-disabled'),
    // Uses the same names as the progress probe, so that the console.usableAfter check sees the same shape whichever of
    // the two consoleAfter comes from. Otherwise a false red would appear on the fallback path only.
    prevButton: prevButton !== null,
    nextButton: nextButton !== null,
    // Whether the starting screen is page 1. The header subsequence check only holds under this condition: in this
    // console the set of columns can differ per page, so comparing with the th of another page gives a groundless red.
    firstPage: prevButton !== null && prevButton.getAttribute('aria-disabled') === 'true',
    rowCount: document.querySelectorAll('table tbody tr').length,
    scopeType: new URL(location.href).searchParams.get('scopeType'),
  }
}

/**
 * Finds the Export control and clicks it.
 *
 * **It uses el.click(), not Input.dispatchMouseEvent.** The deciding reason is that div.dropdown-wrapper is
 * display:none while it is closed (`.dropdown-wrapper` in style.scss; it only opens when ExportButton.tsx adds `.open`
 * on mouseenter). A click by coordinates would first have to create the hover, wait for the layout to settle and get
 * the coordinates with getBoundingClientRect, but while it is display:none those values are all 0, so there are no
 * coordinates at all. Calling the element we already hold is also safer in that there is **no way at all to click the
 * wrong button**.
 *
 * **The price is the biggest coverage hole of this tool.** el.click() is isTrusted:false and does no hit testing. So
 * all of the following are missed: a regression where the dropdown no longer opens on hover, a regression where the
 * button is covered or becomes pointer-events:none, the re-entry protection of the .background.active overlay, and a
 * button pushed out of the viewport where the user cannot find it. In other words, Tier 2 proves "the handler and the
 * pipeline behind it are alive", not "a person can click that button". (That half is already covered by
 * mount.mountedAfterTitle / titleVisibility of Tier 1.)
 *
 * elementFromPoint is read **for diagnosis only**. It is not a gate: as a gate it would be one more check that has
 * never been run without a browser, and since the click itself does not use coordinates, the gate would have nothing to
 * protect.
 */
export function firexportClickExport(format) {
  const host = document.querySelector('firexport-firestore-app')

  if (host === null) {
    return { status: 'no-host' }
  }

  const root = host.shadowRoot

  if (!root) {
    return { status: 'closed-shadow' }
  }

  const norm = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim()
  const buttons = Array.from(root.querySelectorAll('button'))
  const texts = buttons.map(norm)

  let target = null
  let matchedBy = null

  if (format === 'csv') {
    // For csv the main button itself is onExport({format:'csv'}). There is no reason to open the dropdown.
    target = root.querySelector('button.primary.export')

    if (target) {
      matchedBy = 'class'
    } else {
      // Fallback: a button that starts with Export but is not 'Export to …'. It also catches 'Export ✨' of old builds.
      // 'Settings' in the more menu (2026-09-23) does not start with Export, so it does not match. If it is ever
      // renamed to 'Export …', exclude it here.
      target = buttons.find((b) => /^Export(\s|$)/.test(norm(b)) && !/^Export to /.test(norm(b))) || null

      if (target) {
        matchedBy = 'text'
      }
    }
  } else {
    // The item is found by `data-item` (2026-09-27). The label text follows the console's language (utils/i18n), so it
    // is no longer a contract: in a Korean console "Export to JSON" is in Korean. For old builds without `data-item`,
    // it looks once more by the English text.
    target = root.querySelector('.dropdown button.secondary[data-item="export-json"]')

    if (target) {
      matchedBy = 'data-item'
    } else {
      target = buttons.find((b) => norm(b) === 'Export to JSON') || null

      if (target) {
        matchedBy = 'text'
      }
    }
  }

  const before = {
    buttonCount: buttons.length,
    buttonTexts: texts,
    overlayActive: root.querySelector('.background.active') !== null,
  }

  if (target === null) {
    return { status: 'not-found', before }
  }

  if (target.disabled) {
    return { status: 'disabled', matchedBy, before }
  }

  // A hit test for diagnosis. Because of shadow retargeting, both open and closed yield the host.
  let topElementIsOurHost = null
  const rect = target.getBoundingClientRect()

  if (rect.width > 0 && rect.height > 0) {
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    topElementIsOurHost = top === host
  }

  target.click()

  return { status: 'clicked', matchedBy, before, topElementIsOurHost }
}

/** The progress fingerprint. Any change in it resets the stall timer. overlayActive is not a progress signal. */
export function firexportProgressProbe() {
  const host = document.querySelector('firexport-firestore-app')
  const root = host ? host.shadowRoot : null
  const label = document.querySelector('mat-paginator .mat-mdc-paginator-range-label')
  const prevButton = document.querySelector('mat-paginator button[aria-label="Previous page"]')
  const nextButton = document.querySelector('mat-paginator button[aria-label="Next page"]')

  return {
    overlayActive: root ? root.querySelector('.background.active') !== null : null,
    range: label ? label.textContent.trim() : null,
    rowCount: document.querySelectorAll('table tbody tr').length,
    prevButton: prevButton !== null,
    nextButton: nextButton !== null,
    rangeLabel: label !== null,
  }
}

/**
 * What the Document ID column looks like in the collection_group scope.
 *
 * **Cell text does not leave the page.** Only three booleans are taken per cell and rolled up inside the page. This is
 * a finding, not a verdict (PASS/FAIL): if a mismatch is confirmed, Tier 2 has not failed; an open question has got its
 * first answer.
 */
export function firexportCollectionGroupProbe() {
  const scopeType = new URL(location.href).searchParams.get('scopeType')

  if (scopeType !== 'collection_group') {
    return { answer: 'not-answerable-from-this-tab', scopeType }
  }

  const table = document.querySelector('table')

  if (!table) {
    return { answer: 'no-table', scopeType }
  }

  const headers = Array.from(table.querySelectorAll('th')).map((th) => th.innerText.trim())
  const index = headers.indexOf('Document ID')

  if (index < 0) {
    return { answer: 'no-document-id-column', scopeType }
  }

  let slashPrefixed = 0
  let bare = 0
  let pathWithoutLeadingSlash = 0
  let evenSegments = 0
  let numericLooking = 0
  let total = 0

  for (const rowEl of Array.from(table.querySelectorAll('tbody tr'))) {
    const cell = Array.from(rowEl.querySelectorAll('td'))[index]

    if (!cell) {
      continue
    }

    const text = cell.innerText.trim()

    if (text === '') {
      continue
    }

    total += 1

    if (text.charAt(0) === '/') {
      slashPrefixed += 1

      if (text.slice(1).split('/').length % 2 === 0) {
        evenSegments += 1
      }
    } else if (text.indexOf('/') >= 0) {
      pathWithoutLeadingSlash += 1
    } else {
      bare += 1

      // parse() turns a bare id that looks like a number into a number, which breaks the key once more.
      if (!Number.isNaN(Number(text))) {
        numericLooking += 1
      }
    }
  }

  let answer = 'mixed'

  if (total === 0) {
    answer = 'no-rows'
  } else if (slashPrefixed === total) {
    answer = 'all-slash-prefixed-path'
  } else if (bare === total) {
    answer = 'all-bare-id'
  } else if (pathWithoutLeadingSlash === total) {
    answer = 'path-without-leading-slash'
  }

  return { answer, scopeType, total, evenSegments, numericLooking }
}
