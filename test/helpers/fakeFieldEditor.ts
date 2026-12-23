import type { CachedDocument } from '../../entrypoints/app.content/firestore/store'
import type { ValueObj } from '../../entrypoints/app.content/firestore/value'

// A fake that imitates the **field editing UI** of the console's Panel view (for the tests of editing a whole document
// at once, 2026-10-14). The shape and the order are as measured that day: the buttons of a node (edit, add, delete),
// the form of the overlay card (`.f7e-inline-editor-overlay` > form > `f7e-unified-document-field-editor` >
// `.f7e-field-editor-item`), the type `mat-select` and the options panel its `aria-controls` points to, the `name` of
// the value fields, and the child group of map and array rows with 'Add field' and ⊖.
//
// As in the console, **the form appears and changes synchronously, at the moment of the click.** Update, add and
// Shift-delete write **asynchronously**: a little later it changes the document, raises `updateTime`, draws the field
// panel anew (the nodes are new elements), notifies the cache, and then closes the form. As in the console, even an
// edit inside a map or an array **writes the whole top-level field, reassembled from the form's own state** (the mask
// is recorded in `writes`).
//
// What this does not imitate: all of Angular's validation (the parser of the date field reads only the first 10
// characters of the ISO text), animations, and the real layout.

export type FakeWrite = { kind: 'patch' | 'delete'; mask: string }

type RowKind =
  | 'string'
  | 'int64'
  | 'double'
  | 'boolean'
  | 'map'
  | 'array'
  | 'null'
  | 'timestamp'
  | 'geopoint'
  | 'reference'

const KINDS: RowKind[] = [
  'string',
  'int64',
  'double',
  'boolean',
  'map',
  'array',
  'null',
  'timestamp',
  'geopoint',
  'reference',
]

export type FakeConsole = {
  panel: HTMLElement
  fields: () => { [name: string]: ValueObj }
  document: () => CachedDocument
  writes: FakeWrite[]
  /** Makes the server reject the next write (`[role=alert]` inside the form). */
  rejectNext: (message: string) => void
  /** Never finishes a write (to see the timeout). */
  hang: () => void
  /**
   * Does not draw the edit buttons of these top-level fields, even after a redraw (imitates a moment when the console
   * has not drawn the buttons). An empty array undoes it.
   */
  hideEditButtons: (names: string[]) => void
}

const DATABASE = 'projects/demo/databases/(default)'

