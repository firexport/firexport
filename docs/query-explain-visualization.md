# Query explain visualization

The design of the summary card that the extension puts on the "Query explain" tab of the Firestore console, and the measurements of the console behind it. The card of the query builder (**stage 1** in this document) and the card of the Enterprise query editors (§11) were built on 2026-10-22, the view button (§12) on 2026-10-23. The measurements show the console of those days, and the console changes without notice.

Code comments point to the section numbers, so they are kept as they were. Sections 7 and 8, which held an old schedule, were deleted.

## 1. Summary

The result card of the console's query builder has the tabs `Results | Query explain`. "Query explain" shows the `explainMetrics` of the run's response as **raw JSON**, with one copy button. It has no labels, no translation and no interpretation. That JSON answers two questions:

- **Why did this run cost this many reads?** The number of documents, 1 per 1,000 index entries, and 1 even with no result.
- **How much of the index was scanned?** The gap between the index entries and documents scanned and the number returned, and the indexes used.

The card draws that answer. The numbers come from the `:runQuery` response that already arrives through the bridge, and the card is drawn only after the `executionDuration` text confirms that it is the same run as the JSON on the screen. No extra request goes to the console. The default view is the console's own output, and the card appears when the user chooses it (§12).

## 2. Measured on 2026-10-22

Chrome 155.0.8059.86, Korean console (this document gives its labels in English), dark theme, the `(default)` database of the test project, `pnpm dev` (development build). Measured over CDP.

### 2.1 What the tab looks like

- **Place**: the `mat-tab-group` at the top of the query builder's result card, `f7e-data-table > mat-card`. It has two tab labels, `Results` (`#mat-tab-group-0-label-0`) and `Query explain` (`…-label-1`, whose text is inside `span.fire-popover-trigger`). The console assigns the number (`-0-`), so nothing relies on it.
- **Content**: `mat-tab-body > div.mat-mdc-tab-body-content > f7e-data-table-explain-tab-content > fire-code-block` (`role="region"`, an `aria-label` meaning "code sample", classes `has-syntax-highlighting has-copyable-snippet`). Inside it, `div.fire-code-block.c5e-code-block` has a `div.line-container` per line and the copy button (`button[fire-copy]`, icon text `content_copy`). Besides the lines, that div **also had the compact JSON attached as a text node** (only its first 40 characters were looked at).
- **Text**: the `explainMetrics` of the response as indented JSON, unchanged. The key names (`planSummary`, `indexesUsed`, `debugStats`, `billing_details`) and **the order of the keys are those of the response**, so the order inside `debugStats` differed from run to run (the four runs in §2.2 had four orders, see appendix A).
- **Pressing the tab causes no network traffic.** It draws the response received when the query ran.
- **Only the body of the selected tab is in the DOM.** Selecting "Query explain" takes out the whole body of `Results`: its `h2.title` ("Query results"), the column picker, the table, the paginator, and the extension's Export app (`firexport-firestore-app`). Going back to `Results` attaches the same elements again. The console detaches the body instead of discarding it. The URL does not change. The other way round, the body of "Query explain" is an empty shell while it is not selected (innerHTML of 128 characters).
- **Running again goes back to the `Results` tab**, as seen by pressing "Run query" while "Query explain" was open.
- **A failed run has no such tab.** When a composite index is missing and `:runQuery` returns 400, `Results` is the only label.

### 2.2 Query by query

The console sends `explainOptions: { analyze: true }` **for document queries and for COUNT**. A document query is `POST …/documents:runQuery` (XHR), and COUNT is `POST …/documents:runAggregationQuery`.

| Query | Request | `indexesUsed` | Returned | Index entries scanned | Documents scanned | `readOperations` | `billing_details` |
|---|---|---|---|---|---|---|---|
| `bigcoll` LIMIT 100 | runQuery | `(__name__ ASC)` | 67 | 67 | 67 | 67 | documents 67 |
| `fx_bulk_10k` `bucket == "b3"` && `n == 13` | runQuery | `(bucket ASC, __name__ ASC)` + `(n ASC, __name__ ASC)` | 1 | 3 | 1 | 1 | documents 1 |
| `fx_bulk_10k` `bucket == "zz"` (0 results) | runQuery | `(bucket ASC, __name__ ASC)` | **field absent** | 0 | 0 | 1 | `min_query_cost` 1 |
| `fx_bulk_10k` COUNT `bucket == "b3"` | runAggregationQuery | `(bucket ASC, __name__ ASC)` | 1 | 1,000 | 0 | 1 | `index_entries_billable` 1000 |
| `fx_bulk_10k` `bucket == "b3"` && `n > 500` | runQuery **400** | — | no tab | | | | |

