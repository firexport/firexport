import { useCallback, useEffect, useState } from 'react'

import { getMessages } from '../../../utils/i18n/current'
import { NO_VALUE_FORMAT_PROPS } from '../../../utils/exportOptions'
import { readAccountUserId } from '../firestore/identity'
import { databaseIdOfConsoleUrl, exportToTextFile, firestoreConfigFileName } from '../firestore/util'
import { consoleHref } from '../consoleLocation'
import { langProps } from '../i18n'
import { readRulesEditorText, readRulesPresence } from './editorText'
import type { RulesPresence } from './editorText'
import type { GatedLicense } from '../../../utils'
import { liveLicense, useLicenseGate } from '../licenseGate'
import { allowInProject, hasAllFeatures } from '../plan/projectPlan'
import { alertFailure } from '../reportFailure'
import { showExportNewsToast } from '../newsToast'

/**
 * The `screen` of analytics events: Firestore > Rules (2026-09-30). **It is a contract from the moment it ships**
 * (docs/analytics.md).
 */
export const FIRESTORE_RULES_SCREEN = 'firestore_rules'

/**
 * The export of Firestore > Rules (2026-09-30). **Free for everyone**: plans are split only when the data on screen and
 * the network data differ, and measuring showed that the editor's text is identical to the byte to the ruleset source
 * from the network (up to 172 lines). So basic and advanced give the same file, and it is read **from the screen (the
 * editor)** without widening the bridge (rules/editorText.ts).
 *
 * - The file is `firestore.rules` (`firestore.<id>.rules` for a named database), exactly the source that the firebase
 *   CLI reads. No BOM or line break is added (`exportToTextFile` of util.ts).
 * - It finishes at once, without turning pages and without requests. So there is no progress card, no cancel and no
 *   running flag (module state).
 * - The plan is used only for `plan` in the event. Only what is stored is read, with `requestGetLicense()`; the
 *   LemonSqueezy validation is not called (the same reason as for copying in the Panel view and the Authentication
 *   card: this screen is not a paid feature).
 * - **Events do not carry the text of the rules**: rules can contain emails, UIDs and collection names. They carry only
 *   the line count and the outcome, and the failure reasons are a closed set (`failureReasonOf`).
 * - Nothing is written to the read meter or storage.
 */
export function useFirestoreRulesApp() {
  const [license, setLicense] = useState<GatedLicense | null | undefined>()

  useEffect(() => {
    ;(async () => {
      // INFO: Reads only the stored license (no validation, see the header comment). If it cannot be read, it is basic:
      // this does not copy the known bug of the Firestore bootstrap (with an `{ error }` envelope the button never
      // appears).
      let stored: GatedLicense | null = null

      try {
        stored = await requestGetLicense()
      } catch (e) {
        console.log(e)
      }

      setLicense(stored)
    })()
  }, [])

  // INFO: This screen does not depend on the plan, but `plan` in the event has to follow the same gate as on other
  // screens: when the pass ends, it is basic (licenseGate.ts).
  useLicenseGate(license, setLicense)

  const onExport = useCallback(() => {
    if (license === undefined) {
      return
    }

    // INFO: Active project (2026-12-13, plan/projectPlan.ts): when a Free user clicks in another project, the pricing
    // dialog opens.
    if (!allowInProject('export')) {
      return
    }

    const live = liveLicense(license)

    // INFO: The file is the same on every plan. `plan` in the event is decided as on other screens: whether this
    // project has all features (2026-12-13).
    exportFirestoreRules(live, live !== null || hasAllFeatures())
  }, [license])

  return {
    license,
    setLicense,
    onExport,
  }
}

