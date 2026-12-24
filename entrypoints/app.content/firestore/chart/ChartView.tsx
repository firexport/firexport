import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'

import type { BugScreen } from '../../../../utils/github'
import { getMessages, useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { alertFailure } from '../../reportFailure'
import { useConsoleDark } from '../../ui/dialog'
import { FirexportBrand, useLogoHidden } from '../../ui/FirexportLogo'
import { DownloadIcon, GeminiSparkIcon, RestartIcon, TuneIcon } from '../../ui/icons'
import { useTopLayer } from '../../ui/useTopLayer'
import { hasAllFeatures, useProjectPlan } from '../../plan/projectPlan'
import { CutValuesDialog } from '../CutValuesDialog'
import type { CutPrompt } from '../CutValuesDialog'
import { useCutOriginals } from '../useCutOriginals'
import { copyToClipboard } from '../util'
import { ChartSettings, LEGEND_HEIGHT, plotHeight } from './ChartSettings'
import { basisTags, chartTitle, legendItems } from './describe'
import { drawChart } from './drawn'
import type { DrawnChart } from './drawn'
import { chartFilename, chartTsv, copyPng, pictureSvg, pngOfSvg, saveBlob } from './exportChart'
import { applyChartOffer, askChartGemini, stopChartGemini, useChartGemini } from './gemini'
import type { ChartGeminiSnapshot } from './gemini'
import { useChartPanelOpen, useChartScope, useChartSections, useShownChartSource } from './hooks'
import { KindIcon } from './kindIcons'
import { clockOf, columnName } from './labels'
import { cutUseOf, fillChartOriginals } from './originals'
import type { AskChartCut } from './originals'
import type { ChartTheme } from './palette'
import { panelModel, patchOfChoice } from './panel'
import type { PanelRow } from './panel'
import { isSameChart, patchOfCandidate } from './recommend'
import type { Candidate } from './recommend'
import { Plot } from './render/Plot'
import { renewChartModel } from './source'
import type { ChartModel, ChartSource } from './source'
import { CHART_TYPES } from './spec'
import type { ChartType, SpecPatch } from './spec'
import { patchChartUser, resetChartUser, setChartAi, setChartPanelOpen, toggleChartSeries } from './state'
import { trackChartEdit, trackChartExport, trackChartShown } from './track'
import type { ChartExportFormat } from './track'

// The **chart area** that is shown in place of the table (2026-12-15, result charts; `.rc`). It has four parts:
//
//   Toolbar          7 chart types · alternative chips · [Gemini suggestion] [Reset] [Save ▾] [Settings]
//   Basis line       1,000 results · ran at 14:03 (updated at 14:05 for a 'Real-time results' run) · limit reached · aggregation · top N · reduced · left out
//   Chart            legend (a click hides a series) + picture (value tooltip)
//   Settings panel   Auto · Gemini mark on each item
//
// Two stores decide what to draw: the run on screen (`shownChartSource` in source.ts, set by the gate) and the settings
// layers of its scope (state.ts). This file reads both, draws, and puts what was clicked into a layer. When the run
// changes (the query was run again), the same component redraws with the new result; the settings stay in the scope.
// For a 'Real-time results' run, a new version of the same run arrives every time the result changes (`version` in
// source.ts) and is redrawn the same way.
//
// A result with no field to chart (only identifiers, long text and arrays) shows a single line: "No fields to chart".
//
// Attaching and removing this, and hiding the table, is the gate's job (gate.tsx).

/** The screen of the bug form (utils/github.ts) for each place that has a chart. */
const REPORT_SCREENS: { [K in ChartSource['screen']]: BugScreen } = {
  firestore: 'Firestore, query builder',
  firestore_editor: 'Firestore, query editor (Enterprise)',
  firestore_mongo: 'Firestore, query editor (Enterprise)',
  firestore_script: 'Firestore, script',
}

/**
 * The table model and the suggestions of the run. null if they cannot be built (looks the same as having nothing to
 * draw).
 */
function modelOf(source: ChartSource): ChartModel | null {
  try {
    return source.model()
  } catch (e) {
    console.log(e)

    return null
  }
}

/**
 * What to draw. If it cannot be drawn with the settings layers, it falls back to the default chart of the rules, so one
 * layer never empties the screen.
 */
function draw(model: ChartModel, ai: SpecPatch | null, user: SpecPatch): DrawnChart | null {
  try {
    return drawChart(model, ai, user)
  } catch (e) {
    console.log(e)
  }

  try {
    return drawChart(model, null, {})
  } catch (e) {
    console.log(e)

    return null
  }
}

/** The name of an alternative chip. */
function candidateName(t: Messages, candidate: Candidate): string {
  const { name } = candidate

  if (name.kind === 'column') {
    return columnName(name.column)
  }

  if (name.variant === 'stacked') {
    return name.type === 'area' ? t.resultChart.stackedArea : t.resultChart.stackedBar
  }

  return name.variant === 'grouped' ? t.resultChart.groupedBar : t.resultChart.kinds[name.type]
}

/**
 * Fills in the cut values used by the drawn chart with the originals (originals.ts; query editor results only, with the
 * same setting and the same dialog). It runs once at the moment the drawn settings use cut values: if there is no need
 * to ask (the setting is 'Always' and access is allowed) it reads right away, and if it has to ask, `prompt` shows the
 * dialog. If values were replaced with originals, the table model is rebuilt (`renewChartModel`; the same component
 * redraws with the new values).
 *
 * The path that reads with Google permission is taken only in a project that has every feature (Pro, or the active
 * project). This is the same check as for exporting original values.
 */
function useChartOriginals(
  source: ChartSource,
  model: ChartModel | null,
  drawn: DrawnChart | null,
): { prompt: CutPrompt | null } {
  // The value itself is not used. A changed setting (saved in the popup, or 'Don’t show again' in another tab) is a
  // signal to look again. The value that decides is read from storage at that moment (header comment of originals.ts:
  // this state briefly holds the default right after mount).
  const originals = useCutOriginals()
  // Does not go ahead while the verdict is still being read. It runs once the verdict is known.
  const isFull = hasAllFeatures(useProjectPlan())
  const [prompt, setPrompt] = useState<CutPrompt | null>(null)
  /** The values in use changed while asking or reading, so it looks once more after that work is done. */
  const [again, setAgain] = useState(0)
  const serialRef = useRef(0)
  const isAliveRef = useRef(true)
  /**
   * Takes down the open dialog without an answer, when the chart area is removed (the query was run again, or the user
   * went back to the table).
   */
  const dropRef = useRef<(() => void) | null>(null)

  const ask = useCallback<AskChartCut>((asked) => {
    serialRef.current += 1

    const serial = serialRef.current

    return new Promise((resolve) => {
      const close = () => {
        dropRef.current = null
        setPrompt((current) => (current?.serial === serial ? null : current))
      }

      dropRef.current = () => {
        close()
        resolve(null)
      }

      setPrompt({
        ...asked,
        serial,
        answer: (answer) => {
          close()
          resolve(answer)
        },
      })
    })
  }, [])

  useEffect(() => {
    isAliveRef.current = true

    return () => {
      isAliveRef.current = false
      dropRef.current?.()
    }
  }, [])

  const run = source.pipelineRun
  const cutUse = useMemo(
    () => (run === null || model === null || drawn === null ? null : cutUseOf(drawn.spec, model.input)),
    [run, model, drawn],
  )
  // Does not run again for the same rows: a setting that changes only the look (title, legend) makes a new `drawn`, but
  // the values in use are the same.
  const cutKey = cutUse === null ? '' : [...cutUse.keys()].join(',')
  const cutUseRef = useRef(cutUse)
  const cutKeyRef = useRef(cutKey)

  cutUseRef.current = cutUse
  cutKeyRef.current = cutKey

  const { runKey } = source

  // `originals` and `again` are not values but signals to look again. They are not read, but they belong in the
  // dependency list.
  useEffect(() => {
    const current = cutUseRef.current

    if (run === null || current === null || cutKey === '' || !isFull) {
      return
    }

    fillChartOriginals({ run, use: current, ask }).then(
      (isChanged) => {
        if (isChanged) {
          renewChartModel(runKey)
        }

        // A call that came while asking or reading returned without doing anything (one at a time per run). If the
        // values in use changed in the meantime, look again now.
        if (isAliveRef.current && cutKeyRef.current !== cutKey) {
          setAgain((count) => count + 1)
        }
      },
      (e) => console.log(e),
    )
  }, [run, runKey, cutKey, originals, isFull, ask, again])

  return { prompt }
}

export function ChartView() {
  const source = useShownChartSource()

  if (source === null) {
    return null
  }

  return <ChartArea source={source} />
}

function ChartArea({ source }: { source: ChartSource }) {
  const t = useMessages()
  const theme: ChartTheme = useConsoleDark(true) ? 'dark' : 'light'
  const scope = useChartScope(source.scope)
  const isPanelOpen = useChartPanelOpen()
  const sections = useChartSections()
  const gemini = useChartGemini()
  const bodyRef = useRef<HTMLDivElement>(null)
  const model = useMemo(() => modelOf(source), [source])
  const drawn = useMemo(
    () => (model === null ? null : draw(model, scope.ai?.patch ?? null, scope.user)),
    [model, scope.ai, scope.user],
  )
  const drawnType = drawn?.spec.type ?? null

  // Counts what was drawn, once per run (track.ts filters out the same run). A change of type is counted by
  // `result_chart_edit`.
  useEffect(() => {
    trackChartShown(source, drawnType)
  }, [source, drawnType])

  const { prompt: cutPrompt } = useChartOriginals(source, model, drawn)

  if (model === null || drawn === null) {
    return (
      <div className="rc">
        <div className="rc-empty">{t.resultChart.nothing}</div>
      </div>
    )
  }

  const { spec, data } = drawn
  const title = chartTitle(t, spec, data)
  const panel = panelModel(t, spec, data, model.input, title)
  const tags = basisTags(t, spec, data, model.input, scope.dropped)
  const clock = clockOf(t.intl, source.arrivedAt)
  const basis = source.isRealtime
    ? t.resultChart.basisUpdated(source.rowCount, clock)
    : t.resultChart.basis(source.rowCount, clock)
  const offer = gemini.offer !== null && gemini.offer.runKey === source.runKey ? gemini.offer : null
  const alts = model.candidates.filter((candidate) => !isSameChart(candidate.spec, spec)).slice(0, 3)
  const height = plotHeight(panel, sections)

  const choose = (row: PanelRow, value: string | boolean) => {
    const choice = patchOfChoice(row, value, spec)

    if (choice === null) {
      return
    }

    patchChartUser(source.scope, choice.patch, choice.clear)

    // A text field is counted once, when focus leaves it (`commit`).
    if (row.control !== 'text') {
      trackChartEdit(source, row.key, choice.patch.type ?? spec.type)
    }
  }

  const pickType = (type: ChartType) => {
    if (type === spec.type && scope.user.type === type) {
      return
    }

    patchChartUser(source.scope, { type })
    trackChartEdit(source, 'type', type)
  }

  const exportAs = async (format: ChartExportFormat): Promise<boolean> => {
    try {
      if (format === 'data_copy') {
        await copyToClipboard(chartTsv(t, data))
      } else {
        const svg = bodyRef.current?.querySelector<SVGSVGElement>('.rc-svg svg') ?? null

        if (svg === null) {
          return false
        }

        const picture = pictureSvg({
          svg,
          title,
          basis: [basis, ...tags.map((tag) => tag.text)].join(' · '),
          legend: (spec.legend === 'hidden' ? [] : legendItems(t, data, theme, scope.hidden)).filter(
            (item) => !item.hidden,
          ),
          theme,
        })

        if (format === 'svg_save') {
          saveBlob(new Blob([picture.text], { type: 'image/svg+xml;charset=utf-8' }), chartFilename('svg'))
        } else if (format === 'png_save') {
          saveBlob(await pngOfSvg(picture), chartFilename('png'))
        } else {
          await copyPng(pngOfSvg(picture))
        }
      }

      trackChartExport(source, format, spec.type)

      return true
    } catch (e) {
      console.log(e)

      const texts = getMessages()
      const isCopy = format === 'png_copy' || format === 'data_copy'

      alertFailure(
        isCopy ? texts.panelDoc.copyFailed : texts.alert.failed,
        REPORT_SCREENS[source.screen],
        isCopy ? 'Chart copy' : 'Chart export',
        e,
      )

      return false
    }
  }

  return (
    <div className={`rc ${theme}`} style={{ colorScheme: theme }}>
      <div className="rc-bar">
        <div className="rc-kinds" role="group" aria-label={t.resultChart.kindsTitle}>
          {CHART_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              className="rc-kind"
              aria-pressed={spec.type === type}
              aria-label={t.resultChart.kinds[type]}
              title={t.resultChart.kinds[type]}
              onClick={() => {
                pickType(type)
              }}
            >
              <KindIcon type={type} />
            </button>
          ))}
        </div>
        <div className="rc-alts">
          {offer === null ? null : (
            <button
              type="button"
              className="rc-chip"
              title={offer.layer.rationale === '' ? undefined : offer.layer.rationale}
              onClick={applyChartOffer}
            >
              <span className="icon">
                <GeminiSparkIcon />
              </span>
              {t.resultChart.gemini}
            </button>
          )}
          {alts.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              className="rc-chip"
              onClick={() => {
                patchChartUser(source.scope, patchOfCandidate(candidate))
                trackChartEdit(source, 'candidate', candidate.spec.type)
              }}
            >
              <span className="icon">
                <KindIcon type={candidate.name.type} />
              </span>
              {candidateName(t, candidate)}
            </button>
          ))}
        </div>
        <span className="rc-push" />
        <button
          type="button"
          className="rc-btn"
          disabled={gemini.status === 'asking'}
          onClick={() => {
            askChartGemini(source, t)
          }}
        >
          <span className="icon">
            <GeminiSparkIcon />
          </span>
          {t.resultChart.gemini}
        </button>
        <button
          type="button"
          className="rc-btn"
          disabled={Object.keys(scope.user).length === 0}
          onClick={() => {
            resetChartUser(source.scope)
            trackChartEdit(source, 'reset', drawn.rule.type)
          }}
        >
          <span className="icon">
            <RestartIcon />
          </span>
          {t.resultChart.reset}
        </button>
        <SaveMenu onPick={exportAs} />
        <button
          type="button"
          className="rc-icon"
          aria-pressed={isPanelOpen}
          aria-label={t.common.settings}
          title={t.common.settings}
          onClick={() => {
            setChartPanelOpen(!isPanelOpen)
          }}
        >
          <span className="icon">
            <TuneIcon />
          </span>
        </button>
      </div>

      <div className="rc-basis">
        <span>{basis}</span>
        {tags.map((tag) => (
          <span key={tag.key} className={`rc-tag ${tag.tone}`}>
            {tag.text}
          </span>
        ))}
      </div>

      <GeminiLine
        gemini={gemini}
        scope={source.scope}
        rationale={scope.ai === null ? null : scope.ai.rationale}
        onAsk={() => {
          askChartGemini(source, t)
        }}
        onUndo={() => {
          setChartAi(source.scope, null)
        }}
      />

      <div ref={bodyRef} className="rc-body">
        {data.kind === 'empty' ? (
          // The chosen settings leave no value to draw. The toolbar and the panel stay (to choose something else or
          // reset).
          <div className="rc-plot">
            <div className="rc-empty" style={{ height: height + LEGEND_HEIGHT }}>
              {t.resultChart.nothing}
            </div>
          </div>
        ) : (
          <Plot
            data={data}
            spec={spec}
            height={height}
            theme={theme}
            hidden={scope.hidden}
            label={title}
            t={t}
            onToggle={(key) => {
              toggleChartSeries(source.scope, key)
            }}
          />
        )}
        {isPanelOpen ? (
          <ChartSettings
            panel={panel}
            layers={{ ai: scope.ai, user: scope.user }}
            onChoose={choose}
            onCommit={(row) => {
              trackChartEdit(source, row.key, spec.type)
            }}
          />
        ) : null}
      </div>
      {/* The dialog shown before the originals are read when a charted field has cut values (query editor results
          only; `useChartOriginals`). It is the same dialog as the one for export. */}
      <CutValuesDialog prompt={cutPrompt} actions={t.resultChart.originals} />
    </div>
  )
}