export function mountFakeConsole(
  initial: { [name: string]: ValueObj },
  onWrite: (document: CachedDocument) => void = () => {},
): FakeConsole {
  let fields: { [name: string]: ValueObj } = structuredClone(initial)
  let version = 1
  let rejection: string | null = null
  let isHung = false
  let formSerial = 0
  let hiddenEdit = new Set<string>()
  const { makeRow, readRow, prefill } = createRowKit(() => formSerial)
  const writes: FakeWrite[] = []

  const updateTime = () => `2026-10-14T00:00:${String(version).padStart(2, '0')}.000000Z`
  const snapshot = (): CachedDocument => ({
    fields: structuredClone(fields),
    createTime: null,
    updateTime: updateTime(),
  })

  const panel = document.createElement('f7e-panel')
  panel.innerHTML =
    '<f7e-panel-add-data-button data-test-id="add-field-button"><button class="add-data-button">필드 추가</button></f7e-panel-add-data-button>' +
    '<div class="scroll-container"></div>'
  document.body.append(panel)

  const renderTree = () => {
    const container = panel.querySelector('.scroll-container') as HTMLElement
    container.innerHTML = ''
    const tree = document.createElement('f7e-data-tree')

    for (const name of Object.keys(fields).sort()) {
      const node = nodeElement(name, fields[name] as ValueObj)
      if (hiddenEdit.has(name)) {
        node.querySelector(':scope > .database-node-click-target .edit-button')?.remove()
      }
      tree.append(node)
    }

    container.append(tree)
  }

  // ------------------------------------------------------------ Writes

  const commit = (form: HTMLElement | null, mask: string, apply: () => void, kind: FakeWrite['kind'] = 'patch') => {
    if (isHung) {
      return
    }

    const rejected = rejection
    rejection = null

    setTimeout(() => {
      if (rejected !== null && form !== null) {
        const alert = document.createElement('div')
        alert.setAttribute('role', 'alert')
        alert.innerHTML = `<mat-icon>warning</mat-icon><span class="cdk-visually-hidden">warning:</span>${rejected}`
        form.querySelector('form')?.append(alert)
        return
      }

      apply()
      writes.push({ kind, mask })
      version += 1
      renderTree()
      onWrite(snapshot())
      form?.remove()
    }, 5)
  }

  // ------------------------------------------------------------ Form

  const openForm = (mode: 'edit' | 'add', target: string[], parentKind: 'document' | 'map' | 'array') => {
    formSerial += 1
    const overlay = document.createElement('div')
    overlay.className = 'cdk-overlay-pane f7e-inline-editor-overlay'
    overlay.innerHTML =
      '<form><f7e-unified-document-field-editor></f7e-unified-document-field-editor><div class="card-actions">' +
      `<button type="button" class="f7e-close-button">취소</button><button type="button" class="${mode === 'edit' ? 'f7e-update-button' : 'f7e-add-button'}">ok</button>` +
      '</div></form>'
    document.body.append(overlay)

    const editorRoot = overlay.querySelector('f7e-unified-document-field-editor') as HTMLElement
    const current = mode === 'edit' ? valueAt(fields, target) : undefined
    const kind = (current === undefined ? 'string' : kindOf(current)) as RowKind
    const row = makeRow(
      kind,
      mode === 'add' ? parentKind !== 'array' : mode === 'edit' && parentKind !== 'array',
      mode === 'edit',
      false,
    )
    editorRoot.append(row.item)

    if (mode === 'edit') {
      const name = row.item.querySelector('input[name$=".fieldId"]') as HTMLInputElement | null
      if (name) name.value = target[target.length - 1] ?? ''
      prefill(row, current as ValueObj)
    }

    overlay.querySelector('.f7e-close-button')?.addEventListener('click', () => overlay.remove())
    overlay.querySelector(mode === 'edit' ? '.f7e-update-button' : '.f7e-add-button')?.addEventListener('click', () => {
      const value = readRow(row)
      const name =
        (row.item.querySelector(':scope > f7e-unified-field-editor input[name$=".fieldId"]') as HTMLInputElement | null)
          ?.value ?? ''
      const top = mode === 'edit' ? (target[0] as string) : target.length === 0 ? name : (target[0] as string)

      if (mode === 'add' && parentKind !== 'array') {
        const siblings = target.length === 0 ? fields : (valueAt(fields, target)?.mapValue?.fields ?? {})
        if (Object.hasOwn(siblings, name)) {
          const hint = document.createElement('div')
          hint.className = 'fire-input-hint'
          hint.textContent = '이미 사용 중인 필드 ID입니다.'
          overlay.querySelector('form')?.prepend(hint)
          return
        }
      }

      commit(overlay, top, () => {
        if (mode === 'edit') {
          fields = setAt(fields, target, value)
        } else if (parentKind === 'array') {
          const list = valueAt(fields, target)?.arrayValue?.values ?? []
          fields = setAt(fields, target, { arrayValue: { values: [...list, value] } })
        } else {
          fields = setAt(fields, [...target, name], value)
        }
      })
    })
  }

  // ------------------------------------------------------------ Nodes

  function nodeElement(key: string, value: ValueObj): HTMLElement {
    const kind = kindOf(value)
    const node = document.createElement('div')
    node.className = `database-node type-${kind === 'bytes' ? 'blob' : kind}`
    const isContainer = kind === 'map' || kind === 'array'
    const buttons = isContainer
      ? '<button class="add-icon add-button"></button><button class="delete-icon delete-button"></button>'
      : kind === 'bytes'
        ? '<button class="delete-icon delete-button"></button>'
        : '<button class="edit-button" data-test-id="edit-field-button"></button><button class="delete-icon delete-button"></button>'
    node.innerHTML =
      `<div class="database-node-click-target"><div class="database-key-value"><span class="database-key"></span>${isContainer ? '' : '<span class="database-leaf-value"></span>'}</div>` +
      `<div class="database-buttons"><div class="container"><div class="database-type"> (${kind === 'bytes' ? 'blob' : kind}) </div>${buttons}</div></div></div>`
    ;(node.querySelector('.database-key') as HTMLElement).textContent = key

    if (isContainer) {
      const children = document.createElement('div')
      children.className = 'database-children'
      const entries: Array<[string, ValueObj]> =
        kind === 'map'
          ? Object.keys(value.mapValue?.fields ?? {})
              .sort()
              .map((name) => [name, value.mapValue?.fields?.[name] as ValueObj])
          : (value.arrayValue?.values ?? []).map((child, index) => [String(index), child])
      for (const [childKey, child] of entries) {
        const tree = document.createElement('f7e-data-tree')
        tree.append(nodeElement(childKey, child))
        children.append(tree)
      }
      node.append(children)
    }

    return node
  }

  const pathOf = (node: Element): string[] => {
    const path: string[] = []
    let current: Element | null = node
    while (current) {
      path.unshift(current.querySelector(':scope > .database-node-click-target .database-key')?.textContent ?? '')
      current = current.parentElement?.closest('.database-node') ?? null
    }
    return path
  }

  panel.addEventListener('click', (event) => {
    const target = event.target as HTMLElement
    const button = target.closest('button')
    const node = button?.closest('.database-node')

    if (button?.matches('.add-data-button')) {
      openForm('add', [], 'document')
      return
    }

    if (!button || !node) {
      return
    }

    const path = pathOf(node)
    const parentValue = path.length > 1 ? valueAt(fields, path.slice(0, -1)) : undefined
    const parentKind = path.length === 1 ? 'document' : parentValue?.arrayValue !== undefined ? 'array' : 'map'

    if (button.matches('.edit-button')) {
      openForm('edit', path, parentKind)
    } else if (button.matches('.add-button')) {
      openForm('add', path, kindOf(valueAt(fields, path) as ValueObj) === 'array' ? 'array' : 'map')
    } else if (button.matches('.delete-button')) {
      const remove = () =>
        commit(
          null,
          path[0] as string,
          () => {
            fields = deleteAt(fields, path)
          },
          'delete',
        )

      if ((event as MouseEvent).shiftKey) {
        remove()
        return
      }

      const dialog = document.createElement('mat-dialog-container')
      dialog.innerHTML = '<button class="mat-secondary">취소</button><button class="mdc-button--raised">삭제</button>'
      dialog.querySelector('.mdc-button--raised')?.addEventListener('click', () => {
        dialog.remove()
        remove()
      })
      document.body.append(dialog)
    }
  })

  renderTree()
  onWrite(snapshot())

  return {
    panel,
    fields: () => fields,
    document: snapshot,
    writes,
    rejectNext: (message) => {
      rejection = message
    },
    hang: () => {
      isHung = true
    },
    hideEditButtons: (names) => {
      hiddenEdit = new Set(names)
      renderTree()
    },
  }
}

