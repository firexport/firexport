import { join } from 'node:path'
import { compile } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// **This is a regression test** (2026-09-26, the review of the fifth version of the query editor builder). Parts of the
// dialog's appearance are not drawn by happy-dom, so test/editorBuilder.render.test.tsx cannot see them. Those rules
// are checked here in the **compiled CSS**. They are the three that the review caught in real Chrome:
//
// - The gap between rows in a narrow card (12px) had no effect: a rule inside `@container eb-card` selected the
//   container itself (`.eb-card-body`). A container query applies only to what is **inside** the container. The rule:
//   no selector inside any `@container <name>` ends with the very element that carries that name.
// - The red border of a wrong field (`.invalid`) covered the blue border of the focus, so the focus was not visible.
//   The focus of a wrong field is a separate outline.
// - The preview of the wide dialog was 47 characters wide, so lines indented by two characters broke right after the
//   indent. Since what was observed in the real console the same day, lines always wrap, but never right after the
//   leading spaces, and the wrapped part hangs four characters deeper than the indent. Widening the dialog and
//   darkening the dark backdrop are checked here too.
//
// What this does not prove: the actual pixels (field widths, overlap, scrolling), which can only be seen in a browser.

const STYLE_PATH = join(process.cwd(), 'entrypoints', 'app.content', 'firestore', 'style.scss')
const CSS = compile(STYLE_PATH).css

type Block = { prelude: string; body: string }

/**
 * Splits the CSS into top-level blocks (`prelude { body }`) by matching braces. This file has no braces inside comments
 * or strings.
 */
function blocks(css: string): Block[] {
  const found: Block[] = []
  let depth = 0
  let start = 0
  let open = -1

  for (let i = 0; i < css.length; i++) {
    const ch = css[i]

    if (ch === '{') {
      if (depth === 0) {
        open = i
      }

      depth++
    } else if (ch === '}') {
      depth--

      if (depth === 0) {
        found.push({ prelude: css.slice(start, open).trim(), body: css.slice(open + 1, i) })
        start = i + 1
      }
    } else if (ch === ';' && depth === 0) {
      start = i + 1
    }
  }

  return found
}

/** The declarations (`name: value`) of one rule. */
function declarations(body: string): Map<string, string> {
  const map = new Map<string, string>()

  for (const part of body.split(';')) {
    const at = part.indexOf(':')

    if (at > 0) {
      map.set(part.slice(0, at).trim(), part.slice(at + 1).trim())
    }
  }

  return map
}

/** Each selector of a selector list. */
function selectorsOf(prelude: string): string[] {
  return prelude.split(',').map((selector) => selector.trim())
}

/** The rule with exactly this selector (at the top level, or inside an at-rule that starts with `within`). */
function ruleFor(selector: string, within?: string): Map<string, string> {
  const scope = within === undefined ? blocks(CSS) : blocks(CSS).filter((block) => block.prelude.startsWith(within))
  const rules = within === undefined ? scope : scope.flatMap((block) => blocks(block.body))
  const rule = rules.find((block) => selectorsOf(block.prelude).includes(selector))

  if (rule === undefined) {
    throw new Error(`no rule ${selector}${within === undefined ? '' : ` in ${within}`}`)
  }

  return declarations(rule.body)
}

describe('CSS of the dialog: the compiled style.scss', () => {
  it('a rule inside `@container <name>` does not select the element that carries that name (a container query applies only inside)', () => {
    const containers = new Map<string, string[]>()

    for (const block of blocks(CSS)) {
      const name = declarations(block.body).get('container-name')

      if (name !== undefined && !block.prelude.startsWith('@')) {
        containers.set(name, selectorsOf(block.prelude))
      }
    }

    expect([...containers.keys()].sort()).toEqual(['eb-card', 'editor-builder'])

    const selfTargeted: string[] = []

    for (const block of blocks(CSS)) {
      const name = block.prelude.match(/^@container\s+([\w-]+)/)?.[1]
      const owners = name === undefined ? undefined : containers.get(name)

      if (owners === undefined) {
        continue
      }

      for (const rule of blocks(block.body)) {
        for (const selector of selectorsOf(rule.prelude)) {
          if (owners.some((owner) => selector === owner || selector.endsWith(` ${owner.split(' ').at(-1)}`))) {
            selfTargeted.push(`${block.prelude} → ${selector}`)
          }
        }
      }
    }

    expect(selfTargeted).toEqual([])
    // The gap between the conditions of a narrow card: it applies to the row box inside the container.
    expect(ruleFor('.editor-builder .eb-card-rows', '@container eb-card').get('row-gap')).toBe('12px')
  })

  it('a wrong field with the focus has a separate primary outline outside its red border', () => {
    const focused = ruleFor('.editor-builder .eb-input.invalid:focus-within')

    expect(focused.get('outline')).toBe('2px solid var(--theme-color-primary, #1a73e8)')
    expect(ruleFor('.editor-builder .eb-input.invalid:focus-visible').get('outline')).toBe(
      '2px solid var(--theme-color-primary, #1a73e8)',
    )
    // The red border stays.
    expect(ruleFor('.editor-builder .eb-input.invalid').get('box-shadow')).toContain('--theme-color-error')
  })

  it('the preview of the wide dialog takes 36% of it, and both layouts wrap long lines: each line is a block, with the leading spaces in an unbreakable piece', () => {
    const wide = '@container editor-builder (min-width: 880px)'

    // Observed in the real console, 2026-09-26: with a non-wrapping `pre` at 44%, the cards were always in the narrow
    // layout and the ends of lines were hidden outside the box.
    expect(ruleFor('.editor-builder .eb-main', wide).get('grid-template-columns')).toBe(
      'minmax(0, 1fr) minmax(280px, 36%)',
    )
    expect(ruleFor('.editor-builder .eb-code', wide).has('white-space')).toBe(false)
    expect(ruleFor('.editor-builder .eb-code').get('white-space')).toBe('pre-wrap')
    expect(ruleFor('.editor-builder .eb-code').get('overflow-wrap')).toBe('anywhere')
    expect(ruleFor('.editor-builder .eb-code').get('overflow')).toBe('auto')
    expect(ruleFor('.editor-builder .eb-code .eb-code-line').get('display')).toBe('block')
    expect(ruleFor('.editor-builder .eb-code .eb-code-indent').get('white-space')).toBe('pre')
  })

  it('the dialog is up to 1200px wide, and the dark backdrop is 60% black (the backdrop of the export settings dialog was hardly visible in the dark console)', () => {
    expect(ruleFor('.editor-builder-dialog').get('width')).toBe('min(1200px, 100vw - 48px)')
    expect(ruleFor('.editor-builder-dialog::backdrop').get('background-color')).toBe('rgba(25, 33, 43, 0.4)')
    expect(ruleFor('.editor-builder-dialog.dark::backdrop').get('background-color')).toBe('rgba(0, 0, 0, 0.6)')
  })

  it('the add menu is out of the flow (absolutely positioned) and scrolls inside itself when it overflows, so it does not count toward the scroll height of the list', () => {
    const menu = ruleFor('.editor-builder .eb-menu')

    expect(menu.get('position')).toBe('absolute')
    expect(menu.get('overflow-y')).toBe('auto')
    // The absolute position is relative to the dialog (the container, by layout containment). No ancestor in between is
    // positioned.
    expect(ruleFor('.editor-builder').get('container-type')).toBe('inline-size')

    for (const between of ['.eb-main', '.eb-body', '.eb-add-stage']) {
      expect({ between, position: ruleFor(`.editor-builder ${between}`).get('position') }).toEqual({
        between,
        position: undefined,
      })
    }
  })
})
