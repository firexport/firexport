import type { Messages } from '../../../../utils/i18n/messages/en'
import type { ChartData } from './aggregate'
import { categoryName, columnName, legendText, quarterOf, seriesName, textWidth, valueName } from './labels'
import { SURFACE } from './palette'
import type { ChartTheme } from './palette'
import { clean } from './render/axis'
import type { TimeUnit } from './spec'

// **Exports the chart** (2026-12-15, result charts; the save menu: Copy PNG, Save PNG, Save SVG, Copy data).
//
// ## Picture (SVG · PNG)
//
// Copies the chart picture on screen (the `<svg>` in `.rc-svg`) and makes one picture with the title, the basis line
// and the legend at the top. The picture on screen is painted with the console's theme variables (tick text, grid), so
// taken out as it is it has no colors. That is why the **computed values are written as attributes** on the copy
// (`fill`, `stroke`, `font-size` …). Attributes rather than a stylesheet or inline `style`, because attributes are what
// presentation and design tools read most widely when importing an SVG. What hover left behind (crosshair, picked
// point) is left out. The background is painted with the surface color of the theme (if it were transparent, the light
// text of the dark theme would vanish in a white document).
//
// For PNG, that SVG is read as an image and drawn on a canvas at twice the size (so that it is not blurry on sharp
// screens). `blob:` SVG images and reading the canvas work under the console's CSP (measured in the real console
// 2026-12-15). The picture has no external resources, so the canvas is not tainted.
//
// ## Data
//
// Makes tab-separated text of **the values the chart drew** (to paste into a spreadsheet). These are the aggregated
// values, not the result documents (Export exports the documents). Numbers are written without digit grouping (so that
// they are read as numbers where they are pasted), and time buckets as sortable text such as `2026-12-14`.
//
// This file knows nothing about storage. The picture side uses the DOM, and the data side is pure functions.

