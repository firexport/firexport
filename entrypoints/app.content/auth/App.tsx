import { useMessages } from '../../../utils/i18n/current'
import type { Messages } from '../../../utils/i18n/messages/en'
import { hasAppliedAuthValueFormats } from '../../../utils/exportOptions'
import type { ExportOptions } from '../../../utils/exportOptions'
import { useFeatureOn } from '../../../utils/featureSwitchStore'
import { ExportButton } from '../ui/ExportButton'
import type { ExportMenuPlan } from '../ui/ExportButton'
import { ExportProgress } from '../ui/ExportProgress'
import { ExportSettingsDialog } from '../ui/ExportSettingsDialog'
import { fileSettingTags } from '../ui/exportSettingTags'
import { UpgradeDialogs } from '../ui/UpgradeDialogs'
import { useTopLayer } from '../ui/useTopLayer'
import { useUpgrade } from '../ui/useUpgrade'
import { AuthTableTools } from './table/AuthTableTools'
import { useAuthUsersApp, useAuthUsersPresence } from './useApp'
import { hasAllFeatures, useProjectPlan } from '../plan/projectPlan'

// The app of Authentication > Users (2026-09-29). It puts together **the same shared UI** as the app of the Firestore
// query views (firestore/App.tsx) with the state of this screen: the button, menu, overlay, progress and upgrade are
// the same, so they look and work the same.
//
// After Export come the two buttons of the table: 'Columns' and the wide view (2026-12-10, table/AuthTableTools.tsx).
// They share Export's host, so there is no separate search for their place in the row.
//
// What differs:
// - **Only four export settings apply** (2026-10-10): the three of the file tab (flatten, CSV delimiter, JSON format)
//   and the timestamp format of the values tab (advanced only). So the tags appear only for those four (`authTagsFor`).
//   `Settings` in the menu opens **the same dialog** as Firestore: there is one set of settings per device, so it is
//   not split up by screen (the path and times in the columns tab, the reference format, and the type-preserving JSON
//   that came in on 2026-10-14 as the fourth of the file tab do not change the files of this screen). Before 2026-10-10
//   there was neither `Settings` nor tags. The items' `data-item` names are the same (`export-csv`, `export-json`,
//   `settings`, `upgrade`).
// - **There is no card after an export (ExportNotice).** The kinds and wording of that card are about Firestore values.
// - The sentence about reads in the progress card is this screen's own: going to another page makes the console query
//   the users again (these are not Firestore reads).
// - When the table has no users (an empty search result), Export is disabled, with the reason `authExport.noUsers`.
//
// `ui_view` (`export_button`, `export_menu`, `pricing_modal`, `license_modal`) are **exactly the same events** as in
// Firestore: `$current_url` (`/authentication/users`) tells which screen it was (the rule in the header comment of
// ExportButton), so they do not send `screen`.
//
// With Export turned off (2026-12-20, utils/featureSwitches.ts), only the table buttons remain, and each of the two
// looks at its own switch (AuthTableTools.tsx).
export function AuthUsersApp() {
  return useFeatureOn('auth/users/export') ? <AuthUsersExport /> : <AuthTableTools />
}

/** The Export button with its overlay and dialogs. The table buttons come right after Export. */
function AuthUsersExport() {
  const t = useMessages()
  const { license, setLicense, isExporting, progress, cancel, onExport, options, saveOptions } = useAuthUsersApp()

  const upgrade = useUpgrade({ onActivated: setLicense })
  const backgroundRef = useTopLayer(isExporting)
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const isEmpty = useAuthUsersPresence() === 'empty'
  // INFO: The plan that the tags and the settings dialog refer to is that of this project (2026-12-13: Free also has
  // every feature in the active project, plan/projectPlan.ts).
  const projectPlan = useProjectPlan()
  const plan = license || hasAllFeatures(projectPlan) ? 'advanced' : 'basic'

  return (
    <>
      {license !== undefined ? (
        <ExportButton
          title={t.export.poweredBy(license !== null)}
          label={t.export.label}
          onClick={() => {
            onExport({ format: 'csv' })
          }}
          disabledReason={isEmpty ? t.authExport.noUsers : undefined}
          menu={[
            {
              key: 'export-csv',
              label: t.export.toCsv,
              tags: authTagsFor(t, options, 'csv', plan),
              disabled: isEmpty,
              onClick: () => {
                onExport({ format: 'csv' })
              },
            },
            {
              key: 'export-json',
              label: t.export.toJson,
              tags: authTagsFor(t, options, 'json', plan),
              disabled: isEmpty,
              onClick: () => {
                onExport({ format: 'json' })
              },
            },
            {
              key: 'settings',
              label: t.export.settings,
              startsGroup: true,
              onClick: () => {
                setIsSettingsOpen(true)
              },
            },
            ...(license
              ? [{ key: 'plan', label: t.export.plan, plan: true } satisfies ExportMenuPlan]
              : [
                  {
                    key: 'upgrade',
                    label: t.export.upgrade,
                    onClick: () => {
                      upgrade.open('export_menu')
                    },
                  },
                ]),
          ]}
        />
      ) : null}

      <AuthTableTools />

      {/* The overlay that covers the screen during an export: the same as in the Firestore app
          (`.background.active`, loader, progress card). */}
      <div ref={backgroundRef} popover="manual" className={`background ${isExporting ? 'active' : ''}`}>
        <div className="loader" />
        {progress ? <ExportProgress progress={progress} onCancel={cancel} note={t.authExport.progressNote} /> : null}
      </div>

      <UpgradeDialogs {...upgrade} />

      <ExportSettingsDialog
        isOpen={isSettingsOpen}
        plan={plan}
        options={options}
        onSave={saveOptions}
        onClose={() => {
          setIsSettingsOpen(false)
        }}
      />
    </>
  )
}

/**
 * Tags of the settings that **actually apply** to the item's file (the same rule as `tagsFor` in Firestore: a tag marks
 * that 'this item gives a different file'). The three of the file tab (ui/exportSettingTags.ts) plus `Formats`
 * (`data-option="valueFormats"`), the latter only when the timestamp format that will apply on this plan is not the
 * default (`hasAppliedAuthValueFormats` in utils/exportOptions.ts: never on basic, and not when only the reference
 * format was changed). This screen has no tags for paths, times and hidden columns.
 */
function authTagsFor(t: Messages, options: ExportOptions, format: 'csv' | 'json', plan: 'basic' | 'advanced') {
  const tags = fileSettingTags(t, options, format)

  if (hasAppliedAuthValueFormats(options, plan)) {
    tags.push({ key: 'valueFormats', label: t.exportOptions.valueFormats.tag })
  }

  return tags
}
