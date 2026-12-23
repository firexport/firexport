import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import type { QuickQuery } from '../../../../utils/quickQuery'
import { isComposing } from '../../ui/dialog'
import type { QuickRunResult } from './run'
import { OP_SYMBOLS, askedFilters, isListOp } from './support'

// The fields for the values asked for at run time (2026-10-23): the last step of [Filter → "Name search" → type the
// name]. The row in the panel's filter card and the box in the query builder and editor share it, and in both it takes
// the place of the pill (since 2026-12-11; before that, in the box it was below that row of the list). There is one
// field per asked condition, with `field operator` in front (`name ==`). Enter in the last field runs the query; Enter
// in an earlier field goes to the next one. An empty field does not run; it gets the focus instead (to filter by an
// empty string, save it as the value instead of asking). Escape stops asking. It is stopped here so that neither the
// console's card nor the box closes, and focus returns to the button that opened this (`useAskReturnFocus`). If a value
// is wrong, that field gets the focus, and if the line with the reason is outside the scroll area of the box, the box
// is scrolled down by that much.
// Run and cancel are one group (`.quick-ask-actions`): when space gets narrow, the whole group moves to the next line
// (style.scss).

export function AskForm({
  query,
  onRun,
  onCancel,
}: {
  query: QuickQuery
  onRun: (values: string[]) => Promise<QuickRunResult>
  onCancel: () => void
}) {
  const t = useMessages()
  const asked = askedFilters(query)
  const [values, setValues] = useState<string[]>(() => asked.map(() => ''))
  // The wrong field: its value is not of that type, or the list is too long to put into the panel card (`tooMany`).
  const [bad, setBad] = useState<{ index: number; tooMany: boolean } | null>(null)
  const [isRunning, setIsRunning] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputsRef = useRef<(HTMLInputElement | null)[]>([])

  useEffect(() => {
    inputsRef.current[0]?.focus()
  }, [])

  // Focuses the wrong field, after the render. Right after `await onRun` the fields are still disabled (`isRunning`),
  // so focus would not take effect.
  useLayoutEffect(() => {
    if (bad === null) {
      return
    }

    inputsRef.current[bad.index]?.focus()

    if (rootRef.current !== null) {
      revealBottom(rootRef.current)
    }
  }, [bad])

  const submit = async () => {
    const empty = values.findIndex((value) => value.trim() === '')

    if (empty >= 0) {
      inputsRef.current[empty]?.focus()
      return
    }

    setIsRunning(true)
    setBad(null)

    const result = await onRun(values)

    setIsRunning(false)

    // Other reasons (it stopped on the console's side) are shown below this by the caller. Here it is only about the
    // values of the asked fields.
    if (!result.ok && result.reason === 'value') {
      setBad({ index: result.askedIndex, tooMany: result.tooMany === true })
    }
  }

  return (
    <div
      ref={rootRef}
      className="quick-ask"
      role="group"
      aria-label={query.name}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !isComposing(event)) {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <div className="quick-ask-fields">
        {asked.map((filter, index) => (
          <label key={`${filter.field}-${index}`} className="quick-ask-field">
            <span className="quick-ask-label">
              {filter.field} {OP_SYMBOLS[filter.op]}
            </span>
            <input
              ref={(element) => {
                inputsRef.current[index] = element
              }}
              type="text"
              value={values[index] ?? ''}
              disabled={isRunning}
              placeholder={
                isListOp(filter.op)
                  ? t.quickQuery.listPlaceholder
                  : filter.type === 'boolean'
                    ? 'true / false'
                    : filter.type === 'number'
                      ? '0'
                      : t.quickQuery.value
              }
              className={bad?.index === index ? 'invalid' : undefined}
              aria-invalid={bad?.index === index}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                const next = [...values]
                next[index] = event.target.value
                setValues(next)

                if (bad?.index === index) {
                  setBad(null)
                }
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || isComposing(event)) {
                  return
                }

                event.preventDefault()
                event.stopPropagation()

                if (index < asked.length - 1) {
                  inputsRef.current[index + 1]?.focus()
                  return
                }

                submit().catch((e) => console.log(e))
              }}
            />
          </label>
        ))}
        <span className="quick-ask-actions">
          <button
            type="button"
            className="quick-ask-run"
            disabled={isRunning}
            onClick={() => {
              submit().catch((e) => console.log(e))
            }}
          >
            {t.quickQuery.run}
          </button>
          <button type="button" className="quick-ask-cancel" disabled={isRunning} onClick={onCancel}>
            {t.common.cancel}
          </button>
        </span>
      </div>
      {bad !== null ? (
        <p className="quick-problem">{bad.tooMany ? t.quickQuery.block.panel_values : t.quickQuery.badValue}</p>
      ) : null}
    </div>
  )
}

