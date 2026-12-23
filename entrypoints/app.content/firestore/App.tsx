import { useMessages } from '../../../utils/i18n/current'
import { en } from '../../../utils/i18n/messages/en'
import type { Messages } from '../../../utils/i18n/messages/en'
import { appliedDocumentTimes, appliedJsonTypes, hasAppliedValueFormats } from '../../../utils/exportOptions'
import type { ExportOptions } from '../../../utils/exportOptions'
import { ExportButton } from '../ui/ExportButton'
import type { ExportMenuPlan } from '../ui/ExportButton'
import { ExportNotice } from '../ui/ExportNotice'
import { ExportProgress } from '../ui/ExportProgress'
import { ExportSettingsDialog } from '../ui/ExportSettingsDialog'
import { fileSettingTags } from '../ui/exportSettingTags'
import { UpgradeDialogs } from '../ui/UpgradeDialogs'
import { useTopLayer } from '../ui/useTopLayer'
import { useUpgrade } from '../ui/useUpgrade'
import { hasAllFeatures, useProjectPlan } from '../plan/projectPlan'
import { CutValuesDialog } from './CutValuesDialog'
import { useFirestoreApp } from './useApp'
import type { ExportSurface } from './useApp'
import { usePipelineRunFromCells } from './usePipelineRunFromCells'
import { useResultPresence } from './useResultPresence'
import { useUserHiddenFields } from './useUserHiddenFields'

/**
 * The tooltip of the Export button when it is disabled because the result is empty, in English. The screen follows the
 * console's language, so this is the value only when a test looks at the English screen.
 */
export const NO_RESULTS_REASON = en.export.noResults

// The app of the Firestore query view. It assembles the shared UI (ExportButton, UpgradeDialogs) with the state of this
// surface. Only the labels, tooltips, menu items and the export overlay belong here; the look of the button and the
// upgrade flow live in ui/.
//
// **The texts follow the console's language** (utils/i18n, 2026-09-27, see docs/i18n-language-selection.md). So the
// label text of the more menu is no longer a contract: the Tier 2 harness finds an item by its `data-item`
// (`export-csv`, `export-json`, `settings`, `upgrade`). Export settings that are on (utils/exportOptions.ts) appear as
// tags next to those two items, and they are changed in the dialog that `Settings` opens (the toolbar popup can change
// them too). When a tag is present, Tier 2 refuses without clicking anything, because that harness only checks files
// made with the settings off.
//
// Since 2026-09-24 it also attaches to the query editor of the Enterprise edition (`surface="pipeline"`, the editor
// gate in checkAndRender.tsx). The button, menu and overlay are the same, and only the way the result is obtained
// differs (useApp.tsx).
//
// **Export is disabled when the result is empty** (since 2026-09-25). The left half and `Export to CSV` and
// `Export to JSON` are disabled, while `Settings` and `🚀 Upgrade` stay as they are. The console's table tells whether
// the result is empty (useResultPresence.ts). When that cannot be told, Export stays enabled.
export function FirestoreApp({ surface = 'query-builder' }: { surface?: ExportSurface } = {}) {
  const t = useMessages()
  const { license, setLicense, isExporting, progress, cancel, onExport, exportDiff, options, saveOptions, cutPrompt } =
    useFirestoreApp(surface)

  const upgrade = useUpgrade({ onActivated: setLicense })
  const backgroundRef = useTopLayer(isExporting)
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const isEmpty = useResultPresence(surface) === 'empty'
  // INFO: Fields turned off in the console's column picker (columnSelection.ts). If there are any, both items get a
  // tag. The export reads them again at the moment of the click.
  const hiddenColumns = useUserHiddenFields(surface).length
  // INFO: When the last editor run came from the console's display cells, no JSON with types is produced (2026-12-14,
  // usePipelineRunFromCells.ts). The tag follows that too.
  const isRunFromCells = usePipelineRunFromCells(surface)
  // INFO: The plan that the tags and the settings dialog go by is the plan of this project (2026-12-13: the free plan
  // has every feature in the active project too, plan/projectPlan.ts). The export decides the same way.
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
          disabledReason={isEmpty ? t.export.noResults : undefined}
          menu={[
            {
              key: 'export-csv',
              label: t.export.toCsv,
              tags: tagsFor(t, options, 'csv', plan, hiddenColumns, isRunFromCells),
              disabled: isEmpty,
              onClick: () => {
                onExport({ format: 'csv' })
              },
            },
            {
              key: 'export-json',
              label: t.export.toJson,
              tags: tagsFor(t, options, 'json', plan, hiddenColumns, isRunFromCells),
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
                  // {
                  //   label: 'Try Advanced',
                  //   onClick: () => {
                  //     onExport({ format: 'csv', isTrial: true })
                  //   },
                  // },
                  {
                    key: 'upgrade',
                    label: t.export.upgrade,
                    onClick: () => {
                      upgrade.open('export_menu')
                    },
                  },
                ]),
          ]}
          aside={
            <ExportNotice
              summary={exportDiff}
              onUpgrade={() => {
                upgrade.open('export_notice')
              }}
            />
          }
        />
      ) : null}

      {/* The overlay that covers the screen during an export. Why it goes to the top layer when it opens is
          explained in ui/useTopLayer.ts. The class names `.background.active` are the selector the Tier 2 harness
          looks for as is. The progress card inside was added on 2026-09-23: the loader only said "running", and
          there was no way to stop. */}
      <div ref={backgroundRef} popover="manual" className={`background ${isExporting ? 'active' : ''}`}>
        <div className="loader" />
        {progress ? <ExportProgress progress={progress} onCancel={cancel} /> : null}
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

      {/* The dialog the export shows before it writes a file when the editor result has cut values (2026-12-14,
          CutValuesDialog.tsx). It does not appear in the query builder. */}
      <CutValuesDialog prompt={cutPrompt} />
    </>
  )
}

