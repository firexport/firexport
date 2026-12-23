import { useMessages } from '../../../utils/i18n/current'
import { ExportButton } from '../ui/ExportButton'
import type { ExportMenuItem } from '../ui/ExportButton'
import { ExportProgress } from '../ui/ExportProgress'
import { UpgradeDialogs } from '../ui/UpgradeDialogs'
import { useTopLayer } from '../ui/useTopLayer'
import { useUpgrade } from '../ui/useUpgrade'
import { TableFileNotice } from './TableFileNotice'
import { useFirestoreIndexesApp, useFirestoreIndexesPresence } from './useApp'
import { hasAllFeatures, useProjectPlan } from '../plan/projectPlan'

// The app of Firestore > Indexes (2026-09-30). It puts together **the same shared UI** as the Firestore query view and
// Authentication (ExportButton, ExportProgress, UpgradeDialogs) with the state of this screen. The button, menu,
// overlay, progress and upgrade are the same ones, so the look and behavior are the same.
//
// **There is one file per plan** (decided 2026-09-30, leaving out CSV; see the header comment of useApp.tsx: the table
// on screen and the response the console received differ, so the plans split):
// - basic: `Export to JSON` (`export-json`, all pages of the table on screen) and `🚀 Upgrade` (`upgrade`). The left
//   half is that JSON too.
// - advanced: only `Export to firestore.indexes.json` (`export-indexes-json`). The left half is that file too.
//
// If the table on screen is empty, the left half and the file item are disabled, with `indexesExport.noIndexes` as the
// reason (the card of the empty state has no action row, so Export itself is not attached there, see
// checkAndRender.tsx; this one is for when there is a table but no rows). There is no `Settings` (the export settings
// belong to Firestore documents).
//
// **Right after a basic export a notice appears** (`aside`, TableFileNotice.tsx; decided the same day). It says that
// the file is a copy of the console's table and cannot be used with `firebase deploy`, and that the deployable
// `firestore.indexes.json` comes from Advanced. It works the same way as the card after a Firestore export (a card when
// hovering the mark, "Hide until next export", gone when the next export starts); only the wording is its own. It
// appears on both the manual and automatic screens and does not appear for advanced. The button of the card opens the
// pricing dialog as `export_notice` (an existing value, so there is no new analytics value).
//
// `ui_view` (`export_button`, `export_menu`, `export_notice`, `pricing_modal`, `license_modal`) is **the same event as
// on the other screens**; `$current_url` (`/indexes`) tells which screen it was (the rule in the header comment of
// ExportButton).
export function FirestoreIndexesApp() {
  const t = useMessages()
  const { license, setLicense, isExporting, progress, cancel, onExport, tableFileExport } = useFirestoreIndexesApp()

  const upgrade = useUpgrade({ onActivated: setLicense })
  const backgroundRef = useTopLayer(isExporting)
  const isEmpty = useFirestoreIndexesPresence() === 'empty'

  // INFO: The plan of this project decides the file (2026-12-13: free users also get `firestore.indexes.json` in the
  // active project, plan/projectPlan.ts). The line below it is decided by the license: with Pro it is the plan line,
  // otherwise the upgrade (all projects).
  const projectPlan = useProjectPlan()
  const full = license || hasAllFeatures(projectPlan)
  const fileItem: ExportMenuItem = full
    ? { key: 'export-indexes-json', label: t.indexesExport.toIndexesJson, disabled: isEmpty, onClick: onExport }
    : { key: 'export-json', label: t.export.toJson, disabled: isEmpty, onClick: onExport }
  const menu: ExportMenuItem[] = license
    ? [fileItem, { key: 'plan', label: t.export.plan, plan: true, startsGroup: true }]
    : [
        fileItem,
        {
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
          onClick={onExport}
          disabledReason={isEmpty ? t.indexesExport.noIndexes : undefined}
          menu={menu}
          aside={
            // INFO: Does not appear for advanced. `tableFileExport` is set only after a basic export succeeds, but it
            // is blocked here too, so that "this file can't be deployed, go Advanced" does not stay for someone who
            // activated a license after that.
            <TableFileNotice
              exportKey={full ? null : tableFileExport}
              onUpgrade={() => {
                upgrade.open('export_notice')
              }}
            />
          }
        />
      ) : null}

      {/* The overlay that covers the screen during an export, the same one as in the Firestore app
          (`.background.active`, the loader, the progress card). It is on only while a basic export runs. */}
      <div ref={backgroundRef} popover="manual" className={`background ${isExporting ? 'active' : ''}`}>
        <div className="loader" />
        {progress ? <ExportProgress progress={progress} onCancel={cancel} note={t.indexesExport.progressNote} /> : null}
      </div>

      <UpgradeDialogs {...upgrade} />
    </>
  )
}