function exportFirestoreRules(license: GatedLicense | null, full: boolean): void {
  const plan: 'basic' | 'advanced' = full ? 'advanced' : 'basic'

  // INFO: Read at the very start, because failure events carry it too. It is the email of the console **operator**
  // (read only from the meta tag), not an email written in the rules.
  const accountEmail = readAccountUserId()
  const startTime = Date.now()

  const trackExport = (outcome: { [key: string]: any }) => {
    requestTrack(
      'export',
      {
        plan,
        screen: FIRESTORE_RULES_SCREEN,
        format: 'rules',
        ...licenseProps(license),
        isTrial: false,
        ...langProps(),
        stream: false,
        // INFO: What was applied to this file. The export options have no meaning for a rules file.
        csv_flatten: false,
        json_layout: null,
        csv_delimiter: null,
        document_path: false,
        document_times: false,
        ...NO_VALUE_FORMAT_PROPS,
        json_types: false,
        duration: (Date.now() - startTime) / 1000,
        ...outcome,
      },
      accountEmail,
    ).catch((e) => console.log(e))
  }

  try {
    // INFO: The database in the file name is read from the URL (consoleLocation; the onboarding demo replaced that
    // module until 2026-11-23). The gate attaches only on a rules URL, so if it is missing here, the URL changed in the
    // meantime.
    const databaseId = databaseIdOfConsoleUrl(new URL(consoleHref()))

    if (databaseId === null) {
      throw new Error('no database in the console URL')
    }

    const read = readRulesEditorText()

    if (!read.ok) {
      trackExport({ success: false, failure_reason: read.reason === 'partial' ? 'partial_editor' : 'no_editor' })
      alert(getMessages().rulesExport.unreadable)
      return
    }

    // INFO: Rules that are only whitespace have nothing to export either, the same criterion that disables Export
    // (readRulesPresence of editorText.ts).
    if (read.text.trim() === '') {
      trackExport({ success: false, failure_reason: 'no_rows' })
      alert(getMessages().rulesExport.noRules)
      return
    }

    exportToTextFile(read.text, firestoreConfigFileName(databaseId, 'rules'))

    trackExport({ success: true, count_lines: read.text.split('\n').length })
    // The export is done. If there is unseen news, one line appears (2026-12-13, newsToast.tsx). If not, nothing does.
    showExportNewsToast()
  } catch (e) {
    console.log(e)
    trackExport({ success: false, failure_reason: failureReasonOf(e) })
    alertFailure(getMessages().alert.failed, 'Firestore, rules or indexes', 'Export', e)
  }
}

/**
 * How often the editor is read again: the same value as for the Authentication table and the Firestore result
 * (useResultPresence).
 */
const PRESENCE_INTERVAL_MS = 500

/**
 * Whether the rules editor has text (readRulesPresence of editorText.ts). When the user edits or switches the version,
 * the console renders again without any signal, so it is read again.
 */
export function useFirestoreRulesPresence(): RulesPresence {
  const [presence, setPresence] = useState(() => readRulesPresence())

  useEffect(() => {
    const read = () => {
      setPresence(readRulesPresence())
    }

    read()

    const timer = setInterval(read, PRESENCE_INTERVAL_MS)

    return () => {
      clearInterval(timer)
    }
  }, [])

  return presence
}

/**
 * The fixed messages we throw, which this screen's export may send as they are as a failure reason. The patterns match
 * the whole text, so no other text can be sent.
 */
const KNOWN_FAILURES = [/^no database in the console URL$/]

/**
 * @internal Exported only for tests.
 *
 * This screen's `failure_reason`: **a closed set** (the same rule as in Authentication). For our fixed message it is
 * `Error: no database in the console URL`; for anything else only the name of the exception (`TypeError`), `Error` if
 * the name does not look like a word, and `unknown` if it is not an Error. Neither the message nor `String(e)` is sent
 * (they could quote the text of the rules). `no_rows`, `no_editor` and `partial_editor` are sent separately by the
 * callers.
 */
export function failureReasonOf(e: unknown): string {
  if (!(e instanceof Error)) {
    return 'unknown'
  }

  const name = /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error'

  return KNOWN_FAILURES.some((pattern) => pattern.test(e.message)) ? `${name}: ${e.message}` : name
}
