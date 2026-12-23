import { exportToTextFile } from '../firestore/util'

// The report file of an import (2026-10-12): rows that were not sent and writes that Google rejected. Both surfaces
// (Firestore, Authentication) share it. The old version lived in Firestore's preview.ts
// (`reportCsv(problems, failures)`). Building the lines belongs to each surface (`reportLines` in
// firestore/import/preview.ts); writing the file happens here. The bytes are the same as in the old version.

/**
 * One line of the report. `row` is the row of the file counted from 1, `id` is that row's document ID or UID (an empty
 * string if unknown), and `code` is the reason it was not sent (`value_invalid` …) or Google's code (`ALREADY_EXISTS`
 * …). `message` is Google's text as is, so **it can contain a document path or an email**: it is only written to the
 * file the user receives and never included in analytics events.
 */
export type ReportLine = {
  row: number
  id: string
  result: 'skipped' | 'failed'
  code: string
  field: string
  message: string
}

/**
 * The report CSV. The columns are `row,<idColumn>,result,code,field,message` and cells are always in double quotes (the
 * same rules as the CSV of our export, BOM included). The text is not translated, because other tools read this file.
 * `idColumn` is `document_id` for Firestore (as in the old version); for Authentication that surface decides it.
 */
export function reportCsv(lines: ReportLine[], idColumn = 'document_id'): string {
  const rows = [['row', idColumn, 'result', 'code', 'field', 'message']]

  for (const line of lines) {
    rows.push([String(line.row), line.id, line.result, line.code, line.field, line.message])
  }

  // INFO: quotes are replaced with `replaceAll`, not a regular expression: a bare `"` inside a regular expression
  // literal broke the smoke test of the onboarding demo (removed on 2026-11-23). This module was not part of the demo,
  // but the same pitfall was not left lying around.
  return `\ufeff${rows.map((cells) => cells.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(',')).join('\n')}\n`
}

/** Downloads the report. The name is `firexport_import_report_<unix seconds>.csv` (as in the old version). */
export function downloadReport(text: string): void {
  exportToTextFile(text, `firexport_import_report_${Math.floor(Date.now() / 1000)}.csv`, 'text/csv;charset=utf-8')
}
