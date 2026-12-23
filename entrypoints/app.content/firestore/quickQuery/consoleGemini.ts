// Asks the console's Gemini panel (Gemini in Firebase) to name a quick query (2026-12-11: the console's Gemini is used
// so that Firexport's server does not bear the cost of AI). Like the "Ask ChatGPT" buttons of technical docs, it opens
// the panel and types the question in. The user presses send (with `autoSend` on in the settings, we press it:
// utils/geminiOptions.ts). When the answer is finished, its text is returned; the form puts it into the name field and
// closes the panel (QuickQueryDialog.tsx).
//
// **We send nothing.** The question goes into the console's input, and the console itself sends it, under the user's
// Google session and the console's terms. It does not pass through Firexport's server (the `nameQuickQuery` function of
// 2026-12-10 and the on-device Prompt API were removed).
//
// It reads and clicks the console's DOM, as measured in the development browser on 2026-12-11 (Chrome 159, console ko):
//
// - The button in the right rail, `button[data-test-id="chatButton"]` ("Chat with Gemini (Option+G)"), opens the panel.
//   Pressing it again while the panel is open does not close it; what closes it is
//   `.sidebar-header button.close-button` in the panel's header ("Close panel", no test ID). Without a project (the
//   console's first screen) the rail button has `aria-disabled="true"` and the console's popover tells why.
// - The panel is the `fire-m3-sidebar` of `helios-modal`: `.is-open` when open (600px wide including the rail),
//   `.is-closed` when closed (only the 56px rail). The console's screen gets narrower by that much.
// - What the panel shows follows `HeliosModalRenderState` in the console's bundle: loading (`fire-spinner`),
//   **onboarding** (`helios-onboarding-gemini`: Gemini is not set up yet, because the API is off or the terms have not
//   been accepted. "Get started" enables the API and accepts the terms. Without permission to enable it, it says to ask
//   the project owner: `[data-test-id="no-permissions-callout"]`), no permission (`.no-permission-container`), error
//   (`.companion-error-container`, with a retry button), and chat (`textarea[name="message"]` in `fire-helios-input`).
// - The input is an Angular form control: it accepts a `value` that is set and followed by an `input` event (the send
//   button `button[data-test-id="sendMessageButton"]` becomes enabled, but only after the next change detection, so it
//   is not pressed in the same tick). While answering, the input is `readOnly`, and it stays so **even after the answer
//   is fully written**, while three suggested questions and the rating buttons are made (20~40 seconds; measured
//   2026-12-11: more than 20 seconds after the answer "Most recently updated" had appeared). So when the answer's text
//   has not changed for 1 second it is reported first (`answering`), and when the input is released it ends with the
//   final text (`answered`).
// - The conversation is the rows of `fire-helios-message .helios-message`: the user's are `.is-user` and Gemini's are
//   `.is-system`. The text of both is rendered as Markdown inside `.helios-response` (the `- ` lines of our question
//   become a list). An answer takes from a few seconds to about 15; it is a thinking model, so the first character
//   takes long.
//
// If the console changes, this breaks: when something is not found it ends with "Couldn’t open Gemini", and the user
// types the name.

/**
 * What the panel shows now. `closed` means the panel is closed (only the rail). `loading` is everything else: loading,
 * the conversation history screen and so on.
 */
export type GeminiPanelView = 'closed' | 'loading' | 'chat' | 'onboarding' | 'no_permission' | 'error'

/**
 * The phase while asking. `opening`: the panel is being opened. `setup`: Gemini has to be set up (the panel shows
 * onboarding; once the user presses "Get started", asking continues). `no_permission` and `error`: the panel says so
 * (after an error, asking continues once the user retries). `unavailable`: the rail button is missing or disabled, or
 * the panel did not open. `typed`: the question has been typed in and not sent yet (waiting for the user to press send,
 * or for us to press it with automatic sending). `waiting`: it was sent, waiting for the answer. `closed`: the user
 * closed the panel (also during onboarding). `answering`: the answer's text has not changed for a moment (the console
 * has not finished yet, see the header comment). It comes again if the text changes again. `answered`: the answer is
 * finished (final text).
 */
export type GeminiAskPhase =
  | { phase: 'opening' }
  | { phase: 'setup' }
  | { phase: 'no_permission' }
  | { phase: 'error' }
  | { phase: 'unavailable' }
  | { phase: 'typed' }
  | { phase: 'waiting' }
  | { phase: 'closed' }
  | { phase: 'answering'; text: string }
  | { phase: 'answered'; text: string }

