// The **settings** of the query view's export (2026-09-23; the JSON format is from 2026-10-08, and the later ones carry
// their own dates below). They live in this device's `storage.local`, and once saved, every export after that follows
// them.
//
// - `flattenCsv`: in CSV, flattens maps and arrays into columns (the rules are in
//   `entrypoints/app.content/firestore/csv.ts`). It does nothing to JSON, which already has the structure as is.
// - `documentPath`: adds a `Document Path` column after `Document ID` (withDocumentPath in `firestore/util.ts`). For
//   both CSV and JSON.
// - `jsonLayout`: the shape of the file that `Export to JSON` produces. There are four. `'array'` is one array as
//   before (`.json`), `'map'` is one object keyed by document ID (`.json`), `'lines'` is JSON Lines with one document
//   per line (`.jsonl`), and `'yaml'` is YAML holding a list of rows (`.yaml`). **The row object is the same in all
//   four**: one element of the array is one value of the map, one line of the JSONL and one item of the YAML
//   (firestore/util.ts). A `__path__` key holding the path is not added (by design): to import the file into another
//   tool it would only make sense together with type marks, and whoever needs the path turns on `documentPath`. It does
//   nothing to CSV. **It is a value, not a boolean**, so on screen it is a dropdown and not a checkbox (the same day,
//   the checkbox `Export JSON as JSON Lines` of the first version was changed before release).
// - **Two value formats** (2026-10-10): `timestampFormat` and `referenceFormat`. They decide in what form a cell's
//   **value** is written (`flattenCsv`, `documentPath` and `jsonLayout` above are about the shape of the file). CSV,
//   JSON, JSON Lines, JSON map and YAML use the same rows, so they apply to all five. **They apply only on advanced
//   (network values), by design and following the plan rule**: both are values that the console tidies up when drawing
//   (locale dates, shortened paths). **They do not apply to MongoDB-compatible databases**, whose file has a separately
//   defined shape, Extended JSON (the same decision as for type-preserving JSON). The rules are `formatValue` in
//   `entrypoints/app.content/firestore/value.ts`; this file has only the chosen values and "what applies to that file"
//   (`appliedValueFormats` below). **Every option needs a reason of our own** (a rule of this project): the number of
//   digits, the geopoint keys, two timestamp options and one reference option of the first version had no such reason
//   or overlapped with other options, and were removed the same day.
//
// - **CSV delimiter** (2026-10-10): `csvDelimiter`. Two options, comma (as before) and semicolon. In regions that write
//   the decimal point as a comma, Excel opens a CSV with that region's list separator (`;`), so double-clicking a comma
//   file puts a whole row in one cell. A good share of CSV exports come from such regions. Tab and pipe have no such
//   reason and were not added. **It is for every plan**: it is the shape of the file, not a value. It means something
//   only for CSV.
// - **Document time columns** (the same day): `documentTimes`. `Create Time` and `Update Time` right after
//   `Document ID` (after the path column if there is one). They are the two times Firestore records for every document,
//   and the console draws them nowhere (the web SDK does not give them in its public types either). They already come
//   in the console's responses, so this is **advanced only** (the plan rule: network values that are not on the
//   screen), and MongoDB-compatible results do not have the values. The form of the times follows `timestampFormat`.
//   `readTime` (the same value in every row) and the document size (a computed value) were not added.
// - **Type-preserving JSON** (2026-10-14): `jsonTypes`. When on, the rows of `Export to JSON` (all four of array, map,
//   JSON Lines and YAML) are **the Document of the Firestore REST API exactly as the console received it**:
//   `{ name, fields: { f: { integerValue: '1' } }, createTime, updateTime }`. Integers and doubles, bytes and strings,
//   geopoints and maps, and timestamps and references can be told apart in the file. The rules for making the rows are
//   in `app.content/firestore/typedJson.ts`. **Advanced only** (first decided as free the same day, then changed. It
//   follows the plan rule: these are network values). It works like the value formats and document times: ~~basic can
//   choose it too, but~~ its file is the JSON it was before and no tag appears (no upgrade prompt is shown instead of
//   the file). **Since the evening of the same day basic's settings screen does not have this row**, see
//   `ADVANCED_SETTING_NAMES` below. A value turned on before that stays, and does not apply on basic. **It does not
//   apply to MongoDB-compatible results** (Extended JSON already carries types; by design). It does nothing to CSV. The
//   two value formats and the two settings of the columns tab do not apply to that file, because the document already
//   holds the wire text, `name` and the two times (`appliedJsonTypes`). It is also by design that it is separate and
//   not a fifth option of the JSON format dropdown: that way it can be used together with JSON Lines. **Its place is
//   below JSON format in the file tab** (decided the same day; the first version had it below the two dropdowns of the
//   value tab. The view that won: it changes the shape of the rows, so it is about the shape of the file).
//
// **The export of Authentication users follows them too** (2026-10-10). It follows four: the three of the file tab
// (flattening, CSV delimiter, JSON format: they are the shape of the file, so the same reasons hold for the user table.
// The key of the JSON map is `uid`) and the timestamp format of the value tab (advanced only, by the same plan rule.
// User records have no references). The two of the columns tab (document path, document times) belong to Firestore
// documents and mean nothing there, and the fourth row of the file tab, type-preserving JSON (2026-10-14), is about
// Firestore values, so it is not followed either. **Rules and indexes follow nothing**: `firestore.rules` and
// `firestore.indexes.json` are files read by the firebase CLI (they must equal the original text and the CLI output
// down to the byte), and the basic file of the indexes is, by design, "one JSON whose top level is an array" (there is
// no CSV either).
//
// **The settings screen has three groups** (the same day): `File` (flattening, CSV delimiter, JSON format, and since
// 2026-10-14 type-preserving JSON), `Columns` (document path, document times) and `Values` (the two value formats).
// They were tabs then, and because the popup's file tab had only 38.5px left within its 600px and could not take
// another row, the two that add columns were grouped separately (app.content/ui/ValueFormatSettings.tsx). Since
// 2026-10-14 both settings screens have a fixed height of 600px and the body scrolls inside it
// (popup/SettingsView.tsx), which is how the fourth row fit into the file group. The tabs were removed the same day:
// all three groups stand in one list with their titles, and the shortcuts in the header row scroll to the group.
// **Since the evening of the same day, the four that are advanced only do not appear on basic**
// (`ADVANCED_SETTING_NAMES`). The value group consists entirely of those, so basic's screen has two groups, `File`
// (three) and `Columns` (the path only). Since 2026-12-13 this holds only for the settings dialog inside the console:
// the popup's settings view shows all of them on every plan (popup/SettingsView.tsx).
//
// **Reset also covers only the rows on the screen (the same day)**: "Reset to defaults" on basic does not touch the
// four hidden ones (`resetExportOptions`).
//
// **Reset (2026-10-10)**: the "Reset to defaults" button of both settings screens returns all eight settings of the
// three groups (seven before 2026-10-14) to `DEFAULT_EXPORT_OPTIONS` at once. **It changes only the draft.** Saving is
// done with Save as usual (for the same reason as the "off by default" decision below: a single button must not change
// things silently). Saving does not delete the key but writes the eight defaults (the reading side does not tell the
// two apart).
//
// **There are two places to change them**: the settings dialog inside the console
// (`app.content/ui/ExportSettingsDialog.tsx`, `Settings` in the more menu) and the settings view of the toolbar popup
// (`popup/SettingsView.tsx`). Both read and write through this file, and console tabs listen with `watchExportOptions`,
// so saving in the popup changes the menu tags of open tabs right away. That is why it is in `utils/`: the popup must
// not import a module of the content script.
//
// **Everything is off by default (by design).** The files of someone who has not turned anything on do not change by a
// single byte, so that a release does not break the spreadsheets and scripts of users who rely on column positions.
// One-click stays too: pressing Export asks nothing, and what is on shows as tags next to `Export to CSV` and
// `Export to JSON` in the more menu.
//
// **Why it is not `sync`**: sync is where the license lives, and it spreads to the whole account. This is a choice for
// this device.
//
// **A failed read counts as "everything off".** It is safer to produce the same file as before. **A failed write
// throws**: the worst case is telling the user who pressed Save that it was saved while the next export comes out in
// the old form.
//
// **The key name (`exportOptions`), the eight field names, the values of `jsonLayout` (`'array'`, `'map'`, `'lines'`,
// `'yaml'`), the values of the two value formats (`*_FORMATS` below) and the values of `csvDelimiter` (`'comma'`,
// `'semicolon'`) are a contract from the moment they ship.** Changing them silently turns off the settings of those who
// had them on.