/**
 * The one line of the Gemini suggestion: while asking (waiting, Gemini has to be set up, or no permission) with [Stop],
 * when it could not be read with [Try again], and once applied the rationale with [Undo]. Nothing otherwise.
 */
function GeminiLine({
  gemini,
  scope,
  rationale,
  onAsk,
  onUndo,
}: {
  gemini: ChartGeminiSnapshot
  scope: string
  /** The rationale of the applied suggestion. null if none is applied. */
  rationale: string | null
  onAsk: () => void
  onUndo: () => void
}) {
  const t = useMessages()
  const isMine = gemini.scope === scope
  let text: string
  let action: { label: string; run: () => void }
  let isFailed = false

  if (isMine && gemini.status === 'asking') {
    text =
      gemini.wait === 'setup'
        ? t.quickQuery.geminiSetup
        : gemini.wait === 'no_permission'
          ? t.quickQuery.geminiNoPermission
          : t.quickQuery.geminiWaiting
    action = { label: t.quickQuery.questionStop, run: stopChartGemini }
  } else if (isMine && gemini.status === 'failed') {
    text = gemini.failure === 'gemini' ? t.quickQuery.geminiFailed : t.resultChart.geminiFailed
    action = { label: t.common.tryAgain, run: onAsk }
    isFailed = true
  } else if (rationale !== null) {
    // Only the name for a suggestion that gives no rationale: the line is where [Undo] is shown.
    text = rationale === '' ? t.resultChart.gemini : rationale
    action = { label: t.resultChart.geminiUndo, run: onUndo }
  } else {
    return null
  }

  return (
    <div className={isFailed ? 'rc-why fail' : 'rc-why'} role="status">
      <span className="icon">
        <GeminiSparkIcon />
      </span>
      <p>{text}</p>
      <button type="button" className="rc-link" onClick={action.run}>
        {action.label}
      </button>
    </div>
  )
}

