/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  askConsoleGemini,
  closeGeminiPanel,
  findGeminiAnswer,
  geminiPanelView,
  snapshotGeminiMessages,
} from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'
import type { GeminiAskPhase } from '../entrypoints/app.content/firestore/quickQuery/consoleGemini'

// **This is a regression test.** It covers asking the console's Gemini panel for the name of a quick query
// (quickQuery/consoleGemini.ts, 2026-12-11). It uses a fake panel modeled on the console's DOM: the rail button,
// `.is-open` of `helios-modal fire-m3-sidebar`, the onboarding, no-permission and chat screens, the input box and send
// button, and the lines of the conversation. The shapes are as measured on 2026-12-11 in the development browser
// (Chrome 159, console in ko).
//
// What it pins: if the panel is closed, the rail button is pressed (`unavailable` if it is disabled or missing). Once
// chat is available, the question is written in (`typed`). Without auto-send, the box only gets the focus and the user
// sends it; with auto-send, send is pressed on the next tick. When the sent line appears, it is `waiting`. The panel is
// closed with the close button in its header (`closeGeminiPanel`). On the onboarding screen it is `setup`; if there is
// a line saying to ask the owner, it is `no_permission`. When the user turns Gemini on, it goes on to write the
// question. The answer is the next Gemini line after **a user line that appeared after the question was written and has
// the same text as the question**: not the same question from before, and not a question the user edited before
// sending. While Gemini is answering (the box is `readOnly`) it waits, but if the text of the answer stays the same for
// 1 second it is reported early as `answering` (the real console keeps the box locked for 20~40 seconds after the
// answer is fully written, while it makes suggested questions; measured 2026-12-11). If the text changes again it is
// reported again, and when the box is unlocked it is `answered`. Closing the opened panel gives `closed`, and after
// aborting there are no more calls.
//
// What this cannot show: the Angular of the real console (the send button, which is enabled after change detection, is
// imitated with a microtask) and the answers of the real Gemini.

const PROMPT = 'Name this query.\n\n- sort: createdAt descending'

type PanelScreen = 'chat' | 'onboarding' | 'onboarding_no_permission' | 'no_permission' | 'loading'

