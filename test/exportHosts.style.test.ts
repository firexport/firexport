import { join } from 'node:path'
import { compile } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// **This is a regression test** (2026-09-30, from the review of the rules and indexes export and a check in the real
// console the same day). It looks at the **spacing and shape** of the Export hosts in the console's rows in the
// compiled CSS, which the gate tests (checkAndRender*.gate.test.ts) cannot see because happy-dom applies neither layout
// nor stylesheets.
//
// `.wrapper`, the root of the shared control, has its own `margin-left: 12px`. In the query builder and Authentication
// that is all the spacing there is (the hosts there have no margin). **The indexes host sets its own margin of 8px**,
// so leaving the 12px of `.wrapper` in place adds the two up and the button ends up 20px from the console's button.
// That is what the review caught (the comment said 8px while the code gave 20px; measured in the real console it was
// 20, and 8 with that margin set to 0).
//
// Two things the check in the real console caught (in the build of the first version):
//  - **Pill**: the console's buttons on the rules and indexes pages have `border-radius: 9999px` (Publish and Discard,
//    "Add index" and "Add exemption"). The 8px of the first version was the only square-looking one. As in
//    Authentication, only the outer corners of the two halves are rounded, with the same value (18px, half of the 36px
//    height).
//  - **Only an outline in the row of unpublished edits**: the background of that row is the same color as the fill of
//    our button, so its shape disappeared. The gate puts `data-bar-active` on `#root`
//    (checkAndRenderRules.gate.test.ts), and with it the button is drawn transparent with an inner 1px outline.
//
// What this does not prove: the pixels of the real console (the height of the row, the text color of the color theme,
// how the outline actually looks). Those can be seen only in a browser.

const STYLE_PATH = join(process.cwd(), 'entrypoints', 'app.content', 'firestore', 'style.scss')
const CSS = compile(STYLE_PATH).css

/**
 * The declarations of the top-level rules whose selector is exactly `selector` (the later one wins: among equal
 * selectors, order decides).
 */
function declarationsOf(selector: string): Map<string, string> {
  const found = new Map<string, string>()
  let depth = 0
  let start = 0
  let open = -1

  for (let i = 0; i < CSS.length; i++) {
    const ch = CSS[i]

    if (ch === '{') {
      if (depth === 0) {
        open = i
      }

      depth++
    } else if (ch === '}') {
      depth--

      if (depth === 0) {
        const selectors = CSS.slice(start, open)
          .split(',')
          .map((one) => one.trim())

        if (selectors.includes(selector)) {
          for (const part of CSS.slice(open + 1, i).split(';')) {
            const at = part.indexOf(':')

            if (at > 0) {
              found.set(part.slice(0, at).trim(), part.slice(at + 1).trim())
            }
          }
        }

        start = i + 1
      }
    } else if (ch === ';' && depth === 0) {
      start = i + 1
    }
  }

  return found
}

function px(value: string | undefined): number {
  const matched = /^(-?\d+(?:\.\d+)?)(px)?(?: !important)?$/.exec(value ?? '')

  if (!matched || (matched[2] === undefined && matched[1] !== '0')) {
    throw new Error(`not a px length: ${String(value)}`)
  }

  return Number(matched[1])
}

describe('spacing of the Export hosts in the compiled style.scss', () => {
  it('the shared `.wrapper` has its own margin-left of 12px (the spacing in the query builder and Authentication)', () => {
    expect(declarationsOf('.wrapper').get('margin-left')).toBe('12px')
    // The Authentication host sets no margin. The 12px of `.wrapper` is all there is.
    expect(declarationsOf(':host(firexport-auth-users-app)').has('margin-left')).toBe(false)
  })

  it("indexes: between the console's buttons (Add index, Add exemption) and ours there is only the host's 8px, without the 12px of `.wrapper` added", () => {
    const host = declarationsOf(':host(firexport-firestore-indexes-app)')
    const wrapper = declarationsOf(':host(firexport-firestore-indexes-app) .wrapper')

    expect(host.get('margin-left')).toBe('8px !important')
    expect(wrapper.get('margin-left')).toBe('0')
    expect(px(host.get('margin-left')) + px(wrapper.get('margin-left'))).toBe(8)
  })

  it('rules: the host pushes itself to the right end of the row (auto), and the margin for stepping aside when an old version is selected is set on #root by the gate, not by the stylesheet', () => {
    const host = declarationsOf(':host(firexport-firestore-rules-app)')

    expect(host.get('margin-left')).toBe('auto !important')
    expect(host.get('flex')).toBe('none !important')
    expect(host.has('margin-right')).toBe(false)
  })
})

