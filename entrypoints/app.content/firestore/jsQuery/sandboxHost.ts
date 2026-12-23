import type { HostToSandbox, SandboxToHost } from './protocol'
import { SANDBOX_CONNECT } from './protocol'

// Puts the script sandbox page into the console tab and connects a port to it (2026-12-16, stage 1). The sandbox is the
// extension's `jsquery/jsquery.html` (manifest `sandbox.pages`: opaque origin, no extension APIs). Three things keep
// scripts of the console page from seeing this conversation.
//  - The iframe is inside a closed shadow root, so the page cannot read its address (the nonce).
//  - One end of a `MessageChannel` is transferred directly to the iframe's window, and a transferred port goes to that
//    window only. The content script listens only on the end that remains.
//  - The sandbox accepts only the first port that carries the same nonce as the part after `#` in the iframe's address
//    (scripts/jsquery/sandbox.ts).
// It is created on the first call and reused after that. If the host has been removed from the document, it is created
// again. A dead iframe process (user code used up all the memory) cannot be detected here: the host stays attached and
// the port does not close. runner.ts notices that no answer comes and discards it with `dropSandbox`.

export type SandboxConnection = {
  send(message: HostToSandbox): void
  /** Listens to what the sandbox sends. Calling the returned function stops listening. */
  listen(listener: (message: SandboxToHost) => void): () => void
}

/**
 * How long to wait for the port to connect. Beyond that it is a failure: the extension changed (an update) or the
 * console blocked the iframe.
 */
const CONNECT_TIMEOUT_MS = 10_000

let current: { host: HTMLElement; connection: Promise<SandboxConnection> } | null = null

export function connectSandbox(): Promise<SandboxConnection> {
  if (current?.host.isConnected) {
    return current.connection
  }

  const host = document.createElement('div')

  host.style.display = 'none'
  host.setAttribute('aria-hidden', 'true')

  const connection = open(host)

  current = { host, connection }
  connection.catch(() => {
    if (current?.host === host) {
      host.remove()
      current = null
    }
  })

  return connection
}

/** Discards the current sandbox. The Worker inside it dies with it. The next `connectSandbox` creates a new one. */
export function dropSandbox(): void {
  current?.host.remove()
  current = null
}

function open(host: HTMLElement): Promise<SandboxConnection> {
  return new Promise((resolve, reject) => {
    const root = host.attachShadow({ mode: 'closed' })
    const iframe = document.createElement('iframe')
    const nonce = randomNonce()
    const channel = new MessageChannel()
    const listeners = new Set<(message: SandboxToHost) => void>()
    const timer = setTimeout(() => reject(new Error('jsquery sandbox did not answer')), CONNECT_TIMEOUT_MS)

    channel.port1.onmessage = (event) => {
      const message = event.data as SandboxToHost

      if (message?.type === 'ready') {
        clearTimeout(timer)
        resolve({
          send: (outgoing) => channel.port1.postMessage(outgoing),
          listen: (listener) => {
            listeners.add(listener)

            return () => {
              listeners.delete(listener)
            }
          },
        })
        return
      }

      for (const listener of listeners) {
        try {
          listener(message)
        } catch (e) {
          console.log(e)
        }
      }
    }

    iframe.addEventListener(
      'load',
      () => {
        // INFO: The sandbox's origin is `null`, so targetOrigin cannot be narrowed. The receiver checks the nonce
        // instead.
        iframe.contentWindow?.postMessage({ type: SANDBOX_CONNECT, nonce }, '*', [channel.port2])
      },
      { once: true },
    )
    iframe.src = `${browser.runtime.getURL('/jsquery/jsquery.html' as any)}#${nonce}`
    root.append(iframe)
    document.documentElement.append(host)
  })
}

function randomNonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
