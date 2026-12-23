// Imitates **the "Edit path" control** of the path row in the Panel view (2026-10-06). This is a helper, not a test
// file: pathEditor.test.ts, panelList.test.ts and panelGoTo.render.test.tsx share it. It only runs in happy-dom.
//
// It imitates only the properties measured in the real console that day (Chrome 154, Korean and English).
//  - Pressing the pencil (`button.crumb-mode-edit-button`) turns the path row into a single form, and its input field
//    **is already there when click() returns.** The field is prefilled with the current path, and the console calls
//    focus() on it.
//  - It is an Angular reactive form, so it reads the value only through the `input` event. Submitting without that
//    event goes to the prefilled current path (nothing happens).
//  - It takes the submission through the `submit` event and prevents it (so it has to be `requestSubmit()`), closes the
//    field and goes to that path.
//  - Close is `button.fire-action-bar-input-close`.
//
// `opens: 'later'` imitates the day the console changes to open the field asynchronously: then we must give up, not
// wait.

export type FakePathEditor = {
  /** The submissions the console received (the value of the form control at that moment). */
  submitted: string[]
  /** The input field that is open now. */
  input(): HTMLInputElement | null
  /** The pencil button (absent while editing). */
  button(): HTMLButtonElement | null
}

export function mountFakePathEditor({
  current = '/users/u1',
  opens = 'sync',
  onSubmit,
  parent = document.body,
}: {
  current?: string
  opens?: 'sync' | 'later'
  onSubmit?: (path: string) => void
  parent?: HTMLElement
} = {}): FakePathEditor {
  const submitted: string[] = []
  const bar = document.createElement('fire-breadcrumbs')
  parent.append(bar)

  const renderCrumbs = () => {
    bar.innerHTML = ''
    const button = document.createElement('button')
    button.className = 'crumb-mode-edit-button'
    button.addEventListener('click', () => {
      if (opens === 'sync') {
        renderEditor()
      } else {
        setTimeout(renderEditor, 0)
      }
    })
    bar.append(button)
  }

  const renderEditor = () => {
    bar.innerHTML = ''
    let control = current

    const form = document.createElement('form')
    form.className = 'fire-action-bar-input-form'
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'fire-action-bar-input'
    input.setAttribute('formcontrolname', 'pathString')
    input.value = control
    input.addEventListener('input', () => {
      control = input.value
    })
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      submitted.push(control)
      current = control
      renderCrumbs()
      onSubmit?.(control)
    })

    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'fire-action-bar-input-close'
    close.addEventListener('click', () => {
      renderCrumbs()
    })

    form.append(input)
    bar.append(form, close)
    input.focus()
  }

  renderCrumbs()

  return {
    submitted,
    input: () => bar.querySelector<HTMLInputElement>('input.fire-action-bar-input'),
    button: () => bar.querySelector<HTMLButtonElement>('button.crumb-mode-edit-button'),
  }
}