export type FakeRow = {
  item: HTMLElement
  kind: RowKind
  children: FakeRow[]
  hasName: boolean
  nameDisabled: boolean
  isChild: boolean
}

/**
 * Builds and reads the rows of a form. Shared by the field edit form (`mountFakeConsole`) and the 'Add document' dialog
 * of 2026-10-23 (fakeAddDocument.ts). The rows of both console forms have the same shape (measured:
 * `f7e-unified-field-editor`, the type `mat-select`, the `name` of the value fields, and the child group of maps and
 * arrays with 'Add field' and ⊖).
 */
export function createRowKit(formSerial: () => number) {
  // ------------------------------------------------------------ mat-select

  let panelId = 0

  function matSelect(
    selected: string,
    options: string[],
    panelClass: string,
    onPick: (index: number) => void,
    extraClass = '',
  ): HTMLElement {
    const select = document.createElement('mat-select')
    select.className = `mat-mdc-select ${extraClass}`.trim()
    select.innerHTML = `<div class="mat-mdc-select-trigger"><span class="mat-mdc-select-min-line">${selected}</span></div>`
    select.querySelector('.mat-mdc-select-trigger')?.addEventListener('click', () => {
      panelId += 1
      const panelEl = document.createElement('div')
      panelEl.className = `mat-mdc-select-panel ${panelClass}`
      panelEl.id = `fake-panel-${panelId}`
      select.setAttribute('aria-controls', panelEl.id)
      options.forEach((text, index) => {
        const option = document.createElement('mat-option')
        option.textContent = text
        option.addEventListener('click', () => {
          ;(select.querySelector('.mat-mdc-select-min-line') as HTMLElement).textContent = text
          panelEl.remove()
          select.removeAttribute('aria-controls')
          onPick(index)
        })
        panelEl.append(option)
      })
      document.body.append(panelEl)
    })
    return select
  }

  const makeRow = (kind: RowKind, hasName: boolean, nameDisabled: boolean, isChild: boolean): FakeRow => {
    const item = document.createElement('div')
    item.className = 'f7e-field-editor-item'
    const row: FakeRow = { item, kind, children: [], hasName, nameDisabled, isChild }
    renderRow(row)
    return row
  }

  const renderRow = (row: FakeRow) => {
    const keepName =
      (row.item.querySelector(':scope > f7e-unified-field-editor input[name$=".fieldId"]') as HTMLInputElement | null)
        ?.value ?? ''
    row.item.innerHTML = ''
    const editor = document.createElement('f7e-unified-field-editor')
    const line = document.createElement('div')
    line.className = 'single-row-input'

    if (row.hasName) {
      line.insertAdjacentHTML(
        'beforeend',
        `<fire-input-container class="field-id-input"><input type="text" name="ng.form${formSerial()}.0.fieldId"${row.nameDisabled ? ' disabled' : ''}></fire-input-container><span class="form-separator"> = </span>`,
      )
      ;(line.querySelector('input') as HTMLInputElement).value = keepName
    }

    const typeContainer = document.createElement('fire-input-container')
    typeContainer.className = 'f7e-type-input'
    const select = matSelect(row.kind, KINDS, 'f7e-type-options', (index) => {
      row.kind = KINDS[index] as RowKind
      row.children = []
      renderRow(row)
      // INFO: As in the console, switching to a map or an array lays down one empty string child row.
      if (row.kind === 'map' || row.kind === 'array') {
        addChild(row)
      }
    })
    typeContainer.append(select)
    line.append(typeContainer)

    if (row.isChild) {
      const remove = document.createElement('button')
      remove.className = 'remove-field-button'
      remove.textContent = 'remove_circle'
      line.append(remove)
    }

    editor.append(line)
    editor.insertAdjacentHTML('beforeend', valueEditorHtml(row.kind))

    if (row.kind === 'boolean') {
      const holder = editor.querySelector('.boolean-holder') as HTMLElement
      holder.append(matSelect('거짓', ['참', '거짓'], 'f7e-boolean-options', () => {}, 'value-select'))
    }

    const date = editor.querySelector<HTMLInputElement>('input[name$=".timestampValue.date"]')
    date?.addEventListener('input', () => {
      const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date.value)
      if (match) {
        date.dataset.iso = `${match[1]}-${match[2]}-${match[3]}`
        date.value = `${Number(match[1])}년 ${Number(match[2])}월 ${Number(match[3])}일`
      }
    })

    row.item.append(editor)

    if (row.kind === 'map' || row.kind === 'array') {
      const group = document.createElement('f7e-unified-document-field-editor')
      group.className = 'is-inline-editor with-add-button'
      for (const child of row.children) group.append(child.item)
      group.insertAdjacentHTML(
        'beforeend',
        '<div class="add-field-button-wrapper"><button class="add-field-button">add_circle필드 추가</button></div>',
      )
      group.querySelector('.add-field-button')?.addEventListener('click', () => addChild(row))
      row.item.append(group)
    }
  }

  const addChild = (parent: FakeRow) => {
    const child = makeRow('string', parent.kind === 'map', false, true)
    parent.children.push(child)
    child.item.querySelector('.remove-field-button')?.addEventListener('click', () => {
      parent.children = parent.children.filter((c) => c !== child)
      child.item.remove()
    })
    const group = parent.item.querySelector(':scope > f7e-unified-document-field-editor') as HTMLElement
    group.insertBefore(child.item, group.querySelector(':scope > .add-field-button-wrapper'))
  }

  const readRow = (row: FakeRow): ValueObj => {
    const editor = row.item.querySelector(':scope > f7e-unified-field-editor') as HTMLElement
    const input = (suffix: string) =>
      (editor.querySelector(`[name$="${suffix}"]`) as HTMLInputElement | null)?.value ?? ''

    switch (row.kind) {
      case 'string':
        return { stringValue: input('.stringValue') }
      case 'int64':
        return { integerValue: input('.integerValue') }
      case 'double':
        return { doubleValue: Number(input('.doubleValue')) }
      case 'boolean':
        return { booleanValue: editor.querySelector('.value-select .mat-mdc-select-min-line')?.textContent === '참' }
      case 'null':
        return { nullValue: null }
      case 'timestamp': {
        const iso = (editor.querySelector('[name$=".timestampValue.date"]') as HTMLInputElement).dataset.iso ?? ''
        const [y, m, d] = iso.split('-').map(Number)
        const [hh, mi, ss] = input('.timestampValue.time').split(':').map(Number)
        const local = new Date(2000, 0, 1)
        local.setFullYear(y as number, (m as number) - 1, d as number)
        local.setHours(hh as number, mi as number, ss as number, 0)
        return { timestampValue: local.toISOString() }
      }
      case 'geopoint':
        return { geoPointValue: { latitude: Number(input('.latitude')), longitude: Number(input('.longitude')) } }
      case 'reference':
        return { referenceValue: `${DATABASE}/documents/${input('.referenceValue')}` }
      case 'map': {
        const out: { [name: string]: ValueObj } = {}
        for (const child of row.children) {
          const name = (
            child.item.querySelector(':scope > f7e-unified-field-editor input[name$=".fieldId"]') as HTMLInputElement
          ).value
          out[name] = readRow(child)
        }
        return { mapValue: { fields: out } }
      }
      case 'array':
        return { arrayValue: { values: row.children.map(readRow) } }
    }
  }

  const prefill = (row: FakeRow, value: ValueObj) => {
    const editor = row.item.querySelector(':scope > f7e-unified-field-editor') as HTMLElement
    const set = (suffix: string, text: string) => {
      const el = editor.querySelector(`[name$="${suffix}"]`) as HTMLInputElement | null
      if (el) el.value = text
    }
    if (value.stringValue !== undefined) set('.stringValue', value.stringValue)
    if (value.integerValue !== undefined) set('.integerValue', value.integerValue)
    if (value.doubleValue !== undefined) set('.doubleValue', String(value.doubleValue))
    if (value.referenceValue !== undefined)
      set('.referenceValue', value.referenceValue.replace(`${DATABASE}/documents/`, ''))
  }

  return { makeRow, readRow, prefill, addChild }
}

