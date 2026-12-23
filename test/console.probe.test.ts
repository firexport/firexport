/** @vitest-environment happy-dom */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  decideReport,
  diagnoseHints,
  diffContracts,
  exitCodeForErrorCode,
  extractCssVarNames,
  findEmptyContractKeys,
  formatDiffLines,
  isUninitializedBaseline,
  redactUrl,
  toBaselineDocument,
} from '../scripts/console-contract.mjs'
import { probeConsoleContract } from '../scripts/console-probe.mjs'

// **This is a regression test.** Unlike most of test/, it does not pin existing behavior as it is; it asserts that the
// newly written console contract harness **behaves correctly**.
//
// To be clear about what is proven here and what is not:
//  - Proven: which DOM shape the probe turns into which verdict, what it lets out and what it masks, in how many lines
//    the diff reports a rename, and the classification of exit codes.
//  - Not proven: the CDP transport (it needs a browser), and **whether the real Firebase console really has this
//    shape.** The fixture below is only a miniature of the real console. Even when all of this is green, these two
//    remain unproven.
//
// Two measured facts about happy-dom decide the shape of the fixture.
//  1. getComputedStyle returns **only custom properties declared inline.** A :root declaration in a stylesheet and
//     inheritance from a parent both give an empty string. So the CSS variables are planted inline directly on the
//     anchor element that the probe reads. In Chrome the same code reads the inherited value.
//  2. getClientRects().length is 1 for anything. So the 'hidden' path of titleVisibility cannot be exercised in this
//     environment. Only 'absent' and 'visible' are asserted.

const STYLE_PATH = join(process.cwd(), 'entrypoints', 'app.content', 'firestore', 'style.scss')
const SCSS_TEXT = readFileSync(STYLE_PATH, 'utf-8')
const HOST_VAR_NAMES = extractCssVarNames(SCSS_TEXT).hostOwned

const CONSOLE_ORIGIN = 'https://console.firebase.google.com'
const QUERY_VIEW_PATH = '/u/0/project/demo-proj/firestore/databases/-default-/data/~2Fusers'

function setUrl(
  search = 'view=query-view&scopeType=collection&scopeName=%2Fusers&query=%5B%5D',
  path = QUERY_VIEW_PATH,
) {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(`${CONSOLE_ORIGIN}${path}?${search}`)
}

type FakeConsoleOptions = {
  headers?: string[]
  /**
   * The whitespace that the console's template puts around a header name. The default is the **measured value**
   * (2026-09-23, Chrome 153.0.8010.53, Korean console, 3 columns of `bigcoll`): the textContent of a th is
   * `' ' + name + ' '`.
   */
  headerPad?: string
  rows?: string[][]
  rangeLabelText?: string
  rangeLabelClass?: string
  /** The paginator buttons. null leaves that button out altogether. */
  prevLabel?: string | null
  nextLabel?: string | null
  /** Imitates an Angular Material migration that uses a plain disabled instead of aria-disabled. */
  usePlainDisabled?: boolean
  titleSelectorHtml?: string | null
  mounted?: boolean
  interceptorScript?: boolean
  fetchPatched?: boolean
  /** The names of the CSS variables to plant. The default is everything style.scss requires. */
  cssVarNames?: string[]
  lang?: string
}

/**
 * Draws a miniature of the real console's data view.
 *
 * It follows the same rules as renderConsolePage of test/helpers/firestoreApp.tsx: string cells are wrapped in quotes
 * like `"kim"`, and a Document ID is bare. The difference is that this harness also draws the mount anchor (h2.title),
 * the extension's shadow host, the interceptor script tag and the host CSS variables, because the probe looks at all of
 * them.
 */
function renderFakeConsole({
  headers = ['Document ID', 'name'],
  headerPad = ' ',
  rows = [
    ['doc1', '"kim"'],
    ['doc2', '"lee"'],
  ],
  rangeLabelText = '1 - 2 / 1,234',
  rangeLabelClass = 'mat-mdc-paginator-range-label',
  prevLabel = 'Previous page',
  nextLabel = 'Next page',
  usePlainDisabled = false,
  titleSelectorHtml = '<h2 class="title">users</h2>',
  mounted = true,
  interceptorScript = true,
  fetchPatched = true,
  cssVarNames = HOST_VAR_NAMES,
  lang = 'en',
}: FakeConsoleOptions = {}) {
  const headerHtml = headers.map((header) => `<th>${headerPad}${header}${headerPad}</th>`).join('')
  const bodyHtml = rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')
  const disabledAttr = usePlainDisabled ? 'disabled' : 'aria-disabled="true"'
  const buttonHtml = [
    prevLabel === null ? '' : `<button aria-label="${prevLabel}" ${disabledAttr}></button>`,
    nextLabel === null ? '' : `<button aria-label="${nextLabel}" aria-disabled="false"></button>`,
  ].join('')

  document.documentElement.lang = lang

  document.body.innerHTML = `
    <div id="content-shell">
      ${titleSelectorHtml ?? ''}
      <table>
        <thead><tr>${headerHtml}</tr></thead>
        <tbody>${bodyHtml}</tbody>
      </table>
      <mat-paginator>
        ${rangeLabelText === '' ? '' : `<div class="${rangeLabelClass}">${rangeLabelText}</div>`}
        ${buttonHtml}
      </mat-paginator>
    </div>
  `

  const shell = document.getElementById('content-shell') as HTMLElement
  const title = document.querySelector('h2.title')

  if (mounted) {
    const host = document.createElement('firexport-firestore-app')
    host.attachShadow({ mode: 'open' })

    // append: 'after', so the shadow host has to be the **immediate next sibling** of h2.title.
    if (title) {
      title.after(host)
    } else {
      shell.prepend(host)
    }
  }

  if (interceptorScript) {
    // Measured: the moment an HTMLScriptElement is attached to the document, happy-dom tries to really fetch its src,
    // and when that fails it prints a DOMException stack for every test (it does not filter by type either). A script
    // in the SVG namespace does not take that path but still matches the `script[src$=…]` selector. The probe only
    // looks at whether it exists, so this is enough.
    const script = document.createElementNS('http://www.w3.org/2000/svg', 'script')
    script.setAttribute('src', 'chrome-extension://fake-id/interceptor.js')
    document.head.append(script)
  }

  // Measured: happy-dom does not return inherited custom properties. They are planted inline on both candidates for the
  // anchor that the probe reads (the mount node / the parent of h2.title).
  const declaration = cssVarNames.map((name) => `${name}: 1px`).join('; ')

  for (const anchor of [document.querySelector('firexport-firestore-app'), shell]) {
    if (anchor instanceof HTMLElement || anchor instanceof Element) {
      anchor.setAttribute('style', declaration)
    }
  }

  // The interceptor's monkey-patch marker. That it is true only in the main world cannot be reproduced here; this only
  // reproduces that the probe reads the marker.
  if (fetchPatched) {
    ;(globalThis.fetch as any).isModifiedByFirexport = true
    ;(XMLHttpRequest.prototype as any).isModifiedByFirexport = true
  } else {
    ;(globalThis.fetch as any).isModifiedByFirexport = undefined
    ;(XMLHttpRequest.prototype as any).isModifiedByFirexport = undefined
  }
}

