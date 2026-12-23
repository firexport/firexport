import { useMessages } from '../../../utils/i18n/current'
import type { NewsKind } from '../../../utils/news'

/**
 * The pill before a news item: `New` | `Notice` (2026-12-13, utils/news.ts). It is shared by the console's toast line
 * and the mark of the natural language field, and by the popup's line and news view. It only draws text and sends
 * nothing (so no console event goes out when the popup uses it). The colors are drawn by the `.news-kind` rules of each
 * place (firestore/style.scss, popup/style.scss).
 */
export function NewsKindTag({ kind }: { kind: NewsKind }) {
  const t = useMessages()

  return <span className={`news-kind ${kind}`}>{t.news.kinds[kind]}</span>
}
