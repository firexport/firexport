import { Fragment } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import type { Messages } from '../../../utils/i18n/messages/en'
import type { AdvancedDiffGroup, AdvancedDiffKind, AdvancedDiffSummary } from '../firestore/advancedDiff'
import { NoticeShell } from './NoticeShell'

// INFO: The placement math moved to the shell (see the header comment below). It is re-exported so that the code that
// imported it by this file's name (tests) keeps working.
export { placeNoticeCard } from './NoticeShell'
export type { NoticePlacement } from './NoticeShell'

// The badge and card shown after a basic export, telling which cells of the file were saved differently from the
// Firestore original (2026-09-21).
//
// **Why it exists.** A basic file uses the text the console drew, as is. Every row is there and the values are what was
// on the screen, so the user does not know anything is different. They find out only when code that reads the dates
// breaks, and by then they do not connect it to Firexport. So right after the export, **one actual cell from that
// user's own file** is shown side by side with the Firestore original. An abstract "incomplete" warning is not used:
// every row is there, so to someone who opened the file it reads as an exaggeration. Everything the card says is about
// cells counted by advancedDiff.ts, whose rules count only the cells that advanced would really change.
//
// What it says differs by kind. Confirmed on 2026-09-21 by reading the cell text in the real console (`firexport-test`,
// in Korean):
// - Dates and locations are display text (`2026년 8월 24일 오후 1시 16분 9초 UTC+9`, a date and time in Korean, and
//   `[37.5665° N, 126.978° E]`).
// - References have their beginning cut to `...` (`.../fx_basic/b1`).
// - In strings, line breaks, tabs and runs of spaces become a single space, because scrapTable reads the cell's
//   `innerText` and the cell is `white-space: normal` (q04~q06, q08 and q13 of fx_quoting).
// - For arrays and maps, a date, reference or location inside turns the whole cell into display text that is not JSON
//   (`[2026년 8월 …]`, `{"at": 2026년 8월 …}`). If a string inside has a line break, the cell still reads as JSON but that
//   string is flattened.
// `other` (a number or boolean differs) is not mentioned. It should be rare, and if there are many the comparison is
// wrong, so it is not used as evidence.
//
// **What was cut off is in the warning color** (decided 2026-09-28). For a reference, the beginning of the path is not
// in the file at all. Unlike dates and locations, where only the form differs, this is a cell where advanced brings
// back what was cut. So when that kind is present, the badge gets the warning color, and in the card the example cells
// of that kind keep their shape and only change to the warning color, and they come first in the card (so that they are
// not pushed out by MAX_GROUPS, leaving the badge in the warning color with nothing in the card to show for it). The
// wording is unchanged. TRUNCATED_KINDS alone says which kinds are cut off.
//
// **When it appears.** After a basic export with cells that differ, a badge (`.notice-badge`) appears next to Export,
// and the card opens **only when the mouse is over the badge** (decided 2026-09-21: it does not open by itself). 'Hide
// until next export' in the card removes the badge **for this export only**. It is not stored, so if the next export
// has cells that differ it appears again (decided the same day). Starting the next export removes both the badge and
// the card.
//
// **Opening, closing, placing, hiding and analytics belong to the shell** (ui/NoticeShell.tsx, 2026-09-30; moved there
// because the card of the indexes works the same way, with the behavior unchanged): `.diff-notice`, which opens and
// closes on hover, the top layer and `placeNoticeCard` (opening upward, and a height limited to the room on the chosen
// side), 'Hide until next export', and `ui_view` (`export_notice`), sent once per export when the card first opens.
// What remains in this file is **what this card says**: which kinds in which sentences, which cells as examples, and
// which kinds in the warning color.
//
// **It also tells about fields missing from the file because the console did not draw them** (2026-10-10). The
// console's result table draws only the first 49 of the page's fields, and it also takes fields hidden with the column
// picker out of the DOM. Basic scrapes only what was drawn, so those fields are not in the file at all (advanced fills
// them in from the cache, merge.ts). It is not that a cell has a different form but that **a whole column is missing**,
// so like references it is in the warning color and comes first (by design: the user is told it is missing). Up to
// `MAX_FIELD_NAMES` field names are shown from the start, and when there are any, the badge, the title and the closing
// sentence say so too.
//
// Document values are used on the screen only.

/** How many kinds the card shows. The rest are reduced to one line. */
const MAX_GROUPS = 3

/** Example values longer than this are cut, so that the card does not cover the screen. */
const MAX_VALUE_LENGTH = 160

/** How many missing fields are shown by name. The rest are reduced to `+ n more`. */
const MAX_FIELD_NAMES = 5

/**
 * What the card receives: the cells that differ (summarize in advancedDiff.ts) and the names of the fields missing from
 * the file because the console did not draw them (`hiddenFields` in merge.ts, in the console's order). No names means
 * no missing fields. It is a new object for every export (the shell's "one export").
 */
export type ExportNoticeSummary = AdvancedDiffSummary & { hiddenFields?: string[] }

/**
 * The kinds whose value was partly cut off in the file. The badge and their example cells are in the warning color. For
 * references, the console shortens the beginning of the path to `...`.
 */
const TRUNCATED_KINDS: ReadonlySet<AdvancedDiffKind> = new Set(['reference'])

export function isTruncated(group: AdvancedDiffGroup): boolean {
  return TRUNCATED_KINDS.has(group.kind)
}

/**
 * The kinds the card tells about. Cut-off kinds come first, and within each part the order stays by number of cells,
 * largest first (summarize in advancedDiff.ts).
 */
export function noticeGroups(summary: AdvancedDiffSummary | null): AdvancedDiffGroup[] {
  if (!summary) {
    return []
  }

  const groups = summary.groups.filter((group) => group.kind !== 'other')

  return [...groups.filter(isTruncated), ...groups.filter((group) => !isTruncated(group))]
}

