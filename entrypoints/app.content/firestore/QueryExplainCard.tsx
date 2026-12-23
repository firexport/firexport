import { useId, useState } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import type { Messages } from '../../../utils/i18n/messages/en'
import { ArrowDownIcon, ArrowUpIcon, HelpIcon } from '../ui/icons'
import { FirexportBrand } from '../ui/FirexportLogo'
import { INDEX_ENTRIES_PER_READ, kindOfExplainIndex } from './queryExplain'
import type { ExplainBilling, ExplainIndex, ExplainIndexField, QueryExplain } from './queryExplain'

// The summary card placed at the top of the "Query explain" tab of the query builder's result card (2026-10-22, stage 1
// of docs/query-explain-visualization.md).
//
// In that tab the console draws `explainMetrics` of the run's response as raw JSON, with a single copy button. This
// card appears **above** that JSON and answers two questions: why this run cost this many reads (billing details), and
// how much of the indexes was scanned (scan counts against the returned count, and the indexes used). The JSON and the
// copy button of the console stay as they are.
//
// - The indexes used are drawn like the table in the console's "Indexes" tab: Collection ID, Fields indexed (arrows),
//   Query scope, Type (Automatic/Composite). `__name__` is spelled out as Document ID and the original text is kept in
//   the tooltip. The help in the header is an explanation that opens when pressed (see the comment of Indexes).
// - **It makes no judgment.** There is no warning color and no "create an index". In one measurement a merge query that
//   used two indexes together scanned only 3 entries and returned 1 result (§2.2 of the design), and there is no data
//   to set a threshold by.
// - **When a field that may change (`debugStats`, `indexesUsed`) cannot be read, only that line is left out.** The
//   summary line (Returned, Billed reads, Server time) comes from fields the documentation says do not change, so it is
//   always there; if they cannot be read, the gate does not attach this card.
// - It draws the explanation it was given when attached. When the run changes, the gate detaches it and attaches a new
//   one (see the comment of `latest` in queryExplain.ts).
// - It says who drew the box, with the logo and name (for the same reason as the brand line of PanelGoTo). It does not
//   depend on the plan (the console already draws the same JSON, so it is free).
// - **It follows the view setting** (2026-10-23): with the default (Raw) it is not attached, with Split it is above the
//   console's raw output, with Visual it appears instead of the raw output. Its place is **inside** the console's code
//   block (the gate decides). The analytics (`ui_view`) are sent by the view button (ExplainViewSelect.tsx): the card
//   is not attached in every view, so it could not count how often the tab is opened.

/**
 * `collectionId` is the collection (group) ID the query builder URL asks for (collectionIdOfQueryUrl in
 * queryExplain.ts), or null if unknown.
 */
export function QueryExplainCard({
  explain,
  collectionId = null,
}: {
  explain: QueryExplain
  collectionId?: string | null
}) {
  const t = useMessages()

  return (
    <section className="query-explain" aria-label={t.queryExplain.title}>
      <div className="brand">
        <FirexportBrand size={14} />
        <span className="title">{t.queryExplain.title}</span>
      </div>

      <dl className="summary">
        <div>
          <dt>{t.queryExplain.returned}</dt>
          <dd>{explain.resultsReturned.toLocaleString(t.intl)}</dd>
        </div>
        <div>
          <dt>{t.queryExplain.reads}</dt>
          <dd>{explain.readOperations.toLocaleString(t.intl)}</dd>
        </div>
        <div>
          <dt>{t.queryExplain.serverTime}</dt>
          <dd>{t.queryExplain.milliseconds(explain.durationMs)}</dd>
        </div>
      </dl>

      {explain.billing !== null && <Billing billing={explain.billing} readOperations={explain.readOperations} t={t} />}
      {explain.scanned !== null && <Scans scanned={explain.scanned} resultsReturned={explain.resultsReturned} t={t} />}
      {explain.indexes !== null && <Indexes indexes={explain.indexes} collectionId={collectionId} t={t} />}
    </section>
  )
}

/**
 * What the query explain tab of the script (jsQuery/JsQueryExplain.tsx, 2026-12-19) draws inside an expanded row. It
 * uses the parts of the card above unchanged: the three summary items (Returned, Billed reads, Server time) are left
 * out because they are already in the row, and there is no brand line either (the whole Script screen belongs to the
 * extension). If `explain` is null (an explain that only looked at the plan without running, or a grouped row), only
 * the indexes are drawn.
 */
