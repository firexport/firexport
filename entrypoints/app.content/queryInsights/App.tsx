import { useMessages } from '../../../utils/i18n/current'
import { ExportButton } from '../ui/ExportButton'
import type { ExportMenuItem } from '../ui/ExportButton'
import { ExportProgress } from '../ui/ExportProgress'
import { UpgradeDialogs } from '../ui/UpgradeDialogs'
import { useTopLayer } from '../ui/useTopLayer'
import { useUpgrade } from '../ui/useUpgrade'
import { useFirestoreQueryInsightsApp, useFirestoreQueryInsightsPresence } from './useApp'

// The app of Firestore > Query insights (2026-11-09). It puts together **the same shared UI** as Indexes and
// Authentication (ExportButton, ExportProgress, UpgradeDialogs) with the state of this screen. The button, menu,
// overlay, progress and upgrade are the same ones, so the look and behavior are the same.
//
// - Menu: `Export to CSV` (`export-csv`) and `Export to JSON` (`export-json`), and below them `🚀 Upgrade` (`upgrade`)
//   for basic or the plan line for advanced. The left half is CSV (the same as Authentication). The plan decides the
//   file: basic is the table on screen, advanced is the response received (the header comment of useApp.tsx).
// - If there are no queries in that period (no rows), the left half and the file items are disabled, with
//   `queryInsightsExport.noQueries` as the reason.
// - There is no `Settings` (it does not follow the export settings, the same as indexes and rules).
//
// `ui_view` (`export_button`, `export_menu`, `pricing_modal`, `license_modal`) is **the same event as on the other
// screens**; `$current_url` (`/query-insights`) tells which screen it was (the rule in the header comment of
// ExportButton).
export function FirestoreQueryInsightsApp() {
  const t = useMessages()
  const { license, setLicense, isExporting, progress, cancel, onExport } = useFirestoreQueryInsightsApp()

  const upgrade = useUpgrade({ onActivated: setLicense })
  const backgroundRef = useTopLayer(isExporting)
  const isEmpty = useFirestoreQueryInsightsPresence() === 'empty'

  const menu: ExportMenuItem[] = [
    {
      key: 'export-csv',
      label: t.export.toCsv,
      disabled: isEmpty,
      onClick: () => {
        onExport({ format: 'csv' })
      },
    },
    {
      key: 'export-json',
      label: t.export.toJson,
      disabled: isEmpty,
      onClick: () => {
        onExport({ format: 'json' })
      },
    },
    license
      ? { key: 'plan', label: t.export.plan, plan: true, startsGroup: true }
      : {
          key: 'upgrade',
          label: t.export.upgrade,
          startsGroup: true,
          onClick: () => {
            upgrade.open('export_menu')
          },
        },
  ]

  return (
    <>
      {license !== undefined ? (
        <ExportButton
          title={t.export.poweredBy(license !== null)}
          label={t.export.label}
          onClick={() => {
            onExport({ format: 'csv' })
          }}
          disabledReason={isEmpty ? t.queryInsightsExport.noQueries : undefined}
          menu={menu}
        />
      ) : null}

      {/* The overlay that covers the screen during an export, the same one as on the other screens
          (`.background.active`, the loader, the progress card). It is on only while a basic export runs. */}
      <div ref={backgroundRef} popover="manual" className={`background ${isExporting ? 'active' : ''}`}>
        <div className="loader" />
        {progress ? (
          <ExportProgress progress={progress} onCancel={cancel} note={t.queryInsightsExport.progressNote} />
        ) : null}
      </div>

      <UpgradeDialogs {...upgrade} />
    </>
  )
}