import type { Messages } from './i18n/messages/en'

export const EXPORT_OPTIONS_KEY = 'exportOptions'

/**
 * When flattening one field gives **more columns than this**, that field is not flattened and stays a single JSON cell
 * as before (the rules are in csv.ts).
 *
 * Array lengths and map keys differ by document, and the columns are the union over the whole file, so a single field
 * that uses a map as a dictionary (`{ uid1: true, uid2: true, … }`) can become thousands of columns. Such a file cannot
 * be read even when opened in a spreadsheet. 100 was picked as "one field that a person can read by scanning sideways"
 * and is not measured. The decision is made **per field, after seeing the whole file**, so the same field is never
 * flattened in some rows and not in others. The settings screen tells the user this number, so it lives here.
 */
export const FLATTEN_COLUMN_LIMIT = 100

/** The shape of the file that `Export to JSON` produces. `'array'` is as before. */
export type JsonLayout = 'array' | 'map' | 'lines' | 'yaml'

/**
 * The order in which the settings screen's dropdown draws them. The first is the default. The three JSON ones come
 * first, YAML last.
 */
export const JSON_LAYOUTS: JsonLayout[] = ['array', 'map', 'lines', 'yaml']

/**
 * The form in which timestamps are written. There are three: ISO, a string in the local time zone, and epoch
 * milliseconds.
 *
 * - `iso`: the default, as before. The RFC 3339 text on the wire (`2026-08-24T04:16:09.123456Z`) is written as is.
 * - `spreadsheet`: `2026-08-24 13:16:09` in this browser's time zone. People can read it and spreadsheets read it as a
 *   date; they do not read `T…Z` as a date. Fractional seconds are dropped (rounded down).
 * - `unixMillis`: milliseconds since 1970-01-01T00:00:00Z, as a **number** (the unit of JS `Date` and
 *   `Timestamp.toMillis()`). Smaller digits are dropped (rounded down).
 */
