// Goes to another URL inside the console **without a page reload** (2026-09-24).
//
// The console is an Angular app, and its router listens to `popstate`. So changing the URL with `history.pushState` and
// firing `popstate` once makes the router do an **SPA navigation** to that URL, without a full page load. Measured in
// the real console on 2026-09-24: from the query builder to the query builder with another collection and order, the
// scope, conditions, order and limit were swapped and the query ran (`f7e-query-view` and our host both stayed), and
// the router took everything else too: project overview → query builder, Panel view → collection group query, and even
// paths of another project. **The same URL is ignored** (the router's default), so the caller tells that case apart.
//
// This file runs in the isolated world (content script). There is one `history` per document, whatever the world, and
// `popstate` is a DOM event, so it reaches the page's listeners. It does not go through the interceptor in the main
// world.
//
// **When the scope type changes, it jumps twice.** When going from query builder to query builder with a different
// `scopeType` (collection ↔ collection group), the console's scope picker changes its mode and **overwrites the URL
// with the old scope it remembers and the default limit**. Measured 2026-09-24: going from the collection `/fx_types`
// to the URL of the group `fx_group` gave `scopeName=bigcoll&query=1|LIM|3/100`, and the opposite direction went back
// to `/fx_types`. Between scopes of the same type it is swapped in one step. So only when the type differs, it first
// goes through the `data` of that database (Panel view) to take the query view down, and then to the target: a newly
// drawn query view reads the URL as it is (measured the same day: Panel view → group query, 8 rows). Both jumps are
// SPA, with no page reload. Our UI goes away once in between and attaches again (the mount gate does that). Whether the
// query view is gone is checked every 16ms, and it returns right away, because Panel view at `data` **pushes** the last
// collection it remembers once it has received the list of root collections (measured 2026-10-27: after 80–245ms; that
// added an entry for going back and requested up to 300 documents of that collection). The query view is gone after
// about 50ms, so it leaves before that (measured the same day, 3/3; when it looked every 250ms, the push arrived first,
// 5/5). With a faster network the push can still arrive first; that could not be measured.
//
// **The same URL can also be drawn again** (`redrawVia`, 2026-10-27). The router ignores the same URL, but the form of
// the query builder writes to the URL only when it runs, so the screen may not show that query even though the URL is
// the same (fields edited but not run, a stale result; measured 2026-10-27). In that case it goes through **another
// query** given by the caller (the same scope, conditions and order, only a different limit; run.ts) and comes back.
// The query view stays up, is swapped twice and runs twice. The console reads the query passed through as well (one
// document with a limit of 1; as measured, the request of the target went out right after and the one passed through
// was canceled). Both jumps are `replaceState`. When the router receives the URL passed through, it rewrites that URL
// with the state `{navigationId}` (measured the same day, after 10–35ms), and that write is seen as the change of the
// current entry of the Navigation API (`routerCommitSignal`). The first version looked at `history.state`: when the
// page's main world read it first, this isolated world kept reading our null and waited the full 1 second (measured the
// same day; Blink caches the state per world and checks "has it changed" in one place). Only a browser without the
// Navigation API looks at `history.state`. Also measured that day: the form was drawn again with the limit of the URL
// and ran again, `history.length` stayed the same, and there was no Panel view read (3/3; coming back right away
// without waiting gave the same). At first it went through `data`: the push described above arrived first, so going
// back reached Panel view with the remembered collection, and that collection was read (5/5).
//
// **The URL passed through is not a place the user went to.** From the first jump until the jump to the target,
// `isPassingThrough()` is true, and the entry point (index.ts) sends no `page_view` for the URLs in between (until
// 2026-12-14 it also kept the Panel view hint from attaching in that time; the hint was removed). The other gates run
// as usual, because it is at that URL that the UI of the query builder being left is taken down. The target it returns
// to gets one `page_view`, like any other navigation. A push by Panel view that arrives after the return cannot be
// filtered out.
//
// **There is a way out.** When the router did not take it (a page that is not the console, an error screen without a
// router), it goes with `location.href` after `timeoutMs`, as before. That is a full page load, but better than going
// nowhere. It returns which way was taken.

import { dataRouteIndex } from './firestore/util'

export const CONSOLE_ORIGIN = 'https://console.firebase.google.com'

/**
 * How long to wait for the first jump, which takes the query view down. As measured (2026-09-24), it was gone within
 * 2.5 seconds.
 */
const RESET_TIMEOUT_MS = 3_000
/**
 * How long to wait for the router to take the query passed through. As measured (2026-10-27), it was about 30ms. After
 * that it just goes back.
 */
const VIA_TIMEOUT_MS = 1_000
/**
 * How often to check whether the intermediate jump is done. It is short, to leave before the push of Panel view (see
 * the header comment).
 */
const HOP_INTERVAL_MS = 16

export type RouteOutcome = 'spa' | 'navigate'

/**
 * Another URL is being passed through on the way to the target (see the header comment): from the first jump until the
 * jump to the target.
 */
let isPassing = false

/**
 * Whether the current URL is one that is passed through. A URL change in that time is not a place the user went to (see
 * the header comment).
 */