What this shows:

1. **Using two indexes together is not a sign of inefficiency.** A merge (zig-zag) query scanned only 3 index entries and returned 1 result. That is the opposite of the example in the Query Explain documentation (two indexes, 16,500 scanned, 1,200 returned). Drawing "two indexes = warning" would be wrong. What matters is not the number of indexes but **the ratio of scanned to returned**.
2. **With no result, the `resultsReturned` field is absent** (proto3 JSON leaves out 0). A missing field is read as 0. The console also draws it without the field.
3. **`billing_details` explained every read count.** In all four, `documents_billable + ⌈index_entries_billable ÷ 1000⌉ + min_query_cost + small_ops` = `readOperations`. The ⌈÷1000⌉ is a rule from the billing documentation ("each batch of up to 1000 index entries"; a query with at most one range field is not charged for index entries; an aggregation costs at least 1).
4. **The COUNT screen**: the column of the result table is named with the Korean word for "count", its cell is `1000`, and the paginator reads 1–1 of 1.

Appendix A has the original `explainMetrics` of the four runs (without document values). It is used as a test fixture (`test/fixtures/run-query/explain.json`).

## 3. Why this card

**The console's JSON can only be read by someone who knows the documentation.** The rule that turns `index_entries_billable: 1000` into 1 read, the `min_query_cost: 1` of an empty result, and what it means that two indexes appear are not in the JSON. They are in the billing and Query Explain documentation.

Console usage (called the read meter in the code) counts the reads of a query builder run from the same `readOperations`. That one adds up **how much** was used; this card shows **why one run** cost that much.

Whether people open this tab is counted by a single `ui_view` event, `query_explain` (§6.4).

## 4. What is drawn: the stage 1 card

This is the "Split" view. In "Visual" the raw output below is hidden, and in "Raw" there is no card (§12).

```
┌ Query explain summary ─────────────────────────────────────────┐
│ Returned 67   Billed reads 67   Server time 7 ms               │  ← only stable fields
│                                                                │
│ 67 reads = 67 documents                                        │  ← billing_details
│                                                                │
│ Index entries scanned ██████████████████████████  67           │  ← debugStats
│ Documents scanned     ██████████████████████████  67           │
│ Returned              ██████████████████████████  67           │
│                                                                │
│ Collection ID   Fields indexed   Query scope   Type            │  ← planSummary
│ bigcoll         ↑ Document ID    Collection    Automatic       │
├────────────────────────────────────────────────────────────────┤
{ "planSummary": { … the console's JSON, unchanged … } }  [copy]
```

The rules for each line:

1. **Summary line**: `resultsReturned` (0 if absent), `readOperations`, `executionDuration` (text in seconds → ms). These are the three fields that the Query Explain documentation **says will not change**. If this line cannot be read, the card is not drawn.
2. **Read breakdown**: the fields of `billing_details` are checked with the formula of §2.2-3. **Only when the formula matches `readOperations`** is it written as `R reads = D documents + I index entries …` (terms that are 0 are left out). If it does not match, or an unknown field is not 0, the field names and values are listed without an equals sign. The meaning of `small_ops` was never measured, so if it is not 0 it appears under its own name.
3. **Scan bars**: index entries scanned, documents scanned, returned. Linear bars scaled to the largest of the three, with the numbers. If at least 1 was returned, one line below says `x index entries scanned per result`. **It makes no judgment (no warning color, no "create an index").** A query with two indexes was measured to scan less (§2.2-1), and there is no data to set a threshold.
4. **Indexes used**: a table with the same columns as the console's Indexes tab (`Collection ID | Fields indexed | Query scope`) plus a **Type** column.
   - The fields come from splitting the `properties` text `(a ASC, b DESC, __name__ ASC)` and are drawn like the console does, with direction arrows (↑↓) and paths. `__name__` is written as "Document ID". The original text stays in the tooltip. If the text cannot be split, it is shown as it is.
   - The type is told from the shape. Only `__name__`, or one field plus `__name__` in the same direction, is an automatic index; two or more fields are a composite index. The assumption that a composite index of that first shape cannot be created was not measured.
   - Only known query scopes are translated; unknown ones stay as they are. Explain sometimes gives `Collection group` with a lowercase g, so the comparison ignores case.
   - The collection ID comes from the scope in the query builder URL (`scopeName`). The index ID and state are not in the response, so they are not shown.
   - Pressing the ? next to a header or to an automatic index opens an explanation below the table.

