import { useLocale, useMessages } from '../../utils/i18n/current'
import { NEWS, formatNewsDate, isNewsUnseen, markNewsSeen, newsHref, unseenNews } from '../../utils/news'
import type { NewsItem, NewsState } from '../../utils/news'
import { BackIcon, OpenInNewIcon } from '../app.content/ui/icons'
import { NewsKindTag } from '../app.content/ui/NewsKindTag'

// News in the popup (2026-12-13, utils/news.ts): the line under the first screen's header (`NewsLine`) and the news
// view it opens (`NewsView`).
//
// - **The line** is shown only when there is unseen news, and shows the newest item (pill + text). Clicking it opens
//   the news view. Without unseen news there is no line. There is one more way to the news view: `News` in the first
//   screen's footer (App.tsx) is always shown, so the list can be opened at any time, after everything was seen and by
//   new installs too. **Height**: with the deactivation confirmation unfolded, the first screen reaches 600px (the
//   maximum of a Chrome popup), so the line is folded while that confirmation is unfolded (`.news-line` in style.scss,
//   with `:has`).
// - **The news view** is the whole list: newest first, a dot before unseen rows, seen ones dimmed. **Opening it marks
//   every unseen item as seen**, so the toolbar badge, the line on the first screen and the dots on console buttons go
//   off. The dots in this view stay while it is up (it holds on to what was unseen when it opened, to show which ones
//   have just arrived). A row is a link to that version in the landing site's changelog, or to a blog post (in a new
//   tab, for the same reason as the footer links of App.tsx).
// - There are no explanatory sentences (the rule: on-screen text is names, states, buttons and errors only). The text
//   of an item is its name.
// - The popup sends only one `ui_view` (`popup`) (see the header comment of App.tsx). Opening this view is not sent.

/** The line under the first screen's header. Draws nothing without unseen news. */
export function NewsLine({ news, onOpen }: { news: NewsState; onOpen: () => void }) {
  const t = useMessages()
  const latest = unseenNews(news)[0]

  if (latest === undefined) {
    return null
  }

  return (
    <button type="button" className="news-line" onClick={onOpen}>
      <span className="news-dot" role="img" aria-label={t.news.unseen} />
      <NewsKindTag kind={latest.kind} />
      <span className="text">{latest.text(t)}</span>
      <span className="chevron" aria-hidden="true" />
    </button>
  )
}

export function NewsView({ news, onBack }: { news: NewsState; onBack: () => void }) {
  const t = useMessages()
  // The items that were unseen on opening. Their dots stay while this view is up, even after they are marked as seen.
  const [fresh] = useState(() => NEWS.filter((item) => isNewsUnseen(item, news)).map((item) => item.id))

  useEffect(() => {
    if (fresh.length > 0) {
      markNewsSeen(fresh).catch((e) => console.log(e))
    }
  }, [fresh])

  return (
    <main className="view news-view">
      <div className="view-header">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t.common.back}>
          <BackIcon />
        </button>
        <span className="title">{t.news.title}</span>
      </div>

      <ul className="news-list">
        {NEWS.map((item) => (
          <NewsRow key={item.id} item={item} isFresh={fresh.includes(item.id)} />
        ))}
      </ul>

      <div className="news-foot">
        <a className="news-link" href="https://firexport.dev/changelog/" target="_blank" rel="noopener">
          {t.popup.changelog}
          <span className="icon">
            <OpenInNewIcon />
          </span>
        </a>
      </div>
    </main>
  )
}

function NewsRow({ item, isFresh }: { item: NewsItem; isFresh: boolean }) {
  const t = useMessages()
  const locale = useLocale()

  return (
    <li>
      <a
        className={`news-item${isFresh ? ' unseen' : ' seen'}`}
        data-news={item.id}
        href={newsHref(item, locale)}
        target="_blank"
        rel="noopener"
      >
        {isFresh ? <span className="news-dot" role="img" aria-label={t.news.unseen} /> : null}
        <span className="meta">
          <NewsKindTag kind={item.kind} />
          <span className="date">{formatNewsDate(item, t.intl)}</span>
        </span>
        <span className="text">{item.text(t)}</span>
      </a>
    </li>
  )
}