function valueEditorHtml(kind: RowKind): string {
  switch (kind) {
    case 'string':
      return '<f7e-unified-string-editor><textarea name="ng.f.0.fieldValue.stringValue"></textarea></f7e-unified-string-editor>'
    case 'int64':
      return '<input type="text" name="ng.f.0.fieldValue.integerValue" value="0">'
    case 'double':
      return '<input type="number" name="ng.f.0.fieldValue.doubleValue" value="0">'
    case 'boolean':
      return '<f7e-unified-boolean-editor class="boolean-holder"></f7e-unified-boolean-editor>'
    case 'timestamp':
      return '<input type="text" name="ng.f.0.fieldValue.timestampValue.date"><input type="time" name="ng.f.0.fieldValue.timestampValue.time">'
    case 'geopoint':
      return '<input type="number" name="ng.f.0.fieldValue.geoPointValue.latitude" value="0"><input type="number" name="ng.f.0.fieldValue.geoPointValue.longitude" value="0">'
    case 'reference':
      return '<input type="text" name="ng.f.0.fieldValue.referenceValue">'
    default:
      return ''
  }
}

function kindOf(value: ValueObj): RowKind | 'bytes' {
  if (value.mapValue !== undefined) return 'map'
  if (value.arrayValue !== undefined) return 'array'
  if (value.stringValue !== undefined) return 'string'
  if (value.integerValue !== undefined) return 'int64'
  if (value.doubleValue !== undefined) return 'double'
  if (value.booleanValue !== undefined) return 'boolean'
  if ('nullValue' in value) return 'null'
  if (value.timestampValue !== undefined) return 'timestamp'
  if (value.geoPointValue !== undefined) return 'geopoint'
  if (value.referenceValue !== undefined) return 'reference'
  return 'bytes'
}

