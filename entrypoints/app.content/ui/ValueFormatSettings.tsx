import { useId } from 'react'

import {
  COLUMN_SETTING_NAMES,
  CSV_DELIMITERS,
  FILE_SETTING_NAMES,
  JSON_LAYOUTS,
  REFERENCE_FORMATS,
  TIMESTAMP_FORMATS,
  VALUE_FORMAT_NAMES,
  exportOptionText,
  isExportChoiceName,
  isSameExportOptions,
  resetExportOptions,
  shownSettingNames,
  toCsvDelimiter,
  toJsonLayout,
  toReferenceFormat,
  toTimestampFormat,
} from '../../../utils/exportOptions'
import type { ExportChoiceName, ExportOptions, ExportSettingName, ValueFormatName } from '../../../utils/exportOptions'
import { DEFAULT_DISPLAY_OPTIONS, isSameDisplayOptions } from '../../../utils/displayOptions'
import type { DisplayOptions } from '../../../utils/displayOptions'
import { DEFAULT_CUT_VALUE_OPTIONS, isSameCutValueOptions } from '../../../utils/cutValueOptions'
import type { CutValueOptions } from '../../../utils/cutValueOptions'
import { DEFAULT_GEMINI_OPTIONS, isSameGeminiOptions } from '../../../utils/geminiOptions'
import type { GeminiOptions } from '../../../utils/geminiOptions'
import type { Messages } from '../../../utils/i18n/messages/en'

// The three sections of the settings screen and their rows (2026-10-10). The settings dialog inside the console
// (ExportSettingsDialog.tsx) and the settings view of the toolbar popup (popup/SettingsView.tsx) use **the same
// component**, so that the two screens never offer different choices or different wording. The look comes from the
// styles of each screen (`.export-settings` in firestore/style.scss, `.settings` in popup/style.scss).
//
// **It is one list (2026-10-14: everything is listed, grouped by category, and the buttons only scroll to their
// category).** Before that it was tabs (2026-10-10: the popup is cut off beyond 600px, so the settings were split into
// tabs in the header row). Since both screens began, that same day, to fix their height and scroll only the body,
// height is no longer a reason for tabs. Now all three sections appear with their titles in one scroll box, and the
// jump buttons in the header row (where the tabs were) scroll to their section. Nothing is hidden. **As with tabs, the
// section being viewed is highlighted, and the highlight follows the scroll** (since the same day; the first version
// had left the highlight out). The rule for that is `useSettingsSections` below. The sections edit one draft together,
// and a single Save stores it all.
//
// **Why there are three sections (2026-10-10).** File is the shape of the file (flattening, CSV delimiter, JSON format,
// type-preserving JSON), Columns is the columns added after `Document ID` (document path, document times), and Values
// is the values of the cells (the two value formats).
//
// **The two in the Values section apply only on advanced (network values)**, by design: the plans are split by the
// rule. ~~One paragraph of description says so, and the rows are not marked one by one (it is true of both, so marking
// each row would repeat the same thing). The document times in the Columns section are advanced only as well, but the
// path in the same section is for every plan, so the description of that row says it itself. Nothing is hidden or
// locked by plan: basic can choose them too.~~ With the change in the next paragraph, those rows were shown only to
// advanced, so the texts do not mention the plan either (same day).
//
// **On basic, the settings dialog inside the console does not show the advanced-only rows (evening of 2026-10-14).**
// The popup did the same until 2026-12-13; since then its settings view shows every row on every plan (header comment
// of popup/SettingsView.tsx). There are four: type-preserving JSON in the File section, document times in the Columns
// section, and the two in the Values section (`ADVANCED_SETTING_NAMES` in utils/exportOptions.ts). The Values section
// has no row left, so the whole section is gone, title and jump button included: the basic screen is `File | Columns`
// (`settingsSectionsFor`). They are not shown as locked, and no upgrade is suggested. They are simply absent. Stored
// values are left alone (they do not apply on basic), and "Reset to defaults" resets only the rows on the screen
// (`resetExportOptions`). The plan is passed in by the calling screen: the console dialog uses the plan of the project
// of its tab (firestore/App.tsx), and the popup always passes `advanced`.
//
// **The fourth row of the File section is the type-preserving JSON checkbox** (2026-10-14). It is right below the JSON
// format dropdown. By design it is not a fifth choice of that dropdown, and it is in this section rather than Values
// (it is chosen together with the file shape, and since it changes the shape of the rows it is a matter of the file's
// shape). It is the only advanced-only row in this section (the console dialog does not show it on basic). When it is
// on, the formats of the Values section do not apply to that JSON; both the description of this row and the paragraph
// of the Values section say so.