export type TimestampFormat = 'iso' | 'spreadsheet' | 'unixMillis'

export const TIMESTAMP_FORMATS: TimestampFormat[] = ['iso', 'spreadsheet', 'unixMillis']

/**
 * The form in which references are written. `name` is the full name on the wire, as before
 * (`projects/p/databases/(default)/documents/users/u1`), and `path` is the document path (`users/u1`). That is **the
 * same form as our `Document Path` column** (withDocumentPath in `firestore/util.ts`), so a reference can be matched
 * directly against the row of its document in a spreadsheet. That is the reason for this option.
 */
export type ReferenceFormat = 'name' | 'path'

export const REFERENCE_FORMATS: ReferenceFormat[] = ['name', 'path']

/**
 * The cell delimiter of the CSV. `comma` is as before. The stored value is a name, not the character: it is easier to
 * read in events and profiles, and `CSV_DELIMITER_CHARS` alone decides the character.
 */
export type CsvDelimiter = 'comma' | 'semicolon'

/** The order in which the dropdown draws them. The first is the default. */
export const CSV_DELIMITERS: CsvDelimiter[] = ['comma', 'semicolon']

/**
 * The character written between cells. Cells are always wrapped in double quotes (escapeCsvField in csv.ts), so a `;`
 * inside a value can stay without breaking anything.
 */
