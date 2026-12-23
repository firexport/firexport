import { useLayoutEffect } from 'react'

import { useMessages } from '../../utils/i18n/current'
import { ConsoleMock, MOCK_HEIGHT, MOCK_WIDTH } from './consoleMock'
import type { MockScene } from './consoleMock'

// The console preview that unfolds under a row of the buttons view when its name is clicked (2026-11-20, see the header
// comment of consoleMock.tsx). The same console picture is shown twice.
//
// - **Top: the whole screen.** The 1280×800 picture is scaled down to the width of the preview, and everything except
//   the button (`target`) is dimmed, to show which page it is on and where.
// - **Bottom: close up.** It zooms in so that the row or menu holding the button (`focus`) fits in the box (0.6 to 1×,
//   where 1× is the console's size) and outlines the button, to show what it really looks like. If `focus` does not fit
//   in the box even at that scale, the button is centered: the button is always fully visible.
// - Positions are **measured from the top picture as drawn** (`getBoundingClientRect` ÷ the scale), because button
//   texts differ in length by language, so positions are not written by hand. In an environment without layout
//   (happy-dom) nothing can be measured, so only the picture is shown, without the highlight or the zoom.
// - A button with several places (the export of rules, indexes and query insights) has a small toggle above that picks
//   the screen (`variants`).

type Rect = { x: number; y: number; w: number; h: number }

type Layout = {
  /** The scale of the top picture. */
  scale: number
  /** The scale and offset of the bottom picture. */
  zoom: number
  dx: number
  dy: number
  target: Rect
}

/**
 * The height of the bottom box. Together with the top picture (230px at a width of 368px) it fits in the body (416px).
 */
const ZOOM_HEIGHT = 136
/** The margin around the zoomed place (px of the picture). */
const FOCUS_MARGIN = 20
/** Any smaller and the text (14px in the console) is hard to read. */
const MIN_ZOOM = 0.6
const MAX_ZOOM = 1

export function FeaturePreview({
  scenes,
  label,
}: {
  /** With one there is no toggle. With several, `label` is the text of the toggle. */
  scenes: ReadonlyArray<{ scene: MockScene; label?: string }>
  /** The name of the whole preview: the text of the row that opened it. */
  label: string
}) {
  const t = useMessages()
  const [index, setIndex] = useState(0)
  const [layout, setLayout] = useState<Layout | null>(null)
  const thumbRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const zoomRef = useRef<HTMLDivElement>(null)
  const scene = (scenes[index] ?? scenes[0])?.scene

  useLayoutEffect(() => {
    const thumb = thumbRef.current
    const stage = stageRef.current
    const zoomBox = zoomRef.current

    if (!scene || !thumb || !stage || !zoomBox || thumb.clientWidth === 0) {
      setLayout(null)
      return
    }

    const scale = thumb.clientWidth / MOCK_WIDTH

    // Sets the scale before measuring. The render sets the same value (`style` below).
    stage.style.transform = `scale(${scale})`

    const origin = stage.getBoundingClientRect()
    const rectOf = (name: string): Rect | null => {
      const element = stage.querySelector(`[data-mock="${name}"]`)

      if (!element) {
        return null
      }

      const rect = element.getBoundingClientRect()

      return {
        x: (rect.left - origin.left) / scale,
        y: (rect.top - origin.top) / scale,
        w: rect.width / scale,
        h: rect.height / scale,
      }
    }

    const target = rectOf(scene.target)
    const focus = union(
      (typeof scene.focus === 'string' ? [scene.focus] : scene.focus).map(rectOf).filter((rect) => rect !== null),
    )

    if (!target) {
      setLayout(null)
      return
    }

    const frame = focus ?? target

    const width = zoomBox.clientWidth
    const height = zoomBox.clientHeight
    const zoom = clamp(
      Math.min(width / (frame.w + FOCUS_MARGIN * 2), height / (frame.h + FOCUS_MARGIN * 2)),
      MIN_ZOOM,
      MAX_ZOOM,
    )
    // Per axis: the center of `frame` if it fits, the center of the button if it does not.
    const fits = (size: number, box: number) => size * zoom + FOCUS_MARGIN * 2 <= box
    const centerX = fits(frame.w, width) ? frame.x + frame.w / 2 : target.x + target.w / 2
    const centerY = fits(frame.h, height) ? frame.y + frame.h / 2 : target.y + target.h / 2
    const dx = clamp(centerX * zoom - width / 2, 0, MOCK_WIDTH * zoom - width)
    const dy = clamp(centerY * zoom - height / 2, 0, MOCK_HEIGHT * zoom - height)

    setLayout({ scale, zoom, dx, dy, target })
  }, [scene])

  if (!scene) {
    return null
  }

  return (
    <div className="feature-preview">
      {scenes.length > 1 ? (
        <div className="feature-preview-variants">
          {scenes.map((item, itemIndex) => (
            <button
              key={item.scene.target}
              type="button"
              className={`settings-jump${itemIndex === index ? ' active' : ''}`}
              aria-pressed={itemIndex === index}
              onClick={() => setIndex(itemIndex)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}

      <div className="feature-preview-frames" role="img" aria-label={label}>
        <div className="feature-preview-thumb" ref={thumbRef}>
          <div
            className="feature-preview-stage"
            ref={stageRef}
            style={layout ? { transform: `scale(${layout.scale})` } : undefined}
          >
            <ConsoleMock scene={scene} t={t} />
          </div>
          {layout ? (
            <span className="feature-preview-spot" style={spotStyle(layout.target, layout.scale, 0, 0, 5)} />
          ) : null}
        </div>

        <div className="feature-preview-zoom" ref={zoomRef} style={{ height: ZOOM_HEIGHT }}>
          <div
            className="feature-preview-stage"
            style={
              layout ? { transform: `translate(${-layout.dx}px, ${-layout.dy}px) scale(${layout.zoom})` } : undefined
            }
          >
            <ConsoleMock scene={scene} t={t} />
          </div>
          {layout ? (
            <span
              className="feature-preview-ring"
              style={spotStyle(layout.target, layout.zoom, layout.dx, layout.dy, 4)}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}

/**
 * Turns a place in the picture (`rect`) into px of the box: multiplies by the scale, subtracts the offset, and widens
 * it by `pad` on every side.
 */
function spotStyle(rect: Rect, scale: number, dx: number, dy: number, pad: number) {
  return {
    left: rect.x * scale - dx - pad,
    top: rect.y * scale - dy - pad,
    width: rect.w * scale + pad * 2,
    height: rect.h * scale + pad * 2,
  }
}

/** The rectangle that covers all the rectangles. null if there are none. */
function union(rects: Rect[]): Rect | null {
  if (rects.length === 0) {
    return null
  }

  const left = Math.min(...rects.map((rect) => rect.x))
  const top = Math.min(...rects.map((rect) => rect.y))
  const right = Math.max(...rects.map((rect) => rect.x + rect.w))
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.h))

  return { x: left, y: top, w: right - left, h: bottom - top }
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}
