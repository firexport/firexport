import { useEffect, useState } from 'react'

import { readUserHiddenFields } from './columnSelection'
import { documentById as cache } from './store'
import type { ExportSurface } from './useApp'

/**
 * How often the result table is looked at again, the same as in useResultPresence.ts. It is recomputed only when the
 * table head or the rows have changed.
 */
const USER_HIDDEN_FIELDS_INTERVAL_MS = 500

/**
 * Fields the user turned off in the console's column picker (firestore/columnSelection.ts), for the menu tags. The
 * export does not use this; it reads them again at the moment of the press.
 *
 * When the picker is applied, the page changes or the query runs again, the console redraws the table without telling
 * us, so it is checked at short intervals. It is recomputed (which scrapes one page) **only when the text of the table
 * head or rows has changed**. While the answer is unknown (rows without a cache yet), it is looked at again at every
 * interval until it is known. This runs only in the query builder.
 */
export function useUserHiddenFields(surface: ExportSurface): string[] {
  const [fields, setFields] = useState<string[]>([])

  useEffect(() => {
    if (surface !== 'query-builder') {
      setFields([])
      return
    }

    let signature: string | null = null
    let isKnown = false

    const read = () => {
      const next = tableSignature()

      if (isKnown && next === signature) {
        return
      }

      signature = next

      const hidden = readUserHiddenFields(cache)
      isKnown = hidden !== null

      const value = hidden ?? []
      setFields((previous) =>
        previous.length === value.length && previous.every((field, index) => field === value[index]) ? previous : value,
      )
    }

    read()

    const timer = setInterval(read, USER_HIDDEN_FIELDS_INTERVAL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [surface])

  return fields
}

/**
 * The value that tells whether the table has changed: the address, the text of the head, the number of rows, and the
 * text of the first and last rows. It does not scrape.
 */
function tableSignature(): string {
  const table = document.querySelector('table')

  if (!table) {
    return location.href
  }

  const rows = table.querySelectorAll('tbody tr')

  return [
    location.href,
    table.querySelector('thead')?.textContent ?? '',
    rows.length,
    rows[0]?.textContent ?? '',
    rows[rows.length - 1]?.textContent ?? '',
  ].join('\u0000')
}