function valueAt(fields: { [name: string]: ValueObj }, path: string[]): ValueObj | undefined {
  let current: ValueObj | undefined = fields[path[0] as string]
  for (const segment of path.slice(1)) {
    current = current?.mapValue ? current.mapValue.fields?.[segment] : current?.arrayValue?.values?.[Number(segment)]
  }
  return current
}

function setAt(fields: { [name: string]: ValueObj }, path: string[], value: ValueObj): { [name: string]: ValueObj } {
  const [head, ...rest] = path as [string, ...string[]]
  if (rest.length === 0) {
    return { ...fields, [head]: value }
  }
  const parent = fields[head] as ValueObj
  return { ...fields, [head]: setInValue(parent, rest, value) }
}

function setInValue(parent: ValueObj, path: string[], value: ValueObj): ValueObj {
  const [head, ...rest] = path as [string, ...string[]]
  if (parent.arrayValue) {
    const values = [...(parent.arrayValue.values ?? [])]
    values[Number(head)] = rest.length === 0 ? value : setInValue(values[Number(head)] as ValueObj, rest, value)
    return { arrayValue: { values } }
  }
  const children = { ...(parent.mapValue?.fields ?? {}) }
  children[head] = rest.length === 0 ? value : setInValue(children[head] as ValueObj, rest, value)
  return { mapValue: { fields: children } }
}

function deleteAt(fields: { [name: string]: ValueObj }, path: string[]): { [name: string]: ValueObj } {
  if (path.length === 1) {
    const { [path[0] as string]: _removed, ...rest } = fields
    return rest
  }
  const parentPath = path.slice(0, -1)
  const parent = valueAt(fields, parentPath) as ValueObj
  const last = path[path.length - 1] as string
  const next: ValueObj = parent.arrayValue
    ? { arrayValue: { values: (parent.arrayValue.values ?? []).filter((_, i) => i !== Number(last)) } }
    : {
        mapValue: {
          fields: Object.fromEntries(Object.entries(parent.mapValue?.fields ?? {}).filter(([k]) => k !== last)),
        },
      }
  return setAt(fields, parentPath, next)
}
