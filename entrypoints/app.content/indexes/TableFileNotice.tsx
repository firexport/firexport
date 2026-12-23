import { useMessages } from '../../../utils/i18n/current'
import { NoticeShell } from '../ui/NoticeShell'

// The mark and card that appear next to Export **right after** exporting indexes on basic (2026-09-30).
//
// **Why it exists.** The index JSON exported on basic is a copy of the table on screen, so it cannot be used with
// `firebase deploy`. The file name and a notice on screen say so. The file itself contains no notice (no note field, no
// comment: the top level of the basic JSON is the plain array). There are two ways of saying it: the file name
// (`…_index-table_…` and `…_index-exemptions_…`, useApp.tsx) and this card. The card says that this file is a copy of
// the console's table and that the deployable `firestore.indexes.json` comes with Advanced, and offers the way to
// upgrade (the pricing dialog).
//
// **It works the same way as the card after a Firestore export (ui/ExportNotice.tsx)** and uses the same shell
// (ui/NoticeShell.tsx). The mark appears next to Export, the card unfolds only when the mark is hovered, 'Hide until
// next export' clears it only for this export, and it disappears when the next export starts. The shell also sends
// `ui_view` (`export_notice`), once per export, when the card first unfolds. **There is no new analytics value** (the
// `/indexes` in `$current_url` says which screen the card is on). The caller (App.tsx) opens the pricing dialog with
// `upgrade.open('export_notice')`.
//
// Only **what the card says** is different. The Firestore card counts and shows the actual cells of that file; this
// card always has the same text (`indexesExport.notice`, kept separate from Firestore's `notice.pitch`). The same text
// appears on both the manual and the automatic screen, because both files are copies of a table. It does not appear for
// advanced (the caller gives `exportKey` only after a successful basic export).

export function TableFileNotice({
  exportKey,
  onUpgrade,
}: {
  /**
   * The last basic export: a new object for every export (`tableFileExport` of useApp). If null, nothing is rendered.
   */
  exportKey: object | null
  /** 'Get firestore.indexes.json'. Opens the pricing dialog. */
  onUpgrade: () => void
}) {
  const t = useMessages()

  if (exportKey === null) {
    return null
  }

  const copy = t.indexesExport.notice

  return (
    <NoticeShell
      exportKey={exportKey}
      groupLabel={copy.badge}
      dialogLabel={copy.title}
      badge={copy.badge}
      title={copy.title}
      hideLabel={t.notice.hide}
      ctaLabel={copy.cta}
      onUpgrade={onUpgrade}
    >
      <p className="body">{copy.body}</p>
    </NoticeShell>
  )
}