export const CSV_DELIMITER_CHARS = { comma: ',', semicolon: ';' } as const satisfies {
  [delimiter in CsvDelimiter]: string
}

export type CsvDelimiterChar = (typeof CSV_DELIMITER_CHARS)[CsvDelimiter]

export type ExportOptions = {
  flattenCsv: boolean
  csvDelimiter: CsvDelimiter
  documentPath: boolean
  documentTimes: boolean
  jsonLayout: JsonLayout
  timestampFormat: TimestampFormat
  referenceFormat: ReferenceFormat
  jsonTypes: boolean
}

/**
 * One row of the file and column groups, and also a key of the text table (`exportOptions`). Same as the stored field
 * names: `flattenCsv`, `jsonTypes`, `documentPath` and `documentTimes` are checkboxes, `csvDelimiter` and `jsonLayout`
 * are dropdowns. The two value formats are separate (`ValueFormatName`).
 */
export type ExportSettingName =
  | 'flattenCsv'
  | 'csvDelimiter'
  | 'jsonLayout'
  | 'jsonTypes'
  | 'documentPath'
  | 'documentTimes'

/** The rows drawn as dropdowns. The rest are checkboxes. */
export type ExportChoiceName = 'csvDelimiter' | 'jsonLayout'

export function isExportChoiceName(name: ExportSettingName): name is ExportChoiceName {
  return name === 'csvDelimiter' || name === 'jsonLayout'
}

/**
 * One row of the value format settings, and also a key of the text table (`exportOptions.valueFormats`). Both are
 * dropdowns.
 */
export type ValueFormatName = 'timestampFormat' | 'referenceFormat'

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  flattenCsv: false,
  csvDelimiter: 'comma',
  documentPath: false,
  documentTimes: false,
  jsonLayout: 'array',
  timestampFormat: 'iso',
  referenceFormat: 'name',
  jsonTypes: false,
}

/**
 * The text shared by the two settings screens. The table is `exportOptions` in utils/i18n/messages/*.ts (it follows the
 * console's language, 2026-09-27), and this only fills in the column limit for flattening. The text of the dropdown
 * options is `t.exportOptions.jsonLayout[layout]`, and the text of the menu tags is `tagsFor` in App.tsx.
 */
export function exportOptionText(t: Messages, name: ExportSettingName): { label: string; description: string } {
  const text = t.exportOptions[name]

  return {
    label: text.label,
    description: typeof text.description === 'string' ? text.description : text.description(FLATTEN_COLUMN_LIMIT),
  }
}

/**
 * The drawing order. The two settings screens and the menu tags use the same order. Those that mean something for only
 * one format come first (flattening and delimiter for CSV, JSON format for JSON), and the columns, which go on both,
 * come last. That is why the menu reads `Export to CSV [Flatten] [;] [Path]` and
 * `Export to JSON [JSONL] [Types] [Path]`. The first four are the file group and the last two are the column group
 * (`FILE_SETTING_NAMES`, `COLUMN_SETTING_NAMES`).
 */
export const EXPORT_SETTING_NAMES: ExportSettingName[] = [
  'flattenCsv',
  'csvDelimiter',
  'jsonLayout',
  'jsonTypes',
  'documentPath',
  'documentTimes',
]

/**
 * The rows of the file group: the shape of the file. The fourth (type-preserving JSON, 2026-10-14) is right below JSON
 * format, because it means something only for JSON and changes the shape of the rows. The export of Authentication
 * users follows only the first three.
 */
export const FILE_SETTING_NAMES: ExportSettingName[] = ['flattenCsv', 'csvDelimiter', 'jsonLayout', 'jsonTypes']

