import type { KeyboardEvent } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { isSameExportOptions } from '../../../utils/exportOptions'
import type { ExportOptions } from '../../../utils/exportOptions'
import { CloudSaveLine } from './CloudSaveLine'
import { CloseIcon, ErrorIcon } from './icons'
import { useTopLayer } from './useTopLayer'
import {
  ResetSettingsButton,
  SettingsJumps,
  SettingsSections,
  settingsSectionsFor,
  useSettingsSections,
} from './ValueFormatSettings'

// The export settings dialog (2026-09-23). Opened by `Settings` in the more menu, in the Firestore query view and,
// since 2026-10-10, in the Authentication users screen (that screen follows only four of them, but there is one set of
// settings on this device, so it opens the same dialog as is; see the header comment of auth/App.tsx). The user changes
// the settings of the three groups below (the first version had three: flattening of maps and arrays, the JSON format,
// which became a dropdown on 2026-10-08, and the document path column), and they are saved **only when Save is
// pressed**. Once saved, every later export on this device follows them, so a single checkbox must not change that
// silently (by design). Cancel, × and Esc discard the choices.
//
// The same settings can be changed in the toolbar popup (popup/SettingsView.tsx). Both read and write through
// utils/exportOptions.ts and also take the description text (`exportOptionText`) from there, so that the two screens do
// not say different things. The text follows the console's language (utils/i18n, 2026-09-27).
//
// **There are three groups (2026-10-10)**: `File` (flattening, CSV delimiter, JSON format, type-preserving JSON),
// `Columns` (document path, document times) and `Values` (the two value formats). The rows and groups are in
// ValueFormatSettings.tsx, and the popup uses the same ones. The groups edit one draft, and a single Save stores all of
// it.
//
// **The height is fixed and only the body scrolls (since 2026-10-14, the same way as the settings view of the toolbar
// popup)**: within 600px (or, on a low screen, the height that leaves 24px above and below), the header and footer are
// always visible and only `.settings-body` scrolls (`.export-settings .modal` in firestore/style.scss).
//
// **It is one list (the same day).** The earlier tabs were removed: all three groups stand in that box with their
// titles, and the shortcuts next to the title (where the tabs used to be) scroll to the group. The group being viewed
// is active, like a tab, and follows the scrolling (`useSettingsSections` in ValueFormatSettings.tsx). Opening again
// starts at the top, at File (this component stays when closed, so the scroll position would stay too).
//
// **"Reset to defaults" is at the left end of the footer (2026-10-10)**: it returns all eight settings of the three
// groups (seven before 2026-10-14) to the default at once, but changes **only the draft**. Saving is still Save.
//
// **Basic does not have the four that are advanced only (since the evening of 2026-10-14)**: there are two groups,
// `File | Columns`. The plan is passed by the calling app from the license of that tab (`plan`), the same check as for
// the menu's tags. The rules are in the header comment of ValueFormatSettings.tsx.
//
// The styles are the `.export-settings` block of firestore/style.scss. Like the pricing and license dialogs, it is
// raised to the top layer when it opens (useTopLayer, because it is mounted inside the console's stacking context).
// **It does not send `ui_view`**: whether the settings are used is told by `csv_flatten`, `json_layout` and
// `document_path` of the `export` event.
export function ExportSettingsDialog({
  isOpen,
  plan,
  options,
  onSave,
  onClose,
}: {
  isOpen: boolean
  /** The plan of that tab. On basic, the advanced-only rows do not appear. */
  plan: 'basic' | 'advanced'
  /** The settings stored now. It starts again from these every time it opens. */
  options: ExportOptions
  /** Saves. Throws on failure, and then the dialog says so and does not close. */
  onSave: (next: ExportOptions) => Promise<void>
  onClose: () => void
}) {
  const t = useMessages()
  const ref = useTopLayer(isOpen)
  const [draft, setDraft] = useState(options)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const sections = settingsSectionsFor(plan)
  const { bodyRef, active, jump, reset } = useSettingsSections(sections)

  // INFO: Starts again from the stored values every time it opens, so that choices canceled earlier do not remain. The
  // scroll also goes back to the top, to File.
  useEffect(() => {
    if (isOpen) {
      setDraft(options)
      setError('')
      reset()
    }
  }, [isOpen, options, reset])

  const isDirty = !isSameExportOptions(draft, options)

  const close = useCallback(() => {
    if (!isSaving) {
      onClose()
    }
  }, [isSaving, onClose])

  const save = useCallback(async () => {
    setError('')
    setIsSaving(true)

    try {
      await onSave(draft)
      onClose()
    } catch (e) {
      console.log(e)
      setError(t.settingsDialog.saveError)
    } finally {
      setIsSaving(false)
    }
  }, [draft, onClose, onSave, t])

  return (
    <div ref={ref} popover="manual" className={`export-settings ${isOpen ? 'active' : ''}`}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={t.settingsDialog.title}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            close()
          }
        }}
      >
        <div className="header">
          <div className="title">{t.settingsDialog.title}</div>
          <SettingsJumps t={t} sections={sections} active={active} onJump={jump} />
          <div
            role="button"
            tabIndex={0}
            aria-label={t.common.close}
            className="icon"
            onClick={close}
            onKeyDown={onEnterOrSpace(close)}
          >
            <CloseIcon />
          </div>
        </div>

        <div className="body">
          <div className="settings-body" ref={bodyRef}>
            <SettingsSections t={t} plan={plan} draft={draft} disabled={isSaving} onChange={setDraft} />
          </div>

          <CloudSaveLine from="settings" />
        </div>

        <div className="footer">
          {/* INFO: All three groups back to the default. Changes only the draft (Save stores it). At the left end,
              with the same look as Cancel (2026-10-10). */}
          <ResetSettingsButton
            t={t}
            plan={plan}
            draft={draft}
            disabled={isSaving}
            className="secondary"
            onChange={setDraft}
          />

          <div className="error" role="alert">
            {error ? (
              <>
                <span className="icon">
                  <ErrorIcon />
                </span>
                <span>{error}</span>
              </>
            ) : null}
          </div>

          <button type="button" className="secondary" onClick={close} disabled={isSaving}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              save().catch((e) => console.log(e))
            }}
            disabled={isSaving || !isDirty}
          >
            {isSaving ? t.common.saving : t.common.save}
          </button>
        </div>
      </div>
    </div>
  )
}

// INFO: The close icon is a div, as in the pricing dialog, because style.scss writes its styles by tag name, as in
// `button.primary, div.primary` (see the comment on the same function in UpgradeDialogs.tsx). Only keyboard operation
// is added.
function onEnterOrSpace(handler: () => void) {
  return (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handler()
    }
  }
}
