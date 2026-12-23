// Type declarations for console-export-probe.mjs. They are written by hand for the same reason as in the header comment
// of console-probe.d.mts.
//
// Only the group names are typed; the leaves stay any. .mjs is not type-checked, so a precise declaration would be an
// unverified claim, not a verified fact. The values are asserted at runtime in happy-dom by
// test/console.export.test.ts.

export declare function firexportPreflightProbe(): {
  status: 'no-host' | 'closed-shadow' | 'ok'
  [key: string]: any
}

export declare function firexportClickExport(format: 'csv' | 'json'): {
  status: 'no-host' | 'closed-shadow' | 'not-found' | 'disabled' | 'clicked'
  matchedBy?: 'class' | 'text' | null
  [key: string]: any
}

export declare function firexportProgressProbe(): {
  overlayActive: boolean | null
  range: string | null
  rowCount: number
  [key: string]: any
}

export declare function firexportCollectionGroupProbe(): {
  answer:
    | 'not-answerable-from-this-tab'
    | 'no-table'
    | 'no-document-id-column'
    | 'no-rows'
    | 'all-slash-prefixed-path'
    | 'all-bare-id'
    | 'path-without-leading-slash'
    | 'mixed'
  [key: string]: any
}