/**
 * When asking is canceled, returns focus to the button that opened that quick query (the pill in the panel, the row in
 * the box), or to `fallback` (the `+` next to it) if it is gone. When the asked fields disappear, focus falls to
 * `<body>`. In the panel, the next Escape from there kills the console's filter icon (measured 2026-10-27), and in the
 * box that Escape cannot close the box.
 * Focus is given **after** the asked fields are gone (after the render, when the pill is back in their place). If the
 * pill that came back is outside the scroll area of the box, the box is scrolled down by that much (`revealBottom`; the
 * panel card has no such box). Attach `openerRef(id)` to each button, and call `cancel(id)` when asking stops.
 */
export function useAskReturnFocus(asking: string | null, fallback: RefObject<HTMLElement | null>) {
  const openersRef = useRef(new Map<string, HTMLElement>())
  const cancelledRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    const id = cancelledRef.current

    if (asking !== null || id === null) {
      return
    }

    cancelledRef.current = null

    const target = openersRef.current.get(id) ?? fallback.current

    if (target) {
      target.focus({ preventScroll: true })
      revealBottom(target)
    }
  }, [asking, fallback])

  return {
    openerRef: (id: string) => (element: HTMLElement | null) => {
      if (element === null) {
        openersRef.current.delete(id)
      } else {
        openersRef.current.set(id, element)
      }
    },
    cancel: (id: string) => {
      cancelledRef.current = id
    },
  }
}

/**
 * If the bottom edge of the element is outside the nearest vertically scrolling box, scrolls that box down by that much
 * (the list of the box: only 4px of the reason line of the last row was visible, measured 2026-10-27). The row in the
 * panel card has no such box, so nothing happens there. `scrollIntoView` is not used, because it could scroll the
 * console's page as well.
 */
function revealBottom(element: HTMLElement): void {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent)

    if (overflowY === 'auto' || overflowY === 'scroll') {
      const overflow = element.getBoundingClientRect().bottom - parent.getBoundingClientRect().bottom

      if (overflow > 0) {
        parent.scrollTop += overflow
      }

      return
    }
  }
}

/** One sentence for why it could not run. */
export function failureText(t: Messages, reason: Exclude<QuickRunResult, { ok: true }>['reason']): string {
  if (reason === 'value') {
    return t.quickQuery.badValue
  }

  if (reason.startsWith('panel_') && reason !== 'panel_values') {
    return t.quickQuery.failed.panel
  }

  switch (reason) {
    case 'no_scope':
      return t.quickQuery.failed.noScope
    case 'no_collection':
      return t.quickQuery.failed.noCollection
    // The words the editor builder uses for the same field (the source).
    case 'document_path':
      return t.builder.hint.documentPath
    case 'empty_segment':
      return t.builder.hint.emptySegment
    case 'panel_values':
      return t.quickQuery.block.panel_values
    case 'builder_values':
      return t.quickQuery.block.builder_values
    case 'editor_write':
      return t.quickQuery.failed.editorWrite
    case 'run_button':
      return t.quickQuery.failed.runButton
    case 'run_disabled':
      return t.quickQuery.failed.runDisabled
    default:
      return t.quickQuery.failed.blocked
  }
}