const CHAT_BUTTON = 'button[data-test-id="chatButton"]'
const SIDEBAR = 'helios-modal fire-m3-sidebar'
const INPUT = 'helios-modal fire-helios-input textarea[name="message"]'
const SEND_BUTTON = 'helios-modal button[data-test-id="sendMessageButton"]'
const CLOSE_BUTTON = `${SIDEBAR} .sidebar-header button.close-button`
const MESSAGE = 'helios-modal fire-helios-message .helios-message'

/**
 * How to read the answer's text. The default is one line per block (`blockText`). The script's Gemini field reads only
 * the code blocks (2026-12-16, `codeBlocks`, jsQuery/gemini.ts). Empty text counts as no answer yet (`waiting`).
 */
export type GeminiAnswerReader = (response: HTMLElement) => string

/** The interval at which the panel is checked. The end of an answer is noticed at most this late. */
const POLL_MS = 250

/**
 * How long to wait for the panel to open after pressing the rail button. Beyond that it is `unavailable`. The opening
 * animation takes about 0.3 seconds.
 */
const OPEN_TIMEOUT_MS = 5_000

/**
 * How long to wait for the send button to become enabled with automatic sending. Beyond that it stops pressing and only
 * waits for the answer (the user may have sent it in the meantime).
 */
const SEND_TIMEOUT_MS = 3_000

/**
 * When the answer's text has not changed for this long, it is reported as `answering`: the console does not finish
 * until long after the answer is fully written (see the header comment).
 */
const ANSWER_STABLE_MS = 1_000

/** Presses the rail button, unless the panel is already open. False if the button is missing or disabled. */
export function openGeminiPanel(): boolean {
  const button = document.querySelector<HTMLButtonElement>(CHAT_BUTTON)

  if (button === null || button.disabled || button.getAttribute('aria-disabled') === 'true') {
    return false
  }

  if (!isGeminiPanelOpen()) {
    button.click()
  }

  return true
}

/**
 * Closes the panel with the close button in its header. False if it is not open or the button is missing (the console
 * changed).
 */
export function closeGeminiPanel(): boolean {
  const button = isGeminiPanelOpen() ? document.querySelector<HTMLButtonElement>(CLOSE_BUTTON) : null

  if (button === null) {
    return false
  }

  button.click()

  return true
}

export function isGeminiPanelOpen(): boolean {
  return document.querySelector(`${SIDEBAR}.is-open`) !== null
}

/**
 * Whether the path of a press or key (`composedPath`) went through the Gemini panel (including the rail:
 * `helios-modal`). What opens in a cdk overlay, such as the panel's menus, is outside.
 */
export function isInGeminiPanel(path: EventTarget[]): boolean {
  return path.some((node) => node instanceof Element && node.localName === 'helios-modal')
}

/**
 * Watches the Gemini panel open and close: `onChange` is called several times while the panel's width moves (56px ↔
 * 600px, see the header comment). The console gets narrower and wider by that much, so our elements beside it have to
 * be placed again. Without a panel (a console without Gemini) it does nothing. The returned function stops watching.
 */
export function watchGeminiPanel(onChange: () => void): () => void {
  const sidebar = document.querySelector(SIDEBAR)

  if (sidebar === null) {
    return () => {}
  }

  const classes = new MutationObserver(onChange)
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onChange)

  classes.observe(sidebar, { attributes: true, attributeFilter: ['class'] })
  sizes?.observe(sidebar)

  return () => {
    classes.disconnect()
    sizes?.disconnect()
  }
}

/**
 * The width (px) that the panel (and the rail) takes on the right of the screen. The form is centered to the left of
 * it. 0 without a panel.
 */
export function geminiPanelInset(): number {
  const sidebar = document.querySelector(SIDEBAR)

  if (sidebar === null) {
    return 0
  }

  const { left, width } = sidebar.getBoundingClientRect()

  return width > 0 ? Math.max(0, Math.round(window.innerWidth - left)) : 0
}

export function geminiPanelView(): GeminiPanelView {
  if (!isGeminiPanelOpen()) {
    return 'closed'
  }

  const onboarding = document.querySelector('helios-modal helios-onboarding-gemini')

  if (onboarding !== null) {
    // No permission to enable it: the panel says to ask the project owner. The user cannot enable it, so it is the same
    // as no permission.
    return onboarding.querySelector('[data-test-id="no-permissions-callout"]') === null ? 'onboarding' : 'no_permission'
  }

  if (document.querySelector('helios-modal .no-permission-container') !== null) {
    return 'no_permission'
  }

  if (document.querySelector('helios-modal .companion-error-container') !== null) {
    return 'error'
  }

  return document.querySelector(INPUT) !== null ? 'chat' : 'loading'
}

/** Whether Gemini is answering: the input is `readOnly` while it does. False if there is no input. */
export function isGeminiAnswering(): boolean {
  return document.querySelector<HTMLTextAreaElement>(INPUT)?.readOnly === true
}