function probe(options: FakeConsoleOptions = {}) {
  setUrl()
  renderFakeConsole(options)
  return probeConsoleContract(HOST_VAR_NAMES)
}

beforeEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  ;(globalThis.fetch as any).isModifiedByFirexport = undefined
  ;(XMLHttpRequest.prototype as any).isModifiedByFirexport = undefined
})

describe('extracting the host CSS variables from style.scss', () => {
  it('reads the list of names straight from the stylesheet instead of hardcoding it', () => {
    const { hostOwned, declared, referenceCount } = extractCssVarNames(SCSS_TEXT)

    // Names that the extension declares itself are not a host contract. --_m of .loader is declared by .loader itself
    // two lines above, so probing it proves nothing. --quick-query-gemini-inset (2026-12-11) is our own variable, which
    // code sets inline when the quick query form stands next to the Gemini panel (QuickQueryDialog.tsx). --jq-*
    // (2026-12-16) are the colors of the Script screen, declared by `.jq` and `.jq.dark` (with the variable names of
    // the mockup).
    expect(declared.filter((name) => !name.startsWith('--jq-'))).toEqual(['--_m', '--quick-query-gemini-inset'])
    expect(declared).toContain('--jq-primary')
    expect(hostOwned.filter((name) => name.startsWith('--jq-'))).toEqual([])
    expect(hostOwned).not.toContain('--_m')
    expect(hostOwned).not.toContain('--quick-query-gemini-inset')
    expect(hostOwned).toContain('--theme-color-primary')

    // The total (it used to be 44) is not fixed here. One ordinary styling change would turn this line red with
    // "expected 44 to be 45", and that sentence does not say a word about style.scss having changed. What to pin here
    // is that the list **comes from the stylesheet**, not today's number. The snapshot holds the number in
    // cssVars.probedCount, and a person updates it with --write.
    expect(hostOwned.length).toBeGreaterThan(0)
    expect(new Set(hostOwned).size, 'the list of host variables has duplicates').toBe(hostOwned.length)
    expect(
      [...hostOwned].sort(),
      'the list of host variables is not sorted, so the diff would shift every time',
    ).toEqual(hostOwned)

    // More than 100 is the **number of references**, not the number of names. Confusing the two would make the next
    // person think that 57 variables had disappeared.
    expect(referenceCount).toBeGreaterThan(100)
    expect(referenceCount).not.toBe(hostOwned.length)
  })

  it('separates names with a fallback from names without one', () => {
    const { hostOwned, hardDependencies } = extractCssVarNames(SCSS_TEXT)

    // These names are always read with a fallback. If they disappear, only the appearance changes a little.
    //
    // Before 2026-08-26 there were only six. That day the harness caught Material renaming them
    // (--mdc-<variant>-button-* → --mat-button-<variant>-*), and the fix changed all button and toggle typography to a
    // 'new name → old name → literal' chain. That is why the list grew this much. Growing is good: before, a single
    // name disappearing would undo that property altogether.
    const soft = hostOwned.filter((name) => !hardDependencies.includes(name))

    // Pinned by **name**, not by count. With a count, the failure message would be "expected 38 to be 39" and would not
    // say which variable moved.
    expect(
      soft,
      'The list of host variables that style.scss only reads with a fallback has changed.\n' +
        'If you changed the styles on purpose, update this list too and run pnpm console:snapshot against the console again.',
    ).toEqual([
      '--mat-app-elevation-shadow-level-8',
      '--mat-button-protected-hover-state-layer-opacity',
      '--mat-button-protected-icon-spacing',
      '--mat-button-protected-label-text-font',
      '--mat-button-protected-label-text-size',
      '--mat-button-protected-label-text-tracking',
      '--mat-button-protected-label-text-transform',
      '--mat-button-protected-label-text-weight',
      '--mat-button-toggle-legacy-height',
      '--mat-legacy-button-toggle-height',
      '--mat-protected-button-icon-spacing',
      '--mdc-protected-button-label-text-font',
      '--mdc-protected-button-label-text-size',
      '--mdc-protected-button-label-text-tracking',
      '--mdc-protected-button-label-text-transform',
      '--mdc-protected-button-label-text-weight',
      '--theme-color-bg-hover',
      // The background of the **inverse surface** that the console's tooltips and coach marks use (measured in the real
      // console). The panel hint added it together with `--theme-color-bg-rgb` on 2026-09-01; the hint was removed on
      // 2026-12-14 and only this one was left (the copy notice uses it).
      '--theme-color-tooltip-bg',
    ])

    // The rest are read without a fallback somewhere, so a rename paints them with an invalid value.
    expect(hardDependencies).toContain('--theme-color-primary')
    for (const name of hardDependencies) {
      expect(hostOwned).toContain(name)
    }
  })

  it('counts the inner name of a nested fallback separately', () => {
    const { hostOwned, hardDependencies } = extractCssVarNames(
      '.a { color: var(--outer, var(--inner)); background: var(--solo); }',
    )

    expect(hostOwned).toEqual(['--inner', '--outer', '--solo'])
    // The inner var has no fallback of its own, so it is hard. Only the outer one is soft.
    expect(hardDependencies).toEqual(['--inner', '--solo'])
  })
})