/** The rows of the column group: the two that add columns after `Document ID`. */
export const COLUMN_SETTING_NAMES: ExportSettingName[] = ['documentPath', 'documentTimes']

/**
 * The drawing order of the value formats. The two settings screens use the same order. Timestamp, which is likely to be
 * changed more often, comes first.
 */
export const VALUE_FORMAT_NAMES: ValueFormatName[] = ['timestampFormat', 'referenceFormat']

/**
 * The four that apply only on advanced: type-preserving JSON (file group), document times (column group) and the two
 * value formats (all of the value group). **They do not appear in basic's settings screen** (2026-10-14. Before that
 * basic could choose them too, and its file was the same as before. Since 2026-12-13 this holds only for the settings
 * dialog inside the console: the popup's settings view shows them on every plan). Stored values are not deleted: they
 * do not apply on basic (`appliedJsonTypes`, `appliedDocumentTimes`, `appliedValueFormats`), so the file is the same,
 * and on becoming Advanced they come back exactly as chosen.
 */
export const ADVANCED_SETTING_NAMES = [
  'jsonTypes',
  'documentTimes',
  'timestampFormat',
  'referenceFormat',
] as const satisfies ReadonlyArray<ExportSettingName | ValueFormatName>

function isAdvancedSetting(name: ExportSettingName | ValueFormatName): boolean {
  return (ADVANCED_SETTING_NAMES as ReadonlyArray<string>).includes(name)
}

/**
 * The rows that appear in the settings screen of that plan, in the same order. Basic leaves out
 * `ADVANCED_SETTING_NAMES`.
 */
export function shownSettingNames<T extends ExportSettingName | ValueFormatName>(
  names: T[],
  plan: 'basic' | 'advanced',
): T[] {
  return plan === 'advanced' ? names : names.filter((name) => !isAdvancedSetting(name))
}

/**
 * The draft made by "Reset to defaults": only the rows shown on that plan's screen return to the default. Advanced
 * resets all eight (`DEFAULT_EXPORT_OPTIONS`), and basic keeps the four hidden ones at the draft's values. Resetting
 * rows that are not visible would turn Save on while nothing on the screen changes.
 */
export function resetExportOptions(draft: ExportOptions, plan: 'basic' | 'advanced'): ExportOptions {
  if (plan === 'advanced') {
    return DEFAULT_EXPORT_OPTIONS
  }

  return {
    ...DEFAULT_EXPORT_OPTIONS,
    jsonTypes: draft.jsonTypes,
    documentTimes: draft.documentTimes,
    timestampFormat: draft.timestampFormat,
    referenceFormat: draft.referenceFormat,
  }
}

/** Whether two sets of settings are equal, to decide if Save in the settings screen is enabled. */
export function isSameExportOptions(a: ExportOptions, b: ExportOptions): boolean {
  return (
    EXPORT_SETTING_NAMES.every((name) => a[name] === b[name]) && VALUE_FORMAT_NAMES.every((name) => a[name] === b[name])
  )
}

/**
 * Whether all eight are the default, to decide if the "Reset to defaults" button of the two settings screens
 * (2026-10-10, `ResetSettingsButton` in ValueFormatSettings.tsx) is enabled. If they are, every export of that user is
 * the same file as before.
 */
export function isDefaultExportOptions(options: ExportOptions): boolean {
  return isSameExportOptions(options, DEFAULT_EXPORT_OPTIONS)
}

/**
 * A known JSON shape as is, otherwise `'array'` (the same file as before). The stored value and the dropdown's value
 * are read by the same rule.
 */
export function toJsonLayout(value: unknown): JsonLayout {
  return JSON_LAYOUTS.find((layout) => layout === value) ?? 'array'
}

/**
 * A known delimiter as is, otherwise `'comma'` (the same file as before). The stored value and the dropdown's value are
 * read by the same rule.
 */
export function toCsvDelimiter(value: unknown): CsvDelimiter {
  return CSV_DELIMITERS.find((delimiter) => delimiter === value) ?? 'comma'
}

