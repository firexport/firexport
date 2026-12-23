import { useId, useState } from 'react'
import type { ReactNode } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import type { Messages } from '../../../utils/i18n/messages/en'
import { HelpIcon } from '../ui/icons'
import { FirexportBrand } from '../ui/FirexportLogo'
import { flattenPlan, localLatencyMsOf, localLatencyTextOf, planNodeDetail } from './pipelineExplain'
import type { PipelineExplain, PlanNode } from './pipelineExplain'

// The summary card placed at the top of the "Query explain" tab of the Enterprise query editor (Native and MongoDB
// compatibility; since 2026-10-22, docs/query-explain-visualization.md §11). It has the same place, the same brand line
// and the same rules as the card of the query builder (QueryExplainCard.tsx); only the content differs. The explain of
// the editor is text, not JSON (pipelineExplain.ts), and it has an **execution tree** instead of indexes.
//
// - **Summary**: Returned · Read units · Latency (`latency` of the tree root) · Data read · Rows scanned. Items that
//   could not be read are left out.
// - **Execution tree**: the tree of the console text as a table, from top (root) to bottom (leaves), indented by depth.
//   Each node has its name (tooltip: a description in our own words based on the official documentation, and the
//   original lines of that node), one line with the attributes that identify it (`source`, `keys=[…]`, `fields` …),
//   **rows returned** (a bar scaled to the largest row count in the tree, together with rows scanned if there are any)
//   and **own time** (a bar scaled to the latency of the root: where the time went). It makes no judgment: TableScan
//   has no warning color either (the description only says what the node is).
// - Two help items (Execution tree · Read units): as in the query builder card, pressing one opens a line below.
// - Like the query builder card, it follows the view setting (2026-10-23), and the view button sends the analytics (see
//   the header comment of QueryExplainCard.tsx).

type HelpTopic = 'tree' | 'readUnits'