/**
 * The tags of the settings that **really apply** to a file of that format. Flattening only means something for CSV and
 * the JSON format only for JSON, so `Export to CSV` gets only flattening and path, and `Export to JSON` only the format
 * (Map, JSONL, YAML) and path. Listing every setting that is on would read as if JSON were flattened too. The format
 * tag is the only place that says the item produces something other than an array `.json`, so it does not appear for
 * the default (array). The order is the row order of the settings screen (`EXPORT_SETTING_NAMES`), and `key` is the
 * `data-option`. For the format tag that is the name of the file format and not the stored value
 * (`JSON_LAYOUT_TAG_KEYS` in ui/exportSettingTags.ts; the Tier 2 preflight only counts the tags). The first three
 * (flattening, delimiter, format) were moved out into `fileSettingTags` on 2026-10-10 to share them with the
 * Authentication users screen.
 *
 * **The value formats (2026-10-10) are one tag**, `Formats` (`data-option="valueFormats"`), before the path on both
 * items. One tag for each of the four would overflow the menu. It appears only when a format **that applies in this
 * plan** is not the default (`hasAppliedValueFormats` in utils/exportOptions.ts). If basic has only the timestamp
 * format changed, the file stays the same, so there is no tag.
 *
 * **The CSV delimiter (the same day)** appears only next to `Export to CSV`, as `;` when it is a semicolon
 * (`data-option="csvDelimiter"`), after flattening. **Document times** appear on both items after the path as `Times`
 * (`data-option="documentTimes"`), like the value formats **only when they apply in this plan** (never in basic).
 *
 * **Fields turned off in the console's column picker (the same day)** come last on both items, as `3 hidden`
 * (`data-option="hiddenColumns"`). This is not a setting but a state of the console screen, so it is not stored and is
 * counted each time (useUserHiddenFields.ts). Both plans follow it.
 *
 * **JSON with types (2026-10-14)** appears only next to `Export to JSON`, after the JSON format tag, as `Types`
 * (`data-option="jsonTypes"`), like the value formats **only when it applies in this plan** (never in basic). When it
 * is on, that item gets no value format, path or time tags, because they do not apply to that file (`appliedJsonTypes`
 * in utils/exportOptions.ts). The menu does not know whether this is Mongo, so on the editor screen it goes by Native
 * (the same as the value format tag).
 *
 * **`Types` does not appear when the last editor run came from the console's display cells** (2026-12-14,
 * `isRunFromCells`), because no JSON with types is produced from that run (useApp.tsx). The file is then plain JSON, so
 * the value format, path and time tags appear by their own rules.
 */
function tagsFor(
  t: Messages,
  options: ExportOptions,
  format: 'csv' | 'json',
  plan: 'basic' | 'advanced',
  hiddenColumns: number,
  isRunFromCells: boolean,
) {
  const tags = fileSettingTags(t, options, format)

  if (!isRunFromCells && appliedJsonTypes(format, options, { plan })) {
    tags.push({ key: 'jsonTypes', label: t.exportOptions.jsonTypes.tag })
  } else {
    if (hasAppliedValueFormats(options, plan)) {
      tags.push({ key: 'valueFormats', label: t.exportOptions.valueFormats.tag })
    }

    if (options.documentPath) {
      tags.push({ key: 'documentPath', label: t.exportOptions.documentPath.tag })
    }

    if (appliedDocumentTimes(options, { plan })) {
      tags.push({ key: 'documentTimes', label: t.exportOptions.documentTimes.tag })
    }
  }

  if (hiddenColumns > 0) {
    tags.push({ key: 'hiddenColumns', label: t.export.hiddenColumnsTag(hiddenColumns) })
  }

  return tags
}