export function QueryExplainDetail({
  explain,
  indexes,
  collectionId,
}: {
  explain: QueryExplain | null
  indexes: ExplainIndex[] | null
  collectionId: string | null
}) {
  const t = useMessages()

  return (
    <section className="query-explain">
      {explain !== null && explain.billing !== null && (
        <Billing billing={explain.billing} readOperations={explain.readOperations} t={t} />
      )}
      {explain !== null && explain.scanned !== null && (
        <Scans scanned={explain.scanned} resultsReturned={explain.resultsReturned} t={t} />
      )}
      {indexes !== null && <Indexes indexes={indexes} collectionId={collectionId} t={t} />}
    </section>
  )
}

/**
 * Where the reads came from. The formula of the billing documentation
 * (`documents + ⌈index entries ÷ 1000⌉ + minimum + small_ops`) is written with an equals sign only when it matches the
 * server's `readOperations`, and terms that are 0 are left out. If it does not match or there is an unknown field, only
 * the field names and values are listed: we do not pretend to have computed it by a rule we do not know.
 */
function Billing({ billing, readOperations, t }: { billing: ExplainBilling; readOperations: number; t: Messages }) {
  if (!billing.isBalanced) {
    return (
      <p className="billing">
        <span className="label">{t.queryExplain.billingDetails}</span>{' '}
        {billing.items.map(({ key, value }) => t.queryExplain.billingItem(key, value)).join(' · ')}
      </p>
    )
  }

  const terms: string[] = []

  for (const { key, value } of billing.items) {
    if (value === 0) {
      continue
    }

    if (key === 'documents_billable') {
      terms.push(t.queryExplain.documents(value))
    } else if (key === 'index_entries_billable') {
      terms.push(t.queryExplain.indexEntries(value, Math.ceil(value / INDEX_ENTRIES_PER_READ)))
    } else if (key === 'min_query_cost') {
      terms.push(t.queryExplain.minimumCharge(value))
    } else {
      terms.push(t.queryExplain.billingItem(key, value))
    }
  }

  return (
    <p className="billing">
      {t.queryExplain.readsEquals(readOperations)} {terms.join(' + ')}
    </p>
  )
}

/** Index entries scanned, documents scanned, and returned. Linear bars scaled to the largest of the three. */
function Scans({
  scanned,
  resultsReturned,
  t,
}: {
  scanned: NonNullable<QueryExplain['scanned']>
  resultsReturned: number
  t: Messages
}) {
  const rows = [
    { key: 'index-entries', label: t.queryExplain.indexEntriesScanned, value: scanned.indexEntries },
    { key: 'documents', label: t.queryExplain.documentsScanned, value: scanned.documents },
    { key: 'returned', label: t.queryExplain.returned, value: resultsReturned },
  ]
  const max = Math.max(1, ...rows.map((row) => row.value))

  return (
    <div className="scans">
      {rows.map((row) => (
        <div key={row.key} className={`scan ${row.key}`}>
          <span className="scan-label">{row.label}</span>
          <span className="bar" aria-hidden="true">
            <span className="fill" style={{ width: `${(row.value / max) * 100}%` }} />
          </span>
          <span className="scan-value">{row.value.toLocaleString(t.intl)}</span>
        </div>
      ))}
      {resultsReturned > 0 && (
        <p className="ratio">{t.queryExplain.perResult(scanned.indexEntries / resultsReturned)}</p>
      )}
    </div>
  )
}

type HelpTopic = 'fields' | 'scope' | 'automatic'

/**
 * The indexes used, with the same columns as the composite index table in the console's "Indexes" tab (measured
 * 2026-10-22, by design): Collection ID · Fields indexed · Query scope, plus a **Type** the console's table does not
 * have (automatic or composite; kindOfExplainIndex in queryExplain.ts). The index ID and status are not shown (decided
 * the same day).
 *
 * - **Fields**: a direction arrow as in the console (↑ ascending ↓ descending, the same Material shape) and the field
 *   path. A field name is user data, so it stays as is (monospace), and `__name__` is spelled out as "Document ID" and
 *   dimmed (it comes at the end of almost every index to make the order unique). The tooltip of a chip has the
 *   direction word and the original text (`__name__ ASC`). An unknown direction word is shown verbatim, and so are
 *   `properties` that cannot be split into fields.
 * - **Query scope**: in the words of the console (Collection, Collection group). The tooltip has the original text. The
 *   explain gave `Collection group` with a lowercase g (measured), so case is ignored.
 * - **Help**: pressing the ? next to a header or an automatic index opens a one-line explanation below the table (in
 *   our own words, based on the console's help popovers). Hovering shows the same text as a tooltip. Only one is open
 *   at a time.
 * - With two or more there is one line below, which does not say whether that is good or bad.
 */