describe('a healthy console', () => {
  it('every contract comes out with the expected value', () => {
    const { contracts, observed } = probe()

    expect(contracts.urlGate).toMatchObject({
      hostIsFirebaseConsole: true,
      allSegmentsPresent: true,
      segmentsInExpectedOrder: true,
      viewParamIsQueryView: true,
      hasScopeTypeParam: true,
      hasScopeNameParam: true,
      hasQueryParam: true,
    })

    // The **value** of scopeType is not a contract; it is what is being looked at right now. In contracts, a snapshot
    // on a collection tab and another one on a collection_group tab would be enough to show drift.
    expect(contracts.urlGate.scopeTypeValue).toBeUndefined()
    expect(observed.urlScopeTypeValue).toBe('collection')

    expect(contracts.mount).toMatchObject({
      titleAnchorCount: 1,
      titleVisibility: 'visible',
      customElementCount: 1,
      mountedAfterTitle: true,
      shadowRootMode: 'open',
    })

    expect(contracts.paginator).toMatchObject({
      rootCount: 1,
      prevButtonCount: 1,
      nextButtonCount: 1,
      buttonCount: 2,
      buttonLabelLanguage: 'english',
      prevAriaDisabledAttr: 'present',
      prevDisabledAttr: 'absent',
    })

    // Measured in the real console (2026-08-26, Chrome 151): Material sets aria-disabled only while the button is
    // disabled. So this value is not a contract but 'does this collection fit on one page': it is absent unless this is
    // the last page.
    expect(contracts.paginator.nextAriaDisabledAttr).toBeUndefined()
    expect(['present', 'absent', 'no-button']).toContain(observed.nextAriaDisabledAttr)

    expect(contracts.table).toMatchObject({
      count: 1,
      tbodyCount: 1,
      tbodyIsInFirstTable: true,
      headerCellCountPositive: true,
      allHeaderInnerTextNonEmpty: true,
      headerTextPadding: 'one-space',
      hasDocumentIdHeader: true,
      documentIdIsFirstHeader: true,
      bodyRowCountPositive: true,
      everyBodyRowHasAtLeastOneTd: true,
    })

    // The number of headers that deviate from the template is data of this collection, not a contract of Google's.
    expect(contracts.table.headerTextPaddingOutliers).toBeUndefined()
    expect(observed.headerTextPaddingOutliers).toBe(0)

    expect(contracts.rangeLabel).toMatchObject({
      count: 1,
      anyRangeLabelLike: true,
      separator: 'slash',
      parses: true,
    })

    // The thousands separator depends on whether this collection has more than 1000 rows. It is the size of the data,
    // not a contract.
    expect(contracts.rangeLabel.usesThousandsSeparator).toBeUndefined()
    expect(observed.rangeLabelUsesThousandsSeparator).toBe(true)

    expect(contracts.extension).toMatchObject({
      fetchPatched: true,
      xhrPatched: true,
      interceptorScriptTag: true,
    })

    expect(contracts.cssVars).toMatchObject({
      probeAnchor: 'mount-element',
      status: 'probed',
      probedCount: HOST_VAR_NAMES.length,
      missingNames: [],
    })

    // One flip of the OS dark mode switch reverses this value. In contracts, a snapshot taken at night would become
    // "Google changed something".
    expect(contracts.cssVars.colorScheme).toBeUndefined()
    expect(['dark', 'light', 'unknown']).toContain(observed.colorScheme)

    // This follows the language of the account. buttonLabelLanguage looks at the contract, 'is the aria-label still
    // English'.
    expect(contracts.document).toBeUndefined()
    expect(observed.documentLang).toBe('en')

    // There is not a single hint from the contracts. The one line left appears because happy-dom has no resource
    // timing, and it means 'could not check', not 'broken'. That distinction is the reason this harness exists.
    expect(diagnoseHints(contracts)).toEqual([
      'Resource timing is empty. Read everything about Listen/channel as not checked.',
    ])
  })

  it('replaces the URL path with placeholders and leaves no project or database identifier', () => {
    const { contracts } = probe()

    // The fixture URL is the one with the `/u/0/` account index prefix. That prefix does not stay in the result; the
    // case below explains why.
    expect(contracts.urlGate.pathTemplate).toBe('/project/{project}/firestore/databases/{database}/data/{seg}')
    expect(contracts.urlGate.pathTemplate).not.toContain('demo-proj')
    expect(contracts.urlGate.pathTemplate).not.toContain('users')
  })

  it('gives the same path template with or without the `/u/0/` account index prefix', () => {
    // Whether this prefix is there depends on which account (the first, the second and so on) the browser is signed in
    // to. It is the state of the profile that day, not a contract of Google's. If it stayed in what is compared, merely
    // switching accounts would give exit 1 (drift, "Google changed something"), and after a few false alarms people
    // start to ignore exit 1. At that moment this tool is dead.
    const templateFor = (path: string) => {
      setUrl(undefined, path)
      renderFakeConsole({})
      return probeConsoleContract(HOST_VAR_NAMES).contracts.urlGate.pathTemplate
    }

    const base = '/project/demo-proj/firestore/databases/-default-/data/~2Fusers'

    expect(templateFor(`/u/0${base}`)).toBe(templateFor(base))
    expect(templateFor(`/u/3${base}`)).toBe(templateFor(base))
  })

  it('keeps only the names of the parameters, not their values', () => {
    const { contracts, observed } = probe()

    // The list is in observed. A tab opened with a query differs from a plain tab, and it moves as soon as Google adds
    // one parameter of its own. Comparing that would produce false exit 1s.
    expect(contracts.urlGate.paramNames).toBeUndefined()
    expect(observed.urlParamNames).toEqual(['query', 'scopeName', 'scopeType', 'view'])

    // All that stays in contracts is whether the three names that the product code really reads are present (in
    // useApp.tsx).
    expect(contracts.urlGate).toMatchObject({
      hasQueryParam: true,
      hasScopeNameParam: true,
      hasScopeTypeParam: true,
    })

    expect(JSON.stringify(contracts.urlGate)).not.toContain('%2Fusers')
    expect(JSON.stringify(observed)).not.toContain('%2Fusers')
  })

  it('empty resource timing is no-entries, not a failure', () => {
    const { contracts } = probe()

    // Recording false when not a single request was seen would be a false report that "Google changed the host".
    expect(contracts.listen.status).toBe('no-entries')
    expect(contracts.listen.xhrCount).toBe(0)
    expect(diagnoseHints(contracts)).toContain(
      'Resource timing is empty. Read everything about Listen/channel as not checked.',
    )
  })
})

