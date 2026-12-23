import type { IdCheckWatch } from '../../entrypoints/app.content/firestore/import/console'
import type { ValueObj } from '../../entrypoints/app.content/firestore/value'
import { createRowKit } from './fakeFieldEditor'

// A fake of the **"Add document" dialog** of a collection in the console's Panel view (for the tests of import's
// console path, 2026-10-23). It is a helper: vitest collects only *.test.*. The shape and the order are as measured
// that day: pressing `f7e-panel-add-data-button[data-test-id="add-document-button"] button` in the collection panel
// **immediately** shows `mat-dialog-container > f7e-add-docuemnt-data-dialog`, with `.f7e-add-data-path` in the header,
// the document ID field, the top-level group of rows (one empty string row at first; the rows are the same as in the
// document edit form, so `createRowKit` of fakeFieldEditor.ts is used as is), and Cancel and Save.
//
// - **It checks the ID a moment after each keystroke** (the console: `batchGet` + a verify `commit` after a debounce of
//   about 0.5 seconds). If the ID exists, it shows `fire-input-error` under the ID field and disables Save. When the
//   check ends, the watch returned by `watch()` is `finished` (the real one uses `:commit` in resource timing).
// - **Save is enabled until the check ends** (measured: pressed at that moment, the console overwrites with a `PATCH`
//   without a precondition). The fake overwrites the same way (`overwrites`).
// - After Save is pressed, the dialog closes a moment later and the write happens a moment after that. If it succeeds,
//   `href` changes to the new document; if it is refused, a snackbar appears.
//
// What this does not imitate: Angular's validation (the shape of field names and values), the panel the console redraws
// after opening the new document, and real timing.

const BASE = 'https://console.firebase.google.com/project/demo/firestore/databases/-default-/data'

export type FakeAddDocument = {
  /** The collection panel (`f7e-panel`). The "Add document" button is directly under it. */
  panel: HTMLElement
  /** The written documents, ID → fields. Includes those that existed from the start (`existing`). */
  documents: Map<string, { [name: string]: ValueObj }>
  /** IDs that were overwritten. Happens when Save is pressed before the check ends. */
  overwrites: string[]
  /** The current console URL. */
  href: () => string
  /** Watches the ID check (in place of `watchIdCheck` of console.ts). */
  watch: () => IdCheckWatch
  /** Makes the console fail to save that ID (a snackbar). */
  failFor: (id: string, message: string) => void
  /** Never finishes saving. */
  hang: () => void
  /** Does not check the ID (the watch never finishes). */
  skipChecks: () => void
  /** Changes the path in the dialog header (a wrong dialog). */
  setDialogPath: (path: string) => void
}

export function mountFakeAddDocument(
  collectionPath: string,
  { existing = [] as string[], delayMs = 2 }: { existing?: string[]; delayMs?: number } = {},
): FakeAddDocument {
  let formSerial = 0
  let checks = 0
  const failures = new Map<string, string>()
  let isHung = false
  let isChecking = true
  let dialogPath = `/${collectionPath}`
  let href = `${BASE}/~2F${collectionPath.split('/').join('~2F')}`
  const documents = new Map<string, { [name: string]: ValueObj }>(existing.map((id) => [id, {}]))
  const overwrites: string[] = []
  const kit = createRowKit(() => formSerial)

  const panel = document.createElement('f7e-panel')
  panel.innerHTML =
    '<f7e-panel-add-data-button data-test-id="add-document-button"><button class="add-data-button">문서 추가</button></f7e-panel-add-data-button>'
  document.body.append(panel)

  const openDialog = () => {
    formSerial += 1

    const container = document.createElement('mat-dialog-container')
    container.setAttribute('role', 'dialog')
    container.innerHTML =
      '<f7e-add-docuemnt-data-dialog><form>' +
      `<fire-dialog-subtitle><span class="f7e-add-data-location">상위 경로</span><span class="f7e-add-data-path"> ${dialogPath} </span></fire-dialog-subtitle>` +
      '<f7e-document-editor><div class="document-id-input-container"><fire-input-container data-test-id="document-id">' +
      `<input class="fire-input-field" type="text" name="ng.form${formSerial}.documentId"><button class="auto-id-btn">자동 ID</button>` +
      '</fire-input-container></div></f7e-document-editor>' +
      '<fire-dialog-actions><button type="button" class="add-data-close-button">취소</button>' +
      '<button type="button" class="add-data-save-button" disabled>저장</button></fire-dialog-actions>' +
      '</form></f7e-add-docuemnt-data-dialog>'
    document.body.append(container)

    // The top-level group of rows: moves the child group of a single map row to directly under `f7e-document-editor`
    // and makes `f7e-document-editor` the place of that row (adding and reading children look for the group there).
    // Like the console, it starts with one empty string row.
    const root = kit.makeRow('map', false, false, false)
    const editor = container.querySelector('f7e-document-editor') as HTMLElement
    editor.append(root.item.querySelector(':scope > f7e-unified-document-field-editor') as HTMLElement)
    root.item = editor
    kit.addChild(root)

    const idInput = container.querySelector('input[name$=".documentId"]') as HTMLInputElement
    const idBox = container.querySelector('fire-input-container[data-test-id="document-id"]') as HTMLElement
    const save = container.querySelector('.add-data-save-button') as HTMLButtonElement
    let pending: ReturnType<typeof setTimeout> | null = null

    idInput.addEventListener('input', () => {
      idBox.querySelector('fire-input-error')?.remove()
      save.disabled = idInput.value === ''

      if (pending !== null) {
        clearTimeout(pending)
      }

      if (!isChecking) {
        return
      }

      pending = setTimeout(() => {
        pending = null

        if (documents.has(idInput.value)) {
          const error = document.createElement('fire-input-error')
          error.textContent = ' 이미 이 컬렉션의 다른 문서에서 사용하는 ID입니다. '
          idBox.append(error)
          save.disabled = true
        }

        checks += 1
      }, delayMs)
    })

    // INFO: Like the console, it stays for a moment while closing (measured at about 0.15 seconds; when the next dialog
    // was opened in that time, it looked like one opened by the user).
    container.querySelector('.add-data-close-button')?.addEventListener('click', () => {
      setTimeout(() => container.remove(), delayMs)
    })
    save.addEventListener('click', () => {
      const id = idInput.value
      const fields = kit.readRow(root).mapValue?.fields ?? {}
      const failed = failures.get(id) ?? null

      setTimeout(() => {
        container.remove()

        if (isHung) {
          return
        }

        setTimeout(() => {
          if (failed !== null) {
            const bar = document.createElement('mat-snack-bar-container')
            bar.textContent = failed
            document.body.append(bar)
            return
          }

          if (documents.has(id)) {
            overwrites.push(id)
          }

          documents.set(id, fields)
          href = `${BASE}/~2F${[...collectionPath.split('/'), id].map(encodeURIComponent).join('~2F')}`
        }, delayMs)
      }, delayMs)
    })
  }

  panel.querySelector('.add-data-button')?.addEventListener('click', openDialog)

  return {
    panel,
    documents,
    overwrites,
    href: () => href,
    watch: () => {
      const start = checks

      return { finished: () => checks > start, stop: () => {} }
    },
    failFor: (id, message) => {
      failures.set(id, message)
    },
    hang: () => {
      isHung = true
    },
    skipChecks: () => {
      isChecking = false
    },
    setDialogPath: (path) => {
      dialogPath = path
    },
  }
}