/**
 * `csv_delimiter` of the event: the delimiter **applied** to this file. `null` if it is not CSV (the same rule as
 * `json_layout`). Screens that do not apply the settings (rules, indexes) do not call this and always send `null`. The
 * export of Authentication users has called it since 2026-10-10.
 */
export function appliedCsvDelimiter(format: 'csv' | 'json', options: ExportOptions): CsvDelimiter | null {
  return format === 'csv' ? options.csvDelimiter : null
}

/**
 * The file format that `Export to JSON` actually produces. CSV is CSV whatever the settings. The side that makes the
 * file (`ExportFileFormat` in firestore/util.ts) knows only these five. The map also has the `.json` extension but is
 * written differently, so it is separate. `format` is the item pressed in the menu, and that is what goes into the
 * event's `format` (`'json'`).
 */
export function exportFileFormat(
  format: 'csv' | 'json',
  options: ExportOptions,
): 'csv' | 'json' | 'json-map' | 'jsonl' | 'yaml' {
  return format === 'csv' ? 'csv' : FILE_FORMAT_OF_LAYOUT[options.jsonLayout]
}

const FILE_FORMAT_OF_LAYOUT = { array: 'json', map: 'json-map', lines: 'jsonl', yaml: 'yaml' } as const satisfies {
  [layout in JsonLayout]: string
}

/**
 * `json_layout` of the event: the JSON shape **applied** to this file. `null` if it is not JSON (the same rule by which
 * flattening that is on gives `csv_flatten: false` for JSON). Screens that do not apply the settings (rules, indexes)
 * do not call this and always send `null`. The export of Authentication users has called it since 2026-10-10.
 */
export function appliedJsonLayout(format: 'csv' | 'json', options: ExportOptions): JsonLayout | null {
  return format === 'json' ? options.jsonLayout : null
}

/** A known timestamp format as is, otherwise `'iso'` (the same text as before). */
export function toTimestampFormat(value: unknown): TimestampFormat {
  return TIMESTAMP_FORMATS.find((format) => format === value) ?? 'iso'
}

/** A known reference format as is, otherwise `'name'` (the full name, as before). */
export function toReferenceFormat(value: unknown): ReferenceFormat {
  return REFERENCE_FORMATS.find((format) => format === value) ?? 'name'
}

/**
 * Stored value to settings. An unknown shape is off, field by field: a value that is not a boolean is not read as "on".
 * `jsonLayout` is `'array'` unless it is a known value (the same file as before), and so a value stored by a version
 * without this field (before 2026-10-08) also reads the same. The two value formats, the CSV delimiter and document
 * times work the same way: an unknown value is the default (the same file as before), and so a value stored by a
 * version without those fields (before 2026-10-10) also reads the same. So does type-preserving JSON (2026-10-14).
 */
export function toExportOptions(stored: unknown): ExportOptions {
  const record = typeof stored === 'object' && stored !== null ? (stored as { [key: string]: unknown }) : {}

  return {
    flattenCsv: record.flattenCsv === true,
    csvDelimiter: toCsvDelimiter(record.csvDelimiter),
    documentPath: record.documentPath === true,
    documentTimes: record.documentTimes === true,
    jsonLayout: toJsonLayout(record.jsonLayout),
    timestampFormat: toTimestampFormat(record.timestampFormat),
    referenceFormat: toReferenceFormat(record.referenceFormat),
    jsonTypes: record.jsonTypes === true,
  }
}

/**
 * Whether this file is written as type-preserving JSON (2026-10-14): when it is `Export to JSON`, the setting is on,
 * the plan is **advanced**, and it is not a MongoDB-compatible result (by design, see the header comment; the same
 * filter as value formats and document times). The menu does not know whether it is Mongo, so the tag in the editor's
 * screen goes by Native (same as `hasAppliedValueFormats`).
 *
 * For a file where this is true, the two value formats, the document path column and the document time columns are not
 * applied: the row is the wire document as is, so timestamps and references are the wire text and it already holds
 * `name`, `createTime` and `updateTime`. The caller (firestore/useApp.tsx) turns those three off and also reports them
 * as "not applied" in the event.
 */