/** A fake console: the rail button and the panel. `screen` is the screen to draw when opened. */
function mountConsole({
  screen = 'chat',
  railDisabled = false,
}: {
  screen?: PanelScreen
  railDisabled?: boolean
} = {}) {
  document.body.innerHTML = `
    <button data-test-id="chatButton" aria-disabled="${railDisabled}"></button>
    <helios-modal><fire-m3-sidebar class="is-closed"></fire-m3-sidebar></helios-modal>
  `

  const rail = document.querySelector<HTMLButtonElement>('button[data-test-id="chatButton"]') as HTMLButtonElement
  const panel = document.querySelector('fire-m3-sidebar') as HTMLElement
  let current: PanelScreen = screen

  // The header of the panel (close button) and the screen. Only the screen is redrawn.
  panel.innerHTML = '<div class="sidebar-header"><button class="close-button"></button></div><div class="screen"></div>'

  const sidebar = panel.querySelector('.screen') as HTMLElement

  const closePanel = () => {
    panel.classList.remove('is-open')
    panel.classList.add('is-closed')
    render()
  }

  ;(panel.querySelector('.close-button') as HTMLButtonElement).addEventListener('click', closePanel)

  function render() {
    if (!panel.classList.contains('is-open')) {
      sidebar.innerHTML = ''
      return
    }

    if (current === 'chat') {
      if (sidebar.querySelector('fire-helios-input') !== null) {
        return
      }

      sidebar.innerHTML = `
        <div class="messages"></div>
        <fire-helios-input><form>
          <textarea name="message"></textarea>
          <button type="submit" data-test-id="sendMessageButton" disabled></button>
        </form></fire-helios-input>
      `

      const input = sidebar.querySelector('textarea') as HTMLTextAreaElement
      const send = sidebar.querySelector<HTMLButtonElement>(
        'button[data-test-id="sendMessageButton"]',
      ) as HTMLButtonElement

      // The Angular form control: it receives `input` and enables the send button after change detection.
      input.addEventListener('input', () => {
        queueMicrotask(() => {
          send.disabled = input.value.trim() === '' || input.readOnly
        })
      })
      send.addEventListener('click', (event) => {
        event.preventDefault()
        addMessage('is-user', input.value)
        input.value = ''
        input.readOnly = true
        send.disabled = true
      })
      return
    }

    sidebar.innerHTML =
      current === 'onboarding'
        ? '<helios-onboarding-gemini><button>시작하기</button></helios-onboarding-gemini>'
        : current === 'onboarding_no_permission'
          ? '<helios-onboarding-gemini><div data-test-id="no-permissions-callout"></div></helios-onboarding-gemini>'
          : current === 'no_permission'
            ? '<div class="no-permission-container"></div>'
            : '<fire-spinner></fire-spinner>'
  }

  /** Adds a line to the conversation, drawn as Markdown like the console does (`- ` lines are a list). */
  const addMessage = (kind: 'is-user' | 'is-system', text: string) => {
    const messages = sidebar.querySelector('.messages') as HTMLElement
    const [paragraph = '', ...rest] = text.split('\n\n')
    const items = rest
      .join('\n')
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .map((line) => `<li>${line.slice(2)}</li>`)
      .join('')
    const wrapper = document.createElement('fire-helios-message')

    wrapper.innerHTML = `<div class="helios-message ${kind}"><div class="helios-response"><p>${paragraph}</p>${
      items === '' ? '' : `<ul>${items}</ul>`
    }</div></div>`
    messages.append(wrapper)
  }

  rail.addEventListener('click', () => {
    panel.classList.remove('is-closed')
    panel.classList.add('is-open')
    render()
  })

  return {
    rail,
    input: () => sidebar.querySelector('textarea'),
    sendButton: () => sidebar.querySelector<HTMLButtonElement>('button[data-test-id="sendMessageButton"]'),
    setScreen: (next: PanelScreen) => {
      current = next
      sidebar.innerHTML = ''
      render()
    },
    close: closePanel,
    addMessage,
    /** Gemini finishes the answer: the box can be written in again. */
    answer: (text: string) => {
      addMessage('is-system', text)
      const input = sidebar.querySelector('textarea') as HTMLTextAreaElement
      input.readOnly = false
    },
  }
}