describe('planting one fault at a time', () => {
  it('a missing prev button is read as a structural change', () => {
    const { contracts } = probe({ prevLabel: null })

    expect(contracts.paginator.prevButtonCount).toBe(0)
    expect(contracts.paginator.nextButtonCount).toBe(1)
    // A button is still there and its label is English → this is a real structural change, not a translation issue.
    expect(contracts.paginator.buttonCount).toBe(1)
    expect(contracts.paginator.buttonLabelLanguage).toBe('english')
    expect(contracts.paginator.prevAriaDisabledAttr).toBe('no-button')
    expect(diagnoseHints(contracts)).toEqual([
      'Resource timing is empty. Read everything about Listen/channel as not checked.',
    ])
  })

  it('with Korean aria-labels, the button count hint points out that it is a translation', () => {
    const { contracts } = probe({ prevLabel: '이전 페이지', nextLabel: '다음 페이지', lang: 'ko' })

    expect(contracts.paginator.prevButtonCount).toBe(0)
    expect(contracts.paginator.nextButtonCount).toBe(0)
    // This is the key point: both buttons are still there, only their labels are not English.
    expect(contracts.paginator.buttonCount).toBe(2)
    expect(contracts.paginator.buttonLabelLanguage).toBe('non-english')

    const hints = diagnoseHints(contracts)
    expect(hints.some((hint) => hint.includes('because of a translation'))).toBe(true)
    expect(hints.some((hint) => hint.includes('Treat this run as invalid'))).toBe(true)
  })

  it("a translated 'Document ID' header collapses into a single language hint", () => {
    const { contracts } = probe({
      headers: ['문서 ID', 'name'],
      prevLabel: '이전 페이지',
      nextLabel: '다음 페이지',
      lang: 'ko',
    })

    expect(contracts.table.hasDocumentIdHeader).toBe(false)
    expect(contracts.table.documentIdIsFirstHeader).toBe(false)
    // The header is there: it is translated, not hidden.
    expect(contracts.table.allHeaderInnerTextNonEmpty).toBe(true)

    // Even when three places turn red at once, there must be a single alarm line. With three separate ones, a person
    // would spend three days looking for a rename that does not exist.
    const languageHints = diagnoseHints(contracts).filter((hint) => hint.includes('because of a translation'))
    expect(languageHints).toHaveLength(1)
  })

  it('when only Document ID disappears in an English console, no language hint is added', () => {
    const { contracts } = probe({ headers: ['Doc ID', 'name'] })

    expect(contracts.table.hasDocumentIdHeader).toBe(false)
    expect(diagnoseHints(contracts).some((hint) => hint.includes('because of a translation'))).toBe(false)
  })

  describe('the template whitespace of headers: the shape that readHeaderNames in util.ts leans on', () => {
    // scrapTable reads the column names from the textContent of the th and strips exactly this one space on each side.
    // If the shape changes, the product code falls back to innerText.trim(), and although the export does not go wrong,
    // field names with whitespace silently stop matching the cache again. This value tells why when that happens.

    it('is none when the console draws headers without whitespace', () => {
      const { contracts } = probe({ headerPad: '' })

      expect(contracts.table.headerTextPadding).toBe('none')
    })

    it('a column whose own name has whitespace does not change the contract: it shows up in the outlier count of observed', () => {
      // This is the shape that caused cache_partial (whitespace at the end of a field name). The template is unchanged
      // and this only means that the collection has such a field, so it goes to observed, not to contracts.
      const { contracts, observed } = probe({ headers: ['Document ID', 'nombre', 'suspended '] })

      expect(contracts.table.headerTextPadding).toBe('one-space')
      expect(observed.headerTextPaddingOutliers).toBe(1)
    })

    it('when characters that are not in innerText are mixed in, says that it cannot be measured: it does not record false', () => {
      const { contracts, observed } = probe({
        headers: ['Document ID<span style="display:none">arrow</span>', 'name<span style="display:none">arrow</span>'],
      })

      expect(contracts.table.headerTextPadding).toBe('unmeasurable')
      expect(observed.headerTextPaddingOutliers).toBe(0)
    })

    it('without a table it is no-headers', () => {
      const { contracts } = probe({ headers: [] })

      expect(contracts.table.headerTextPadding).toBe('no-headers')
    })
  })

  it('when only the range-label class changes, it says that the element is still there', () => {
    const { contracts } = probe({ rangeLabelClass: 'mat-mdc-paginator-range-label-v2' })

    expect(contracts.rangeLabel.count).toBe(0)
    // The combination of these two separates 'Material only changed the class' from 'the label is gone altogether'.
    expect(contracts.rangeLabel.anyRangeLabelLike).toBe(true)
    expect(diagnoseHints(contracts)).toContain(
      'The range label element is still there and only its class name changed. Fixing PAGE_RANGE_SELECTOR in util.ts is enough.',
    )
  })

  // Before 2026-09-06 this case was pinned as `parses: false`. That was a real fault: only ko and ja use the slash, so
  // for every user outside Korea the row count check was off. Now the separator does not decide whether it parses.
  it('the stock Material format parses too: the separator no longer decides whether it parses', () => {
    const { contracts } = probe({ rangeLabelText: '1 – 50 of 3000' })

    expect(contracts.rangeLabel.count).toBe(1)
    // separator is still there. It tells 'which locale is this screen in', not whether it parses.
    expect(contracts.rangeLabel.separator).toBe('of-word')
    expect(contracts.rangeLabel.parses).toBe(true)
  })

  it('still parses when the slash is there', () => {
    const { contracts, observed } = probe({ rangeLabelText: '1 - 50 / 3000' })

    expect(contracts.rangeLabel.separator).toBe('slash')
    expect(contracts.rangeLabel.parses).toBe(true)
    // The same healthy console, only without the thousands separator. If this were in contracts, merely going back and
    // forth between a collection of 3000 rows and one of 1,234 rows would have shown drift.
    expect(observed.rangeLabelUsesThousandsSeparator).toBe(false)
  })

  // A label without a total still cannot be read. Sending the end value 50 as the total number of rows is worse than
  // not reading it: a wrong number would pile up in the telemetry with every export.
  it('says that a label without a total does not parse', () => {
    const { contracts } = probe({ rangeLabelText: '1 - 50' })

    expect(contracts.rangeLabel.count).toBe(1)
    expect(contracts.rangeLabel.parses).toBe(false)
  })

  it('without h2.title, it says that the anchor is gone', () => {
    const { contracts } = probe({ titleSelectorHtml: null, mounted: false })

    expect(contracts.mount.titleAnchorCount).toBe(0)
    expect(contracts.mount.titleVisibility).toBe('absent')
    // With neither anchor there, the CSS variables 'could not be read'; they are not 'gone'.
    expect(contracts.cssVars.status).toBe('no-anchor')
    expect(contracts.cssVars.probeAnchor).toBe('none')
    expect(contracts.cssVars.missingNames).toEqual([])
  })

  it('several h2.title elements show up as their count', () => {
    const { contracts } = probe({
      titleSelectorHtml: '<h2 class="title">users</h2><h2 class="title">other</h2>',
    })

    // Deviating from 1 is a signal in itself. The product code cannot tell: it attaches next to the first one and says
    // nothing.
    expect(contracts.mount.titleAnchorCount).toBe(2)
  })

  it('when the extension is not mounted, reads the CSS variables from the parent of the title', () => {
    const { contracts } = probe({ mounted: false })

    expect(contracts.mount.customElementCount).toBe(0)
    expect(contracts.mount.shadowRootMode).toBe('no-element')
    expect(contracts.mount.mountedAfterTitle).toBe(false)
    expect(contracts.cssVars.probeAnchor).toBe('title-parent')
    // A different anchor is on the same inheritance chain, so the variables have to be visible as before.
    expect(contracts.cssVars.missingNames).toEqual([])
  })

  it('when the interceptor is not attached, it says this is not a Google change', () => {
    const { contracts } = probe({ fetchPatched: false, interceptorScript: false })

    expect(contracts.extension.fetchPatched).toBe(false)
    expect(contracts.extension.interceptorScriptTag).toBe(false)
    expect(diagnoseHints(contracts).some((hint) => hint.includes('web-ext'))).toBe(true)
  })

  it('when one host CSS variable is renamed, only that name comes out', () => {
    const renamed = HOST_VAR_NAMES.filter((name) => name !== '--theme-color-primary')
    const { contracts } = probe({ cssVarNames: renamed })

    expect(contracts.cssVars.missingNames).toEqual(['--theme-color-primary'])
    expect(contracts.cssVars.status).toBe('probed')
  })

  it('when aria-disabled disappears and disabled appears, it names that migration', () => {
    const { contracts } = probe({ usePlainDisabled: true })

    // checkMovableTo reads a missing aria-disabled as 'may be pressed'. Then STEP1 clicks a dead button until the page
    // move times out, and the export fails.
    expect(contracts.paginator.prevAriaDisabledAttr).toBe('absent')
    expect(contracts.paginator.prevDisabledAttr).toBe('present')
  })

  it('when a competing table appears in front, the first table is no longer the result table', () => {
    setUrl()
    renderFakeConsole()
    // scrapTable scrapes the **first** table of the document. One table in front is enough for a plausible but wrong
    // file to go out without an error.
    document.body.insertAdjacentHTML('afterbegin', '<table><thead><tr><th>Filter</th></tr></thead></table>')

    const { contracts } = probeConsoleContract(HOST_VAR_NAMES)

    expect(contracts.table.count).toBe(2)
    expect(contracts.table.hasDocumentIdHeader).toBe(false)
    expect(contracts.table.tbodyIsInFirstTable).toBe(false)
  })

  it('when the order of the URL segments changes, only the order verdict turns red', () => {
    setUrl('view=query-view', '/firestore/project/demo/databases/-default-/data/x')
    renderFakeConsole()

    const { contracts } = probeConsoleContract(HOST_VAR_NAMES)

    // The product gate only checks includes, so it passes (a known bug). The fact that the gate **should have looked
    // at** is recorded separately, so that this reads as 'a reorder, not a rename'.
    expect(contracts.urlGate.allSegmentsPresent).toBe(true)
    expect(contracts.urlGate.segmentsInExpectedOrder).toBe(false)
  })
})