/**
 * The drawing order: from the top of the list, and from the left of the jump buttons. The first is the section
 * highlighted initially, and the last is the section when the box is scrolled to its end. The fourth, `display`
 * (display settings: popup theme and hiding the logo in the console, 2026-11-20), is not an export setting and appears
 * **only in the settings view of the toolbar popup** (popup/SettingsView.tsx adds it after the export sections). The
 * settings dialog in the console has the three export ones (`settingsSectionsFor`).
 */
export const SETTINGS_SECTIONS = ['file', 'columns', 'values', 'display'] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

/** The sections of the export settings, drawn by both settings screens (`SettingsSections`). */
type ExportSettingsSection = Exclude<SettingsSection, 'display'>

const EXPORT_SETTINGS_SECTIONS: readonly ExportSettingsSection[] = ['file', 'columns', 'values']

/** The rows of the section, before filtering by plan. */
function sectionSettingNames(section: ExportSettingsSection): Array<ExportSettingName | ValueFormatName> {
  return section === 'file' ? FILE_SETTING_NAMES : section === 'columns' ? COLUMN_SETTING_NAMES : VALUE_FORMAT_NAMES
}

/** The sections that have at least one row on the plan. */
function sectionsShownTo(plan: 'basic' | 'advanced'): readonly ExportSettingsSection[] {
  return EXPORT_SETTINGS_SECTIONS.filter((section) => shownSettingNames(sectionSettingNames(section), plan).length > 0)
}

/** Module constants, so the same plan always gets the same array. */
const SECTIONS_BY_PLAN = { advanced: sectionsShownTo('advanced'), basic: sectionsShownTo('basic') }

/**
 * The export sections shown on the plan's screen, in drawing order: three for advanced, `File | Columns` for basic
 * (both rows of the Values section are advanced only).
 */
export function settingsSectionsFor(plan: 'basic' | 'advanced'): readonly ExportSettingsSection[] {
  return SECTIONS_BY_PLAN[plan]
}

/**
 * The jump buttons in the header row, one for each section on the screen (`sections`, from `settingsSectionsFor`).
 * Clicking one scrolls to its section. The section being viewed (`active`, from `useSettingsSections`) is highlighted,
 * with the same `active` look the tabs had. They are not tabs but point to places within the same screen, so this is
 * announced with `aria-current`. The texts are `exportOptions.sections`.
 */
export function SettingsJumps({
  t,
  sections,
  active,
  onJump,
}: {
  t: Messages
  sections: readonly SettingsSection[]
  active: SettingsSection
  onJump: (section: SettingsSection) => void
}) {
  return (
    <div className="settings-jumps">
      {sections.map((name) => (
        <button
          key={name}
          type="button"
          className={`settings-jump${active === name ? ' active' : ''}`}
          aria-current={active === name ? 'true' : undefined}
          data-section={name}
          onClick={() => {
            onJump(name)
          }}
        >
          {t.exportOptions.sections[name]}
        </button>
      ))}
    </div>
  )
}

/**
 * The body of the scroll box. The sections of the plan (`settingsSectionsFor`) appear in order with their titles, and
 * each section shows only the rows of the plan (`shownSettingNames`). The jump buttons find them by `data-section`.
 */
export function SettingsSections({
  t,
  plan,
  draft,
  disabled,
  onChange,
}: {
  t: Messages
  plan: 'basic' | 'advanced'
  draft: ExportOptions
  disabled: boolean
  onChange: (next: ExportOptions) => void
}) {
  const id = useId()

  return (
    <>
      {settingsSectionsFor(plan).map((name) => (
        <section key={name} className="settings-section" data-section={name} aria-labelledby={`${id}-${name}`}>
          <h3 className="settings-section-title" id={`${id}-${name}`}>
            {t.exportOptions.sections[name]}
          </h3>

          {name === 'values' ? (
            <ValueFormatFields
              t={t}
              names={shownSettingNames(VALUE_FORMAT_NAMES, plan)}
              draft={draft}
              disabled={disabled}
              onChange={onChange}
            />
          ) : (
            <ExportSettingFields
              t={t}
              names={shownSettingNames(name === 'file' ? FILE_SETTING_NAMES : COLUMN_SETTING_NAMES, plan)}
              draft={draft}
              disabled={disabled}
              onChange={onChange}
            />
          )}
        </section>
      ))}
    </>
  )
}

