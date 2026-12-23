import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { vi } from 'vitest'

import type { ChartSpec, ChartType } from '../../entrypoints/app.content/firestore/chart/spec'

// Shared by the DOM tests of the result charts (2026-12-15: test/chart.render.test.tsx ·
// test/chart.view.render.test.tsx). This is a helper, not a test file.
//
// It works only in a happy-dom environment (the test files that use it start with @vitest-environment happy-dom).

/**
 * One set of settings. Items not given have the basic form from before the rules fill them in (the same as `spec` in
 * test/chart.aggregate.test.ts).
 */
export function chartSpec(patch: Partial<ChartSpec> & { type: ChartType }): ChartSpec {
  return {
    version: 1,
    y: [{ column: null, agg: 'count' }],
    sort: 'x_asc',
    stack: 'none',
    orientation: 'vertical',
    logScale: false,
    zeroBase: true,
    showValues: false,
    legend: 'top',
    axisNames: false,
    ...patch,
  }
}

export type MountedChart = {
  container: HTMLDivElement
  /** Draws again into the same root (to change props). */
  render: (element: ReactElement) => Promise<void>
  unmount: () => Promise<void>
}

const roots = new Set<{ root: Root; container: HTMLDivElement }>()

/** Draws one component into a box attached to `document.body`. `unmountCharts()` removes it at the end. */
export async function mountChart(element: ReactElement): Promise<MountedChart> {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

  const container = document.createElement('div')

  document.body.append(container)

  const entry = { root: createRoot(container), container }

  roots.add(entry)

  const render = async (next: ReactElement) => {
    await act(async () => {
      entry.root.render(next)
    })
  }

  await render(element)

  return {
    container,
    render,
    unmount: async () => {
      if (!roots.has(entry)) {
        return
      }

      roots.delete(entry)
      await act(async () => {
        entry.root.unmount()
      })
      container.remove()
    },
  }
}

/** Removes everything drawn with this helper. Call it in `afterEach`. */
export async function unmountCharts(): Promise<void> {
  for (const entry of [...roots]) {
    roots.delete(entry)
    await act(async () => {
      entry.root.unmount()
    })
    entry.container.remove()
  }
}

/**
 * happy-dom does no layout, so `clientWidth` is always 0, and the chart's area (render/Plot.tsx) draws only after
 * measuring its width. This supplies that width.
 * `restoreMocks: true` restores it after every test.
 */
export function stubClientWidth(width: number): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
}

/**
 * Moves the pointer to that position. happy-dom's `getBoundingClientRect()` is 0, so `clientX` and `clientY` are the
 * position inside the picture.
 */
export async function moveMouse(target: Element, x: number, y: number): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }))
  })
}

export async function click(target: Element): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

/**
 * Changes the value of a `<select>` or `<input>` as if the user had done it (React intercepts the value setter, so the
 * original setter is used).
 */
export async function changeValue(target: HTMLSelectElement | HTMLInputElement, value: string): Promise<void> {
  const proto = target instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set

  await act(async () => {
    if (setter === undefined) {
      target.value = value
    } else {
      setter.call(target, value)
    }

    target.dispatchEvent(new Event(target instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