describe('runs the same after being serialized', () => {
  it('captures nothing from the outer scope', () => {
    setUrl()
    renderFakeConsole()

    // Builds an expression of **the same shape** as the one the runner sends to the page (evaluateInPage in
    // console-snapshot.mjs). toString gives only the source text and no closure comes with it, so if the probe referred
    // to a single module scope constant, it would die here with a ReferenceError. This is as close to the CDP path as a
    // test can get without a browser.
    const expression = `return (${probeConsoleContract.toString()})(${JSON.stringify(HOST_VAR_NAMES)})`
    const rebuilt = new Function(expression)()

    expect(rebuilt).toEqual(probeConsoleContract(HOST_VAR_NAMES))
    expect(rebuilt.contracts.cssVars.missingNames).toEqual([])
  })

  it('the returned value survives a JSON round trip', () => {
    setUrl()
    renderFakeConsole()

    // It is received with returnByValue: true, so a DOM node or a function in it would silently become {}.
    const result = probeConsoleContract(HOST_VAR_NAMES)

    expect(JSON.parse(JSON.stringify(result))).toEqual(result)
  })
})

describe('observed does not leak the session or the data', () => {
  it('only the row count and the shape of the label stay, not the values', () => {
    setUrl()
    renderFakeConsole({
      headers: ['Document ID', 'secretFieldName'],
      rows: [['user-12345', '"minsu@example.com"']],
      rangeLabelText: '1 - 50 / 3000',
    })

    const { observed } = probeConsoleContract(HOST_VAR_NAMES)
    const serialized = JSON.stringify(observed)

    // The row count is needed for diagnosis, so it stays. What the values were does not.
    expect(observed.bodyRowCount).toBe(1)
    expect(observed.headerCellCount).toBe(2)

    for (const leak of ['user-12345', 'minsu@example.com', 'secretFieldName', 'demo-proj', 'users']) {
      expect(serialized).not.toContain(leak)
    }

    // In the original label the numbers are the size of the data. Only the format stays, and the digits are masked.
    expect(observed.rangeLabelShape).toBe('# - ## / ####')
    expect(serialized).not.toContain('3000')

    // The document title holds the project name. Only the fact that there is one stays.
    expect(typeof observed.hasDocumentTitle).toBe('boolean')

    // What could not be done is not recorded as a pass.
    expect(observed.readKeyCrossCheck).toBe('skipped')
  })

  it('contracts has no header text or cell text either', () => {
    setUrl()
    renderFakeConsole({ headers: ['Document ID', 'ssn'], rows: [['doc1', '"900101-1234567"']] })

    const serialized = JSON.stringify(probeConsoleContract(HOST_VAR_NAMES).contracts)

    expect(serialized).not.toContain('900101')
    expect(serialized).not.toContain('ssn')
    // The literal 'Document ID' is what is being judged, not user data: it stays only as a boolean.
    expect(serialized).not.toContain('Document ID')
  })
})