/**
 * Connects the scroll box and the jump buttons; both settings screens use the same rules. Attach `bodyRef` to the
 * scroll box (`.settings-body`) and pass `active` and `jump` to `SettingsJumps`. `reset` goes back to the top and the
 * first section (for when the dialog is reopened, since the component stays mounted after closing). `sections` is the
 * sections on the screen (`settingsSectionsFor`).
 *
 * - **It follows the scroll.** When the user scrolls, the section at the top edge (`activeSettingsSection`) is
 *   highlighted. When the box is scrolled to its end, the last section is highlighted: the Values section is short, so
 *   its title never reaches the top edge.
 * - **A click highlights at once.** It scrolls so that the section's title comes to the top edge (without smooth
 *   scrolling if the user prefers reduced motion), and scroll events during that movement do not change the highlight,
 *   so that the sections passed on the way do not light up and go out one after another. Once the target is reached
 *   (`scroll`) or scrolling stops (`scrollend`, when the user interrupted it by scrolling), it follows the scroll
 *   again. Only an interrupted scroll is measured again at the place where it stopped; when the target was reached, the
 *   clicked section stays highlighted.
 * - **If the highlighted section disappears, the last section is highlighted.** If a pass ends while the dialog is open
 *   and the plan becomes basic, the Values section goes away. That section is highlighted only at the end of the box,
 *   so the last section at the same place (Columns) is highlighted instead. The next scroll measures again.
 */
export function useSettingsSections(sections: readonly SettingsSection[]) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<SettingsSection>(SETTINGS_SECTIONS[0])
  // The target (scrollTop) while a jump button is scrolling the box. `scroll` events during that time do not change the
  // highlight.
  const target = useRef<number | null>(null)

  useEffect(() => {
    const body = bodyRef.current

    if (!body) {
      return
    }

    const onScroll = () => {
      if (target.current === null) {
        setActive(activeSettingsSection(body))
      } else if (Math.abs(body.scrollTop - target.current) <= 1) {
        target.current = null
      }
    }
    const onScrollEnd = () => {
      if (target.current !== null) {
        target.current = null
        setActive(activeSettingsSection(body))
      }
    }

    body.addEventListener('scroll', onScroll, { passive: true })
    body.addEventListener('scrollend', onScrollEnd)

    return () => {
      body.removeEventListener('scroll', onScroll)
      body.removeEventListener('scrollend', onScrollEnd)
    }
  }, [])

  const jump = useCallback((name: SettingsSection) => {
    const body = bodyRef.current
    const top = body ? sectionScrollTop(body, name) : null

    setActive(name)

    if (!body || top === null) {
      return
    }

    // INFO: If the box is already at that position, no scroll happens, so there is nothing to wait for.
    target.current = Math.abs(body.scrollTop - top) > 1 ? top : null

    const isReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

    body.scrollTo({ top, behavior: isReduced ? 'auto' : 'smooth' })
  }, [])

  const reset = useCallback(() => {
    target.current = null
    setActive(SETTINGS_SECTIONS[0])

    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0
    }
  }, [])

  const shown = sections.includes(active) ? active : (sections[sections.length - 1] ?? active)

  return { bodyRef, active: shown, jump, reset }
}

/**
 * A section counts as being viewed once its top edge moves above this line (px below the box's top padding). It is a
 * little more generous than the place where a jump button puts it (0): a title that the user scrolled roughly to the
 * top edge also counts.
 */
const ACTIVE_LINE = 24

/**
 * The section being viewed: the last one at the top edge. If the box is scrolled to its end, it is the last section
 * (this does not apply to a box with nothing to scroll). The sections are read from **what is shown** in the box, since
 * they differ by plan (on basic the last is Columns).
 */
export function activeSettingsSection(body: HTMLElement): SettingsSection {
  const sections = Array.from(body.querySelectorAll<HTMLElement>('.settings-section[data-section]'))
  const scrollable = body.scrollHeight - body.clientHeight

  if (scrollable > 1 && body.scrollTop >= scrollable - 1) {
    return sectionOf(sections[sections.length - 1])
  }

  const line = body.getBoundingClientRect().top + paddingTopOf(body) + ACTIVE_LINE
  let active = sectionOf(sections[0])

  for (const section of sections) {
    if (section.getBoundingClientRect().top <= line) {
      active = sectionOf(section)
    }
  }

  return active
}

/** The name of a section element. If unknown, the first section. */
function sectionOf(section: HTMLElement | undefined): SettingsSection {
  return SETTINGS_SECTIONS.find((name) => name === section?.dataset.section) ?? SETTINGS_SECTIONS[0]
}

