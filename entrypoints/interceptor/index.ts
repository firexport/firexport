import type { FetchReq, XhrReq, XhrRes } from './type.interceptor'
import { authFetchInterceptor, authXhrInterceptor } from './auth.interceptor'
import { firestoreFetchInterceptor, firestoreXhrInterceptor } from './firestore.interceptor'
import { indexesFetchInterceptor, indexesXhrInterceptor } from './indexes.interceptor'
import { queryInsightsFetchInterceptor, queryInsightsXhrInterceptor } from './queryInsights.interceptor'

export default defineUnlistedScript(() => {
  modifyFetch()
  modifyXhr()
})

function modifyFetch() {
  const { fetch: originFetch } = window

  // @ts-ignore
  if (originFetch.isModifiedByFirexport) {
    return
  }

  window.fetch = async (...args) => {
    const [originResource, option] = args
    const resource = originResource instanceof Request ? originResource.clone() : originResource

    const response = await originFetch(originResource, option)

    ;(() => {
      try {
        // 🟡[START] Get the req info
        let host: string
        let path: string
        let search: string
        let method: string
        let headers: Record<string, string>
        let body: BodyInit | null | undefined

        if (resource instanceof Request) {
          const serverUrl = new URL(resource.url)

          host = serverUrl.host
          path = serverUrl.pathname
          search = serverUrl.search
          method = resource.method
          headers = Object.fromEntries(resource.headers.entries())
          body = resource.body
        } else if (resource instanceof URL) {
          host = resource.host
          path = resource.pathname
          search = resource.search
          method = option?.method || 'GET'
          headers = option?.headers ? Object.fromEntries(new Headers(option.headers).entries()) : {}
          body = option?.body
        } else if (typeof resource === 'string') {
          const serverUrl = new URL(resource, window.location.origin)

          host = serverUrl.host
          path = serverUrl.pathname
          search = serverUrl.search
          method = option?.method || 'GET'
          headers = option?.headers ? Object.fromEntries(new Headers(option.headers).entries()) : {}
          body = option?.body
        } else {
          throw new Error(`unknown resource type: ${resource}`)
        }

        const req: FetchReq = {
          host,
          path,
          search,
          method,
          headers,
          body,
        }
        // 🟡[END] Get the req info

        // 🔴[START] Get the res info
        const res = response.clone()
        // 🔴[END] Get the res info

        // 🟢[START] Call the interceptors
        // INFO: All the interceptors receive **the same clone**. Each reads the body only when the request is its own
        // (Firestore's Listen and editor runs, identitytoolkit's user lookups, since 2026-09-30 Firestore's two index
        // lists, and since 2026-11-09 the top queries of query insights; the ones on the same host have paths that do
        // not overlap), and no request ever matches two of them: when one reads, the others have already returned. Keep
        // this property when adding an interceptor (a body can be read only once, and making more clones per request
        // would let long Listen streams pile up in the branches that do not read them).
        firestoreFetchInterceptor(req, res).catch((e) => {
          console.log(e)
        })

        authFetchInterceptor(req, res).catch((e) => {
          console.log(e)
        })

        indexesFetchInterceptor(req, res).catch((e) => {
          console.log(e)
        })

        // INFO: The list of top queries in Firestore > Query insights (2026-11-09, queryInsights.interceptor.ts). It is
        // the same host, but the path (`…:queryTopAggregatedInsightsData`) matches none of the checks above.
        queryInsightsFetchInterceptor(req, res).catch((e) => {
          console.log(e)
        })
        // 🟢[END] Call the interceptors
      } catch (e) {
        console.log(e)
      }
    })()

    return response
  }

  // @ts-ignore
  window.fetch.isModifiedByFirexport = true
}

function modifyXhr() {
  if ((XMLHttpRequest.prototype as any).isModifiedByFirexport) {
    return
  }

  const { open: originOpen, setRequestHeader: originSetRequestHeader, send: originSend } = XMLHttpRequest.prototype

  // @ts-ignore
  XMLHttpRequest.prototype.open = function (method, url, async = true, user, password) {
    // @ts-ignore
    this._method = method
    // @ts-ignore
    this._url = url
    // @ts-ignore
    this._async = async
    // @ts-ignore
    this._user = user
    // @ts-ignore
    this._password = password
    // @ts-ignore
    this._headers = {}

    // @ts-ignore
    originOpen.call(this, method, url, async, user, password)
  }

  XMLHttpRequest.prototype.setRequestHeader = function (header, value) {
    // @ts-ignore
    this._headers[header] = value

    originSetRequestHeader.call(this, header, value)
  }

  XMLHttpRequest.prototype.send = function (body) {
    ;(() => {
      try {
        // 🟡[START] Get the req info
        let host: string
        let path: string
        let search: string
        // @ts-ignore
        const method: string = this._method
        // @ts-ignore
        const headers: Record<string, string> = this._headers

        // @ts-ignore
        if (this._url instanceof URL) {
          // @ts-ignore
          host = this._url.host
          // @ts-ignore
          path = this._url.pathname
          // @ts-ignore
          search = this._url.search

          // @ts-ignore
        } else if (typeof this._url === 'string') {
          // @ts-ignore
          const serverUrl = new URL(this._url, window.location.origin)

          host = serverUrl.host
          path = serverUrl.pathname
          search = serverUrl.search
        } else {
          // @ts-ignore
          throw new Error(`unknown url type: ${this._url}`)
        }

        const req: XhrReq = {
          host,
          path,
          search,
          method,
          headers,
          body,
        }
        // 🟡[END] Get the req info

        this.addEventListener('loadend', () => {
          // INFO: This try is needed separately from the outer try. The outer one is alive only while the listener is
          // being "registered", and this body runs outside it, much later, when loadend fires.
          try {
            // 🔴[START] Get the res info
            const res: XhrRes = {
              response: this.response,
              responseText: readResponseText(this),
              responseType: this.responseType,
              status: this.status,
              statusText: this.statusText,
            }
            // 🔴[END] Get the res info

            // 🟢[START] Call the interceptors
            firestoreXhrInterceptor(req, res).catch((e) => {
              console.log(e)
            })

            authXhrInterceptor(req, res).catch((e) => {
              console.log(e)
            })

            // INFO: The two lists of Firestore > Indexes (2026-09-30, indexes.interceptor.ts). When measured, this
            // request was an XHR.
            indexesXhrInterceptor(req, res).catch((e) => {
              console.log(e)
            })

            // INFO: The list of top queries in Firestore > Query insights (2026-11-09, queryInsights.interceptor.ts).
            // When measured, this request was an XHR. The request body (the period) is read along with it.
            queryInsightsXhrInterceptor(req, res).catch((e) => {
              console.log(e)
            })
            // 🟢[END] Call the interceptors
          } catch (e) {
            console.log(e)
          }
        })
      } catch (e) {
        console.log(e)
      }
    })()

    originSend.call(this, body)
  }

  // @ts-ignore
  XMLHttpRequest.prototype.isModifiedByFirexport = true
}

/**
 * @internal Exported for tests only. At run time it is not used outside this module.
 *
 * `responseText` can be read only when `responseType` is `''` or `'text'`, and otherwise throws `InvalidStateError`.
 * This patch applies not only to Firestore but to every XHR of the host page (measured: all 68 XHRs of the console's
 * data view were requests that are not ours), so the extension must not cause page errors in such requests when they
 * use json, blob or arraybuffer.
 */
export function readResponseText(xhr: Pick<XMLHttpRequest, 'responseType' | 'responseText'>): string {
  const { responseType } = xhr

  return responseType === '' || responseType === 'text' ? xhr.responseText : ''
}