function ask(autoSend: boolean) {
  const phases: GeminiAskPhase[] = []
  const controller = new AbortController()

  askConsoleGemini(PROMPT, { autoSend, signal: controller.signal, onPhase: (phase) => phases.push(phase) })

  return { phases, controller, names: () => phases.map((phase) => phase.phase) }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('askConsoleGemini', () => {
  it('the user sends: opens the panel, writes the question and focuses the box, and once the user sends it and the answer is done, gives that text', async () => {
    const panel = mountConsole()
    const { phases, names } = ask(false)

    expect(names()).toEqual(['opening'])
    await vi.advanceTimersByTimeAsync(250)

    expect(panel.input()?.value).toBe(PROMPT)
    expect(document.activeElement).toBe(panel.input())
    expect(names()).toEqual(['opening', 'typed'])

    // We do not press it.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(document.querySelectorAll('.helios-message.is-user')).toHaveLength(0)

    panel.sendButton()?.click()
    await vi.advanceTimersByTimeAsync(500)
    expect(names()).toEqual(['opening', 'typed', 'waiting'])

    panel.answer('Price over 10, ascending')
    await vi.advanceTimersByTimeAsync(250)

    expect(phases.at(-1)).toEqual({ phase: 'answered', text: 'Price over 10, ascending' })

    // Done: it does not look any further.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(phases.filter((phase) => phase.phase === 'answered')).toHaveLength(1)
  })

  it('auto-send: presses send on the tick after writing (the button is enabled after change detection) and does not focus the box', async () => {
    const panel = mountConsole()
    const { phases } = ask(true)

    await vi.advanceTimersByTimeAsync(250)
    expect(panel.input()?.value).toBe(PROMPT)
    expect(document.activeElement).not.toBe(panel.input())

    await vi.advanceTimersByTimeAsync(250)
    expect(document.querySelectorAll('.helios-message.is-user')).toHaveLength(1)

    panel.answer('Newest first')
    await vi.advanceTimersByTimeAsync(250)
    expect(phases.at(-1)).toEqual({ phase: 'answered', text: 'Newest first' })
  })

  it('setup on onboarding: goes on to write the question once the user turns it on (chat becomes available)', async () => {
    const panel = mountConsole({ screen: 'onboarding' })
    const { names } = ask(false)

    await vi.advanceTimersByTimeAsync(250)
    expect(names()).toEqual(['opening', 'setup'])
    expect(panel.input()).toBeNull()

    panel.setScreen('chat')
    await vi.advanceTimersByTimeAsync(250)
    expect(names()).toEqual(['opening', 'setup', 'typed'])
    expect(panel.input()?.value).toBe(PROMPT)
  })

  it('no_permission for onboarding without the permission to turn it on and for the no-permission screen', async () => {
    mountConsole({ screen: 'onboarding_no_permission' })
    expect(geminiPanelView()).toBe('closed')

    const first = ask(false)

    await vi.advanceTimersByTimeAsync(250)
    expect(first.names()).toEqual(['opening', 'no_permission'])
    first.controller.abort()

    mountConsole({ screen: 'no_permission' })

    const second = ask(false)

    await vi.advanceTimersByTimeAsync(250)
    expect(second.names()).toEqual(['opening', 'no_permission'])
    second.controller.abort()
  })

  it('unavailable at once when the rail button is missing or disabled, and unavailable when the panel does not open within 5 seconds', async () => {
    document.body.innerHTML = ''
    expect(ask(false).names()).toEqual(['unavailable'])

    mountConsole({ railDisabled: true })
    expect(ask(false).names()).toEqual(['unavailable'])

    const panel = mountConsole()
    const stuck = panel.rail.cloneNode() as HTMLButtonElement

    // A rail button that does nothing when pressed (the console has changed).
    panel.rail.replaceWith(stuck)

    const { names } = ask(false)

    await vi.advanceTimersByTimeAsync(4_900)
    expect(names()).toEqual(['opening'])
    await vi.advanceTimersByTimeAsync(500)
    expect(names()).toEqual(['opening', 'unavailable'])
  })

  it('closed when the opened panel is closed, also from onboarding', async () => {
    let panel = mountConsole()
    let asked = ask(false)

    await vi.advanceTimersByTimeAsync(250)
    panel.close()
    await vi.advanceTimersByTimeAsync(250)
    expect(asked.names()).toEqual(['opening', 'typed', 'closed'])

    panel = mountConsole({ screen: 'onboarding' })
    asked = ask(false)
    await vi.advanceTimersByTimeAsync(250)
    panel.close()
    await vi.advanceTimersByTimeAsync(250)
    expect(asked.names()).toEqual(['opening', 'setup', 'closed'])
  })

  it('makes no more calls after aborting, and does not write the question if it was not written yet', async () => {
    const panel = mountConsole({ screen: 'loading' })
    const { names, controller } = ask(true)

    await vi.advanceTimersByTimeAsync(250)
    controller.abort()
    panel.setScreen('chat')
    await vi.advanceTimersByTimeAsync(1_000)

    expect(names()).toEqual(['opening'])
    expect(panel.input()?.value).toBe('')
  })

  it('when another answer is being written (the box is readOnly), waits for it to finish and then writes', async () => {
    const panel = mountConsole()

    panel.rail.click()

    const input = panel.input() as HTMLTextAreaElement

    input.readOnly = true

    const { names } = ask(false)

    await vi.advanceTimersByTimeAsync(500)
    expect(input.value).toBe('')
    expect(names()).toEqual(['opening'])

    input.readOnly = false
    await vi.advanceTimersByTimeAsync(250)
    expect(input.value).toBe(PROMPT)
    expect(names()).toEqual(['opening', 'typed'])
  })
})

describe('askConsoleGemini: the answer before the console is finished', () => {
  it('answering when the text of the answer stays the same for 1 second even though the box is locked (while suggested questions are made), again when the text changes, and answered when the box is unlocked', async () => {
    const panel = mountConsole()
    const { phases, names } = ask(true)

    await vi.advanceTimersByTimeAsync(500)
    expect(panel.input()?.readOnly).toBe(true)

    panel.addMessage('is-system', 'Recently')

    const response = document.querySelector('.helios-message.is-system .helios-response p') as HTMLElement

    // Being written: nothing is reported while the text keeps changing.
    await vi.advanceTimersByTimeAsync(500)
    response.textContent = 'Recently updated'
    await vi.advanceTimersByTimeAsync(750)
    expect(names()).toEqual(['opening', 'typed', 'waiting'])

    await vi.advanceTimersByTimeAsync(500)
    expect(phases.at(-1)).toEqual({ phase: 'answering', text: 'Recently updated' })

    // The same text only once.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(phases.filter((phase) => phase.phase === 'answering')).toHaveLength(1)

    response.textContent = 'Recently updated query'
    await vi.advanceTimersByTimeAsync(1_250)
    expect(phases.at(-1)).toEqual({ phase: 'answering', text: 'Recently updated query' })

    ;(panel.input() as HTMLTextAreaElement).readOnly = false
    await vi.advanceTimersByTimeAsync(250)
    expect(names()).toEqual(['opening', 'typed', 'waiting', 'answering', 'answering', 'answered'])
    expect(phases.at(-1)).toEqual({ phase: 'answered', text: 'Recently updated query' })
  })

  it('closed when the panel is closed while locked', async () => {
    const panel = mountConsole()
    const { names } = ask(true)

    await vi.advanceTimersByTimeAsync(500)
    panel.addMessage('is-system', 'Recently updated')
    await vi.advanceTimersByTimeAsync(1_250)
    panel.close()
    await vi.advanceTimersByTimeAsync(250)

    expect(names()).toEqual(['opening', 'typed', 'waiting', 'answering', 'closed'])
  })
})

describe('closeGeminiPanel: the close button in the header', () => {
  it('closes an open panel, and returns false when it is closed or has no button (the console has changed)', () => {
    const panel = mountConsole()

    expect(closeGeminiPanel()).toBe(false)

    panel.rail.click()
    expect(closeGeminiPanel()).toBe(true)
    expect(geminiPanelView()).toBe('closed')

    panel.rail.click()
    document.querySelector('.sidebar-header')?.remove()
    expect(closeGeminiPanel()).toBe(false)
    expect(geminiPanelView()).toBe('chat')
  })
})

describe('findGeminiAnswer: only the answer to our question', () => {
  it('the answer to the same question from before we wrote ours is not ours', () => {
    const panel = mountConsole()

    panel.rail.click()
    panel.addMessage('is-user', PROMPT)
    panel.addMessage('is-system', 'earlier answer')

    const seen = snapshotGeminiMessages()

    expect(findGeminiAnswer(PROMPT, seen)).toEqual({ status: 'none' })

    panel.addMessage('is-user', PROMPT)
    expect(findGeminiAnswer(PROMPT, seen)).toEqual({ status: 'answering', text: '' })

    panel.addMessage('is-system', 'new answer')
    expect(findGeminiAnswer(PROMPT, seen)).toEqual({ status: 'done', text: 'new answer' })
  })

  it('a question the user edited before sending is not ours, while the shape Markdown gives it (a list) does not matter', () => {
    const panel = mountConsole()

    panel.rail.click()

    const seen = snapshotGeminiMessages()

    panel.addMessage('is-user', 'Name this query.\n\n- sort: price ascending')
    panel.addMessage('is-system', 'Price ascending')
    expect(findGeminiAnswer(PROMPT, seen)).toEqual({ status: 'none' })

    // The same question, with `- ` drawn as a list by the console.
    panel.addMessage('is-user', PROMPT)
    panel.addMessage('is-system', 'Newest first\n\n- an extra remark')
    expect(findGeminiAnswer(PROMPT, seen)).toEqual({ status: 'done', text: 'Newest first\nan extra remark' })
  })

  it('answering and the text so far while it is being answered', () => {
    const panel = mountConsole()

    panel.rail.click()

    const seen = snapshotGeminiMessages()

    panel.addMessage('is-user', PROMPT)
    panel.addMessage('is-system', 'being written')
    ;(panel.input() as HTMLTextAreaElement).readOnly = true
    expect(findGeminiAnswer(PROMPT, seen)).toEqual({ status: 'answering', text: 'being written' })
  })
})