The contents of `debugStats` and `indexesUsed` are fields that the documentation says **may change**. If a field is missing or has another shape, only its line is left out and the summary line stays. Nothing throws in any case. The console's JSON is still there, so nothing is lost.

## 5. Where the numbers come from: the data and the "same run" check

### 5.1 The runQuery response from the bridge

`entrypoints/app.content/firestore/runQuery.ts` reads it from the `:runQuery` response it already receives. `queryExplain.ts` has the pure function that takes out `explainMetrics` and the one "last run" of this tab. It runs in the same receiver as the cache and Console usage, **in its own try**: if it throws, filling the cache and counting usage still go on.

The store holds only the last run and has no subscription. The card draws the explain data it got when it was attached, and when the run changes the gate removes it and attaches a new one. This way the card and the JSON on the screen never describe different runs, not even for a moment.

### 5.2 Is it the same run: the `executionDuration` text

The interceptor carries only 2xx `:runQuery` responses. So the "last run" in the store is sometimes not the run on the screen: a COUNT run (`:runAggregationQuery`, whose response is not carried) or a query with a field mask (whose response is not carried). After a failed run the console removes the tab, so there is no place for a card.

**The card is drawn only when the text of the console's code block contains the stored `executionDuration` text (down to microseconds, such as `"0.007278s"`).** It differs for every run, which makes it a good enough identity, and the console's JSON does not have to be parsed. If the text is not there, only the console's JSON remains. So **a COUNT run has no card.**

### 5.3 The road not taken: parsing the JSON the console drew

`JSON.parse` on the text of the code block would cover COUNT too, without the bridge. It was not chosen because:

- **The form of that text was not fully measured.** There was a text node with the compact JSON next to the line elements (§2.1). Which one is the original, and whether `textContent` parses, is unknown.
- **The text on the console's screen would become a data contract.** The response has the shape of `ExplainMetrics` in the REST API and is tested with fixtures.

## 6. How it is attached

### 6.1 Where and when

- The result card keeps only the body of the selected tab in the DOM. The body of "Query explain" is **created anew every time the tab is pressed**, and the URL does not change. So it is not attached once on `wxt:locationchange` like the Export app.
- The shadow UI is created once in advance, when the Data tab is entered. A `MutationObserver` on the result card decides in the same task in which the tab body appears, and attaches the card with the synchronous `mount()` and `flushSync`, **before the console paints**. So the layout does not shift (§10).
- A 500 ms watch creates the UI, moves the observer when the result card is drawn anew, and picks up missed changes.
- When the identity check of §5.2 no longer holds, the card and the button are removed and the raw output is put back.

The code is `checkAndRenderFirestoreQueryExplain` in `entrypoints/app.content/firestore/checkAndRender.tsx`.

### 6.2 Text and theme

- The text comes in nine languages (`utils/i18n/messages/`). Field names are user data and are not translated. Apart from English and Korean, the seven others were not reviewed by a speaker of the language when this was built.
- The host is inline, so it inherits the console's CSS variables (`--theme-color-*`, `--mat-*`). The colors of the bars are variables that were already in use.

### 6.3 Plan

The card and the button follow the same rule as the extension's other features. The free plan works in the active project. In another project the button is visible, but pressing it opens the pricing dialog (or the dialog that confirms the active project, if there is none yet), and the screen stays as the console drew it.

### 6.4 Events