export function appliedJsonTypes(
  format: 'csv' | 'json',
  options: ExportOptions,
  { plan, isMongo = false }: { plan: 'basic' | 'advanced'; isMongo?: boolean },
): boolean {
  return format === 'json' && options.jsonTypes && plan === 'advanced' && !isMongo
}

/**
 * The value formats **actually** applied to one file. The side that makes the file (`formatValue` in
 * firestore/value.ts) looks only at this.
 *
 * - Applied **on advanced only**: basic gets the defaults (the plan rule in the header comment). Basic rows are text
 *   drawn by the console, so they have no timestamp or reference values to format in the first place, but this decides
 *   it without relying on that fact (the event's values come from here too).
 * - **Nothing is applied to MongoDB-compatible results** (header comment).
 */
export function appliedValueFormats(
  options: ExportOptions,
  { plan, isMongo = false }: { plan: 'basic' | 'advanced'; isMongo?: boolean },
): ValueFormats {
  if (isMongo || plan !== 'advanced') {
    return DEFAULT_VALUE_FORMATS
  }

  return { timestamp: options.timestampFormat, reference: options.referenceFormat }
}

/**
 * Whether to put the document time columns in this file. The same filter as the value formats: **advanced only** (they
 * are network values the console does not draw), and **not for MongoDB-compatible results** (the response does not have
 * the values). Even when they are to be added, rows whose times are unknown (cache misses, aggregation results) do not
 * get the columns.
 */
export function appliedDocumentTimes(
  options: ExportOptions,
  { plan, isMongo = false }: { plan: 'basic' | 'advanced'; isMongo?: boolean },
): boolean {
  return options.documentTimes && plan === 'advanced' && !isMongo
}

/** The value formats used to make one file: the settings filtered by plan and database (`appliedValueFormats`). */
export type ValueFormats = {
  timestamp: TimestampFormat
  reference: ReferenceFormat
}

/**
 * Values as before, with no format applied. This is also what is used to turn the cache's typed values back into plain
 * values (the Panel view copy).
 */
export const DEFAULT_VALUE_FORMATS: ValueFormats = { timestamp: 'iso', reference: 'name' }

/** Whether no format is applied. If so, the file does not differ from before by a single byte. */
export function isDefaultValueFormats(formats: ValueFormats): boolean {
  return formats.timestamp === DEFAULT_VALUE_FORMATS.timestamp && formats.reference === DEFAULT_VALUE_FORMATS.reference
}

/**
 * The two value formats of the event: the formats **applied** to this file (the same rule as `csv_flatten` and
 * `json_layout`). `null` when they do not apply: basic, Mongo results. Screens that do not apply the settings (rules,
 * indexes) do not call this and send `NO_VALUE_FORMAT_PROPS`. The export of Authentication users uses
 * `authValueFormatProps`.
 */
export function valueFormatProps(
  options: ExportOptions,
  { plan, isMongo = false }: { plan: 'basic' | 'advanced'; isMongo?: boolean },
): ValueFormatProps {
  if (isMongo || plan !== 'advanced') {
    return NO_VALUE_FORMAT_PROPS
  }

  const formats = appliedValueFormats(options, { plan, isMongo })

  return { timestamp_format: formats.timestamp, reference_format: formats.reference }
}

export type ValueFormatProps = {
  timestamp_format: TimestampFormat | null
  reference_format: ReferenceFormat | null
}

export const NO_VALUE_FORMAT_PROPS: ValueFormatProps = { timestamp_format: null, reference_format: null }

/**
 * Whether to show the `Formats` tag in the menu: whether any value format that **will apply** on this plan is not the
 * default. Never on basic: even with formats chosen, its file is the same as before (a tag is the sign that "this item
 * produces a different file"). The menu does not know whether it is Mongo, so in the editor's screen this check goes by
 * Native.
 */