describe('redactUrl', () => {
  it('drops the session parameters altogether', () => {
    const redacted = redactUrl(
      `${CONSOLE_ORIGIN}/u/3/project/secret-proj/firestore/databases/prod-db/data/~2Fusers%2Fabc` +
        '?view=query-view&scopeType=collection_group&scopeName=%2Fusers&query=%5B1%5D' +
        '&gsessionid=AAAA&SID=BBBB&RID=1&AID=7&zx=zzzz&ci=1&TYPE=xmlhttp',
    )

    for (const leak of ['gsessionid', 'AAAA', 'SID', 'BBBB', 'zx', 'TYPE', 'secret-proj', 'prod-db', 'abc']) {
      expect(redacted).not.toContain(leak)
    }

    // This is an allowlist, so a parameter that Google adds is dropped automatically.
    expect(redacted).toBe(
      `${CONSOLE_ORIGIN}/project/{project}/firestore/databases/{database}/data/{path}` +
        '?view=query-view&scopeType=collection_group&scopeName={scopeName}&query={query}',
    )
  })

  it('removes the account index too', () => {
    // /u/0/ reveals which of the accounts in that browser the maintainer uses.
    expect(redactUrl(`${CONSOLE_ORIGIN}/u/0/project/p/firestore/databases/d/data?view=query-view`)).toBe(
      `${CONSOLE_ORIGIN}/project/{project}/firestore/databases/{database}/data?view=query-view`,
    )
  })
})

