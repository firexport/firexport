import { useMessages } from '../../../utils/i18n/current'
import type { ExportProgress as Progress } from '../firestore/useApp'

// The card shown over the overlay while an export runs.
//
// **There used to be only a spinning loader here.** Even for an export with a great many rows, the screen said nothing
// more than "it is running", and there was no way to stop it.
//
// It says three things.
//  1. **How far it has come**: the number of rows scraped and the total number of rows the paginator gave (if that
//     cannot be read, no denominator is drawn).
//  2. **The cost in reads**: see the comment below. That line is the most careful sentence in this card.
//  3. **It can be stopped**: cancel is listened to at page boundaries. One more page can go by after the press, so the
//     text changes to 'Canceling…' the moment it is pressed, so that it does not look as if nothing happened.
//
// The loader stays. The overlay (`.background.active`) stays too: the Tier 2 harness reads the start and end of an
// export from that class.
//
// The text follows the console's language (utils/i18n, 2026-09-27). The digit grouping of numbers is also that
// language's: if the sentence and the number were in different languages, the sentence would be a mix.
export function ExportProgress({
  progress,
  onCancel,
  note,
}: {
  progress: Progress
  onCancel: () => void
  /**
   * The text to draw instead of the reads sentence (2026-09-29). That sentence is a measured fact about Firestore query
   * results, so a screen where the console makes new requests when the page is turned (Authentication users; these are
   * not billed reads) passes its own text. The Firestore app does not pass it.
   */
  note?: string
}) {
  const t = useMessages()
  const { rows, pages, expected, streaming, canceling } = progress

  // INFO: Even while streaming, it does not say 'Writing' (2026-09-23). The columns of a CSV are the union over all
  // rows, so pages are set aside as Blobs and written to the file all at once at the end (createEntityFileWriter in
  // util.ts), and while scraping there is still nothing in the file. JSON is written right away. It says only what is
  // true for both formats.
  const title = canceling ? t.progress.canceling : streaming ? t.progress.exportingToFile : t.progress.exporting

  return (
    <div className="progress" role="status" aria-live="polite">
      <div className="title">{title}</div>

      <div className="count">
        {expected === null ? t.progress.rows(rows) : t.progress.rowsOf(rows, expected)}
        {pages > 1 ? t.progress.pages(pages) : ''}
      </div>

      {/* INFO: **This sentence is tied to a measurement.** Basic does not use the network when turning pages: it
          pages over results the console already received. Advanced likewise uses traffic that was already
          intercepted. So the export itself does not cause **a single** extra Firestore read, and the billed reads
          already happened when the user ran the query. The cost of reads is the loudest topic in the community (the
          post on r/Firebase about 66 million reads and $60, the HN comment asking to show the quota), so saying
          something wrong here would create the opposite misunderstanding, that "the extension burns my quota". **If
          scraping ever changes so that it causes reads, fix this sentence with it**, in every language
          (`progress.noExtraReads*` in utils/i18n/messages/*.ts). */}
      <div className="note">
        {note ?? (expected === null ? t.progress.noExtraReadsPage : t.progress.noExtraReads(expected))}
      </div>

      {streaming ? <div className="note">{t.progress.streaming}</div> : null}

      <button type="button" className="cancel" onClick={onCancel} disabled={canceling}>
        {canceling ? t.progress.canceling : t.progress.cancel}
      </button>
    </div>
  )
}