export function hasAppliedValueFormats(options: ExportOptions, plan: 'basic' | 'advanced'): boolean {
  return !isDefaultValueFormats(appliedValueFormats(options, { plan }))
}

/**
 * The timestamp format that the export of Authentication users (2026-10-10) uses for its time cells. **Advanced only**
 * (the same plan rule as Firestore: basic's dates are date text in the console's language, and the original times exist
 * only in the response the console received). `null` on basic: no format is applied. User records have no references,
 * so `referenceFormat` is not read. The rule for applying it is `formatAuthUserTimes` in `app.content/auth/users.ts`.
 */
export function appliedAuthTimestampFormat(options: ExportOptions, plan: 'basic' | 'advanced'): TimestampFormat | null {
  return plan === 'advanced' ? options.timestampFormat : null
}

/**
 * The two value format event properties of the export of Authentication users: `timestamp_format` is the applied format
 * (`null` on basic), and `reference_format` is always `null` (this screen has no references, so a value that can never
 * apply is not sent).
 */
export function authValueFormatProps(options: ExportOptions, plan: 'basic' | 'advanced'): ValueFormatProps {
  return { timestamp_format: appliedAuthTimestampFormat(options, plan), reference_format: null }
}

/**
 * Whether to show the `Formats` tag in the menu of the Authentication users screen: whether the timestamp format that
 * will apply on this plan is not the default. If only the reference format was changed, this screen's file stays the
 * same, so the tag does not appear (the same meaning as `hasAppliedValueFormats`: a tag is the sign that "this item
 * produces a different file").
 */
export function hasAppliedAuthValueFormats(options: ExportOptions, plan: 'basic' | 'advanced'): boolean {
  const format = appliedAuthTimestampFormat(options, plan)

  return format !== null && format !== DEFAULT_VALUE_FORMATS.timestamp
}

export async function readExportOptions(): Promise<ExportOptions> {
  try {
    const stored = await browser.storage.local.get(EXPORT_OPTIONS_KEY)

    return toExportOptions(stored?.[EXPORT_OPTIONS_KEY])
  } catch (e) {
    console.log(e)
    return DEFAULT_EXPORT_OPTIONS
  }
}

/**
 * Saves. **Throws on failure**: the calling screen must say that it could not save (header comment).
 *
 * If the stored value has fields this build does not know, they are kept (2026-11-03: so that after the cloud backup
 * restores a newer build's fields into an older build, Save in the older build does not delete them, which would remove
 * them from the cloud too). The known fields always have the values of `toExportOptions`. The read and the write are
 * not atomic together, just as when the whole value used to be written.
 */
export async function writeExportOptions(options: ExportOptions): Promise<void> {
  const stored = (await browser.storage.local.get(EXPORT_OPTIONS_KEY))?.[EXPORT_OPTIONS_KEY]
  const unknown = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored : {}

  await browser.storage.local.set({ [EXPORT_OPTIONS_KEY]: { ...unknown, ...toExportOptions(options) } })
}

/**
 * Listens for what another screen saved (saved in the popup → open console tabs). Calling the returned function stops
 * listening. Does nothing where `storage.onChanged` does not exist (the fake `browser` of the onboarding demo, removed
 * on 2026-11-23, was once like that).
 */
export function watchExportOptions(listener: (options: ExportOptions) => void): () => void {
  const onChanged = browser.storage?.onChanged

  if (!onChanged) {
    return () => {}
  }

  const handle = (changes: { [key: string]: { newValue?: unknown } }, areaName: string) => {
    const change = changes[EXPORT_OPTIONS_KEY]

    if (areaName === 'local' && change !== undefined) {
      listener(toExportOptions(change.newValue))
    }
  }

  onChanged.addListener(handle)

  return () => {
    onChanged.removeListener(handle)
  }
}