/**
 * Types the question into the input, overwriting what was there. With `focus`, the input is focused with the cursor at
 * the end (so that the user can send with Enter). False if there is no input.
 */
export function typeGeminiPrompt(prompt: string, focus: boolean): boolean {
  const input = document.querySelector<HTMLTextAreaElement>(INPUT)

  if (input === null) {
    return false
  }

  input.value = prompt
  // INFO: Angular's form control listens for `input`; one dispatched by a content script reaches the page's listeners
  // too.
  input.dispatchEvent(new Event('input', { bubbles: true }))

  if (focus) {
    input.focus({ preventScroll: true })
    input.setSelectionRange(prompt.length, prompt.length)
  }

  return true
}

/**
 * Presses the send button. If it is disabled (the input is empty, or an answer is in progress), it is not pressed and
 * the result is false.
 */
export function sendGeminiPrompt(): boolean {
  const button = document.querySelector<HTMLButtonElement>(SEND_BUTTON)

  if (button === null || button.disabled) {
    return false
  }

  button.click()

  return true
}

/**
 * The rows of the current conversation, captured before the question is typed in. A user row that appears later is the
 * question we put there (`findGeminiAnswer`).
 */
export function snapshotGeminiMessages(): WeakSet<Element> {
  return new WeakSet(document.querySelectorAll(MESSAGE))
}

/**
 * The answer to our question. Among the user rows that appeared after `seen`, it finds the last one whose text equals
 * `prompt`, and reads the Gemini row that follows. `none` if it has not been sent yet, `answering` with the text so far
 * (empty text if none yet) while answering, and `done` with the text (possibly empty) when finished.
 *
 * Only letters and digits of the text are compared, because the question is rendered as Markdown: `- ` becomes a list
 * and the underscores of `__name__` become bold. If the user edited the question before sending, it is not ours
 * (something else may have been asked, and that answer is not used as the name). Closing and reopening the panel draws
 * the rows anew, but by then the form has stopped waiting (`askConsoleGemini`).
 */
export function findGeminiAnswer(
  prompt: string,
  seen: WeakSet<Element>,
  read: GeminiAnswerReader = blockText,
): { status: 'none' } | { status: 'answering'; text: string } | { status: 'done'; text: string } {
  const messages = Array.from(document.querySelectorAll(MESSAGE))
  const asked = lettersOf(prompt)
  let userIndex = -1

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]

    if (
      message?.classList.contains('is-user') &&
      !seen.has(message) &&
      lettersOf(message.querySelector('.helios-response')?.textContent ?? message.textContent ?? '') === asked
    ) {
      userIndex = index
      break
    }
  }

  if (userIndex < 0) {
    return { status: 'none' }
  }

  const answer = messages.slice(userIndex + 1).find((message) => message.classList.contains('is-system'))
  const response = answer?.querySelector<HTMLElement>('.helios-response') ?? null
  const text = response === null ? '' : read(response)

  return answer === undefined || isGeminiAnswering() ? { status: 'answering', text } : { status: 'done', text }
}

/**
 * Asks: opens the panel, types the question once the chat is ready (and sends it with `autoSend`), reports `answering`
 * when the answer's text has not changed for a moment, and ends with `answered` when the answer is finished. `onPhase`
 * is called each time the phase changes (for `answering`, each time its text changes). The answer's text is read with
 * `read` (`blockText` by default). It stops when `signal` is aborted (the form was closed, the user typed a name, or it
 * was asked again). The phases that end it are `answered`, `closed` and `unavailable`; in the others it keeps watching
 * until something changes (when the user presses "Get started" in onboarding, it becomes a chat, and the question is
 * typed in then). It does not throw.
 */