describe('shape of the Export hosts in the compiled style.scss', () => {
  it('the shared control has 8px corners (query builder), and the pill is set per host', () => {
    expect(declarationsOf('.wrapper button.primary.export').get('border-radius')).toBe('8px 0 0 8px')
    expect(declarationsOf('.wrapper div.primary.more').get('border-radius')).toBe('0 8px 8px 0')
  })

  // The three screens where the console's buttons are pills: Authentication (measured 2026-09-29), and rules and
  // indexes (checked in the real console 2026-09-30).
  it.each([
    ['Authentication', 'firexport-auth-users-app'],
    ['rules', 'firexport-firestore-rules-app'],
    ['indexes', 'firexport-firestore-indexes-app'],
  ])(
    '%s: the outer corners of the two halves are 18px (a pill of 36px height) and the inner corners are 0',
    (_label, host) => {
      expect(declarationsOf(`:host(${host}) .wrapper button.primary.export`).get('border-radius')).toBe('18px 0 0 18px')
      expect(declarationsOf(`:host(${host}) .wrapper div.primary.more`).get('border-radius')).toBe('0 18px 18px 0')
    },
  )

  it('the query builder host has no pill rule, since the console buttons on that screen are 8px', () => {
    expect(CSS).not.toContain(':host(firexport-firestore-app) .wrapper button.primary.export')
  })

  describe('rules: in the row of unpublished edits (`#root[data-bar-active]`) only an outline is drawn', () => {
    const ACTIVE = ':host(firexport-firestore-rules-app) #root[data-bar-active] .wrapper'
    /**
     * The two halves: left (Export) and right (more). `declarationsOf` is asked with a single selector (it collects
     * every rule that has it in its list).
     */
    const HALVES = [`${ACTIVE} button.primary.export`, `${ACTIVE} div.primary.more`]

    it.each(HALVES)(
      'an inner 1px outline on a transparent background, in the text color (currentColor): %s',
      (half) => {
        const declarations = declarationsOf(half)

        expect(declarations.get('background-color')).toBe('transparent')
        expect(declarations.get('box-shadow')).toBe('inset 0 0 0 1px currentColor')
        // The text color is left alone: it is the on-primary of the shared `.wrapper` (the same pair as the text color of
        // that row).
        expect(declarations.has('color')).toBe(false)
      },
    )

    it.each(HALVES)(
      'hover and press lay down a faint text color, not a fill, so the shared primary-2 and primary-3 fills do not come back: %s',
      (half) => {
        expect(declarationsOf(`${half}:hover`).get('background-color')).toBe(
          'color-mix(in srgb, currentColor 8%, transparent)',
        )
        expect(declarationsOf(`${half}:active`).get('background-color')).toBe(
          'color-mix(in srgb, currentColor 12%, transparent)',
        )
      },
    )

    it('a disabled button is only an outline too: it does not get the gray fill of the shared :disabled, and the outline is not removed', () => {
      const disabled = declarationsOf(`${ACTIVE} button.primary.export:disabled`)

      expect(disabled.get('background-color')).toBe('transparent')
      // The shared `:disabled` has `box-shadow: none`. It is not declared again here, so the outline of the rule above
      // stays (this one is more specific).
      expect(disabled.has('box-shadow')).toBe(false)
      expect(declarationsOf('.wrapper button.primary:disabled').get('box-shadow')).toBe('none')
    })

    it('there is one line between the two halves: the line of the more button is removed and they overlap by 1px', () => {
      const more = declarationsOf(`${ACTIVE} div.primary.more`)

      expect(more.get('border-left')).toBe('0')
      expect(more.get('margin-left')).toBe('-1px')
    })

    it('does not reach the rules host without the mark, nor the other hosts, because the selector is tied to that attribute of the rules host', () => {
      const outlined = CSS.split('}').filter((rule) => rule.includes('inset 0 0 0 1px currentColor'))

      expect(outlined).toHaveLength(1)
      expect(outlined[0]).toContain(':host(firexport-firestore-rules-app) #root[data-bar-active]')
      expect(CSS).not.toContain(':host(firexport-firestore-indexes-app) #root[data-bar-active]')
    })

    it('reads no new CSS variable name, only on-primary, which was already in use', () => {
      const block = CSS.split('}')
        .filter((rule) => rule.includes('#root[data-bar-active]'))
        .join('}')
      const variables = Array.from(block.matchAll(/var\((--[\w-]+)/g)).map((match) => match[1])

      expect(new Set(variables)).toEqual(new Set(['--__-structure__on-primary']))
      // The shared `.wrapper` already reads that name.
      expect(declarationsOf('.wrapper button.primary').get('color')).toBe('var(--__-structure__on-primary)')
    })
  })
})

// **This is a regression test** (2026-10-26). The host of the "Add user" split button of Authentication > Users
// (`firexport-auth-add-user`, auth/addUser/AddUserButton.tsx) stands in the place of the console button it hides. The
// 8px margin in front is the `margin-left` of that console button (measured), and the pill is two halves rounded by
// 18px, as in the Export host. On the same day the import icon to the right of Export (`firexport-auth-users-import`,
// `.auth-import-button`) was removed, and its rules are not in the stylesheet.
// What this does not prove: the spacing and colors in the real row. Those were measured in the real console the same
// day.
describe("host of the 'Add user' split button in the compiled style.scss", () => {
  it('is one item of the row and does not shrink, with an 8px margin in front and no margin on the .wrapper inside', () => {
    const host = declarationsOf(':host(firexport-auth-add-user)')

    expect(host.get('display')).toBe('flex !important')
    expect(host.get('flex')).toBe('none !important')
    expect(host.get('margin-left')).toBe('8px !important')
    expect(declarationsOf(':host(firexport-auth-add-user) .wrapper.add-user').get('margin-left')).toBe('0')
  })

  it('only the outer corners of the two halves are rounded, by 18px as in the Export host', () => {
    expect(
      declarationsOf(':host(firexport-auth-add-user) .wrapper.add-user button.primary.add-user').get('border-radius'),
    ).toBe('18px 0 0 18px')
    expect(
      declarationsOf(':host(firexport-auth-add-user) .wrapper.add-user div.primary.more').get('border-radius'),
    ).toBe('0 18px 18px 0')
  })

  it('has no rules for the removed import icon', () => {
    expect(CSS).not.toContain('firexport-auth-users-import')
    expect(CSS).not.toContain('auth-import-button')
  })
})

// **This is a regression test** (2026-10-13). The import icon in the "Add document" row of the Panel view
// (`.panel-import-button`, firestore/import/PanelImport.tsx). The circle and the cover over the overflowing label
// (`::before`) have the card's background, so the primary 6% that the console lays over the row on hover
// (`rgba(var(--theme-color-primary-rgb), var(--theme-opacity-highlight))`, measured) was missing in just that part, and
// it showed as a blob. When the gate turns on `data-row-hover` on our host from the row's mouseenter and mouseleave
// (checkAndRenderPanelImport.gate), the circle and the cover lay the same layer **over** the card's background as an
// inner shadow. The background color stays that of the card, so it keeps covering the label. Laid down as a gradient,
// the pixels wavered by ±1.
// What this does not prove: the pixels in the real console. Those were measured the same day in dark and light.
describe('Panel view import icon: the hover of the console row', () => {
  const LAYER = 'rgba(var(--theme-color-primary-rgb, 26, 115, 232), var(--theme-opacity-highlight, 0.06))'

  it("with data-row-hover the circle and the cover get the console's hover layer as an inner shadow, and the background color stays that of the card", () => {
    for (const selector of [
      ':host([data-row-hover]) .panel-import-button',
      ':host([data-row-hover]) .panel-import-button::before',
    ]) {
      const rule = declarationsOf(selector)

      expect(rule.get('box-shadow')).toBe(`inset 0 0 0 100px ${LAYER}`)
      expect(rule.has('background-color')).toBe(false)
      expect(rule.has('background-image')).toBe(false)
    }

    expect(declarationsOf('.panel-import-button').get('background-color')).toBe('var(--theme-color-bg, #fff)')
    expect(declarationsOf('.panel-import-button::before').get('background-color')).toBe('var(--theme-color-bg, #fff)')
    // The icon's own hover circle is unchanged.
    expect(declarationsOf('.panel-import-button:hover::after').get('background-color')).toBe(
      'rgba(var(--theme-color-fg-rgb, 0, 0, 0), var(--theme-opacity-highlight, 0.06))',
    )
  })
})