The `query_explain` of `ui_view` is sent once **when the view button is attached**, not for the card (`screen`, `view`). Choosing a view sends `query_explain_view` of `console_tool` (`screen`, `view`). The field names of the indexes, the number returned, the number of reads and the time are not included. The full list of outgoing data is in [analytics.md](analytics.md).

## 9. Unknowns

- **If the console starts to draw the `Results` body anew**, visiting the other tab once makes the Export button disappear until the next URL change. Today it comes back because the console does not discard the body (§2.1).
- What **the text node with the compact JSON** in the code block is, and whether it is the complete text.
- **The English console and the light theme.** The text of the tab labels is not used, so there should be no effect, but it was not measured.
- **Document queries that scan far more than they return**: `!=`, `not-in`, OR, two range fields. A document query whose `index_entries_billable` is not 0 was not seen either.
- `knn_vector_index_entries_billable` of vector search.
- What the console does with the tab if the response has no `explainMetrics`. The card is not drawn.

## 10. Seen in the real console: stage 1 (2026-10-22)

| Query | Card | Compared with the console's JSON |
|---|---|---|
| `bigcoll` LIMIT 100 | Returned 67, billed reads 67, 10 ms, `67 reads = 67 documents`, bars 67, 67, 67, `1.0 index entries scanned per result` | Same `executionDuration`, 0.010441s |
| `bucket == "b3"` && `n == 13` | Returned 1, reads 1, 41 ms, bars 3, 1, 1, two indexes | 0.041105s |
| `bucket == "zz"` (0 results) | Returned 0, reads 1, 3 ms, `1 read = minimum charge 1`, no ratio line | 0.003021s |
| COUNT `bucket == "b3"` | **None** | The explain tab is there |
| `bucket == "b3"` && `n > 500` (400) | **None**; `Results` is the only tab | — |

Pressing "Run query" while "Query explain" is open takes the console back to `Results`, and opening the tab again showed the numbers of the new run (12 ms → 6 ms, 0.006037s in the console).

### Avoiding a layout shift

In the first version, pressing the tab drew the console's JSON first (16px below the tab header), and 174 ms later the card was attached and pushed the JSON down to 310px. It waited for the 500 ms watch, loaded its CSS every time it was attached, and rendered asynchronously. Two things were measured before fixing it.

1. **Can it be decided at the moment the tab body appears?** The first `MutationObserver` callback came 5 to 6 ms after pressing the tab, and `fire-code-block` with its text (including `executionDuration`) was already there.
2. **Does the height animation of the tab group jump?** With a fake card of 278px inserted in that callback, the fake was at 16px and the code block at 310px from the first frame, with no frames in between.

The same measurement was repeated three times after the fix. In all three the card was at 16px and the code block at 310px from the first frame, and neither moved afterwards.

## 11. Enterprise query editors, 2026-10-22

The editors of Native mode and of MongoDB compatibility mode got a card in the same place.

### Measured

- **It is the same component.** In both the Native (`enerprise-mode`, `?view=editor-view`) and the MongoDB-compatible (`enter-mongo`, no view) editor, the result card is `f7e-single-panel-data-explorer … f7e-data-table > mat-card > mat-tab-group`, a run creates the tabs `Results | Query explain`, and the body of "Query explain" is `f7e-data-table-explain-tab-content > fire-code-block`. Before a run there is only the "Results" tab.
- **The content is the text of `explainStats.data.value`, unchanged**: `Execution:` (returned, `query id`, data read, rows scanned), `Billing:` (read units) and `Tree:` (the operator tree: `•` nodes, attribute lines, and under `Execution:` the rows returned, `latency: X (local Y)` and rows scanned). **Mongo has no `query id`.** The code block has the text both as one element per line and as a text node **joined without line breaks**.
- Measured runs: the default text of the Native editor (`db.pipeline().database().limit(100)`) returned 100 results, 3 read units, Compute → Compute → TableScan. The default Mongo template (a collection that does not exist) returned 0 results, 0 read units, Compute → Compute → MajorSort → Compute → Compute → TableScan.
- The meaning of the nodes comes from the official document "Query execution reference" (SeekingScan, SequentialScan, UniqueScan, IndexSeek, Fetch, TableScan, HashAggregate, MajorSort, Compute, Filter, Limit, Offset …). A read unit is 4 KiB (from the document comparing the editions).

### What was built

