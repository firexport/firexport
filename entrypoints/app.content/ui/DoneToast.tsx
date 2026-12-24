import { useEffect, useRef, useState } from 'react'

import { isConsoleDark } from '../firestore/consoleEditor'
import { useLocale, useMessages } from '../../../utils/i18n/current'
import { markNewsSeen, markNewsToasted, newsHref, toastNews } from '../../../utils/news'
import type { NewsItem } from '../../../utils/news'
import { currentNewsState } from '../../../utils/newsStore'
import { trackConsoleTool, trackUiView } from '../views'
import { FirexportBrand, useLogoHidden } from './FirexportLogo'
import { NewsKindTag } from './NewsKindTag'
import { useTopLayer } from './useTopLayer'

// The notice for a dialog that finished its writes and closed by itself (2026-10-20, taken out of
// import/ImportDialog.tsx on 2026-10-26; the "Add user — advanced" dialog, auth/addUser/AddUserDialog.tsx, shows the
// same notice). Once the dialog is gone nothing shows what was done, so the text the store left is shown briefly at the
// bottom center of the screen, on the same inverse surface as the copy notice (`.copied-toast`, PanelDocCopy) with
// '[logo] Firexport' added. It lets clicks through (`pointer-events: none`), and being `role="status"` it is also read
// once by a screen reader. Opening the dialog again removes it. The class (`import-done-toast`) keeps the name from the
// import, which used it first. Tests find it by that name.
//
// **One line of news** (2026-12-13, utils/news.ts). If there is unseen news when the notice appears, one line is added
// below it: pill + text + `View`. This is the moment a task has just finished, so it does not interrupt anything. **It
// happens once per news item** (when shown, it is recorded in `toasted`; that does not count as seen, so the badge and
// the line in the popup stay). The notice still lets clicks through and **only `View` can be pressed** (that version in
// the landing site's changelog, in a new tab; pressing it counts as seen). While the mouse or focus is on `View`, the
// notice does not go away (`afterToast`). Exports have no done notice, so only when there is news does that one line
// appear as a notice (`NewsToast`, shown by newsToast.tsx). Analytics: `ui_view` (`news_toast`) when the line appears,
// `console_tool` (`news`, `from: 'toast'`) when `View` is pressed. Both carry only the id of the news item.

/** How long it stays up. Longer than the copy notice (1.8 seconds), because there is a sentence to read. */
export const DONE_TOAST_MS = 5_000

/**
 * When a **new** `done` (the text left on closing) appears in the store, returns that text for `DONE_TOAST_MS`. One
 * that was already there when the host mounted (from an earlier close) is not shown again. Opening the dialog
 * (`isOpen`) removes it.
 */
export function useDoneToast(done: { text: string } | null, isOpen: boolean): string | null {
  const [toast, setToast] = useState<string | null>(null)
  const shownDoneRef = useRef(done)

  useEffect(() => {
    if (done === null || done === shownDoneRef.current) {
      return
    }

    shownDoneRef.current = done
    setToast(done.text)

    return afterToast(() => {
      setToast(null)
    })
  }, [done])

  useEffect(() => {
    if (isOpen) {
      setToast(null)
    }
  }, [isOpen])

  return toast
}

export function DoneToast({ text }: { text: string | null }) {
  const ref = useTopLayer(text !== null)
  const isLogoHidden = useLogoHidden()
  const news = useToastNews(text !== null)

  return (
    <div
      ref={ref}
      popover="manual"
      role="status"
      className={`copied-toast import-done-toast${text !== null ? ' open' : ''}${news !== null ? ` has-news ${toastTone()}` : ''}`}
    >
      {/* The row of the done text. Without news it is as if the box did not exist (`display: contents`); with news
          it is the line above the news line (`.has-news` in style.scss). */}
      <span className="done-row">
        <span className="label">{text}</span>
        {/* When the display settings hide the logo, the separator dot goes away together with the logo and the name
            (2026-11-20). */}
        {isLogoHidden ? null : (
          <>
            <span className="by" aria-hidden="true">
              ·
            </span>
            <FirexportBrand size={14} />
          </>
        )}
      </span>
      {news !== null ? (
        <span className="news-row">
          <NewsKindTag kind={news.kind} />
          <NewsToastText item={news} />
          <NewsToastLink item={news} />
        </span>
      ) : null}
    </div>
  )
}

/**
 * A notice with only news, after an export (newsToast.tsx). Same surface and same place as the done notice, in one
 * line: pill + text + `View` + '[logo] Firexport'. The caller decides what to show (`item`), and also does the
 * recording (`toasted`) and the analytics.
 */
export function NewsToast({ item }: { item: NewsItem }) {
  const ref = useTopLayer(true)
  const isLogoHidden = useLogoHidden()

  return (
    <div
      ref={ref}
      popover="manual"
      role="status"
      className={`copied-toast import-done-toast open news-only ${toastTone()}`}
    >
      <NewsKindTag kind={item.kind} />
      <NewsToastText item={item} />
      <NewsToastLink item={item} />
      {isLogoHidden ? null : (
        <>
          <span className="by" aria-hidden="true">
            ·
          </span>
          <FirexportBrand size={14} />
        </>
      )}
    </div>
  )
}

