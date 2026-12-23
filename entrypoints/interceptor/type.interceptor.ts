export type CommonReq = {
  host: string
  path: string
  /**
   * The query string including `?`. `''` when there is none (`URL.search` as is).
   *
   * Added 2026-09-23. Until then the interceptor only had to recognize one request, `Listen/channel`, and the path was
   * enough for that. But the **document ID list** of the Panel view (`documents/{collection}`) differs only by query
   * from other requests with the same path: `mask.fieldPaths=_none_` marks it as that request, and `pageToken` marks it
   * as a continuation page. If the two cannot be told apart, page 2 overwrites page 1 and the document count stays at
   * 300.
   */
  search: string
  method: string
  headers: Record<string, string>
}

export type FetchReq = CommonReq & {
  body: BodyInit | null | undefined
}

export type XhrReq = CommonReq & {
  body: Document | XMLHttpRequestBodyInit | null | undefined
}

export type XhrRes = {
  response: any
  responseText: string
  responseType: XMLHttpRequestResponseType
  status: number
  statusText: string
}

export type FetchInterceptor = (req: FetchReq, res: Response) => Promise<void>

export type XhrInterceptor = (req: XhrReq, res: XhrRes) => Promise<void>
