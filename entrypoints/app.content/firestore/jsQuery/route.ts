import type { FirestoreTarget } from '../../../../utils/googleApi'
import { importTargetOfConsoleUrl } from '../import/target'
import { dataRouteIndex } from '../util'

// The URL of the Script screen (2026-12-16, stage 2). It has its own URL like the other views: the current path with
// `?view=script`.
// The console does not correct a `view` value it does not know. It leaves the data area empty and keeps only the view
// switcher (observed 2026-12-15), and our screen goes in that empty space. The console's router removes extra query
// parameters (`fx=js` and so on), so the `view` value is used. The screen follows the URL: reload, back, forward and
// switching databases all come down to this one rule.

export const JS_QUERY_VIEW = 'script'

/** Whether this is the Firestore data tab with `view=script`. */
export function isJsQueryUrl(url: URL): boolean {
  return dataRouteIndex(url.pathname.split('/')) >= 0 && url.searchParams.get('view') === JS_QUERY_VIEW
}

/**
 * The Script screen address for this URL: the same path, with `?view=script` as the only query. null outside the data
 * tab.
 */
export function jsQueryHref(url: URL): string | null {
  if (dataRouteIndex(url.pathname.split('/')) < 0) {
    return null
  }

  const next = new URL(url.origin)
  next.pathname = url.pathname
  next.search = `?view=${JS_QUERY_VIEW}`

  return next.href
}

/** Where to go when leaving the Script screen: Panel view on the same path (the first view of the data screen). */
export function panelViewHref(url: URL): string {
  const next = new URL(url.origin)
  next.pathname = url.pathname
  next.search = '?view=panel-view'

  return next.href
}

/** The project and database of this URL. null if unknown. */
export function jsQueryTargetOf(url: URL): FirestoreTarget | null {
  const { projectId, databaseId } = importTargetOfConsoleUrl(url.href)

  return projectId === '' || databaseId === '' || dataRouteIndex(url.pathname.split('/')) < 0
    ? null
    : { projectId, databaseId }
}

/** The key of a database. */
export function jsQueryTargetKey(target: FirestoreTarget): string {
  return `${target.projectId}/${target.databaseId}`
}

/**
 * The collection being viewed at this URL (the Panel view path, or the query builder's collection scope). An empty
 * string if unknown.
 */
export function viewedCollectionOf(url: URL): string {
  return importTargetOfConsoleUrl(url.href).collectionPath
}

/**
 * The two lines of an editor opened for the first time. With a collection in view they return 20 documents of that
 * collection, otherwise the names of the root collections.
 * The collection path goes in as a single-quoted string, because a name can even contain line breaks.
 */
export function jsQueryTemplate(collectionPath: string): string {
  if (collectionPath === '') {
    return ['const collections = await db.listCollections()', 'return collections.map((c) => c.id)'].join('\n')
  }

  return [`const snap = await db.collection(${quoted(collectionPath)}).limit(20).get()`, 'return snap'].join('\n')
}

/**
 * A single-quoted string. Line breaks, tabs and invisible control characters (the line separators U+2028 and U+2029
 * too) are written as escapes.
 */
function quoted(text: string): string {
  const escaped = text.replace(
    /[\\'\p{Cc}\u2028\u2029]/gu,
    (char) => ESCAPES[char] ?? `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )

  return `'${escaped}'`
}

const ESCAPES: { [char: string]: string } = { '\\': '\\\\', "'": "\\'", '\n': '\\n', '\r': '\\r', '\t': '\\t' }
