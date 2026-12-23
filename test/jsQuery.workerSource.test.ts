import { describe, expect, it } from 'vitest'
import { CORE_NAMES, USER_CODE_LINE, workerSource } from '../scripts/jsquery/workerSource'

// The spec of stage 1 of scripts (2026-12-16): the source text of the Worker that the sandbox creates for each run
// (scripts/jsquery/workerSource.ts).

const START = {
  runId: 1,
  code: 'return 1',
  plain: 'return 1',
  callsRun: true,
  usesDb: false,
  ownsDb: false,
  opensApp: false,
  rehearses: false,
  idle: [],
  assigned: [],
  target: { projectId: 'p', databaseId: '(default)' },
}

describe('workerSource', () => {
  it('user code starts at line USER_CODE_LINE, which is where editor line numbers come from', () => {
    const source = workerSource({ bundleUrl: 'blob:null/bundle', start: START, pipelineNames: [] })

    expect(source.split('\n')[USER_CODE_LINE - 1]).toBe('return 1')
  })

  it('the first line loads the bundle and keeps its URL, used to hide bundle positions in stacks', () => {
    const source = workerSource({ bundleUrl: 'blob:null/bundle', start: START, pipelineNames: [] })

    expect(source.split('\n')[0]).toBe('importScripts(self.__fxBundleUrl = "blob:null/bundle")')
  })

  it('adds the pipeline names, leaving out run and names that are not identifiers', () => {
    const source = workerSource({
      bundleUrl: 'b',
      start: START,
      pipelineNames: ['field', 'run', 'not-a-name', 'db', 'constant'],
    })
    const names = /let \{ ([^}]+) \} = __fx\.env/.exec(source)?.[1]?.split(', ') ?? []

    expect(names).toEqual([...CORE_NAMES, 'field', 'constant'])
  })

  it('passes the position of the `return (` inserted into the last expression, because columns on that line are shifted', () => {
    const at = (code: string, plain: string) =>
      workerSource({ bundleUrl: 'b', start: { ...START, code, plain }, pipelineNames: [] })
        .split('\n')
        .at(-3)

    expect(at('return 1', 'return 1')).toBe('}, null)')
    expect(at('const a = 1\n  return (a)', 'const a = 1\n  a')).toBe('}, [2,2])')
  })

  it('target goes in as JSON and does not leak into code', () => {
    const source = workerSource({
      bundleUrl: 'b',
      start: { ...START, target: { projectId: 'p"); evil("', databaseId: 'd' } },
      pipelineNames: [],
    })

    expect(source).toContain(JSON.stringify({ projectId: 'p"); evil("', databaseId: 'd' }))
  })
})