export function PipelineExplainCard({ explain }: { explain: PipelineExplain }) {
  const t = useMessages()
  const [help, setHelp] = useState<HelpTopic | null>(null)
  const helpId = useId()

  const helpText = (topic: HelpTopic) =>
    topic === 'tree' ? t.pipelineExplain.helpTree : t.pipelineExplain.helpReadUnits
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
  const latency = explain.root?.stats.latency ?? null
  const summary: { key: string; label: ReactNode; value: string }[] = []

  if (explain.resultsReturned !== null) {
    summary.push({
      key: 'returned',
      label: t.queryExplain.returned,
      value: explain.resultsReturned.toLocaleString(t.intl),
    })
  }

  if (explain.readUnits !== null) {
    summary.push({
      key: 'read-units',
      label: (
        <>
          {t.pipelineExplain.readUnits}
          {helpButton('readUnits', t.pipelineExplain.readUnits)}
        </>
      ),
      value: explain.readUnits.toLocaleString(t.intl),
    })
  }

  if (latency !== null) {
    summary.push({ key: 'latency', label: t.pipelineExplain.latency, value: latency })
  }

  if (explain.dataBytesRead !== null) {
    summary.push({ key: 'data-read', label: t.pipelineExplain.dataRead, value: explain.dataBytesRead })
  }

  if (explain.rowsScanned !== null) {
    summary.push({
      key: 'rows-scanned',
      label: t.pipelineExplain.rowsScanned,
      value: explain.rowsScanned.toLocaleString(t.intl),
    })
  }

  return (
    <section className="query-explain" aria-label={t.queryExplain.title}>
      <div className="brand">
        <FirexportBrand size={14} />
        <span className="title">{t.queryExplain.title}</span>
      </div>

      {summary.length > 0 && (
        <dl className="summary">
          {summary.map((item) => (
            <div key={item.key} className={item.key}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {explain.root !== null && (
        <div className="plan">
          <span className="label">
            {t.pipelineExplain.tree}
            {helpButton('tree', t.pipelineExplain.tree)}
          </span>
          <PlanTable root={explain.root} t={t} />
        </div>
      )}

      <p className="help-text" id={helpId} hidden={help === null}>
        {help === null ? '' : helpText(help)}
      </p>
    </section>
  )
}

/**
 * What the query explain tab of the script (jsQuery/JsQueryExplain.tsx, 2026-12-19) draws inside an expanded row. It
 * uses the parts of the card above unchanged: of the five summary items it leaves out the three already in the row
 * (Returned, Read units, Latency) and keeps only Data read and Rows scanned, in small size. There is no brand line
 * either.
 */
export function PipelineExplainDetail({ explain }: { explain: PipelineExplain }) {
  const t = useMessages()
  const [isHelpOpen, setIsHelpOpen] = useState(false)
  const helpId = useId()
  const summary: { key: string; label: string; value: string }[] = []

  if (explain.dataBytesRead !== null) {
    summary.push({ key: 'data-read', label: t.pipelineExplain.dataRead, value: explain.dataBytesRead })
  }

  if (explain.rowsScanned !== null) {
    summary.push({
      key: 'rows-scanned',
      label: t.pipelineExplain.rowsScanned,
      value: explain.rowsScanned.toLocaleString(t.intl),
    })
  }

  return (
    <section className="query-explain">
      {summary.length > 0 && (
        <dl className="summary small">
          {summary.map((item) => (
            <div key={item.key} className={item.key}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {explain.root !== null && (
        <div className="plan">
          <span className="label">
            {t.pipelineExplain.tree}
            <button
              type="button"
              className="help"
              aria-label={t.queryExplain.helpAbout(t.pipelineExplain.tree)}
              aria-expanded={isHelpOpen}
              aria-controls={helpId}
              title={t.pipelineExplain.helpTree}
              onClick={() => setIsHelpOpen((open) => !open)}
            >
              <span className="icon">
                <HelpIcon />
              </span>
            </button>
          </span>
          <PlanTable root={explain.root} t={t} />
        </div>
      )}

      <p className="help-text" id={helpId} hidden={!isHelpOpen}>
        {isHelpOpen ? t.pipelineExplain.helpTree : ''}
      </p>
    </section>
  )
}

/**
 * The execution tree, top to bottom. The bar for rows returned is scaled to the largest row count in the tree, the bar
 * for own time to the latency of the root.
 */
function PlanTable({ root, t }: { root: PlanNode; t: Messages }) {
  const rows = flattenPlan(root)
  const maxRecords = Math.max(1, ...rows.map(({ node }) => node.stats.recordsReturned ?? 0))
  const totalMs = root.stats.latencyMs ?? Math.max(0, ...rows.map(({ node }) => localLatencyMsOf(node) ?? 0))

  return (
    <table className="plan-table">
      <thead>
        <tr>
          <th scope="col">{t.pipelineExplain.node}</th>
          <th scope="col">{t.pipelineExplain.recordsReturned}</th>
          <th scope="col">{t.pipelineExplain.localTime}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ node, depth }, position) => {
          const detail = planNodeDetail(node)
          const records = node.stats.recordsReturned
          const localMs = localLatencyMsOf(node)
          const localText = localLatencyTextOf(node)
          const description = nodeDescription(node.name, t)

          return (
            // INFO: the key is the position, because the tree does not change once it is attached.
            <tr key={position} className="plan-node">
              <td className="node" style={{ paddingLeft: `${depth * 16}px` }}>
                <span
                  className="node-name"
                  title={[description, ...node.lines].filter((line) => line !== null).join('\n')}
                >
                  {node.name}
                </span>
                {detail !== null && <code className="node-detail">{detail}</code>}
              </td>
              <td className="records">
                {records !== null && (
                  <>
                    <span className="bar" aria-hidden="true">
                      <span className="fill" style={{ width: `${(records / maxRecords) * 100}%` }} />
                    </span>
                    <span className="value">
                      {records.toLocaleString(t.intl)}
                      {node.stats.recordsScanned !== null && (
                        <span className="scanned"> · {t.pipelineExplain.scanned(node.stats.recordsScanned)}</span>
                      )}
                    </span>
                  </>
                )}
              </td>
              <td className="time">
                {localText !== null && (
                  <>
                    <span className="bar" aria-hidden="true">
                      <span
                        className="fill"
                        style={{
                          width: `${totalMs > 0 && localMs !== null ? Math.min(100, (localMs / totalMs) * 100) : 0}%`,
                        }}
                      />
                    </span>
                    <span className="value">{localText}</span>
                  </>
                )}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/**
 * The description of a node, in our own words based on the official documentation ("Query execution reference"). null
 * for an unknown node: the tooltip then has only the original lines.
 */
function nodeDescription(name: string, t: Messages): string | null {
  const descriptions: { [node: string]: string } = t.pipelineExplain.nodes

  return descriptions[name] ?? null
}