/**
 * The scrollTop at which the section's title comes to the top edge of the box. It scrolls less by the box's top padding
 * (room for the focus ring, `.settings-body` on both screens), so the title sits below that padding. It does not go
 * beyond the scrollable end (the last section is short, so it only goes to the end), so that reaching this value tells
 * that the scroll has finished.
 */
function sectionScrollTop(body: HTMLElement, name: SettingsSection): number | null {
  const section = body.querySelector<HTMLElement>(`.settings-section[data-section="${name}"]`)

  if (!section) {
    return null
  }

  const top =
    section.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - paddingTopOf(body)

  return Math.max(0, Math.min(top, body.scrollHeight - body.clientHeight))
}

function paddingTopOf(body: HTMLElement) {
  return Number.parseFloat(getComputedStyle(body).paddingTop) || 0
}

/**
 * The body of the File and Columns sections: one checkbox or one dropdown per row (`isExportChoiceName`). `name` is the
 * name of the stored field (the tests find rows by it).
 *
 * A checkbox row is wrapped in `<label>`. A dropdown row connects its name with `<label for>` and its description with
 * `aria-describedby`: wrapping it in `<label>` would mix the text of the chosen option into the name of the select. The
 * dropdown sits at the right end of the name line (below the description it would add a line and bring the popup to
 * 600px).
 */
