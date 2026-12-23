import { useLayoutEffect, useRef, useState } from 'react'

import type { Messages } from '../../../../../utils/i18n/messages/en'
import type { ChartData } from '../aggregate'
import { legendItems } from '../describe'
import type { ChartTheme } from '../palette'
import type { ChartSpec } from '../spec'
import { DonutChart } from './DonutChart'
import { HistogramChart } from './HistogramChart'
import { KpiChart } from './KpiChart'
import { Legend } from './Legend'
import { ScatterChart, scatterInset } from './ScatterChart'
import { MARGIN } from './types'
import { XYChart, xyInset } from './XYChart'

// The place where the chart goes (2026-12-15, result charts): the legend and the picture. It is `.rc-plot` of the
// chosen design.
//
// The picture is drawn at exactly the measured width of its place (it is not stretched or shrunk, so text and line
// widths do not change). It is measured again when the console window is resized or the settings panel is collapsed.
// Nothing is drawn until the first measurement, which happens in a layout effect, so no empty moment is seen on screen.
//
// The legend is above the picture (the default) and lines up with the left end of the plot area. With 'Right' it is
// placed vertically beside the picture. With 'Hidden' the slot above is still kept (from the design: the picture does
// not move up or down when the legend is turned on and off).

export type PlotProps = {
  data: Exclude<ChartData, { kind: 'empty' }>
  spec: ChartSpec
  height: number
  theme: ChartTheme
  hidden: readonly string[]
  /** The name of the picture (the chart's title). */
  label: string
  t: Messages
  onToggle: (key: string) => void
}

/** The left indent of a legend on top: the left end of the plot area. */
function insetOf(props: PlotProps, width: number): number {
  const { data, spec, hidden, t } = props

  switch (data.kind) {
    case 'xy':
      return xyInset(data, spec, hidden, t, width)
    case 'scatter':
      return scatterInset(data, spec, t)
    default:
      return MARGIN.l
  }
}

function Chart(props: PlotProps & { width: number }) {
  const { data, spec, width, height, theme, hidden, label, t } = props
  const shared = { spec, width, height, theme, hidden, label, t }

  switch (data.kind) {
    case 'xy':
      return <XYChart data={data} {...shared} />
    case 'donut':
      return <DonutChart data={data} {...shared} />
    case 'scatter':
      return <ScatterChart data={data} {...shared} />
    case 'kpi':
      return <KpiChart data={data} {...shared} />
    default:
      return <HistogramChart data={data} {...shared} />
  }
}

export function Plot(props: PlotProps) {
  const { data, spec, theme, hidden, t, onToggle } = props
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)

  useLayoutEffect(() => {
    const element = frame.current

    if (element === null) {
      return
    }

    const measure = () => {
      // Decimals are dropped, so that a half-pixel difference does not cause a redraw.
      setWidth(Math.floor(element.clientWidth))
    }

    measure()

    if (typeof ResizeObserver === 'undefined') {
      return
    }

    const observer = new ResizeObserver(measure)

    observer.observe(element)

    return () => {
      observer.disconnect()
    }
  }, [])

  const items = spec.legend === 'hidden' ? [] : legendItems(t, data, theme, hidden)
  const isSide = spec.legend === 'right' && items.length > 0

  return (
    <div className={isSide ? 'rc-plot side' : 'rc-plot'}>
      {isSide ? null : (
        <Legend items={items} onToggle={onToggle} inset={width > 0 ? insetOf(props, width) : MARGIN.l} />
      )}
      <div ref={frame} className="rc-svg" style={{ height: props.height }}>
        {width > 0 ? <Chart {...props} width={width} /> : null}
      </div>
      {isSide ? <Legend items={items} onToggle={onToggle} inset={null} /> : null}
    </div>
  )
}
