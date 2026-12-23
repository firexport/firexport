// The entry point through which the query editor builder (2026-09-25) generates editor text. The screen (EditorBuilder)
// knows nothing about the dialect's text and calls only this; the text of each dialect is in editorNative.ts (pipeline
// syntax) and editorMongo.ts (`find` or `aggregate([…])`). The builder only generates text; it does not read the editor
// text (see the header comment of editorQuery.ts).

import { mongoCode } from './editorMongo'
import { nativeCode } from './editorNative'
import type { CompleteQuery, EditorDialect } from './editorQuery'

/** The form's query → the editor text of that dialect. */
export function queryCode(query: CompleteQuery, dialect: EditorDialect): string {
  return dialect === 'mongo' ? mongoCode(query) : nativeCode(query)
}