/**
 * One kind as one sentence: `{number of cells} {noun} in {columns} {predicate}`. The wording follows the measurements
 * in the header comment, and the text follows the console's language (utils/i18n, 2026-09-27; nouns, predicates and the
 * word order of the sentence differ by language, so the table has the pieces and the sentence templates separately).
 */
export function describeDiffGroup(t: Messages, group: AdvancedDiffGroup): { noun: string; predicate: string } {
  const one = group.cells === 1
  const displayText = t.notice.predicate.savedAsDisplayText(one)
  const flattened = t.notice.predicate.flattened

  switch (group.kind) {
    case 'timestamp':
      return { noun: t.notice.noun.timestamp(one), predicate: displayText }
    case 'reference':
      return { noun: t.notice.noun.reference(one), predicate: t.notice.predicate.shortened(one) }
    case 'geopoint':
      return { noun: t.notice.noun.geopoint(one), predicate: displayText }
    case 'string':
      return { noun: t.notice.noun.string(one), predicate: flattened }
    case 'array':
    case 'map': {
      const noun = group.kind === 'array' ? t.notice.noun.array(one) : t.notice.noun.map(one)

      // If the basic side is still a string, it could not be read as JSON (there is display text inside). If it could
      // be read, a string inside was flattened.
      return { noun, predicate: typeof group.example.basic === 'string' ? displayText : flattened }
    }
    case 'blank':
      return { noun: t.notice.noun.blank(one), predicate: t.notice.predicate.savedEmpty(one) }
    case 'other':
      return { noun: t.notice.noun.other(one), predicate: t.notice.predicate.doesNotMatch(one) }
  }
}

/**
 * One example cell, close to the form it has in the file. The string kind shows quotes and escapes, because the
 * difference when a line break became a space cannot be seen in bare text.
 */
export function formatDiffValue(t: Messages, value: unknown, kind: AdvancedDiffGroup['kind']): string {
  let text: string

  if (value === '') {
    text = kind === 'blank' ? t.notice.empty : '""'
  } else if (typeof value === 'string') {
    text = kind === 'string' ? JSON.stringify(value) : value
  } else if (value === undefined) {
    text = ''
  } else {
    text = JSON.stringify(value) ?? String(value)
  }

  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text
}

export function ExportNotice({
  summary,
  onUpgrade,
}: {
  /** The summary of the last basic export. Draws nothing if null. */
  summary: ExportNoticeSummary | null
  /** 'Get original values'. Opens the pricing dialog. */
  onUpgrade: () => void
}) {
  const t = useMessages()

  const groups = noticeGroups(summary)
  const cells = groups.reduce((sum, group) => sum + group.cells, 0)
  const missingFields = summary?.hiddenFields ?? []
  const hasMissingFields = missingFields.length > 0

  if (groups.length === 0 && !hasMissingFields) {
    return null
  }

  const hidden = groups.length - MAX_GROUPS
  const moreFields = missingFields.length - MAX_FIELD_NAMES

  return (
    // INFO: Each export brings a new summary object. That is the shell's "one export" (it resets what was hidden,
    // opened and counted for the previous export).
    <NoticeShell
      exportKey={summary}
      groupLabel={t.notice.groupLabel}
      dialogLabel={t.notice.dialogLabel}
      badge={hasMissingFields ? t.notice.missingFields.badge(missingFields.length) : t.notice.badge(cells)}
      warning={hasMissingFields || groups.some(isTruncated)}
      title={hasMissingFields ? t.notice.missingFields.title(missingFields.length) : t.notice.title(cells)}
      hideLabel={t.notice.hide}
      ctaLabel={hasMissingFields && groups.length === 0 ? t.notice.missingFields.cta : t.notice.cta}
      onUpgrade={onUpgrade}
    >
      {hasMissingFields ? (
        <div className="group warning" data-kind="missingFields">
          <p className="what">{t.notice.missingFields.what(missingFields.length)}</p>
          <p className="fields">
            {missingFields.slice(0, MAX_FIELD_NAMES).map((field, index) => (
              <Fragment key={field}>
                {index > 0 ? ', ' : null}
                <code>{field}</code>
              </Fragment>
            ))}
            {moreFields > 0 ? ` ${t.notice.missingFields.more(moreFields)}` : null}
          </p>
        </div>
      ) : null}

      {groups.slice(0, MAX_GROUPS).map((group) => {
        const { noun, predicate } = describeDiffGroup(t, group)
        const others = group.columns.length - 1
        // The column names go in place of `{column}`, as `<code>`. The sentence template is in the table because word
        // order differs by language (header comment of en.ts).
        const [before, after] = t.notice
          .what({
            count: group.cells,
            noun,
            others: others > 0 ? t.notice.otherColumns(others) : '',
            predicate,
          })
          .split('{column}')

        return (
          <div key={group.kind} className={`group${isTruncated(group) ? ' warning' : ''}`} data-kind={group.kind}>
            <p className="what">
              {before}
              <code>{group.example.column}</code>
              {after}
            </p>
            <dl className="example">
              <dt>{t.notice.yourFile}</dt>
              <dd>
                <code>{formatDiffValue(t, group.example.basic, group.kind)}</code>
              </dd>
              <dt>{t.notice.firestore}</dt>
              <dd>
                <code>{formatDiffValue(t, group.example.advanced, group.kind)}</code>
              </dd>
            </dl>
          </div>
        )
      })}

      {hidden > 0 ? <p className="more-kinds">{t.notice.moreKinds(hidden)}</p> : null}

      <p className="pitch">{hasMissingFields ? t.notice.missingFields.pitch : t.notice.pitch}</p>
    </NoticeShell>
  )
}