- **Data**: the record of an editor run (`PipelineRun` in `pipeline.ts`) also keeps the text of the response's last element as `explainText`. `pipelineExplain.ts` reads that text into the summary and the tree (the depth is the column of the `•`).
- **Gate**: the gate of the query builder's card was widened. The ancestor of the anchor (`f7e-query-view` / `f7e-single-panel-data-explorer`) tells which screen it is. In the editors the card is attached only when the text of **the last run of the database in the URL** is on the screen, compared with all whitespace removed. Mongo has no `query id`, but the `latency` of each node differs from run to run, which is identity enough.
- **Card** (`PipelineExplainCard.tsx`): the summary (returned, read units, latency (of the root), data read, rows scanned) and an **Execution tree** table. Its columns are the node (indented by depth, with one line for the attribute that sets it apart), a bar for rows returned (with rows scanned, if any) and a bar for own time. Own time is `(local …)`, and for a leaf node it is `latency` itself. `<1 ms` is drawn as 0.5 ms in the bar only. The tooltip of a node's name has the description of the node and its original lines. No judgment is made here either: TableScan has no warning color, and its description only says that it scans the whole collection without an index.

### Seen in the real console

| Screen | Card | Shift |
|---|---|---|
| Query builder `bigcoll` | Index table `bigcoll`, ↑Document ID, Collection, Automatic | — |
| Query builder `fx_basic` status/total | `fx_basic`, ↑status ↓total ↓Document ID, Collection, Composite | — |
| Native editor | Returned 100, read units 3, 88.11 ms, 11.63 KiB, 100; Compute (<1 ms) → Compute (<1 ms) → TableScan (87.28 ms, 100 rows scanned) | From the first frame (20 ms): card at 16px, code block at 299px |
| Mongo editor | Returned 0, read units 0, 3.14 ms, 0; a tree of 6 levels (MajorSort `[$v_5 ASC] · limit 10`, TableScan `**/my_collection`) | From the first frame: 16px, 410px |

### What this does not prove

