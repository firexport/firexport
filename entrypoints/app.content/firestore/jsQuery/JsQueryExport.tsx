import { useCallback, useEffect, useRef, useState } from 'react'

import { requestGetLicense, requestGetValidatedLicense } from '../../../../utils'
import type { GatedLicense } from '../../../../utils'
import { appliedDocumentTimes, hasAppliedValueFormats } from '../../../../utils/exportOptions'
import type { ExportOptions } from '../../../../utils/exportOptions'
import { useMessages } from '../../../../utils/i18n/current'
import type { Messages } from '../../../../utils/i18n/messages/en'
import { liveLicense, useLicenseGate } from '../../licenseGate'
import { allowInProject, hasAllFeatures, useProjectPlan } from '../../plan/projectPlan'
import { ExportButton } from '../../ui/ExportButton'
import type { ExportMenuPlan } from '../../ui/ExportButton'
import { ExportProgress as ExportProgressCard } from '../../ui/ExportProgress'
import { ExportSettingsDialog } from '../../ui/ExportSettingsDialog'
import { fileSettingTags } from '../../ui/exportSettingTags'
import { UpgradeDialogs } from '../../ui/UpgradeDialogs'
import { useExportOptions } from '../../ui/useExportOptions'
import { useTopLayer } from '../../ui/useTopLayer'
import { useUpgrade } from '../../ui/useUpgrade'
import type { ExportProgress } from '../useApp'
import { exportJsResult } from './exportResult'
import type { JsResultRows } from './rows'

// `[Export ⋮]` in the header row of the script result (2026-12-16). Puts together the same shared UI as Export in the
// query builder and the query editor (firestore/App.tsx), that is ui/ExportButton, the settings dialog, the upgrade
// dialog and the progress overlay, with the state of this screen. The menu is `Export to CSV`, `Export to JSON`,
// `Settings` and the plan (or the upgrade), and the left half is CSV. File settings that are on appear as tags beside
// those items, only the ones that apply to files of this screen (type-preserving JSON does not apply, so it has no tag
// either; exportResult.ts). There is no hidden-columns tag either, because there is no column picker of the console
// here.
//
// The state (license, settings, progress) is one per screen (`useJsQueryExport`, held by the database screen). The
// button is only in the header row of table results, so it mounts and unmounts with each result, and this keeps it from
// asking for the license every time.

export type JsQueryExport = ReturnType<typeof useJsQueryExport>

export function useJsQueryExport() {
  const [license, setLicense] = useState<GatedLicense | null | undefined>()

  useEffect(() => {
    let isLive = true

    ;(async () => {
      const stored = await requestGetLicense()

      if (isLive) {
        setLicense(stored)
      }

      const validated = await requestGetValidatedLicense()

      if (isLive) {
        setLicense(validated)
      }
    })().catch((e) => console.log(e))

    return () => {
      isLive = false
    }
  }, [])

  // Goes down to Basic when the pass ends, and reads the license again when it was changed in the popup
  // (licenseGate.ts).
  useLicenseGate(license, setLicense)

  const { options, saveOptions } = useExportOptions()
  const upgrade = useUpgrade({ onActivated: setLicense })
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    setProgress((previous) => (previous ? { ...previous, canceling: true } : previous))
  }, [])

  const onExport = useCallback(
    async (format: 'csv' | 'json', rows: () => JsResultRows | null) => {
      if (license === undefined) {
        return
      }

      // Active project: when a free user presses it in another project, the pricing dialog opens and nothing is
      // exported. The license at the moment of the press is also read synchronously (the save dialog must be the first
      // await; the same place in firestore/useApp.tsx).
      if (!allowInProject('export')) {
        return
      }

      const live = liveLicense(license)

      if (live !== license) {
        setLicense(live)
      }

      const result = rows()

      if (result === null) {
        return
      }

      await exportJsResult({
        format,
        rows: result,
        license: live,
        full: live !== null || hasAllFeatures(),
        options,
        abortRef,
        setIsExporting,
        setProgress,
      })
    },
    [license, options],
  )

  return {
    license,
    options,
    saveOptions,
    upgrade,
    isSettingsOpen,
    setIsSettingsOpen,
    isExporting,
    progress,
    cancel,
    onExport,
  }
}

/**
 * `[Export ⋮]` in the result header row. It does not appear until the license has been read (the same as the query
 * builder). `rows` converts the whole result at the moment of the press.
 */
export function JsQueryExportButton({
  exporter,
  total,
  rows,
}: {
  exporter: JsQueryExport
  total: number
  rows: () => JsResultRows | null
}) {
  const t = useMessages()
  const projectPlan = useProjectPlan()
  const { license, options, onExport, upgrade, setIsSettingsOpen } = exporter

  if (license === undefined) {
    return null
  }

  const plan = license || hasAllFeatures(projectPlan) ? 'advanced' : 'basic'
  const isEmpty = total === 0

  return (
    <ExportButton
      title={t.export.poweredBy(license !== null)}
      label={t.export.label}
      onClick={() => {
        onExport('csv', rows)
      }}
      disabledReason={isEmpty ? t.export.noResults : undefined}
      menu={[
        {
          key: 'export-csv',
          label: t.export.toCsv,
          tags: tagsFor(t, options, 'csv', plan),
          disabled: isEmpty,
          onClick: () => {
            onExport('csv', rows)
          },
        },
        {
          key: 'export-json',
          label: t.export.toJson,
          tags: tagsFor(t, options, 'json', plan),
          disabled: isEmpty,
          onClick: () => {
            onExport('json', rows)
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
  )
}

/**
 * The progress overlay and the dialogs, one set per screen. The `.background.active` of the overlay has the same shape
 * as in the query builder (firestore/App.tsx).
 */
export function JsQueryExportLayer({ exporter }: { exporter: JsQueryExport }) {
  const projectPlan = useProjectPlan()
  const { license, options, saveOptions, upgrade, isSettingsOpen, setIsSettingsOpen, isExporting, progress, cancel } =
    exporter
  const backgroundRef = useTopLayer(isExporting)
  const plan = license || hasAllFeatures(projectPlan) ? 'advanced' : 'basic'

  return (
    <>
      <div ref={backgroundRef} popover="manual" className={`background ${isExporting ? 'active' : ''}`}>
        <div className="loader" />
        {progress ? <ExportProgressCard progress={progress} onCancel={cancel} /> : null}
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
 * Tags of the settings that **actually apply** to a file of that format: those of the query builder (`tagsFor` in
 * firestore/App.tsx) without the two this screen does not have (type-preserving JSON and hidden columns). Value formats
 * and document times appear only when they apply on this plan.
 */
function tagsFor(t: Messages, options: ExportOptions, format: 'csv' | 'json', plan: 'basic' | 'advanced') {
  const tags = fileSettingTags(t, options, format)

  if (hasAppliedValueFormats(options, plan)) {
    tags.push({ key: 'valueFormats', label: t.exportOptions.valueFormats.tag })
  }

  if (options.documentPath) {
    tags.push({ key: 'documentPath', label: t.exportOptions.documentPath.tag })
  }

  if (appliedDocumentTimes(options, { plan })) {
    tags.push({ key: 'documentTimes', label: t.exportOptions.documentTimes.tag })
  }

  return tags
}
