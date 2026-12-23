import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'

import { isConsoleDark } from '../firestore/consoleEditor'

// The shared behavior of `<dialog>` dialogs shown inside the console (2026-10-12). It was extracted from the query
// editor builder (firestore/EditorBuilder.tsx, the fifth version of 2026-09-26) and is shared with the import dialog
// (import/ImportDialog.tsx) and the dialog that edits a whole document at once (firestore/edit/DocEditDialog.tsx,
// 2026-10-14). The behavior is exactly that of the builder (pinned by test/editorBuilder.render.test.tsx).
//
// - It opens with `showModal()`: the dialog goes to the top layer, so the console's stacking contexts and
//   `overflow: hidden` do not cut it off, the page becomes inert, and Tab cycles inside the dialog. Where that does not
//   exist (happy-dom), only the `open` attribute is set.
// - We close it on Esc (not while an IME is composing, and not when a control inside handled it first). Before closing,
//   the focused field is made to lose focus.
// - Clicking the dark scrim (::backdrop) closes it. **Both** the press and the release have to be on the scrim.
// - The color of the scrim is not inherited (::backdrop does not get the console's CSS variables), so the caller adds
//   `.dark` (`isConsoleDark` in firestore/consoleEditor.ts).

/**
 * Whether this key belongs to an IME that is composing text. The Enter that finishes a Korean syllable sends keydown
 * twice (Chrome, macOS: one while composing and one after it has ended). The one while composing is the IME's key, so
 * we do not handle it. (In the first version, which had a field that turns typed text into pills, one word became two
 * pills: the word and its leftover last syllable; 2026-09-25 review.) Esc while composing is the IME's too and does not
 * close the dialog.
 */
export function isComposing(event: ReactKeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
}

/**
 * `showModal()` when it works, otherwise (it does not exist or throws because the dialog is not attached to the
 * document) only the `open` attribute.
 */
export function showDialog(dialog: HTMLDialogElement): void {
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal()
      return
    } catch (e) {
      console.log(e)
    }
  }

  dialog.setAttribute('open', '')
}

/**
 * Makes the focused field inside the dialog lose focus, so that text being typed into a pill field becomes a pill
 * (onBlur of the builder's `ChipInput`). It is called **before** closing, while React still receives events: when the
 * field comes off because of the closing, React is in a commit and does not get the blur, so the typed name disappeared
 * (2026-09-26 review; ×, Cancel and the scrim were fine because the press itself leaves the field, and it was lost only
 * on Esc and when closing because the database changed). It is not called inside `close`: when the builder closes
 * because the database changed, it has to be called **before** the session moves, so that the text goes into the form
 * of the old database (`BuilderForm.tick`).
 */
export function leaveFocusedControl(dialog: HTMLDialogElement | null): void {
  const focused = (dialog?.getRootNode() as DocumentOrShadowRoot | undefined)?.activeElement

  if (dialog !== null && focused instanceof HTMLElement && dialog.contains(focused)) {
    focused.blur()
  }
}

/**
 * Handles Esc in the keydown of the `<dialog>`. true when it was handled and closed. For Esc while composing it only
 * calls `preventDefault`, so that the browser cannot close the dialog either. An Esc that a control inside (a menu, for
 * example) handled first (`defaultPrevented`) belongs to that control. We close it ourselves without waiting for the
 * native closing (`cancel`), so the path is the same in happy-dom and wherever `showModal` does not exist.
 */
export function handleDialogEscape(
  event: ReactKeyboardEvent,
  dialog: HTMLDialogElement | null,
  close: () => void,
): boolean {
  if (event.key !== 'Escape') {
    return false
  }

  if (isComposing(event)) {
    event.preventDefault()
    return false
  }

  if (event.defaultPrevented) {
    return false
  }

  event.preventDefault()
  leaveFocusedControl(dialog)
  close()

  return true
}

/**
 * The three handlers that close on a click on the dark scrim, to be spread onto the `<dialog>`. The dialog's content
 * fills the `<dialog>` completely, so a press that the `<dialog>` itself receives is on the scrim (::backdrop). Both
 * the press and the release have to be on the scrim: when they happen in different places, the click goes to their
 * common ancestor, the `<dialog>` (pressing on the scrim and releasing inside the dialog closed it, 2026-09-26 review).
 * Selecting preview text and releasing over the scrim does not close it either.
 */
export function useScrimClose(close: () => void) {
  const isPressRef = useRef(false)
  const isReleaseRef = useRef(false)

  return {
    onMouseDown: (event: ReactMouseEvent<HTMLDialogElement>) => {
      isPressRef.current = event.target === event.currentTarget
    },
    onMouseUp: (event: ReactMouseEvent<HTMLDialogElement>) => {
      isReleaseRef.current = event.target === event.currentTarget
    },
    onClick: (event: ReactMouseEvent<HTMLDialogElement>) => {
      if (event.target === event.currentTarget && isPressRef.current && isReleaseRef.current) {
        close()
      }

      isPressRef.current = false
      isReleaseRef.current = false
    },
  }
}

/** Follows the console's theme while open: every 500ms, like the builder's loop. */
const THEME_INTERVAL_MS = 500

/**
 * Whether the console is dark, followed while the dialog is open (the console's theme changes in the account settings).
 * `.dark` of the scrim (::backdrop) and `color-scheme` look at this. Moved here from the import dialog (2026-10-14,
 * because the document edit dialog shares it).
 */
export function useConsoleDark(isOpen: boolean): boolean {
  const [isDark, setIsDark] = useState(isConsoleDark)

  useEffect(() => {
    if (!isOpen) {
      return
    }

    setIsDark(isConsoleDark())

    const timer = setInterval(() => {
      setIsDark(isConsoleDark())
    }, THEME_INTERVAL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [isOpen])

  return isDark
}