export type ChartPicture = {
  /** The chart picture on screen. */
  svg: SVGSVGElement
  title: string
  /** The basis line: "1,000 results · ran at 14:03 · Sum of amount · by day". */
  basis: string
  /** The visible series (hidden ones are left out). */
  legend: readonly { name: string; detail?: string; color: string }[]
  theme: ChartTheme
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const FONT = "Roboto, 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif"

/** The outer margin of the picture. */
const PAD = 20
const TITLE_SIZE = 16
const TEXT_SIZE = 12
const LEGEND_ROW = 20

/** What hover left behind. Not exported. */
const HOVER_CLASSES = ['cross', 'pick']

/**
 * What is written as attributes on the copied elements: [computed property, attribute to write]. `TEXT_PROPS` holds the
 * ones written only on text elements.
 */
const SHAPE_PROPS = ['fill', 'stroke', 'stroke-width', 'shape-rendering', 'opacity'] as const
const TEXT_PROPS = ['font-size', 'font-weight', 'font-family'] as const

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Estimated width of text. `textWidth` gives the value for an 11px font. */
function widthAt(text: string, size: number): number {
  return (textWidth(text) * size) / 11
}

/** Shortens to fit the width (ends with `…`). */
function fitAt(text: string, size: number, maxWidth: number): string {
  if (widthAt(text, size) <= maxWidth) {
    return text
  }

  let fitted = ''

  for (const char of text) {
    if (widthAt(`${fitted}${char}…`, size) > maxWidth) {
      break
    }

    fitted += char
  }

  return `${fitted}…`
}

/**
 * Copies the picture on screen and writes the computed values as attributes on what the stylesheet painted (elements
 * with a class). The picture on screen is not touched.
 */
export function standaloneChart(source: SVGSVGElement): SVGSVGElement {
  const copy = source.cloneNode(true) as SVGSVGElement
  const originals = Array.from(source.querySelectorAll('[class]'))
  const copies = Array.from(copy.querySelectorAll('[class]'))

  copies.forEach((element, index) => {
    const original = originals[index]

    if (original === undefined) {
      return
    }

    if (HOVER_CLASSES.some((name) => element.classList.contains(name))) {
      element.remove()
      return
    }

    const style = getComputedStyle(original)
    const isText = element.localName === 'text'

    for (const prop of isText ? [...SHAPE_PROPS, ...TEXT_PROPS] : SHAPE_PROPS) {
      const value = style.getPropertyValue(prop).trim()

      // Defaults are not written: the file gets shorter, and what an element set with its own attributes is not
      // overridden.
      if (value !== '' && !(prop === 'opacity' && value === '1') && !(prop === 'shape-rendering' && value === 'auto')) {
        element.setAttribute(prop, value)
      }
    }

    element.removeAttribute('class')
  })

  copy.removeAttribute('role')
  copy.removeAttribute('aria-label')
  copy.removeAttribute('style')

  return copy
}

/** One picture to export: title, basis line, legend, chart. Returns the SVG text and its size (in pixels). */
export function pictureSvg(picture: ChartPicture): { text: string; width: number; height: number } {
  const { svg, theme } = picture
  const surface = SURFACE[theme]
  const chartWidth = Number(svg.getAttribute('width')) || svg.clientWidth
  const chartHeight = Number(svg.getAttribute('height')) || svg.clientHeight
  const width = Math.max(1, Math.round(chartWidth + PAD * 2))
  const inner = width - PAD * 2
  const head: string[] = []
  let y = PAD

  if (picture.title.trim() !== '') {
    head.push(
      `<text x="${PAD}" y="${y + TITLE_SIZE}" font-size="${TITLE_SIZE}" font-weight="600" fill="${surface.ink}">${escapeXml(fitAt(picture.title, TITLE_SIZE, inner))}</text>`,
    )
    y += TITLE_SIZE + 10
  }

  if (picture.basis.trim() !== '') {
    head.push(
      `<text x="${PAD}" y="${y + TEXT_SIZE}" font-size="${TEXT_SIZE}" fill="${surface.inkSoft}">${escapeXml(fitAt(picture.basis, TEXT_SIZE, inner))}</text>`,
    )
    y += TEXT_SIZE + 10
  }

  if (picture.legend.length > 0) {
    let x = PAD

    for (const item of picture.legend) {
      const name = legendText(fitAt(item.name, TEXT_SIZE, Math.min(240, inner - 16)), item.detail)
      const itemWidth = 16 + widthAt(name, TEXT_SIZE) + 14

      if (x > PAD && x + itemWidth - 14 > PAD + inner) {
        x = PAD
        y += LEGEND_ROW
      }

      head.push(
        `<rect x="${x}" y="${y + 3}" width="10" height="10" rx="2" fill="${escapeXml(item.color)}"/>`,
        `<text x="${x + 16}" y="${y + 12}" font-size="${TEXT_SIZE}" fill="${surface.ink}">${escapeXml(name)}</text>`,
      )
      x += itemWidth
    }

    y += LEGEND_ROW
  }

  y += 6

  const chart = standaloneChart(svg)

  chart.setAttribute('x', String(PAD))
  chart.setAttribute('y', String(y))
  chart.setAttribute('width', String(chartWidth))
  chart.setAttribute('height', String(chartHeight))

  const height = Math.round(y + chartHeight + PAD)
  const text = [
    `<svg xmlns="${SVG_NS}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${escapeXml(FONT)}">`,
    `<rect width="${width}" height="${height}" fill="${surface.background}"/>`,
    ...head,
    new XMLSerializer().serializeToString(chart),
    '</svg>',
  ].join('')

  return { text, width, height }
}

/** SVG text → PNG, drawn at `scale` times the size. Throws if it cannot be drawn. */
export function pngOfSvg(svg: { text: string; width: number; height: number }, scale = 2): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svg.text], { type: 'image/svg+xml;charset=utf-8' }))
    const image = new Image()
    const done = () => {
      URL.revokeObjectURL(url)
    }

    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')

        canvas.width = Math.round(svg.width * scale)
        canvas.height = Math.round(svg.height * scale)

        const context = canvas.getContext('2d')

        if (context === null) {
          throw new Error('no canvas context')
        }

        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        canvas.toBlob((blob) => {
          done()

          if (blob === null) {
            reject(new Error('canvas gave no image'))
          } else {
            resolve(blob)
          }
        }, 'image/png')
      } catch (e) {
        done()
        reject(e)
      }
    }

    image.onerror = () => {
      done()
      reject(new Error('the chart image did not load'))
    }

    image.src = url
  })
}

