// A fake that imitates the **filter card** of the console's Panel view (for the quick query tests, 2026-10-23). Its
// shape and behavior are as measured that day (the header comment of quickQuery/panelFilter.ts):
//
// - Field: when empty, `.field-input input` and the suggested pills. Typing text into the field and pressing Enter
//   makes it `fire-chip.selected-field-name` (× undoes that).
// - Condition: a collapsed `.add-condition`; pressing its header sets `aria-expanded`. Pressing the trigger of
//   `.operator-input mat-select` shows the option list that `aria-controls` points to in the overlay (the first is 'No
//   condition' and the others start with a symbol in parentheses, like `(==) …`; the Japanese console uses full-width
//   parentheses, `JA_OPERATORS`), and picking one closes the list. With a condition there are value rows
//   (`.filter-value-input-wrapper`: a type select and a value field; for a boolean the value is also a
//   `.value-input mat-select` with `true` and `false`, measured 2026-10-27), and for a list operator 'Add value' and a
//   delete button per row.
// - Options: like Angular's `mat-select`, **pressing the one already selected only closes the list** (no change is
//   emitted). So picking the same operator again leaves the earlier value rows and the sort as they were.
//   `initial.rows` seeds those rows.
// - Sort: the radios `2` (ascending) and `3` (descending) in `.sort-results`. They are off with an equality, list or
//   array condition. With a range condition or no condition they are on, and ascending is selected by itself.
//   **Pressing the × of the field leaves the operator** (measured).
// - Apply: enabled only when there is a field. Pressing it records the conditions of that moment in `applied` and
//   removes the card from the DOM (the console closes the overlay).
// - Escape: from inside the form (`mat-card > div > form`) it closes the card (`closedBy: 'form'`). If it reaches
//   `<body>` without passing through the form, the cdk overlay removes the card (`'overlay'`: the path after which the
//   console's filter icon does not open again until a refresh, measured 2026-10-27). An open option list closes with
//   it.
//
// As in the console, **changes happen synchronously, at the moment of the press.** What this does not imitate:
// Angular's validation (whether a number field accepts letters), animation, layout, a real keyboard.
// Made up, never measured: the delete button of a value row (`.delete-button-wrapper button`; shown only with two or
// more rows), and the words after the parentheses in the Japanese options (measured were '条件なし' and `（==）次に等しい`).

export type AppliedFilter = {
  field: string
  operator: string | null
  values: { type: string; text: string }[]
  sort: 'asc' | 'desc' | null
}

export type FakeFilterCard = {
  card: HTMLElement
  body: HTMLElement
  applied: AppliedFilter | null
  /** How the card was closed. `overlay` is the path that kills the console's icon. */
  closedBy: 'apply' | 'form' | 'overlay' | null
  /** The current state of the fields, including what has not been applied. */
  state: () => AppliedFilter
  /** Empties the next option list (as on a day when the console's shape has changed). */
  breakOptions: () => void
}

const OPERATORS = [
  '조건 없음',
  '(==) 다음과 같음',
  '(!=) 다음과 일치하지 않음',
  '(>) 보다 큼',
  '(>=) 크거나 같음',
  '(<) 보다 작음',
  '(<=) 작거나 같음',
  '(in) 다음 중 하나라도 일치',
  '(not-in) 다음 중 하나라도 일치하지 않음',
  '(array-contains) 값을 포함하는 배열',
  '(array-contains-any) 값을 하나라도 포함하는 배열',
]
/**
 * The options of the Japanese console, with full-width parentheses (measured 2026-10-27, `（==）次に等しい` with `hl=ja`;
 * U+FF08 and U+FF09).
 */
export const JA_OPERATORS = [
  '条件なし',
  '（==）次に等しい',
  '（!=）次と等しくない',
  '（>）次より大きい',
  '（>=）次以上',
  '（<）次より小さい',
  '（<=）次以下',
  '（in）次のいずれかに等しい',
  '（not-in）次のいずれにも等しくない',
  '（array-contains）次の値を含む配列',
  '（array-contains-any）次のいずれかの値を含む配列',
]
const TYPES = ['문자열', '숫자', '부울']
const BOOLEAN_TYPE = 2
const LIST_PREFIXES = ['(in)', '(not-in)', '(array-contains-any)']
const UNSORTABLE = ['(==)', '(!=)', '(in)', '(not-in)', '(array-contains)', '(array-contains-any)']

let selectSerial = 0