export function askConsoleGemini(
  prompt: string,
  {
    autoSend,
    signal,
    onPhase,
    read = blockText,
  }: { autoSend: boolean; signal: AbortSignal; onPhase: (phase: GeminiAskPhase) => void; read?: GeminiAnswerReader },
): void {
  if (signal.aborted) {
    return
  }

  const startedAt = Date.now()
  let last: string | null = null
  let wasOpen = false
  let seen: WeakSet<Element> | null = null
  let typedAt = 0
  let isSent = !autoSend
  // The answer's text and when it became that text: `answering` once it has not changed for `ANSWER_STABLE_MS`.
  let answerText = ''
  let answerSince = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const report = (phase: GeminiAskPhase) => {
    const key = 'text' in phase ? `${phase.phase}:${phase.text}` : phase.phase

    if (key !== last) {
      last = key
      onPhase(phase)
    }
  }

  const stop = () => {
    clearTimeout(timer)
  }

  signal.addEventListener('abort', stop, { once: true })

  if (!openGeminiPanel()) {
    report({ phase: 'unavailable' })
    return
  }

  report({ phase: 'opening' })

  const tick = () => {
    if (signal.aborted) {
      return
    }

    const view = geminiPanelView()

    if (view !== 'closed') {
      wasOpen = true
    }

    if (view === 'closed') {
      if (wasOpen) {
        // The user closed a panel that had been open. It does not wait (reopening draws the rows anew, and an old
        // answer could be read as ours). Asking again opens it again.
        report({ phase: 'closed' })
        return
      }

      if (Date.now() - startedAt > OPEN_TIMEOUT_MS) {
        report({ phase: 'unavailable' })
        return
      }
    } else if (view === 'onboarding') {
      report({ phase: 'setup' })
    } else if (view === 'no_permission') {
      report({ phase: 'no_permission' })
    } else if (view === 'error') {
      report({ phase: 'error' })
    } else if (view === 'chat') {
      if (seen === null) {
        // If another answer is being written, waits for it to end; the input is `readOnly` until then.
        if (!isGeminiAnswering()) {
          seen = snapshotGeminiMessages()
          typedAt = Date.now()
          typeGeminiPrompt(prompt, !autoSend)
          report({ phase: 'typed' })
        }
      } else {
        // Presses from the tick after typing on: the send button becomes enabled after Angular's change detection. If
        // the user sent it in the meantime, the button is disabled, and pressing stops after a short while.
        if (!isSent) {
          isSent = sendGeminiPrompt() || Date.now() - typedAt > SEND_TIMEOUT_MS
        }

        const answer = findGeminiAnswer(prompt, seen, read)

        if (answer.status === 'done') {
          report({ phase: 'answered', text: answer.text })
          return
        }

        if (answer.status === 'none') {
          report({ phase: 'typed' })
        } else if (answer.text === '') {
          report({ phase: 'waiting' })
        } else if (answer.text !== answerText) {
          answerText = answer.text
          answerSince = Date.now()
        } else if (Date.now() - answerSince >= ANSWER_STABLE_MS) {
          report({ phase: 'answering', text: answer.text })
        }
      }
    } else if (seen !== null) {
      report({ phase: 'waiting' })
    }

    timer = setTimeout(tick, POLL_MS)
  }

  timer = setTimeout(tick, POLL_MS)
}

/** Letters and digits only, to compare the text rendered from Markdown with the text we wrote. */
function lettersOf(text: string): string {
  return text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()
}

/**
 * A code block in the answer: the `.fire-code-block` inside the console's `fire-code-block` (measured 2026-12-11).
 * Lines are `<br>` and indentation is `&nbsp;`. The rest (`content_copy` of the copy button, the expand button) is not
 * text, so only this element is read.
 */
const CODE_BLOCK = '.fire-code-block'

/**
 * The blocks of an answer: paragraphs, lists, headings, code. Blocks that contain other blocks are left out, and only
 * the innermost ones are read.
 */
const ANSWER_BLOCKS = `p, li, h1, h2, h3, h4, h5, h6, pre, ${CODE_BLOCK}`

/**
 * The text of an answer rendered from Markdown: one line per block (a code block keeps its own lines). `innerText`
 * triggers layout (slow in a background tab) and does not split lines in happy-dom. The code block is used by the
 * answers of the natural language field (question.ts: the JSON of the answer).
 */
export function blockText(response: HTMLElement): string {
  const blocks = Array.from(response.querySelectorAll(ANSWER_BLOCKS)).filter(
    (block) => block.querySelector(`p, li, pre, ${CODE_BLOCK}`) === null,
  )

  if (blocks.length === 0) {
    return (response.textContent ?? '').trim()
  }

  return blocks
    .map((block) => (block.matches(CODE_BLOCK) ? codeText(block) : (block.textContent ?? '')).trim())
    .filter((line) => line !== '')
    .join('\n')
}

/**
 * The text of each code block in the answer, without leading and trailing empty lines. An empty array if there is no
 * code block. The script's Gemini field fills the editor with one of them (2026-12-16, `pickScript` in
 * jsQuery/gemini.ts).
 */
export function codeBlocks(response: HTMLElement): string[] {
  return Array.from(response.querySelectorAll(CODE_BLOCK), (block) =>
    codeText(block)
      .replace(/^(?:[ \t]*\n)+/, '')
      .trimEnd(),
  )
}

/**
 * The text of a code block: `<br>` is a line break and `&nbsp;` is a space. Gemini's answers for query explain are read
 * block by block too (explainGemini/answer.ts).
 */
export function codeText(block: Element): string {
  let text = ''

  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      text += node.nodeValue ?? ''
    } else if (node.nodeName === 'BR') {
      text += '\n'
    } else {
      for (const child of Array.from(node.childNodes)) {
        walk(child)
      }
    }
  }

  walk(block)

  return text.replace(/\u00a0/g, ' ')
}
