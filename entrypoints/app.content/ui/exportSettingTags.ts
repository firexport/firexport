import type { ExportOptions } from '../../../utils/exportOptions'
import type { Messages } from '../../../utils/i18n/messages/en'

/** `data-option` of the format tags. The `jsonLines` of the first version (JSONL only) is kept as is. */
const JSON_LAYOUT_TAG_KEYS = { map: 'jsonMap', lines: 'jsonLines', yaml: 'yaml' } as const

/**
 * The tags that the three settings of the **file tab** (flattening, CSV delimiter, JSON format) put on a menu item,
 * only when they mean something for that format. Flattening and the delimiter appear only on `Export to CSV`, the JSON
 * format only on `Export to JSON` (none when it is the default). `key` is the `data-option`.
 *
 * Shared by the Firestore query view (`tagsFor` in firestore/App.tsx, which adds value formats, path, times and hidden
 * columns after these) and the Authentication users screen (auth/App.tsx, 2026-10-10, which adds only the timestamp
 * format after these). Taken out of tagsFor on 2026-10-10 so that the two screens name the same file settings with the
 * same text (the order and the text are unchanged).
 */
export function fileSettingTags(
  t: Messages,
  options: ExportOptions,
  format: 'csv' | 'json',
): Array<{ key: string; label: string }> {
  const tags: Array<{ key: string; label: string }> = []

  if (format === 'csv' && options.flattenCsv) {
    tags.push({ key: 'flattenCsv', label: t.exportOptions.flattenCsv.tag })
  }

  if (format === 'csv' && options.csvDelimiter !== 'comma') {
    tags.push({ key: 'csvDelimiter', label: t.exportOptions.csvDelimiter.tag[options.csvDelimiter] })
  }

  if (format === 'json' && options.jsonLayout !== 'array') {
    tags.push({
      key: JSON_LAYOUT_TAG_KEYS[options.jsonLayout],
      label: t.exportOptions.jsonLayout.tag[options.jsonLayout],
    })
  }

  return tags
}