export function mountFakeFilterCard(
  initial: { field?: string; operator?: number; rows?: { type?: number; text: string }[]; sort?: 'asc' | 'desc' } = {},
  suggested: string[] = ['active', 'name', 'price'],
  shape: {
    /** The operator options (the Korean console by default). */
    operators?: string[]
    /** The options of the select for boolean values (measured: the two `true` and `false`). */
    booleans?: string[]
    /** Pressing Apply does nothing (the console swallowed the press). */
    ignoreApply?: boolean
  } = {},
): FakeFilterCard {
  const operators = shape.operators ?? OPERATORS
  const booleans = shape.booleans ?? ['true', 'false']

  const overlay = document.createElement('div')
  overlay.className = 'cdk-overlay-container'
  document.body.append(overlay)

  const card = document.createElement('fire-card')
  card.className = 'f7e-query-menu'
  const body = document.createElement('mat-card')
  card.append(body)
  const inner = document.createElement('div')
  body.append(inner)
  const form = document.createElement('form')
  inner.append(form)
  overlay.append(card)

  let field: string | null = initial.field ?? null
  let operatorIndex = initial.operator ?? 0
  // With a condition selected there is at least one row (one appears the moment a condition is picked).
  let rows: { type: number; text: string }[] =
    initial.rows?.map((row) => ({ type: row.type ?? 0, text: row.text })) ??
    (operatorIndex === 0 ? [] : [{ type: 0, text: '' }])
  let sort: 'asc' | 'desc' | null = initial.sort ?? null
  let broken = false

  const fake: FakeFilterCard = {
    card,
    body,
    applied: null,
    closedBy: null,
    state: () => snapshot(),
    breakOptions: () => {
      broken = true
    },
  }

  // The state records the half-width head (`(==)`): it is normalized with NFKC and cut after the parenthesis, so that a
  // Japanese option (`（==）次に等しい`) gives the same head.
  const operatorPrefix = () =>
    operatorIndex === 0 ? null : ((operators[operatorIndex] ?? '').normalize('NFKC').match(/^\([^)]*\)/)?.[0] ?? null)
  const isSortable = () => {
    const prefix = operatorPrefix()
    return prefix === null || !UNSORTABLE.includes(prefix)
  }

  const snapshot = (): AppliedFilter => ({
    field: field ?? '',
    operator: operatorPrefix(),
    values: operatorIndex === 0 ? [] : rows.map((row) => ({ type: TYPES[row.type] ?? '?', text: row.text })),
    sort: isSortable() ? sort : null,
  })

  const panel = (className: string, title: string) => {
    const element = document.createElement('mat-expansion-panel')
    element.className = `mat-expansion-panel ${className}`
    const header = document.createElement('mat-expansion-panel-header')
    header.setAttribute('aria-expanded', 'false')
    header.tabIndex = 0
    header.textContent = title
    header.addEventListener('click', () => {
      header.setAttribute('aria-expanded', header.getAttribute('aria-expanded') === 'true' ? 'false' : 'true')
    })
    const content = document.createElement('div')
    content.className = 'mat-expansion-panel-body'
    element.append(header, content)
    form.append(element)
    return content
  }

  const fieldBody = panel('view-by-field', '필드별 필터링')
  const conditionBody = panel('add-condition', '조건 추가')
  const sortBody = panel('sort-results', '결과 정렬')

  const close = (by: 'apply' | 'form' | 'overlay') => {
    fake.closedBy = by
    card.remove()

    for (const list of Array.from(overlay.querySelectorAll('.mat-mdc-select-panel'))) {
      list.remove()
    }
  }

  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && card.isConnected) {
      close('form')
    }
  })
  document.body.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && card.isConnected) {
      close('overlay')
    }
  })

  const apply = document.createElement('button')
  apply.className = 'apply-filter-button'
  apply.textContent = '적용'
  apply.addEventListener('click', () => {
    if (apply.disabled || shape.ignoreApply) {
      return
    }

    fake.applied = snapshot()
    close('apply')
  })
  const buttons = document.createElement('div')
  buttons.className = 'query-buttons'
  buttons.append(apply)
  form.append(buttons)

  const makeSelect = (selected: () => string, options: () => string[], onPick: (index: number) => void) => {
    selectSerial += 1
    const id = `mat-select-${selectSerial}`
    const select = document.createElement('mat-select')
    select.id = id
    select.setAttribute('aria-expanded', 'false')
    const trigger = document.createElement('div')
    trigger.className = 'mat-mdc-select-trigger'
    const value = document.createElement('span')
    value.className = 'mat-mdc-select-min-line'
    value.textContent = selected()
    trigger.append(value)
    select.append(trigger)

    trigger.addEventListener('click', () => {
      const list = document.createElement('div')
      list.id = `${id}-panel`
      list.className = 'mat-mdc-select-panel'

      if (!broken) {
        options().forEach((text, index) => {
          const option = document.createElement('mat-option')
          option.textContent = text
          option.setAttribute('aria-selected', String(text === selected()))
          option.addEventListener('click', () => {
            list.remove()
            select.setAttribute('aria-expanded', 'false')
            select.removeAttribute('aria-controls')

            if (text !== selected()) {
              onPick(index)
            }
          })
          list.append(option)
        })
      }

      overlay.append(list)
      select.setAttribute('aria-expanded', 'true')
      select.setAttribute('aria-controls', list.id)
    })

    return select
  }

  const renderField = () => {
    fieldBody.replaceChildren()
    const holder = document.createElement('div')
    holder.className = 'field-input'

    if (field === null) {
      const input = document.createElement('input')
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && input.value.trim() !== '') {
          field = input.value.trim()
          sort = isSortable() && operatorIndex === 0 ? (sort ?? 'asc') : sort
          render()
        }
      })
      const chips = document.createElement('div')
      chips.className = 'suggested-fields'

      for (const name of suggested) {
        const chip = document.createElement('fire-chip')
        const content = document.createElement('span')
        content.className = 'content'
        content.textContent = ` ${name} `
        chip.append(content)
        chips.append(chip)
      }

      holder.append(input, chips)
    } else {
      const chip = document.createElement('fire-chip')
      chip.className = 'selected-field-name'
      const content = document.createElement('span')
      content.className = 'content'
      content.textContent = ` ${field} `
      const dismiss = document.createElement('button')
      dismiss.className = 'dismiss-button'
      dismiss.addEventListener('click', () => {
        field = null
        render()
      })
      chip.append(content, dismiss)
      holder.append(chip)
    }

    fieldBody.append(holder)
  }

  const renderCondition = () => {
    conditionBody.replaceChildren()
    const operatorHolder = document.createElement('div')
    operatorHolder.className = 'operator-input'
    operatorHolder.append(
      makeSelect(
        () => operators[operatorIndex] ?? '',
        () => operators,
        (index) => {
          operatorIndex = index
          rows = index === 0 ? [] : [{ type: 0, text: '' }]
          const prefix = operatorPrefix()
          sort = prefix !== null && UNSORTABLE.includes(prefix) ? null : 'asc'
          render()
        },
      ),
    )
    conditionBody.append(operatorHolder)

    rows.forEach((row, index) => {
      const wrapper = document.createElement('div')
      wrapper.className = 'filter-value-input-wrapper'
      const input = document.createElement('f7e-filter-value-input')
      const typeHolder = document.createElement('div')
      typeHolder.className = 'type-selector'
      typeHolder.append(
        makeSelect(
          () => TYPES[row.type] ?? '',
          () => TYPES,
          (picked) => {
            row.type = picked
            render()
          },
        ),
      )
      const valueHolder = document.createElement('div')
      valueHolder.className = 'value-input'

      if (row.type === BOOLEAN_TYPE) {
        valueHolder.append(
          makeSelect(
            () => row.text,
            () => booleans,
            (picked) => {
              row.text = booleans[picked] ?? ''
              render()
            },
          ),
        )
      } else {
        const valueInput = document.createElement('input')
        valueInput.value = row.text
        valueInput.addEventListener('input', () => {
          row.text = valueInput.value
        })
        valueHolder.append(valueInput)
      }

      input.append(typeHolder, valueHolder)
      wrapper.append(input)

      if (rows.length > 1) {
        const remove = document.createElement('div')
        remove.className = 'delete-button-wrapper'
        const button = document.createElement('button')
        button.addEventListener('click', () => {
          rows.splice(index, 1)
          render()
        })
        remove.append(button)
        wrapper.append(remove)
      }

      conditionBody.append(wrapper)
    })

    const prefix = operatorPrefix()

    if (prefix !== null && LIST_PREFIXES.includes(prefix)) {
      const add = document.createElement('button')
      add.className = 'add-filter-value-button'
      add.addEventListener('click', () => {
        rows.push({ type: 0, text: '' })
        render()
      })
      conditionBody.append(add)
    }
  }

  const renderSort = () => {
    sortBody.replaceChildren()

    for (const [value, direction] of [
      ['2', 'asc'],
      ['3', 'desc'],
    ] as const) {
      const radio = document.createElement('input')
      radio.type = 'radio'
      radio.value = value
      radio.disabled = !isSortable()
      radio.checked = isSortable() && sort === direction
      radio.addEventListener('click', () => {
        if (!radio.disabled) {
          sort = direction
          render()
        }
      })
      sortBody.append(radio)
    }
  }

  function render() {
    renderField()
    renderCondition()
    renderSort()
    apply.disabled = field === null
  }

  render()

  return fake
}
