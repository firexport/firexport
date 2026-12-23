import { describe, expect, it } from 'vitest'

import { queryCode } from '../entrypoints/app.content/firestore/editorCode'
import { mongoCode } from '../entrypoints/app.content/firestore/editorMongo'
import { nativeCode } from '../entrypoints/app.content/firestore/editorNative'
import { completeQuery } from '../entrypoints/app.content/firestore/editorQuery'
import type { FieldInfo } from '../entrypoints/app.content/firestore/pipelineFields'
import { fieldFlow, sourceInput } from '../entrypoints/app.content/firestore/pipelineShape'
import { hasInvisibleCharacter, query, randomBuilderQuery, seededRng } from './helpers/editorQueries'

// **This is a regression test** (2026-09-25, the query editor builder; moved to a stage list in the fifth version,
// 2026-09-26). It specifies the entry point the screen calls (editorCode.ts), which branches by dialect. It also checks
// that random card lists, exactly as the form would hold them, go through the check (`checkStage`), the field flow
// (`fieldFlow`) and the text (`queryCode`) in one pass without throwing and without leaving characters that the editor
// draws as placeholders (any text in the fields: wrong numbers, blanks, Mongo's `$` names, operators and units the
// dialect does not have).
//
// What this does not prove: which mode a real database is in. The last run and the console screen tell that
// (`detectEditorDialect` of consoleEditor).

describe('queryCode: branches by dialect', () => {
  const q = query([{ kind: 'limit', count: 10 }])

  it('uses the pipeline syntax for Native and the find syntax for Mongo', () => {
    expect(queryCode(q, 'native')).toBe(nativeCode(q))
    expect(queryCode(q, 'mongo')).toBe(mongoCode(q))
    expect(queryCode(q, 'native')).toBe('db.pipeline()\n  .collection("fx_basic")\n  .limit(10)')
    expect(queryCode(q, 'mongo')).toBe('db.fx_basic.find({})\n  .limit(10)')
  })
})

describe('random card lists as the form holds them: check → field flow → text', () => {
  const SEEDS = Array.from({ length: 3000 }, (_, index) => index + 1)
  const LEARNED: FieldInfo[] = [
    { name: 'qty', type: 'number' },
    { name: 'name', type: 'string' },
    { name: 'a', type: null },
    { name: 'a.b', type: 'boolean' },
    { name: '_id', type: 'object_id' },
  ]

  it(`${SEEDS.length} lists × two dialects: does not throw, leaves no invisible characters in the text, and the flow is one longer than the number of cards`, () => {
    for (const seed of SEEDS) {
      const builder = randomBuilderQuery(seededRng(seed))

      for (const dialect of ['native', 'mongo'] as const) {
        const complete = completeQuery(builder, dialect)
        const code = complete === null ? null : queryCode(complete, dialect)
        const idField = dialect === 'mongo' ? '_id' : '__name__'
        const flows = [
          fieldFlow(builder.stages, dialect, sourceInput(LEARNED, dialect)),
          fieldFlow(builder.stages, dialect, sourceInput([], dialect)),
        ]

        expect({
          seed,
          dialect,
          invisible: code !== null && hasInvisibleCharacter(code),
          flowLengths: flows.map((flow) => flow.length),
          // `known` never contains the document ID (`hasDocumentId`), and when `known` is present, `extra` is empty.
          idInKnown: flows.some((flow) => flow.some((input) => input.known?.some((field) => field.name === idField))),
          extraBesideKnown: flows.some((flow) => flow.some((input) => input.known !== null && input.extra.length > 0)),
        }).toEqual({
          seed,
          dialect,
          invisible: false,
          flowLengths: [builder.stages.length + 1, builder.stages.length + 1],
          idInKnown: false,
          extraBesideKnown: false,
        })
      }
    }
  })
})
