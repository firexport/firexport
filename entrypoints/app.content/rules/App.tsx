import { useMessages } from '../../../utils/i18n/current'
import { ExportButton } from '../ui/ExportButton'
import type { ExportMenuPlan } from '../ui/ExportButton'
import { UpgradeDialogs } from '../ui/UpgradeDialogs'
import { useUpgrade } from '../ui/useUpgrade'
import { useFirestoreRulesApp, useFirestoreRulesPresence } from './useApp'

// The app of Firestore > Rules (2026-09-30). It puts together **the same shared UI** as the Firestore query view and
// Authentication (ExportButton, UpgradeDialogs) with the state of this screen. The button, menu and upgrade are the
// same ones, so the look and behavior are the same.
//
// What differs:
// - **There is one file item**: `Export to firestore.rules` (`data-item` `export-rules`). Rules are not a table, so
//   there is no CSV or JSON. Pressing the left half gives the same file.
// - **It is the same file whatever the plan** (the header comment of useApp.tsx: the text in the editor is the
//   original). The tooltip and the `Upgrade` item (for paying users, the plan line in its place) follow the same rules
//   as the other screens: here too, the only way to a paid plan is `Upgrade` in the more menu.
// - There is no progress card, overlay, Settings or card after the export: it finishes at once, and the export settings
//   and the wording of that card belong to Firestore documents.
// - If the editor is empty (including only whitespace), Export is disabled, with `rulesExport.noRules` as the reason.
//
// `ui_view` (`export_button`, `export_menu`, `pricing_modal`, `license_modal`) is **the same event as on the other
// screens**; `$current_url` (`/security/rules`) tells which screen it was (the rule in the header comment of
// ExportButton).
export function FirestoreRulesApp() {
  const t = useMessages()
  const { license, setLicense, onExport } = useFirestoreRulesApp()

  const upgrade = useUpgrade({ onActivated: setLicense })
  const isEmpty = useFirestoreRulesPresence() === 'empty'

  return (
    <>
      {license !== undefined ? (
        <ExportButton
          title={t.export.poweredBy(license !== null)}
          label={t.export.label}
          onClick={onExport}
          disabledReason={isEmpty ? t.rulesExport.noRules : undefined}
          menu={[
            {
              key: 'export-rules',
              label: t.rulesExport.toFile,
              disabled: isEmpty,
              onClick: onExport,
            },
            ...(license
              ? [{ key: 'plan', label: t.export.plan, plan: true, startsGroup: true } satisfies ExportMenuPlan]
              : [
                  {
                    key: 'upgrade',
                    label: t.export.upgrade,
                    startsGroup: true,
                    onClick: () => {
                      upgrade.open('export_menu')
                    },
                  },
                ]),
          ]}
        />
      ) : null}

      <UpgradeDialogs {...upgrade} />
    </>
  )
}