/**
 * The notice after an unexpected failure (reportFailure.tsx): what failed + a link to the bug form + '[logo] Firexport'.
 * Same surface, place and one line as `NewsToast`.
 */
export function ReportToast({ text, href, label }: { text: string; href: string; label: string }) {
  const ref = useTopLayer(true)
  const isLogoHidden = useLogoHidden()

  return (
    <div
      ref={ref}
      popover="manual"
      role="status"
      className={`copied-toast import-done-toast open news-only ${toastTone()}`}
    >
      <span className="news-text">{text}</span>
      <ToastLink href={href}>{label}</ToastLink>
      {isLogoHidden ? null : (
        <>
          <span className="by" aria-hidden="true">
            ·
          </span>
          <FirexportBrand size={14} />
        </>
      )}
    </div>
  )
}

/**
 * The one news item for the moment a notice appears: the newest of those that are unseen and have never been shown in a
 * notice. It is held as is while that notice is up (the line stays after it is recorded, and after `View` is pressed).
 * When shown, it is recorded in `toasted` and `ui_view` is sent.
 */
function useToastNews(isOpen: boolean): NewsItem | null {
  const [item, setItem] = useState<NewsItem | null>(null)

  useEffect(() => {
    if (!isOpen) {
      setItem(null)
      return
    }

    const next = toastNews(currentNewsState())

    setItem(next)

    if (next !== null) {
      noteNewsToasted(next)
    }
  }, [isOpen])

  return item
}

/** A news item was shown in a notice. Records it so that it is not shown again, and sends `ui_view`. */
export function noteNewsToasted(item: NewsItem): void {
  markNewsToasted(item.id).catch((e) => console.log(e))
  trackUiView('news_toast', { news: item.id })
}

/**
 * The brightness of the inverse surface: with a dark console the notice is light (`light`), with a light console it is
 * dark (`dark`). The blue of the pill and of `View` looks at this (the console's primary is a color for the screen side
 * and is unreadable on the inverse surface). A notice lasts 5 seconds, so this is checked once, when it appears.
 */
function toastTone(): 'light' | 'dark' {
  try {
    return isConsoleDark() ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

function NewsToastText({ item }: { item: NewsItem }) {
  const t = useMessages()

  return <span className="news-text">{item.text(t)}</span>
}

/** `View` of a news item. */
function NewsToastLink({ item }: { item: NewsItem }) {
  const t = useMessages()
  const locale = useLocale()

  return (
    <ToastLink
      href={newsHref(item, locale)}
      onClick={() => {
        markNewsSeen([item.id]).catch((e) => console.log(e))
        trackConsoleTool('news', { news: item.id, from: 'toast' })
      }}
    >
      {t.news.view}
    </ToastLink>
  )
}

/** The only thing that can be pressed in a notice. Holds the notice while the mouse or focus is on it. */
function ToastLink({ href, onClick, children }: { href: string; onClick?: () => void; children: string }) {
  // If it is removed while holding (the dialog was opened again), let go. Otherwise the next notice never goes away.
  useEffect(() => {
    return () => {
      holdToast(false)
    }
  }, [])

  return (
    <a
      className="news-view"
      href={href}
      target="_blank"
      rel="noopener"
      onMouseEnter={() => holdToast(true)}
      onMouseLeave={() => holdToast(false)}
      onFocus={() => holdToast(true)}
      onBlur={() => holdToast(false)}
      onClick={onClick}
    >
      {children}
    </a>
  )
}

/** How much longer the notice stays after it is let go, so that it does not vanish the moment the mouse leaves. */
const TOAST_RELEASE_MS = 1_000

let isToastHeld = false
const heldToasts = new Set<() => void>()

/**
 * Whether the mouse or focus is on `View`. On release, the notices that were put off go away after `TOAST_RELEASE_MS`.
 */
function holdToast(held: boolean): void {
  if (isToastHeld === held) {
    return
  }

  isToastHeld = held

  if (!held) {
    const waiting = [...heldToasts]

    heldToasts.clear()

    for (const arm of waiting) {
      arm()
    }
  }
}

/**
 * Calls `done` after `ms`. Used to take a notice down. If `View` is holding it at that moment, this is put off until it
 * lets go. The returned function cancels. Shared by the done notice (`useDoneToast`) and the two notice hosts in body
 * (cloudBackupToast.tsx, newsToast.tsx).
 */
export function afterToast(done: () => void, ms: number = DONE_TOAST_MS): () => void {
  let timer: number | null = null
  let isCancelled = false

  const arm = (delay: number) => {
    timer = window.setTimeout(() => {
      timer = null

      if (isCancelled) {
        return
      }

      if (isToastHeld) {
        heldToasts.add(rearm)
        return
      }

      done()
    }, delay)
  }

  const rearm = () => arm(TOAST_RELEASE_MS)

  arm(ms)

  return () => {
    isCancelled = true
    heldToasts.delete(rearm)

    if (timer !== null) {
      window.clearTimeout(timer)
    }
  }
}
