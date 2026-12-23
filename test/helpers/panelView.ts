// A reduced fixture of Panel view (the default screen of the Data tab), in the shape measured on 2026-10-12 (Chrome
// 155; Korean, English and German; dark; `firexport-test`). It is a helper: vitest collects only *.test.*. The gate and
// button tests of the panel import icon use it (test/checkAndRenderPanelImport.gate.test.ts and
// panelImport.render.test.tsx).
//
// The order of the children of `f7e-panel` is as measured: the header (`f7e-panel-header`), the "add" row of that panel
// (`f7e-panel-add-data-button`), and the list (`div.cdk-virtual-scrollable`). The "add" row has a different test-id per
// panel: the root and document panels have `start-collection-button` ("Start collection"), **only the collection panel
// has `add-document-button` ("Add document")**, and the field panel has `add-field-button` ("Add field"). The button
// inside is `button.add-data-button` in all four, so that cannot tell them apart. The click and auxclick listeners of
// that row are not on the button but on the host (`f7e-panel-add-data-button`), and the tests put their listener there.

/** The "add" row of that panel: the measured inside of the button (the `add` icon + a label), reduced. */
export function addDataRow(testId: string, label: string): string {
  return (
    `<f7e-panel-add-data-button data-test-id="${testId}">` +
    '<button mat-button color="primary" class="mdc-button mat-mdc-button-base add-data-button mat-mdc-button mat-primary">' +
    '<span class="mat-mdc-button-persistent-ripple mdc-button__ripple"></span>' +
    '<mat-icon class="google-symbols">add</mat-icon>' +
    `<span class="mdc-button__label"><span class="add-data-label">${label}</span></span>` +
    '<span class="mat-focus-indicator"></span><span class="mat-mdc-button-touch-target"></span>' +
    '</button></f7e-panel-add-data-button>'
  )
}

/** The database (root) panel: its header icon is empty, so it is not taken for a collection. */
export const DATABASE_PANEL =
  '<f7e-panel class="collection-list-panel"><f7e-panel-header><div class="panel-header">' +
  '<div class="left-container"><mat-icon></mat-icon><span class="label" data-test-id="panel-header-label">(default)</span></div>' +
  '<div class="right-container"><button class="panel-actions-button"></button></div>' +
  `</div></f7e-panel-header>${addDataRow('start-collection-button', 'Start collection')}` +
  '<div class="cdk-virtual-scrollable"></div></f7e-panel>'

/**
 * A collection panel: the header, the "Add document" row and the list. As in the real console,
 * `f7e-document-list-panel` wraps it. `data-collection` is a mark for the tests to tell which panel it is (the real one
 * does not have it).
 */
export function collectionPanel(name: string): string {
  return (
    '<f7e-document-list-panel data-test-id="f7e-document-list-panel" class="panel">' +
    `<f7e-panel data-collection="${name}"><f7e-panel-header><div class="panel-header">` +
    `<div class="left-container"><mat-icon>collections_bookmark</mat-icon><span class="label" data-test-id="panel-header-label"> ${name} </span></div>` +
    '<div class="right-container"><button class="panel-actions-button"></button></div>' +
    `</div></f7e-panel-header>${addDataRow('add-document-button', 'Add document')}` +
    '<div class="cdk-virtual-scrollable"></div></f7e-panel></f7e-document-list-panel>'
  )
}

/**
 * The two panels that one document makes: a panel with the header and the "Start collection" row, and after it the
 * field panel without a header (the "Add field" row).
 */
export function documentPanels(documentId: string): string {
  return (
    '<f7e-panel class="collection-list-panel"><f7e-panel-header><div class="panel-header">' +
    `<div class="left-container"><mat-icon>drive_document</mat-icon><span class="label" data-test-id="panel-header-label">${documentId}</span></div>` +
    '<div class="right-container"><button class="panel-actions-button"></button></div>' +
    `</div></f7e-panel-header>${addDataRow('start-collection-button', 'Start collection')}` +
    '<div class="cdk-virtual-scrollable"></div></f7e-panel>' +
    `<f7e-fields-subpanel data-test-id="f7e-fields-subpanel"><f7e-panel>${addDataRow('add-field-button', 'Add field')}</f7e-panel></f7e-fields-subpanel>`
  )
}

/** Moves happy-dom's window to that URL (without navigating). */
export function setUrl(href: string): void {
  const happyDOM = (window as unknown as { happyDOM?: { setURL?: (nextUrl: string) => void } }).happyDOM

  if (!happyDOM?.setURL) {
    throw new Error('window.happyDOM.setURL is missing: this is not a happy-dom environment, or its API changed')
  }

  happyDOM.setURL(href)
}