function Indexes({ indexes, collectionId, t }: { indexes: ExplainIndex[]; collectionId: string | null; t: Messages }) {
  const [help, setHelp] = useState<HelpTopic | null>(null)
  const helpId = useId()
  const helpText = (topic: HelpTopic) =>
    topic === 'fields'
      ? t.queryExplain.helpFields
      : topic === 'scope'
        ? t.queryExplain.helpScope
        : t.queryExplain.helpAutomatic
  const helpButton = (topic: HelpTopic, label: string) => (
    <button
      type="button"
      className="help"
      aria-label={t.queryExplain.helpAbout(label)}
      aria-expanded={help === topic}
      aria-controls={helpId}
      title={helpText(topic)}
      onClick={() => setHelp((open) => (open === topic ? null : topic))}
    >
      <span className="icon">
        <HelpIcon />
      </span>
    </button>
  )

  return (
    <div className="indexes">
      <span className="label">{t.queryExplain.indexesUsed}</span>
      <table className="index-table">
        <thead>
          <tr>
            <th scope="col">{t.queryExplain.collectionId}</th>
            <th scope="col">
              {t.queryExplain.indexedFields}
              {helpButton('fields', t.queryExplain.indexedFields)}
            </th>
            <th scope="col">
              {t.queryExplain.queryScope}
              {helpButton('scope', t.queryExplain.queryScope)}
            </th>
            <th scope="col">{t.queryExplain.indexKind}</th>
          </tr>
        </thead>
        <tbody>
          {indexes.map((index, position) => {
            const kind = kindOfExplainIndex(index)

            return (
              // INFO: the key is the position. The order is that of the response, and the same index can come twice. It
              // does not change once attached.
              <tr key={position} className="index" title={index.properties}>
                <td className="collection-id">{collectionId === null ? '—' : <code>{collectionId}</code>}</td>
                <td className="fields">
                  <div className="field-list">
                    {index.fields === null ? (
                      <code className="field">{index.properties}</code>
                    ) : (
                      index.fields.map((field, fieldPosition) => <IndexField key={fieldPosition} field={field} t={t} />)
                    )}
                  </div>
                </td>
                <td className="scope" title={index.scope ?? undefined}>
                  {index.scope === null ? '—' : scopeLabel(index.scope, t)}
                </td>
                <td className="kind">
                  {kind === 'automatic' ? (
                    <>
                      {t.queryExplain.kindAutomatic}
                      {helpButton('automatic', t.queryExplain.kindAutomatic)}
                    </>
                  ) : kind === 'composite' ? (
                    t.queryExplain.kindComposite
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="help-text" id={helpId} hidden={help === null}>
        {help === null ? '' : helpText(help)}
      </p>
      {indexes.length > 1 && <p className="together">{t.queryExplain.usedTogether(indexes.length)}</p>}
    </div>
  )
}

/**
 * One field: a direction arrow and the path. The name of the arrow and the tooltip of the chip are the direction word,
 * and the tooltip also has the original text (`bucket ASC`).
 */
function IndexField({ field, t }: { field: ExplainIndexField; t: Messages }) {
  const isName = field.path === '__name__'
  const raw = field.mode === null ? field.path : `${field.path} ${field.mode}`
  const direction =
    field.mode === 'ASC' ? t.queryExplain.ascending : field.mode === 'DESC' ? t.queryExplain.descending : null

  return (
    <span className={isName ? 'field name-field' : 'field'} title={direction === null ? raw : `${direction} · ${raw}`}>
      {direction !== null && (
        <span className="icon direction" role="img" aria-label={direction}>
          {field.mode === 'ASC' ? <ArrowUpIcon /> : <ArrowDownIcon />}
        </span>
      )}
      {isName ? <span className="path">{t.queryExplain.documentId}</span> : <code className="path">{field.path}</code>}
      {direction === null && field.mode !== null && <span className="mode"> {field.mode}</span>}
    </span>
  )
}

/**
 * Translates only the scope values named in the documentation, ignoring case (the explain had `Collection group`).
 * Unknown ones stay verbatim.
 */
function scopeLabel(scope: string, t: Messages): string {
  const normalized = scope.toLowerCase()

  if (normalized === 'collection') {
    return t.queryExplain.scopeCollection
  }

  if (normalized === 'collection group') {
    return t.queryExplain.scopeCollectionGroup
  }

  if (normalized === 'includes ancestors') {
    return t.queryExplain.scopeIncludesAncestors
  }

  return scope
}