/**
 * Puts a PNG on the clipboard. It has to be called directly in the click (the browser requires a user gesture), so the
 * picture is passed as a promise.
 */
export async function copyPng(png: Promise<Blob>): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}

/** Downloads as a file. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = filename
  anchor.click()

  // Releases the URL after the download has picked it up.
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 10_000)
}

/** The file name: `firexport_chart_20261215_1403.png`. */
export function chartFilename(extension: 'png' | 'svg', now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`

  return `firexport_chart_${stamp}.${extension}`
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

const pad2 = (value: number) => String(value).padStart(2, '0')

/** The sortable name of a time bucket (in the browser's time zone, the same one the buckets were cut in). */
function bucketStamp(time: number, unit: TimeUnit | null): string {
  const date = new Date(time)
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`

  switch (unit) {
    case 'hour':
      return `${day} ${pad2(date.getHours())}:00`
    case 'month':
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`
    case 'quarter':
      return `${date.getFullYear()}-Q${quarterOf(time)}`
    case 'year':
      return String(date.getFullYear())
    default:
      return day
  }
}

/** One point in time (a point of a scatter chart). */
function timeStamp(time: number): string {
  const date = new Date(time)

  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

/** One cell. Tabs and line breaks would break cells. */
function cell(value: string | number | null): string {
  if (value === null) {
    return ''
  }

  return typeof value === 'number' ? String(value) : value.replace(/[\t\r\n]+/g, ' ')
}

/**
 * The table of the values the chart drew. The first row is the header (a number chart has no header, just a name and a
 * value per row). An empty array if there is nothing to draw.
 *
 * Series and slices hidden in the legend are included too. Hiding concerns the screen (a saved picture matches the
 * screen, so it lacks the hidden ones), while the values are all the values of that chart.
 */
export function chartRows(t: Messages, data: ChartData): (string | number | null)[][] {
  switch (data.kind) {
    case 'xy': {
      const head = [
        data.x.column === null ? '' : columnName(data.x.column),
        ...data.series.map((series) => seriesName(t, series.label) || t.resultChart.panel.value),
      ]

      return [
        head,
        ...data.categories.map((category, index) => [
          category.label.kind === 'time'
            ? bucketStamp(category.label.time, data.x.unit)
            : categoryName(t, category.label, data.x.unit, true),
          ...data.series.map((series) => series.exact?.[index] ?? series.values[index] ?? null),
        ]),
      ]
    }
    case 'donut':
      return [
        [data.field === null ? '' : columnName(data.field), valueName(t, data.value)],
        ...data.parts.map((part) => [categoryName(t, part.label, null, true), part.value]),
      ]
    case 'scatter': {
      const hasSeries = data.splitBy !== null
      const rows: (string | number | null)[][] = [
        [columnName(data.x.column), columnName(data.y.column), ...(hasSeries ? [columnName(data.splitBy ?? '')] : [])],
      ]

      for (let i = 0; i < data.xs.length; i += 1) {
        const x = data.xs[i] as number
        const category = data.x.type === 'category' ? data.x.categories[x] : undefined
        const series = data.series[data.groups[i] as number]

        rows.push([
          data.x.type === 'time'
            ? timeStamp(x)
            : data.x.type === 'category'
              ? category === undefined
                ? ''
                : categoryName(t, category.label, null, true)
              : x,
          data.ys[i] as number,
          ...(hasSeries ? [series === undefined ? '' : seriesName(t, series.label)] : []),
        ])
      }

      return rows
    }
    case 'kpi':
      return data.items.map((item) => [valueName(t, item.value), item.exact ?? item.number])
    case 'histogram':
      return [
        [columnName(data.column), '', t.resultChart.rowCount],
        // Bucket edges are cleaned of the tail that multiplication leaves (0.30000000000000004).
        ...data.counts.map((count, index) => [
          clean(data.start + index * data.step),
          clean(data.start + (index + 1) * data.step),
          count,
        ]),
      ]
    default:
      return []
  }
}

/** Tab-separated text, to paste into a spreadsheet. */
export function chartTsv(t: Messages, data: ChartData): string {
  return chartRows(t, data)
    .map((row) => row.map(cell).join('\t'))
    .join('\n')
}
