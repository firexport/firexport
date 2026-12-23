import { useCallback } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { markNewsSeen, markNewsUsed, spotNews } from '../../../utils/news'
import type { NewsSpot } from '../../../utils/news'
import { useNewsState } from '../../../utils/newsStore'
import { trackConsoleTool } from '../views'

// The in-place marks of news (2026-12-13, utils/news.ts): the **dot** on the button that holds a new feature, and the
// **`New`** next to what was added. Only users who come to that screen see them.
//
// - **The dot** (`NewsDot`) is shown on the button while the news of that spot is unseen. Clicking the button (`open`)
//   marks it as seen and the dot disappears. It also disappears after the item was read in the popup's news view or
//   `View` was clicked in a toast.
// - **`New`** (ui/NewsKindTag.tsx) points out which one is new once the button has been opened. It disappears when the
//   feature is used once (`use`); only reading about it leaves the mark in place.
// - A user who has just installed gets neither (past news starts out as seen). Deleting the item from the list also
//   removes the marks.
//
// Analytics: clicking a button with a dot sends one `console_tool` (`news`, `from: 'spot'`)
// (background/analytics/views.ts).

export function useNewsSpot(spot: NewsSpot): {
  /** Whether to put a dot on the button. */
  hasDot: boolean
  /** Whether to put `New` next to what was added. */
  hasTag: boolean
  /** The button was clicked: if it had a dot, marks the news as seen. */
  open: () => void
  /** The feature was used: removes `New`. */
  use: () => void
} {
  const { dot, tag } = spotNews(spot, useNewsState())
  const dotId = dot?.id ?? null
  const tagId = tag?.id ?? null

  const open = useCallback(() => {
    if (dotId === null) {
      return
    }

    markNewsSeen([dotId]).catch((e) => console.log(e))
    trackConsoleTool('news', { news: dotId, from: 'spot' })
  }, [dotId])

  const use = useCallback(() => {
    if (tagId !== null) {
      markNewsUsed(tagId).catch((e) => console.log(e))
    }
  }, [tagId])

  return { hasDot: dotId !== null, hasTag: tagId !== null, open, use }
}

/** The dot on a button. Its position is set by the button's `.news-dot` rule (firestore/style.scss). */
export function NewsDot() {
  const t = useMessages()

  return <span className="news-dot" role="img" aria-label={t.news.unseen} />
}
