import type { ContentScriptContext } from '#imports'

export type CheckAndRender = (oldUrl: URL | null, newUrl: URL, ctx: ContentScriptContext) => Promise<void>

export type SaveData = (data: MessageEvent<any>['data'], ctx: ContentScriptContext) => void
