import { GoogleApiError } from '../../utils/googleApi'
import type { FirestoreReadRequest } from '../../utils/googleApi'

// The **stateful** fake Firestore used by the tests of collection ID changes (test/collectionRename.*) (2026-11-09). It
// is a helper: vitest collects only *.test.*.
//
// It is a table of document path → `{ fields, updateTime }`. The lists of subcollections and documents are built from
// that table (when there are documents below a path but no document at the path itself, it is a "missing document" and
// only its name comes, like Firestore's `showMissing`), and `commit` applies the writes all at once **after looking at
// all of them** (atomic: if a single precondition fails, it changes nothing and throws `ALREADY_EXISTS` or
// `FAILED_PRECONDITION`). Paging follows the request's `pageSize`.

export const FAKE_PREFIX = 'projects/demo/databases/(default)'

export type FakeDocument = { fields: object; updateTime: string }
export type FakeTree = { [path: string]: FakeDocument }

const nameOf = (path: string) => `${FAKE_PREFIX}/documents/${path}`
const pathOfName = (name: string) => name.slice(`${FAKE_PREFIX}/documents/`.length)

export function createFakeFirestore(initial: FakeTree) {
  const tree: FakeTree = { ...initial }
  const calls: FirestoreReadRequest[] = []
  let version = 0

  const page = <T>(items: T[], token: string | undefined, size: number) => {
    const start = token === undefined ? 0 : Number(token)
    const end = start + size

    return { items: items.slice(start, end), next: end < items.length ? String(end) : undefined }
  }

  async function read(request: FirestoreReadRequest): Promise<any> {
    calls.push(request)

    const paths = Object.keys(tree)

    switch (request.op) {
      case 'getDocument': {
        const document = tree[request.path]

        if (document === undefined) {
          throw new GoogleApiError('NOT_FOUND', `Document "${nameOf(request.path)}" not found.`)
        }

        return { name: nameOf(request.path), ...document }
      }

      case 'listCollectionIds': {
        const depth = request.parent.split('/').length
        const ids = [
          ...new Set(
            paths
              .filter((path) => path.startsWith(`${request.parent}/`) && path.split('/').length >= depth + 2)
              .map((path) => path.split('/')[depth] as string),
          ),
        ].sort()
        const { items, next } = page(ids, request.pageToken, request.pageSize ?? 1000)

        return next === undefined ? { collectionIds: items } : { collectionIds: items, nextPageToken: next }
      }

      case 'listDocuments': {
        const depth = request.collection.split('/').length
        const ids = [
          ...new Set(
            paths
              .filter((path) => path.startsWith(`${request.collection}/`))
              .map((path) =>
                path
                  .split('/')
                  .slice(0, depth + 1)
                  .join('/'),
              ),
          ),
        ]
          .filter((path) => request.showMissing === true || tree[path] !== undefined)
          .sort()
        const { items, next } = page(ids, request.pageToken, request.pageSize ?? 1000)
        const documents = items.map((path) => {
          const document = tree[path]

          return document === undefined ? { name: nameOf(path) } : { name: nameOf(path), ...document }
        })

        return next === undefined ? { documents } : { documents, nextPageToken: next }
      }

      default:
        throw new Error(`unexpected ${request.op}`)
    }
  }

  /** One `commit`: checks all the preconditions, then applies everything at once. */
  function commit(writes: any[]): void {
    for (const write of writes) {
      if (write.update) {
        if (write.currentDocument?.exists === false && tree[pathOfName(write.update.name)] !== undefined) {
          throw new GoogleApiError('ALREADY_EXISTS', 'entity already exists')
        }
      } else if (write.delete) {
        const current = tree[pathOfName(write.delete)]

        if (current === undefined) {
          throw new GoogleApiError('NOT_FOUND', 'no entity to update')
        }

        if (
          write.currentDocument?.updateTime !== undefined &&
          current.updateTime !== write.currentDocument.updateTime
        ) {
          throw new GoogleApiError('FAILED_PRECONDITION', 'the stored version does not match the required base version')
        }
      }
    }

    version += 1

    for (const write of writes) {
      if (write.update) {
        tree[pathOfName(write.update.name)] = { fields: write.update.fields, updateTime: `w${version}` }
      } else if (write.delete) {
        delete tree[pathOfName(write.delete)]
      }
    }
  }

  return { tree, calls, read, commit }
}