describe('diff', () => {
  it('reports a rename in as few lines as possible', () => {
    const baseline = probe().contracts
    const renamed = HOST_VAR_NAMES.filter((name) => name !== '--theme-color-primary')
    const observed = probe({ cssVarNames: renamed }).contracts

    const diff = diffContracts(baseline, observed)

    expect(diff.hasDrift).toBe(true)
    expect(diff.added).toEqual([])
    expect(diff.removed).toEqual([])
    // With 43 separate keys this would have been 43 lines, and then nobody would read it.
    expect(diff.changed).toHaveLength(1)
    expect(diff.changed[0]?.key).toBe('cssVars.missingNames')
    expect(diff.changed[0]?.addedItems).toEqual(['--theme-color-primary'])

    // There is a space between the marker and the name. Written together it would be '+--theme-color-primary', and the
    // boundary could not be seen.
    expect(formatDiffLines(diff)).toEqual(['  ~ cssVars.missingNames: + --theme-color-primary'])
  })

  it('reports a CSS variable that came back as one removedItems line', () => {
    // This is the case where Google restores a name it had removed. The baseline has that name recorded as missing.
    const renamed = HOST_VAR_NAMES.filter((name) => name !== '--theme-color-primary')
    const baseline = probe({ cssVarNames: renamed }).contracts
    const observed = probe().contracts

    const diff = diffContracts(baseline, observed)

    expect(diff.changed).toHaveLength(1)
    expect(diff.changed[0]?.key).toBe('cssVars.missingNames')
    expect(diff.changed[0]?.removedItems).toEqual(['--theme-color-primary'])
    expect(diff.changed[0]?.addedItems).toEqual([])

    // This is the reason for that space. With the marker attached to the value it would be '---theme-color-primary',
    // and since every name in this array starts with '--', the eye could not find the boundary.
    expect(formatDiffLines(diff)).toEqual(['  ~ cssVars.missingNames: - --theme-color-primary'])
  })

  it('no drift between two runs that differ only in environment or query', () => {
    // After two or three false exit 1s, people stop reading exit 1. That is how this tool dies, so this really compares
    // two runs with 'the same contract, only a different environment'.
    const baseline = probe().contracts

    // The same console, another tab: collection_group scope on a collection with fewer than 1000 rows.
    setUrl('view=query-view&scopeType=collection_group&scopeName=%2Fusers&query=%5B%5D')
    renderFakeConsole({ rangeLabelText: '1 - 2 / 999' })
    const observed = probeConsoleContract(HOST_VAR_NAMES).contracts

    expect(diffContracts(baseline, observed).hasDrift).toBe(false)
  })

  it('when the label selector moves, only the keys that belong to that label change', () => {
    const baseline = probe().contracts
    const observed = probe({ rangeLabelClass: 'mat-mdc-paginator-range-label-v2' }).contracts

    const diff = diffContracts(baseline, observed)

    // All three lines are different sides of the same event: without finding the label, neither its format nor its
    // parsing can be known. Table, paginator, mount and CSS do not move by a single line. That is why this diff is
    // readable.
    expect(diff.changed.map((entry) => entry.key)).toEqual([
      'rangeLabel.count',
      'rangeLabel.parses',
      'rangeLabel.separator',
    ])
    expect(formatDiffLines(diff)).toContain('  ~ rangeLabel.count: 1 → 0')
    expect(formatDiffLines(diff)).toContain('  ~ rangeLabel.separator: "slash" → "absent"')
  })

  it('no drift between identical snapshots', () => {
    const first = probe().contracts
    const second = probe().contracts

    expect(diffContracts(first, second).hasDrift).toBe(false)
  })

  it('catches keys that appear or disappear too', () => {
    const diff = diffContracts({ a: { b: 1 } }, { a: { c: 2 } })

    expect(diff.added).toEqual([{ key: 'a.c', observed: 2 }])
    expect(diff.removed).toEqual([{ key: 'a.b', baseline: 1 }])
  })
})

