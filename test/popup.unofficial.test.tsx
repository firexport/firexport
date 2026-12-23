/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import { App } from '../entrypoints/popup/App'
import { flushAsync } from './helpers/firestoreApp'

// This is a regression test. The popup of an unofficial build (utils/officialBuild.ts) sends feedback to the
// repository's issues, instead of the view that sends it to our server.

vi.mock('../utils/officialBuild', () => ({ IS_OFFICIAL_BUILD: false }))

it('Send feedback in the footer is a link to the repository issues', async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  fakeBrowser.runtime.onMessage.addListener((_message: any, _sender: any, sendResponse: any) => {
    sendResponse({ data: null })
    return true
  })

  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)

  act(() => root.render(<App />))
  await flushAsync()

  const link = [...container.querySelectorAll<HTMLAnchorElement>('.links a')].find(
    (a) => a.textContent === 'Send feedback',
  )

  expect(link?.getAttribute('href')).toBe('https://github.com/firexport/firexport/issues')
  expect(link?.target).toBe('_blank')
  expect([...container.querySelectorAll('.links button')].map((b) => b.textContent)).not.toContain('Send feedback')

  await act(async () => root.unmount())
  container.remove()
})
