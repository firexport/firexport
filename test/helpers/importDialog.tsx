import { act } from 'react'
import { vi } from 'vitest'
import type { Mock } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'

import { flushAsync } from './firestoreApp'

// Test harness for the import dialog inside the console (entrypoints/app.content/import/, 2026-10-12). It is a helper:
// vitest only collects *.test.*. The Firestore import (test/firestoreImport.render.test.tsx) and the Authentication
// import share it.
//
// Requirements:
// - The happy-dom environment (`@vitest-environment happy-dom` on the first line of the file that uses it).
// - Replace createShadowRootUi with a fake through `vi.mock('wxt/utils/content-script-ui/shadow-root', …)` and set
//   `fakeShadowRootUi` as its implementation. It hands over a plain `div` as shadowBody instead of a closed shadow
//   root, so a test can find what is inside with `document.querySelector`. The options it received (`mode` and so on)
//   are kept as they are.
// - Swap `isUserGesture` through `vi.mock('…/ui/userGesture', …)`, because events in happy-dom are always
//   `isTrusted: false`.

export type Sent = { type: string; data?: any }

/**
 * The answer to one message: `{ data }` or `{ error: { name, message } }`. If it is a Promise, the answer comes after
 * it settles (to hold the sending state).
 */
export type Answer = (data: any) => unknown

/**
 * Stands in for the background with a single fakeBrowser listener. It records every message sent (track included). A
 * type without an answer gets `{ data: null }`. fake-browser only delivers an answer when the listener calls
 * `sendResponse` and returns true (the pitfall described in test/helpers/firestoreApp.tsx).
 */
export function stubImportBackground(answers: Record<string, Answer> = {}): Sent[] {
  const sent: Sent[] = []

  fakeBrowser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    sent.push({ type: message?.type, data: message?.data })

    const answer = answers[message?.type]

    Promise.resolve()
      .then(() => (answer ? answer(message?.data) : { data: null }))
      .then(
        (response) => {
          sendResponse(response)
        },
        (e) => {
          sendResponse({ error: { name: 'Error', message: String(e) } })
        },
      )

    return true
  })

  return sent
}

/**
 * The answer to `googleConnections`: one account and the scopes it was granted. If `available` is false, there is no
 * connection.
 */
export function connectedAs(account: string, scopes: string[], available = true): Answer {
  return () => ({
    data: { available, connections: available ? [{ account, scopes, expiresAt: 1 }] : [] },
  })
}

/**
 * The connection of the signed-in account (2026-11-06, `signedIn`). Since the evening of the same day the dialog's
 * button is [Allow access] whether or not the user is signed in.
 */
export function signedInAs(account: string, scopes: string[]): Answer {
  return () => ({
    data: { available: true, connections: [{ account, scopes, expiresAt: 1, signedIn: true }] },
  })
}

export type FakeShadow = {
  name: string
  options: any
  shadowHost: HTMLElement
  mount: Mock<() => void>
  remove: Mock<() => void>
}

/**
 * Installs the fake implementation of createShadowRootUi. Like WXT, mount attaches the host to the anchor (`append`:
 * 'last', 'after' or 'first') and calls onMount; if the anchor is `'body'`, that is the end of `<body>`. remove calls
 * onRemove and then detaches the host. Returns what was created, in order. The gate tests pass `callOnMount: false` to
 * check only the position without rendering (what is rendered is covered by the render tests).
 */
export function fakeShadowRootUi(createShadowRootUi: Mock, { callOnMount = true } = {}): FakeShadow[] {
  const shadows: FakeShadow[] = []

  createShadowRootUi.mockImplementation(async (_ctx: unknown, options: any) => {
    const shadowHost = document.createElement(options.name)
    const shadowBody = document.createElement('div')
    let mounted: unknown

    shadowHost.append(shadowBody)

    const shadow: FakeShadow = {
      name: options.name,
      options,
      shadowHost,
      mount: vi.fn(() => {
        const anchor =
          typeof options.anchor === 'function'
            ? options.anchor()
            : typeof options.anchor === 'string'
              ? document.querySelector(options.anchor)
              : options.anchor

        if (!(anchor instanceof Element)) {
          throw new Error('Failed to mount content script UI: could not find anchor element')
        }

        if (options.append === 'after') {
          anchor.after(shadowHost)
        } else if (options.append === 'first') {
          anchor.prepend(shadowHost)
        } else {
          anchor.append(shadowHost)
        }

        mounted = callOnMount ? options.onMount?.(shadowBody, undefined, shadowHost) : undefined
      }),
      remove: vi.fn(() => {
        if (callOnMount) {
          options.onRemove?.(mounted)
        }

        shadowHost.remove()
      }),
    }

    shadows.push(shadow)

    return shadow
  })

  return shadows
}

export function query<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const found = root.querySelector<T>(selector)

  if (!found) {
    throw new Error(`no element for ${selector}`)
  }

  return found
}

export function buttonWithText(text: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((button) => button.textContent?.trim() === text)

  if (!found) {
    throw new Error(`no button with text ${text}`)
  }

  return found
}

export async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })

  await flushAsync(2)
}

/** One keydown. Returns whether the default action was prevented. */
export async function pressKey(element: Element, key: string): Promise<boolean> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })

  await act(async () => {
    element.dispatchEvent(event)
  })

  await flushAsync(1)

  return event.defaultPrevented
}

/**
 * Puts a file into the file field and fires change (as if the user had picked it; the mock decides `isUserGesture`).
 */
export async function chooseFile(name: string, text: string, root: ParentNode = document) {
  const input = query<HTMLInputElement>('input[type="file"]', root)

  Object.defineProperty(input, 'files', { value: [new File([text], name)], configurable: true })

  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })

  await flushAsync(3)
}

/**
 * Puts text into a field and fires input. Works for both the single-line field and the multi-line field (pasted text,
 * 2026-10-13).
 */
export async function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set

  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/**
 * Fires one drag event (`dragover`, `drop` …). happy-dom has no `dataTransfer` on `DragEvent`, so an imitation is
 * attached. The event is composed, like a real drag event. Returns whether the default action was prevented and the
 * final `dropEffect`.
 */
export async function dispatchDrag(
  target: Element,
  type: string,
  files: File[] = [],
): Promise<{ prevented: boolean; dropEffect: string }> {
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true })
  const dataTransfer = { dropEffect: 'copy', files, types: files.length > 0 ? ['Files'] : [] }

  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })

  await act(async () => {
    target.dispatchEvent(event)
  })

  await flushAsync(3)

  return { prevented: event.defaultPrevented, dropEffect: dataTransfer.dropEffect }
}

/**
 * Switches to the paste route, enters the text and presses 'Read' (as if the user had done it; the mock decides
 * `isUserGesture`).
 */
export async function pasteText(text: string, readLabel = 'Read', root: ParentNode = document) {
  const toText = [...root.querySelectorAll<HTMLButtonElement>('.import-source-switch button')][1]

  if (!toText) {
    throw new Error('no text switch')
  }

  await click(toText)
  await typeInto(query<HTMLTextAreaElement>('.import-paste-text', root), text)
  await click(buttonWithText(readLabel, root))
  await flushAsync(3)
}

export async function selectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set

  await act(async () => {
    setter?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })

  await flushAsync(1)
}