export function isPassingThrough(): boolean {
  return isPassing
}

export function isConsoleHref(href: string): boolean {
  try {
    return new URL(href).origin === CONSOLE_ORIGIN
  } catch {
    return false
  }
}

/**
 * Goes to a console URL. For a URL outside the console it is simply `location.href`.
 *
 * How arrival is decided: for a query builder URL (`view=query-view`), when `view`, `scopeType` and `scopeName` of the
 * current URL are the same and the `h2.title` of the result panel exists. Otherwise, when the pathname is the same. The
 * console sometimes tidies the URL by itself (Panel view added the selected document to the path), so the full href is
 * not compared.
 *
 * With `redrawVia` it goes through that URL (another query in the same scope) and draws even the same URL again (see
 * the header comment); both jumps are `replaceState`. With `replace` it swaps the entry of the current URL, so going
 * back does not return to the URL being left (on leaving a Script screen that is turned off,
 * firestore/jsQuery/gate.tsx).
 */
export async function routeConsole(
  href: string,
  {
    timeoutMs = 8_000,
    intervalMs = 250,
    redrawVia,
    replace = false,
  }: { timeoutMs?: number; intervalMs?: number; redrawVia?: string; replace?: boolean } = {},
): Promise<RouteOutcome> {
  if (!isConsoleHref(href)) {
    location.href = href
    return 'navigate'
  }

  const target = new URL(href)
  const via = redrawVia !== undefined && isConsoleHref(redrawVia) ? new URL(redrawVia) : null
  const reset = via === null ? resetUrlFor(target) : null

  if (via !== null) {
    isPassing = true

    try {
      routeTo(via, true)
      await waitUntil(routerCommitSignal(), VIA_TIMEOUT_MS, HOP_INTERVAL_MS)
    } finally {
      isPassing = false
    }
  } else if (reset !== null) {
    isPassing = true

    try {
      routeTo(reset, false)
      await waitUntil(() => document.querySelector('f7e-query-view') === null, RESET_TIMEOUT_MS, HOP_INTERVAL_MS)
    } finally {
      isPassing = false
    }
  }

  routeTo(target, via !== null || replace)

  if (await waitUntil(() => hasArrived(target), timeoutMs, intervalMs)) {
    return 'spa'
  }

  location.href = href

  return 'navigate'
}

/**
 * Jumps once through the router: changes the URL and fires popstate. With `replace` it adds no entry for going back.
 * The state is always null (`routerCommitSignal`).
 */
function routeTo(url: URL, replace: boolean): void {
  if (replace) {
    history.replaceState(null, '', url.href)
  } else {
    history.pushState(null, '', url.href)
  }

  window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
}

/**
 * Whether the router took the URL we just jumped to. The router rewrites a URL it receives with its own state (see the
 * header comment). With the Navigation API this is seen by the id of the current entry changing, and without it by
 * `history.state` not being null (our jump writes null). Call it **right after** the jump.
 */
function routerCommitSignal(): () => boolean {
  const navigation = (window as { navigation?: { currentEntry: { id: string } | null } }).navigation
  const entryId = navigation?.currentEntry?.id

  if (navigation === undefined || entryId === undefined) {
    return () => history.state !== null
  }

  return () => navigation.currentEntry?.id !== entryId
}

/**
 * The URL to go through first. It is the `data` of that database (Panel view) only when going from query view to query
 * view with a different `scopeType`, and otherwise null (one step). null when the current URL cannot be read.
 */
export function resetUrlFor(target: URL, hereHref: string = location.href): URL | null {
  let here: URL

  try {
    here = new URL(hereHref)
  } catch {
    return null
  }

  if (!isQueryView(target) || !isQueryView(here)) {
    return null
  }

  if ((here.searchParams.get('scopeType') ?? 'collection') === (target.searchParams.get('scopeType') ?? 'collection')) {
    return null
  }

  return dataUrlOf(target)
}

/** The `data` (Panel view) of the database in that URL. null when the path has no Data tab. */
function dataUrlOf(target: URL): URL | null {
  const segments = target.pathname.split('/')
  const dataAt = dataRouteIndex(segments)

  if (dataAt < 0) {
    return null
  }

  const reset = new URL(target.origin)
  reset.pathname = segments.slice(0, dataAt + 1).join('/')

  return reset
}

function isQueryView(url: URL): boolean {
  return url.searchParams.get('view') === 'query-view'
}

async function waitUntil(check: () => boolean, timeoutMs: number, intervalMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (check()) {
      return true
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }

  return check()
}

function hasArrived(target: URL): boolean {
  let here: URL

  try {
    here = new URL(location.href)
  } catch {
    return false
  }

  if (target.searchParams.get('view') !== 'query-view') {
    return here.pathname === target.pathname
  }

  return (
    here.searchParams.get('view') === 'query-view' &&
    here.searchParams.get('scopeType') === target.searchParams.get('scopeType') &&
    here.searchParams.get('scopeName') === target.searchParams.get('scopeName') &&
    document.querySelector('h2.title') !== null
  )
}
