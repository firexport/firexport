// Type declarations for jsquery-build.mjs. They are written by hand for the same reason as in the header comment of
// console-cdp.d.mts (allowJs is off, so without declarations the import in wxt.config.ts fails with TS7016).

/** The location WXT uses (`.wxt/jsquery`). */
export declare const JSQUERY_CACHE_DIR: string
/**
 * The folder inside the extension output. It must match `sandbox.pages` and web_accessible_resources in the manifest.
 */
export declare const JSQUERY_OUTPUT_DIR: string
export declare const JSQUERY_FILES: string[]

/**
 * Creates the three files in `outDir`. If the input is the same as last time, it does not bundle again (with `force` it
 * does). `packages` is the folders of the packages in the bundle.
 */
export declare function buildJsQuery(options?: {
  outDir?: string
  minify?: boolean
  force?: boolean
  meta?: boolean
}): Promise<{ files: string[]; built: boolean; packages: string[] }>

/**
 * The names of the pipeline functions the bundle exposes (sorted). The sandbox puts them in front of the user's code as
 * names.
 */
export declare function pipelineNames(): string[]