- The real text of **runs that use an index** (SequentialScan, IndexSeek, Fetch) was not seen at that time. They are covered with handmade text and the examples of the documentation. A tree in which a node has several children (NestedLoopJoin, Concat) was not seen either.
- The official documentation says the form of the text may change. If something cannot be read, only that cell or that tree is left out, and if the identity check fails the card is not attached (the console's text stays).

## 12. Views, 2026-10-23

A button that chooses the view sits to the left of the copy button of the console's code block. There are three choices, and the default is the console as it is. The idea comes from Notion's Mermaid block (code, split, preview).

### Decisions

- **The names are Raw, Split and Visual.** "Raw" means that the explain text the console shows (JSON in the query builder, `Execution:`/`Tree:` text in the editors) is not touched.
- **Raw is the default**: the console as it is, without a card. For a user who does not know this feature, only one button is added.
- **It is stored in this device's `storage.local`** under the key `queryExplainView` (`'split'` | `'visual'`; for Raw the key is deleted). The query builder and the editors of every console tab follow the same value, and a choice made in another tab is picked up through `storage.onChanged` without a reload. An unknown or unreadable value means Raw. A choice changes the screen first and is written afterwards; if the write fails, it is reverted.
- **Button**: it shows the icon of the current view. Pressing it opens a small box below with three icons (the current one looks pressed, `aria-pressed`). Choosing one closes the box and returns the focus to the button. Pressing outside or Escape closes it.
- **The card sits in a box inside the console's code block** (`.expandable-content-container`). In Visual, the box with the raw text is hidden with `display: none`. **The copy button stays in all three views** and copies the console's raw text.
- **If no summary can be made for a run, there is neither button nor card.** When no run was received, when it is a different run (such as COUNT), or when it is another database or a failed run in an editor, the console stays as it is even if Visual was chosen (the raw text is not hidden).

### Measured

The console's code block looks like this (the same in the query builder and the editors).

```
fire-code-block.has-copyable-snippet       position: relative, overflow: hidden, border 1px rgba(211, 227, 253, 0.3), radius 8px
  div.code-wrapper                          position: relative
    fire-expandable.is-expanded             position: relative, overflow: hidden   ← the box the button is positioned in
      div.fire-expandable
        div.expandable-content-container    ← the card goes first, the button last
          div.fire-code-block               the raw text (padding 20px 40px 20px 20px)  ← hidden in Visual
          button.mdc-icon-button            copy: 40×40, position: absolute, top 0, right 0, color rgba(255, 255, 255, 0.6) (dark)
```

So the button's host is attached at the end of the same box with `position: absolute; top: 0; right: 40px`, and it looks like the copy button (a 40px circle with the same text color, the console variable `--theme-color-ink-2`).

### Seen in the real console (Chrome 155, Korean console, dark)

| Screen, view | Raw text | Block height | Button, copy |
|---|---|---|---|
| Query builder `bigcoll`, Raw (default) | visible | 542 | button at x 1263, copy at x 1303 (both 40×40, same color) |
| Same run, Split | visible | 852 (card 310) | unchanged |
| Same run, Visual | `display: none` | 311 (card 309) | unchanged |
| Native editor, Visual | `display: none` | 269 | unchanged |
| Native editor, Raw | visible | 782 | unchanged |

Visual survived a reload, and only the card was visible from the first frame after opening "Query explain". All 49 frames captured after the body appeared showed the same state. The raw text never flashes for a frame.

### What this does not prove

- **Not seen in the real console**: the views in the Mongo editor, Split in the editors, following a choice made in another tab (covered only by tests), the light theme, the English console, a narrow window.
- Like the copy button, the button lies over the raw text. The right padding of the raw text box (40px) is meant for the copy button, so **a very long first line** can run under the button. The first lines measured were `{` and `Execution:`, which do not overlap.
- Since 2026-12-19 there is one more button in front of this one, which asks Gemini (`explainGemini/`). The measurements above are older than that.

## Appendix A. The measured `explainMetrics` (2026-10-22)

Document values are not included. The order of the keys is that of the response.

```json
{
  "bigcoll LIMIT 100 (runQuery)": {
    "planSummary": { "indexesUsed": [{ "properties": "(__name__ ASC)", "query_scope": "Collection" }] },
    "executionStats": {
      "resultsReturned": "67", "executionDuration": "0.007278s", "readOperations": "67",
      "debugStats": {
        "billing_details": { "index_entries_billable": "0", "documents_billable": "67", "min_query_cost": "0", "small_ops": "0" },
        "documents_scanned": "67", "index_entries_scanned": "67"
      }
    }
  },
  "fx_bulk_10k bucket == b3 && n == 13 (runQuery)": {
    "planSummary": {
      "indexesUsed": [
        { "properties": "(bucket ASC, __name__ ASC)", "query_scope": "Collection" },
        { "properties": "(n ASC, __name__ ASC)", "query_scope": "Collection" }
      ]
    },
    "executionStats": {
      "resultsReturned": "1", "executionDuration": "0.026981s", "readOperations": "1",
      "debugStats": {
        "billing_details": { "index_entries_billable": "0", "documents_billable": "1", "min_query_cost": "0", "small_ops": "0" },
        "index_entries_scanned": "3", "documents_scanned": "1"
      }
    }
  },
  "fx_bulk_10k bucket == zz, 0 results (runQuery)": {
    "planSummary": { "indexesUsed": [{ "properties": "(bucket ASC, __name__ ASC)", "query_scope": "Collection" }] },
    "executionStats": {
      "executionDuration": "0.006524s", "readOperations": "1",
      "debugStats": {
        "index_entries_scanned": "0",
        "billing_details": { "index_entries_billable": "0", "documents_billable": "0", "min_query_cost": "1", "small_ops": "0" },
        "documents_scanned": "0"
      }
    }
  },
  "fx_bulk_10k COUNT bucket == b3 (runAggregationQuery)": {
    "planSummary": { "indexesUsed": [{ "properties": "(bucket ASC, __name__ ASC)", "query_scope": "Collection" }] },
    "executionStats": {
      "resultsReturned": "1", "executionDuration": "0.006224s", "readOperations": "1",
      "debugStats": {
        "documents_scanned": "0", "index_entries_scanned": "1000",
        "billing_details": { "index_entries_billable": "1000", "documents_billable": "0", "min_query_cost": "0", "small_ops": "0" }
      }
    }
  }
}
```