export function ExportSettingFields({
  t,
  names,
  draft,
  disabled,
  onChange,
}: {
  t: Messages
  names: ExportSettingName[]
  draft: ExportOptions
  disabled: boolean
  onChange: (next: ExportOptions) => void
}) {
  const id = useId()

  return (
    <>
      {names.map((name) => {
        const text = exportOptionText(t, name)

        if (isExportChoiceName(name)) {
          const selectId = `${id}-${name}`
          const descriptionId = `${id}-${name}-description`

          return (
            <div key={name} className="setting choice">
              <span className="text">
                <span className="label-row">
                  <label className="label" htmlFor={selectId}>
                    {text.label}
                  </label>
                  <span className="select">
                    <select
                      id={selectId}
                      name={name}
                      value={draft[name]}
                      disabled={disabled}
                      aria-describedby={descriptionId}
                      onChange={(e) => {
                        onChange(withChoice(draft, name, e.target.value))
                      }}
                    >
                      {choicesOf(t, name).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </span>
                </span>
                <span className="description" id={descriptionId}>
                  {text.description}
                </span>
              </span>
            </div>
          )
        }

        return (
          <label key={name} className="setting">
            <input
              type="checkbox"
              name={name}
              checked={draft[name]}
              disabled={disabled}
              onChange={(e) => {
                onChange({ ...draft, [name]: e.target.checked })
              }}
            />
            <span className="text">
              <span className="label">{text.label}</span>
              <span className="description">{text.description}</span>
            </span>
          </label>
        )
      })}
    </>
  )
}

/**
 * The choices of a dropdown row, as `[value, text]`, in the order of the stored values (`CSV_DELIMITERS`,
 * `JSON_LAYOUTS`).
 */
function choicesOf(t: Messages, name: ExportChoiceName): Array<[string, string]> {
  return name === 'csvDelimiter'
    ? CSV_DELIMITERS.map((delimiter) => [delimiter, t.exportOptions.csvDelimiter[delimiter]])
    : JSON_LAYOUTS.map((layout) => [layout, t.exportOptions.jsonLayout[layout]])
}

/**
 * Turns the string value of a dropdown into the value of the stored field, with the same rules that read stored values
 * (`toCsvDelimiter`, `toJsonLayout`).
 */
function withChoice(draft: ExportOptions, name: ExportChoiceName, value: string): ExportOptions {
  return name === 'csvDelimiter'
    ? { ...draft, csvDelimiter: toCsvDelimiter(value) }
    : { ...draft, jsonLayout: toJsonLayout(value) }
}

/**
 * The body of the Values section: one paragraph of description and the dropdowns (`names`, the rows shown on the plan,
 * currently the two of advanced). `name` is the name of the stored field (the tests find rows by it). The value of a
 * dropdown is text, so it is converted to the value of the stored field before being passed on (`toTimestampFormat`,
 * `toReferenceFormat`, the same rules that read stored values).
 */
export function ValueFormatFields({
  t,
  names,
  draft,
  disabled,
  onChange,
}: {
  t: Messages
  names: ValueFormatName[]
  draft: ExportOptions
  disabled: boolean
  onChange: (next: ExportOptions) => void
}) {
  const id = useId()
  const text = t.exportOptions.valueFormats

  return (
    <>
      <p className="value-formats-description" id={`${id}-description`}>
        {text.description}
      </p>

      {names.map((name) => {
        const selectId = `${id}-${name}`

        return (
          <div key={name} className="setting choice value-format">
            <span className="text">
              <span className="label-row">
                <label className="label" htmlFor={selectId}>
                  {text[name].label}
                </label>
                <span className="select">
                  <select
                    id={selectId}
                    name={name}
                    value={draft[name]}
                    disabled={disabled}
                    aria-describedby={`${id}-description`}
                    onChange={(e) => {
                      onChange(withSelected(draft, name, e.target.value))
                    }}
                  >
                    {optionsOf(t, name).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </span>
              </span>
            </span>
          </div>
        )
      })}
    </>
  )
}

/** The choices of a dropdown, as `[value, text]`. */
function optionsOf(t: Messages, name: ValueFormatName): Array<[string, string]> {
  const text = t.exportOptions.valueFormats

  return name === 'timestampFormat'
    ? TIMESTAMP_FORMATS.map((format) => [format, text.timestampFormat[format]])
    : REFERENCE_FORMATS.map((format) => [format, text.referenceFormat[format]])
}

function withSelected(draft: ExportOptions, name: ValueFormatName, value: string): ExportOptions {
  return name === 'timestampFormat'
    ? { ...draft, timestampFormat: toTimestampFormat(value) }
    : { ...draft, referenceFormat: toReferenceFormat(value) }
}

/**
 * The "Reset to defaults" button (2026-10-10). It puts all eight settings of the three sections (seven before
 * 2026-10-14) back to `DEFAULT_EXPORT_OPTIONS` at once, not only the section in view (which is why it sits in the same
 * row as Save and not inside the list). **It changes only the draft**: Save stores it, and Cancel (Back in the popup)
 * discards it. This button also follows the rule that settings change only through Save (see the header comment of
 * ExportSettingsDialog.tsx). It is disabled when the draft is already all defaults. Each screen decides the look
 * (`className`: `secondary` in the dialog, like Cancel, and `text-button` in the popup). It has no `ui_view`.
 *
 * **On basic it resets only the rows on the screen (evening of 2026-10-14)**: the four hidden advanced ones stay as
 * they are in the draft (`resetExportOptions` in utils/exportOptions.ts). Whether it is enabled is decided by those
 * rows too, so that a basic user whose only non-default values are in hidden rows does not see an enabled button that
 * changes nothing when clicked.
 */
export function ResetSettingsButton({
  t,
  plan,
  draft,
  display,
  gemini,
  cutValues,
  disabled,
  className,
  onChange,
}: {
  t: Messages
  plan: 'basic' | 'advanced'
  draft: ExportOptions
  /**
   * The draft of the display settings, passed only by the settings view of the popup (2026-11-20). If passed, it is
   * reset to the defaults as well (the button covers "every setting").
   */
  display?: { draft: DisplayOptions; onChange: (next: DisplayOptions) => void }
  /**
   * The draft of the Gemini settings, passed only by the settings view of the popup (2026-12-11). Same as the display
   * settings.
   */
  gemini?: { draft: GeminiOptions; onChange: (next: GeminiOptions) => void }
  /**
   * The draft of the cut value settings, passed only by the settings view of the popup (2026-12-14). Same as the
   * display settings.
   */
  cutValues?: { draft: CutValueOptions; onChange: (next: CutValueOptions) => void }
  disabled: boolean
  className: string
  onChange: (next: ExportOptions) => void
}) {
  const reset = resetExportOptions(draft, plan)
  const isDefault =
    isSameExportOptions(draft, reset) &&
    (!display || isSameDisplayOptions(display.draft, DEFAULT_DISPLAY_OPTIONS)) &&
    (!gemini || isSameGeminiOptions(gemini.draft, DEFAULT_GEMINI_OPTIONS)) &&
    (!cutValues || isSameCutValueOptions(cutValues.draft, DEFAULT_CUT_VALUE_OPTIONS))

  return (
    <button
      type="button"
      className={`${className} reset`}
      title={t.exportOptions.resetHint}
      disabled={disabled || isDefault}
      onClick={() => {
        onChange(reset)
        display?.onChange(DEFAULT_DISPLAY_OPTIONS)
        gemini?.onChange(DEFAULT_GEMINI_OPTIONS)
        cutValues?.onChange(DEFAULT_CUT_VALUE_OPTIONS)
      }}
    >
      {t.exportOptions.reset}
    </button>
  )
}
