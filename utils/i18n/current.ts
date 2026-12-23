import { useSyncExternalStore } from 'react'

import { DEFAULT_LOCALE } from './locale'
import type { Locale } from './locale'
import { messagesFor } from './messages'
import type { Messages } from './messages/en'

// The language being drawn now: one per execution context (the content script of a console tab, the toolbar popup, the
// meter page). Each context decides the value by its own rules and sets it with `setLocale`
// (docs/i18n-language-selection.md, "How the language is chosen"), and components get the message table of that
// language with `useMessages()`. When the value changes (the console changed `<html lang>`), the subscribed components
// render again.
//
// If nobody sets it, it is English. That is the case in tests (`<html lang>` is empty in happy-dom).
//
// Outside of hooks (alert texts, event properties), `getMessages()` and `getLocale()` read the value of that moment.

let current: Locale = DEFAULT_LOCALE

const listeners = new Set<() => void>()

export function getLocale(): Locale {
  return current
}

export function getMessages(): Messages {
  return messagesFor(current)
}

/** Changes the language. Does nothing if the value is the same. */
export function setLocale(locale: Locale): void {
  if (locale === current) {
    return
  }

  current = locale

  for (const listener of listeners) {
    listener()
  }
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale)
}

/** The message table of the current language. Renders again when the language changes. */
export function useMessages(): Messages {
  return messagesFor(useLocale())
}

/** @internal For tests to reset the language. */
export function resetLocale(): void {
  setLocale(DEFAULT_LOCALE)
}