describe('the baseline and exit codes', () => {
  it('the committed baseline is either a skeleton or a real snapshot with every value filled in', () => {
    const committed = JSON.parse(
      readFileSync(join(process.cwd(), 'scripts', 'console-contract.baseline.json'), 'utf-8'),
    )

    // There is one thing to protect: **a baseline filled with null is not committed.** Once such a file is the
    // reference, this tool is green forever after.
    //
    // This used to be written as `isUninitializedBaseline(committed) === true`, but that statement was only right while
    // the file was a skeleton. The moment someone commits the first --write that the documentation asks for, this line
    // turns red, and pnpm check turns red for everyone. So it is written as a statement that holds in both worlds.
    expect(typeof committed).toBe('object')
    expect(committed).not.toBeNull()

    if (!isUninitializedBaseline(committed)) {
      expect(committed.contracts).not.toBeNull()
      expect(
        findEmptyContractKeys(committed.contracts),
        'The baseline has contract keys that are null/undefined. It looks like a failed run was saved with --write.',
      ).toEqual([])
    }
  })

  it('the verdict on an empty baseline itself is pinned with synthetic input', () => {
    // The test above follows the state of the file. The policy, in contrast, has to be the same at all times, whatever
    // the file holds.
    expect(isUninitializedBaseline(null)).toBe(true)
    expect(isUninitializedBaseline({ uninitialized: true })).toBe(true)
    expect(isUninitializedBaseline({ contracts: { a: 1 } })).toBe(false)
  })

  it('the document written to the baseline has neither observed nor capturedAt', () => {
    const snapshot = {
      environment: { capturedAt: '2026-08-26T00:00:00.000Z', browser: 'Chrome/1.2.3', warnings: [] },
      contracts: probe().contracts,
      observed: probe().observed,
    }

    const baselineDocument = toBaselineDocument(snapshot)

    // diffContracts only reads .contracts. If the rest were committed with it, every legitimate --write would grow the
    // diff by whatever query was on the screen at that moment, and the diff that a person has to read would be buried
    // in noise. observed is not just absent here, it is not in the return type at all: bringing it back would have to
    // start with the .d.mts, and that edit stands out.
    expect(Object.keys(baselineDocument).sort()).toEqual(['contracts', 'environment'])
    expect(baselineDocument.environment.capturedAt).toBeUndefined()
    expect(baselineDocument.environment.browser).toBe('Chrome/1.2.3')
    expect(baselineDocument.contracts).toEqual(snapshot.contracts)
    expect(JSON.stringify(baselineDocument)).not.toContain('rangeLabelShape')

    // A file written that way is still read as a baseline: contracts is all that the comparison needs.
    expect(isUninitializedBaseline(baselineDocument)).toBe(false)
  })

  it('an environment failure and a misused harness end with different codes', () => {
    // If "the contract is broken" and "could not check" shared a code, a broken harness would look like a pass.
    expect(exitCodeForErrorCode('PORT_CLOSED')).toBe(2)
    expect(exitCodeForErrorCode('SESSION_EXPIRED')).toBe(2)
    expect(exitCodeForErrorCode('NOT_READY')).toBe(2)
    expect(exitCodeForErrorCode('PAGE_THREW')).toBe(3)
    expect(exitCodeForErrorCode('BAD_HOST')).toBe(3)
    expect(exitCodeForErrorCode('BAD_ENV')).toBe(3)
  })

  it('refuses to compare without a baseline: that is not a pass', () => {
    const snapshot = { contracts: probe().contracts }
    const decision = decideReport({ snapshot, baseline: null, write: false })

    expect(decision.code).toBe(3)
    expect(decision.writeBaseline).toBe(false)
    expect(decision.lines[0]).toContain('There is nothing to compare against')
  })

  it('does not write a baseline from a run where the extension was not loaded', () => {
    const snapshot = { contracts: probe({ fetchPatched: false }).contracts }
    const decision = decideReport({ snapshot, baseline: null, write: true })

    // This is the most important rule of this harness. If extension.* were saved as false, everything after it would be
    // green forever even with no extension at all, and at that moment this tool is worse than none.
    expect(decision.writeBaseline).toBe(false)
    expect(decision.code).toBe(2)
  })

  it('with an empty baseline, --write writes a new one', () => {
    const snapshot = { contracts: probe().contracts }
    const decision = decideReport({ snapshot, baseline: { uninitialized: true }, write: true })

    expect(decision.writeBaseline).toBe(true)
    expect(decision.code).toBe(0)
  })

  it('with nothing changed, --write does not touch the file', () => {
    const snapshot = { contracts: probe().contracts }
    const decision = decideReport({ snapshot, baseline: { contracts: snapshot.contracts }, write: true })

    expect(decision.writeBaseline).toBe(false)
    expect(decision.lines).toEqual(['No changes. The baseline was not touched.'])
  })

  it('drift is exit 1 and says in lines what moved', () => {
    const baseline = { contracts: probe().contracts }
    const snapshot = { contracts: probe({ prevLabel: null }).contracts }

    const decision = decideReport({ snapshot, baseline, write: false, hardDependencies: ['--theme-color-primary'] })

    // "The contract is broken" (1) and "could not check" (2/3) never share a code.
    expect(decision.code).toBe(1)
    expect(decision.writeBaseline).toBe(false)
    expect(decision.lines).toContain('  ~ paginator.prevButtonCount: 1 → 0')
  })

  it('a match is exit 0 but also says how far green reaches', () => {
    const snapshot = { contracts: probe().contracts }
    const decision = decideReport({ snapshot, baseline: { contracts: snapshot.contracts }, write: false })

    expect(decision.code).toBe(0)
    // Checks that the wording that keeps green from being read as "the extension works" really goes out.
    expect(decision.lines.join('\n')).toContain('bridge keys and cache key mismatches are still outside it')
  })

  it('catches contract keys without a value', () => {
    expect(findEmptyContractKeys(probe().contracts)).toEqual([])
    expect(findEmptyContractKeys({ a: { b: null }, c: 1 })).toEqual(['a.b'])
  })
})

// A false negative caught by the first real Tier 2 run on 2026-08-27. The console is Angular, so Zone.js patches
// window.fetch, and when our interceptor attaches first, Zone wraps around it and our function moves one level down, to
// __zone_symbol__OriginalDelegate. The interception was alive, but the probe read only the outermost function and
// returned false, and both tiers ended with 'the extension was not loaded' (exit 2) although it was attached. **Who
// patches last is a race of the load order, so this false negative is intermittent.** The baseline has
// fetchPatched:true because we happened to be last that time.
describe('fetchPatched: finds our hook even when someone else wraps it', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
    ;(globalThis.fetch as any).isModifiedByFirexport = undefined
  })

  /** What Zone.js does: it wraps the function and hangs the original on __zone_symbol__OriginalDelegate. */
  function wrapLikeZone(inner: unknown) {
    const wrapper: any = () => {}
    wrapper.__zone_symbol__OriginalDelegate = inner
    return wrapper
  }

  it('finds the marker on the delegate when Zone wraps it once', () => {
    const ours: any = () => {}
    ours.isModifiedByFirexport = true
    globalThis.fetch = wrapLikeZone(ours) as any

    expect(probe({ fetchPatched: false }).contracts.extension.fetchPatched).toBe(true)
  })

  it('finds it through several layers of wrapping', () => {
    const ours: any = () => {}
    ours.isModifiedByFirexport = true
    globalThis.fetch = wrapLikeZone(wrapLikeZone(wrapLikeZone(ours))) as any

    expect(probe({ fetchPatched: false }).contracts.extension.fetchPatched).toBe(true)
  })

  it('is false when the marker is nowhere in the chain: it does not claim an extension that is not there', () => {
    globalThis.fetch = wrapLikeZone(wrapLikeZone(() => {})) as any

    expect(probe({ fetchPatched: false }).contracts.extension.fetchPatched).toBe(false)
  })

  it('stops at a delegate that points to itself', () => {
    const loop: any = () => {}
    loop.__zone_symbol__OriginalDelegate = loop
    globalThis.fetch = loop

    expect(probe({ fetchPatched: false }).contracts.extension.fetchPatched).toBe(false)
  })

  it('gives up with false when the chain is longer than the depth limit: it does not hang', () => {
    let chain: any = () => {}
    chain.isModifiedByFirexport = true

    for (let i = 0; i < 12; i += 1) {
      chain = wrapLikeZone(chain)
    }

    globalThis.fetch = chain

    expect(probe({ fetchPatched: false }).contracts.extension.fetchPatched).toBe(false)
  })
})