/** How long the copied notice stays up, the same as for the document copy icon (PanelDocCopy.tsx). */
const COPIED_MS = 1_800

/**
 * The save menu: Copy PNG · Save PNG · Save SVG · Copy data. A click outside or Escape closes it. When a copy finishes,
 * a copied notice appears briefly under the button (the same inverse surface as for document copy; it shows what
 * happened and what did it).
 */
function SaveMenu({ onPick }: { onPick: (format: ChartExportFormat) => Promise<boolean> }) {
  const t = useMessages()
  const isLogoHidden = useLogoHidden()
  const [isOpen, setIsOpen] = useState(false)
  const [isCopied, setIsCopied] = useState(false)
  const [toastStyle, setToastStyle] = useState<CSSProperties | undefined>(undefined)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const toastRef = useTopLayer(isCopied)
  const timerRef = useRef<number | null>(null)
  const menuId = useId()

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    },
    [],
  )

  // A click outside closes it. The shadow tree is closed, so a listener on the document cannot see inside it. A click
  // elsewhere in our own area is heard on the shadow root.
  useEffect(() => {
    if (!isOpen) {
      return
    }

    const wrapper = wrapRef.current
    const root = wrapper?.getRootNode()
    const shadow = root instanceof ShadowRoot ? root : null

    const onInside = (event: Event) => {
      if (wrapper === null || !event.composedPath().includes(wrapper)) {
        setIsOpen(false)
      }
    }
    const onOutside = (event: Event) => {
      if (
        shadow === null
          ? wrapper === null || !event.composedPath().includes(wrapper)
          : !event.composedPath().includes(shadow.host)
      ) {
        setIsOpen(false)
      }
    }

    shadow?.addEventListener('pointerdown', onInside, true)
    document.addEventListener('pointerdown', onOutside, true)

    return () => {
      shadow?.removeEventListener('pointerdown', onInside, true)
      document.removeEventListener('pointerdown', onOutside, true)
    }
  }, [isOpen])

  // Places the notice by the button's viewport coordinates (the same way as the document copy icon).
  useLayoutEffect(() => {
    const button = buttonRef.current

    if (!isCopied || button === null) {
      return
    }

    const anchor = button.getBoundingClientRect()

    setToastStyle({ right: window.innerWidth - anchor.right, top: anchor.bottom + 6 })
  }, [isCopied])

  const pick = (format: ChartExportFormat) => {
    setIsOpen(false)

    onPick(format)
      .then((isDone) => {
        if (!isDone || (format !== 'png_copy' && format !== 'data_copy')) {
          return
        }

        setIsCopied(true)

        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current)
        }

        timerRef.current = window.setTimeout(() => {
          setIsCopied(false)
        }, COPIED_MS)
      })
      .catch((e) => console.log(e))
  }

  const items: { format: ChartExportFormat; label: string }[] = [
    { format: 'png_copy', label: t.resultChart.copyPng },
    { format: 'png_save', label: t.resultChart.savePng },
    { format: 'svg_save', label: t.resultChart.saveSvg },
    { format: 'data_copy', label: t.resultChart.copyData },
  ]

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closing with Escape is handled on the menu wrapper; focus is on the buttons inside it.
    <span
      ref={wrapRef}
      className="rc-menu-wrap"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && isOpen) {
          // Keeps the key from leaking into the console's shortcuts.
          event.stopPropagation()
          setIsOpen(false)
          buttonRef.current?.focus()
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="rc-icon"
        aria-haspopup="true"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-label={t.common.save}
        title={t.common.save}
        onClick={() => {
          setIsOpen((open) => !open)
        }}
      >
        <span className="icon">
          <DownloadIcon />
        </span>
      </button>
      {isOpen ? (
        <div id={menuId} className="rc-menu" role="menu">
          {items.map((item) => (
            <Fragment key={item.format}>
              {/* A divider separates Copy data from the three picture items. */}
              {item.format === 'data_copy' ? <hr className="divider" /> : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  pick(item.format)
                }}
              >
                {item.label}
              </button>
            </Fragment>
          ))}
        </div>
      ) : null}
      <div
        ref={toastRef}
        popover="manual"
        role="status"
        className={`copied-toast${isCopied ? ' open' : ''}`}
        style={toastStyle}
      >
        <span className="label">{isLogoHidden ? t.panelDoc.copiedPlain : t.panelDoc.copiedBy}</span>
        <FirexportBrand size={14} />
      </div>
    </span>
  )
}
