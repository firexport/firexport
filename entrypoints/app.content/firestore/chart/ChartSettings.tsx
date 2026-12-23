import { Fragment, useId, useState } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import { ExpandMoreIcon, GeminiSparkIcon } from '../../ui/icons'
import { useChartSections } from './hooks'
import type { PanelModel, PanelRow } from './panel'
import { originOf } from './spec'
import type { AiLayer, LayerName, SpecPatch } from './spec'
import { toggleChartSection } from './state'
import type { ChartSection } from './state'

// The **settings panel** of the chart (2026-12-15, result charts; `.rc-panel` of the chosen design). panel.ts decides
// the items (what can be chosen for the chart drawn now) and this file only draws them. Each item says on its right
// where its value came from: 'Auto' if the rules set it, 'Gemini' if Gemini suggested it, nothing if the user chose it
// (a chosen value is locked: it stays through a rerun and through a new Gemini suggestion).
//
// The 'Axis' and 'Display' sections start collapsed. The tab remembers which ones are expanded (state.ts).

type Layers = { ai: AiLayer | null; user: SpecPatch }

type Props = {
  panel: PanelModel
  layers: Layers
  /** A value was chosen in an item. */
  onChoose: (row: PanelRow, value: string | boolean) => void
  /**
   * Focus left a text field, if the value changed in the meantime. (Analytics are sent once here, not per character.)
   */
  onCommit: (row: PanelRow) => void
}

function Mark({ origin }: { origin: LayerName }) {
  const t = useMessages()

  if (origin === 'rule') {
    return <span className="rc-mark auto">{t.resultChart.panel.auto}</span>
  }

  if (origin === 'ai') {
    return (
      <span className="rc-mark ai">
        <span className="icon">
          <GeminiSparkIcon />
        </span>
        Gemini
      </span>
    )
  }

  return <span className="rc-mark" />
}

/**
 * A text field (the title). While typing it shows the typed text (the automatic title does not cut in even when
 * everything is erased), and when focus leaves it goes back to the current title.
 */
function TextControl({
  id,
  row,
  onChoose,
  onCommit,
}: {
  id: string
  row: Extract<PanelRow, { control: 'text' }>
  onChoose: Props['onChoose']
  onCommit: Props['onCommit']
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [isDirty, setIsDirty] = useState(false)

  return (
    <input
      id={id}
      className="rc-input"
      type="text"
      autoComplete="off"
      spellCheck={false}
      maxLength={row.maxLength}
      value={draft ?? row.value}
      onChange={(event) => {
        setDraft(event.target.value)
        setIsDirty(true)
        onChoose(row, event.target.value)
      }}
      onBlur={() => {
        setDraft(null)

        if (isDirty) {
          setIsDirty(false)
          onCommit(row)
        }
      }}
      onKeyDown={(event) => {
        // Keeps keys from leaking into the console's shortcuts, because this is a text field.
        event.stopPropagation()

        if (event.key === 'Enter') {
          event.currentTarget.blur()
        }
      }}
    />
  )
}

function Row({ row, layers, onChoose, onCommit }: { row: PanelRow } & Omit<Props, 'panel'>) {
  const id = useId()
  let control: React.ReactNode

  if (row.control === 'select') {
    control = (
      <select
        id={id}
        className="rc-select"
        value={row.value}
        disabled={row.disabled}
        onChange={(event) => {
          onChoose(row, event.target.value)
        }}
      >
        {row.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    )
  } else if (row.control === 'switch') {
    control = (
      <button
        id={id}
        type="button"
        className="rc-switch"
        role="switch"
        aria-checked={row.value}
        onClick={() => {
          onChoose(row, !row.value)
        }}
      >
        <i />
      </button>
    )
  } else {
    control = <TextControl id={id} row={row} onChoose={onChoose} onCommit={onCommit} />
  }

  return (
    <div className="rc-row" data-row={row.key}>
      <label htmlFor={id}>{row.label}</label>
      {control}
      <Mark origin={originOf(layers, row.path)} />
    </div>
  )
}

export function ChartSettings({ panel, layers, onChoose, onCommit }: Props) {
  const t = useMessages()
  const open = useChartSections()
  const sections: { id: ChartSection; name: string; rows: PanelRow[] }[] = [
    { id: 'axis', name: t.resultChart.panel.axis, rows: panel.axis },
    { id: 'display', name: t.resultChart.panel.display, rows: panel.display },
  ]

  return (
    <aside className="rc-panel">
      {panel.main.map((row) => (
        <Row key={row.key} row={row} layers={layers} onChoose={onChoose} onCommit={onCommit} />
      ))}
      {sections.map((section) =>
        // A section with no items for this chart is not shown ('Axis' for a number).
        section.rows.length === 0 ? null : (
          <Fragment key={section.id}>
            <button
              type="button"
              className="rc-sec"
              aria-expanded={open.includes(section.id)}
              onClick={() => {
                toggleChartSection(section.id)
              }}
            >
              {section.name}
              <span className="icon">
                <ExpandMoreIcon />
              </span>
            </button>
            {open.includes(section.id)
              ? section.rows.map((row) => (
                  <Row key={row.key} row={row} layers={layers} onChoose={onChoose} onCommit={onCommit} />
                ))
              : null}
          </Fragment>
        ),
      )}
    </aside>
  )
}

/**
 * The height of one item row and one section header row (`.rc-row` and `.rc-sec` in style.scss), and the height of the
 * legend's slot above the picture (`.rc-legend`).
 */
const ROW_HEIGHT = 36
const SECTION_HEIGHT = 40
export const LEGEND_HEIGHT = 28

/**
 * The height of the picture: the bottom of the panel lines up with the bottom of the picture (the chosen design: number
 * of rows × 36 + two section headers − the legend slot, between 372 and 560). The height stays the same when the panel
 * is collapsed (the picture does not move up or down on collapse).
 */
export function plotHeight(panel: PanelModel, open: readonly ChartSection[]): number {
  const sections = [
    { id: 'axis' as const, rows: panel.axis },
    { id: 'display' as const, rows: panel.display },
  ].filter((section) => section.rows.length > 0)
  const rows =
    panel.main.length +
    sections.reduce((sum, section) => sum + (open.includes(section.id) ? section.rows.length : 0), 0)

  return Math.max(372, Math.min(560, rows * ROW_HEIGHT + sections.length * SECTION_HEIGHT - LEGEND_HEIGHT))
}
