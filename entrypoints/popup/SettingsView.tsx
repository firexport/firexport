import { useId } from 'react'

import { hasCloudBackup, requestCloudBackup } from '../../utils/cloudBackup'
import {
  CUT_ORIGINALS,
  DEFAULT_CUT_VALUE_OPTIONS,
  isSameCutValueOptions,
  readCutValueOptions,
  toCutOriginals,
  writeCutValueOptions,
} from '../../utils/cutValueOptions'
import type { CutValueOptions } from '../../utils/cutValueOptions'
import {
  DEFAULT_DISPLAY_OPTIONS,
  POPUP_THEMES,
  isSameDisplayOptions,
  readDisplayOptions,
  toPopupTheme,
  writeDisplayOptions,
} from '../../utils/displayOptions'
import type { DisplayOptions } from '../../utils/displayOptions'
import {
  DEFAULT_EXPORT_OPTIONS,
  isSameExportOptions,
  readExportOptions,
  writeExportOptions,
} from '../../utils/exportOptions'
import type { ExportOptions } from '../../utils/exportOptions'
import {
  DEFAULT_GEMINI_OPTIONS,
  isSameGeminiOptions,
  readGeminiOptions,
  writeGeminiOptions,
} from '../../utils/geminiOptions'
import type { GeminiOptions } from '../../utils/geminiOptions'
import { useMessages } from '../../utils/i18n/current'
import type { Messages } from '../../utils/i18n/messages/en'
import { BackIcon, CheckIcon, ErrorIcon } from '../app.content/ui/icons'
import {
  ResetSettingsButton,
  SettingsJumps,
  SettingsSections,
  settingsSectionsFor,
  useSettingsSections,
} from '../app.content/ui/ValueFormatSettings'
import type { SettingsSection } from '../app.content/ui/ValueFormatSettings'
import type { ConsoleScreenId } from './consoleFeatures'
import { FeatureRows } from './FeatureRows'

// The export settings view (2026-09-23), opened by the gear in the header. It writes **the same settings to the same
// place** as the settings dialog in the console (app.content/ui/ExportSettingsDialog.tsx), see utils/exportOptions.ts.
// Open console tabs listen to that place, so after saving here the tags in the more menu and the next export follow
// without a refresh.
//
// Nothing is saved until Save is clicked, the same rule as in the console. After saving, the user stays in this view
// and it says that the settings were saved. Going back discards unsaved choices. 'Reset to defaults' at the right end
// of the Save row (2026-10-10) also changes only the draft: all eight settings of the three sections at once (seven
// before 2026-10-14).
//
// **It does not send `ui_view`.** The only one the popup sends is the `ui_view` (`popup`) of `main.tsx`. Whether the
// settings are used is told by `csv_flatten`, `json_layout` and `document_path` of the `export` event.
//
// **Height.** The popup is cut off above 600px. When the settings grew to seven on 2026-10-10, the longest language
// reached 600, so they were split into tabs in the header row (`File | Columns | Values`). **Since 2026-10-14 the
// height is fixed at 600px and only the body scrolls.** The header (the logo row and the view header) and the footer
// (the one-line description and the Save row) are always visible, and `.settings-body` between them scrolls
// (style.scss). 600px is the maximum height a browser gives a popup, so the popup has the same size and Save has the
// same place in every language.
//
// **The tabs were removed the same day.** The three sections all sit in that box with their titles, and the shortcuts
// at the right end of the view header (where the tabs used to be) scroll to a section. The section in view is lit like
// a tab and follows the scroll (`useSettingsSections` in app.content/ui/ValueFormatSettings.tsx). The view is drawn
// anew each time, so it always starts at the top, at File.
//
// **basic did not have the four settings that were only for advanced (that same evening)**: its sections were the two
// `File | Columns`. The plan was read together with the saved settings, with the background's `getLicense`. **Since
// 2026-12-13 everyone sees all of them**: the free plan has every feature in the active project too (see the header
// comment of utils/googleProject.ts), so the settings do not depend on a plan. The settings dialog in the console
// decides by the project of its tab (app.content/firestore/App.tsx).
//
// **One more section, `Display`, follows the export sections** (2026-11-20). It has the popup theme (device setting,
// light, dark) and hiding the logo in the console. These are not export settings but another key in
// `utils/displayOptions.ts`, and they appear **only in this view** (the settings dialog in the console keeps the three
// export sections). The one Save stores both keys (it writes only the one that changed), and 'Reset to defaults' resets
// both. The theme applies to this popup the moment it is saved (`followPopupTheme` in main.tsx listens). It has nothing
// to do with the plan.
//
// **The `Gemini` section follows it** (2026-12-11). It decides whether 'Ask Gemini' in the quick query form also
// presses send after it has typed the question. This is yet another key, in `utils/geminiOptions.ts`, handled by the
// same Save and 'Reset to defaults'. **It has no shortcut**, because the header row has no room for a fifth item (es,
// the tightest, has 9px left; see the texts of `exportOptions.sections`). So the section has no `data-section`, and
// `Display` stays lit when the view is scrolled to the end (`activeSettingsSection` in
// app.content/ui/ValueFormatSettings.tsx looks only at sections with `data-section`).
//
// **The `Cut values` section follows that** (2026-12-14). It decides whether to load the originals of the cut values in
// query editor results (Ask every time, Always, Never). This is another key again, in `utils/cutValueOptions.ts`. It is
// where the user undoes what 'Don’t show again' in the console's cut values dialog
// (app.content/firestore/CutValuesDialog.tsx) wrote. The same Save and 'Reset to defaults' handle it, and like the
// Gemini section it has no shortcut.
//
// **At the very top are two rows that lead to the features that can be turned on and off** (2026-12-20). They are the
// same rows as on the home view (FeatureRows.tsx), and clicking one opens the buttons view with the switches (going
// back returns here). A switch is saved the moment it is clicked, so it has nothing to do with Save and 'Reset to
// defaults'. What resets the switches is 'Turn all on' in that view. The rows have no `data-section`: they are a
// section without a shortcut.
// INFO: The settings do not depend on a plan (2026-12-13, see above): the sections of all features appear.
const PLAN = 'advanced'
const SECTIONS: readonly SettingsSection[] = [...settingsSectionsFor(PLAN), 'display']

export function SettingsView({
  onBack,
  onSeeFeatures,
}: {
  onBack: () => void
  /** The console screen rows at the top. They open the buttons view, starting at that screen (FeaturesView.tsx). */
  onSeeFeatures: (screen: ConsoleScreenId) => void
}) {
  const t = useMessages()
  const id = useId()
  const [saved, setSaved] = useState<ExportOptions | null>(null)
  const [draft, setDraft] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS)
  const [displaySaved, setDisplaySaved] = useState<DisplayOptions | null>(null)
  const [displayDraft, setDisplayDraft] = useState<DisplayOptions>(DEFAULT_DISPLAY_OPTIONS)
  const [geminiSaved, setGeminiSaved] = useState<GeminiOptions | null>(null)
  const [geminiDraft, setGeminiDraft] = useState<GeminiOptions>(DEFAULT_GEMINI_OPTIONS)
  const [cutSaved, setCutSaved] = useState<CutValueOptions | null>(null)
  const [cutDraft, setCutDraft] = useState<CutValueOptions>(DEFAULT_CUT_VALUE_OPTIONS)
  const [isSaving, setIsSaving] = useState(false)
  const [status, setStatus] = useState<'idle' | 'saved' | 'error'>('idle')
  const { bodyRef, active, jump } = useSettingsSections(SECTIONS)
  const onFieldsChange = (next: ExportOptions) => {
    setDraft(next)
    setStatus('idle')
  }
  const onDisplayChange = (next: DisplayOptions) => {
    setDisplayDraft(next)
    setStatus('idle')
  }
  const onGeminiChange = (next: GeminiOptions) => {
    setGeminiDraft(next)
    setStatus('idle')
  }
  const onCutChange = (next: CutValueOptions) => {
    setCutDraft(next)
    setStatus('idle')
  }

  useEffect(() => {
    let isMounted = true

    Promise.all([readExportOptions(), readDisplayOptions(), readGeminiOptions(), readCutValueOptions()]).then(
      ([stored, display, gemini, cut]) => {
        if (isMounted) {
          setSaved(stored)
          setDraft(stored)
          setDisplaySaved(display)
          setDisplayDraft(display)
          setGeminiSaved(gemini)
          setGeminiDraft(gemini)
          setCutSaved(cut)
          setCutDraft(cut)
        }
      },
    )

    return () => {
      isMounted = false
    }
  }, [])

  const isExportDirty = saved !== null && !isSameExportOptions(draft, saved)
  const isDisplayDirty = displaySaved !== null && !isSameDisplayOptions(displayDraft, displaySaved)
  const isGeminiDirty = geminiSaved !== null && !isSameGeminiOptions(geminiDraft, geminiSaved)
  const isCutDirty = cutSaved !== null && !isSameCutValueOptions(cutDraft, cutSaved)
  const isDirty = isExportDirty || isDisplayDirty || isGeminiDirty || isCutDirty
  const isLoading = saved === null || displaySaved === null || geminiSaved === null || cutSaved === null

  // INFO: Only the keys that changed are written. Changing just the theme must not create the key of the export
  // settings (cloud save treats a key that appears as a change).
  const onSave = useCallback(async () => {
    setIsSaving(true)

    try {
      if (isExportDirty) {
        await writeExportOptions(draft)
        setSaved(draft)
      }

      if (isDisplayDirty) {
        await writeDisplayOptions(displayDraft)
        setDisplaySaved(displayDraft)
      }

      if (isGeminiDirty) {
        await writeGeminiOptions(geminiDraft)
        setGeminiSaved(geminiDraft)
      }

      if (isCutDirty) {
        await writeCutValueOptions(cutDraft)
        setCutSaved(cutDraft)
      }

      setStatus('saved')
    } catch (e) {
      console.log(e)
      setStatus('error')
    } finally {
      setIsSaving(false)
    }
  }, [draft, displayDraft, geminiDraft, cutDraft, isExportDirty, isDisplayDirty, isGeminiDirty, isCutDirty])

  return (
    <main className="view settings-view">
      <div className="view-header">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t.common.back}>
          <BackIcon />
        </button>
        <span className="title">{t.popup.settings}</span>
        <SettingsJumps t={t} sections={SECTIONS} active={active} onJump={jump} />
      </div>

      <div className="settings-body" ref={bodyRef}>
        <div className="settings">
          <section className="settings-features" aria-labelledby={`${id}-features`}>
            <h3 className="settings-section-title" id={`${id}-features`}>
              {t.popup.features.title}
            </h3>
            <FeatureRows onOpen={onSeeFeatures} />
          </section>
          <SettingsSections
            t={t}
            plan={PLAN}
            draft={draft}
            disabled={isLoading || isSaving}
            onChange={onFieldsChange}
          />
          <DisplaySection t={t} draft={displayDraft} disabled={isLoading || isSaving} onChange={onDisplayChange} />
          <GeminiSection t={t} draft={geminiDraft} disabled={isLoading || isSaving} onChange={onGeminiChange} />
          <CutValuesSection t={t} draft={cutDraft} disabled={isLoading || isSaving} onChange={onCutChange} />
        </div>
      </div>

      <SettingsCloudLine />

      <div className="actions settings-actions">
        <button
          type="button"
          className="primary"
          onClick={() => {
            onSave().catch((e) => console.log(e))
          }}
          disabled={!isDirty || isSaving}
        >
          {isSaving ? t.common.saving : t.common.save}
        </button>

        {status === 'saved' ? (
          <span className="saved-row" role="status">
            <span className="icon">
              <CheckIcon />
            </span>
            {t.popup.saved}
          </span>
        ) : status === 'error' ? (
          <span className="error-row" role="alert">
            <span className="icon">
              <ErrorIcon />
            </span>
            <span>{t.popup.saveError}</span>
          </span>
        ) : null}

        {/* INFO: Resets all three sections to the defaults (2026-10-10), in the draft only. It is a text button at
            the right end of the same row, because one more row would take that much from the scroll box. */}
        <ResetSettingsButton
          t={t}
          plan={PLAN}
          draft={draft}
          display={{ draft: displayDraft, onChange: onDisplayChange }}
          gemini={{ draft: geminiDraft, onChange: onGeminiChange }}
          cutValues={{ draft: cutDraft, onChange: onCutChange }}
          disabled={isLoading || isSaving}
          className="text-button"
          onChange={onFieldsChange}
        />
      </div>
    </main>
  )
}

/**
 * The `Display` section (2026-11-20): the popup theme dropdown and the checkbox that hides the logo in the console. It
 * has the same markup as the export sections (`.settings-section`, `.setting`), so it gets the same styles, shortcut
 * and scroll following (`data-section`) as they are. Each row has only a name (no description). `name` is the name of
 * the stored field (the tests find it by that name).
 */
function DisplaySection({
  t,
  draft,
  disabled,
  onChange,
}: {
  t: Messages
  draft: DisplayOptions
  disabled: boolean
  onChange: (next: DisplayOptions) => void
}) {
  const id = useId()
  const text = t.displayOptions

  return (
    <section className="settings-section" data-section="display" aria-labelledby={`${id}-title`}>
      <h3 className="settings-section-title" id={`${id}-title`}>
        {t.exportOptions.sections.display}
      </h3>

      <div className="setting choice">
        <span className="text">
          <span className="label-row">
            <label className="label" htmlFor={`${id}-popupTheme`}>
              {text.popupTheme.label}
            </label>
            <span className="select">
              <select
                id={`${id}-popupTheme`}
                name="popupTheme"
                value={draft.popupTheme}
                disabled={disabled}
                onChange={(e) => {
                  onChange({ ...draft, popupTheme: toPopupTheme(e.target.value) })
                }}
              >
                {POPUP_THEMES.map((theme) => (
                  <option key={theme} value={theme}>
                    {text.popupTheme[theme]}
                  </option>
                ))}
              </select>
            </span>
          </span>
        </span>
      </div>

      <label className="setting">
        <input
          type="checkbox"
          name="hideLogo"
          checked={draft.hideLogo}
          disabled={disabled}
          onChange={(e) => {
            onChange({ ...draft, hideLogo: e.target.checked })
          }}
        />
        <span className="text">
          <span className="label">{text.hideLogo}</span>
        </span>
      </label>
    </section>
  )
}

/**
 * The `Gemini` section (2026-12-11): one checkbox for sending automatically. It has the same markup as the Display
 * section but no `data-section`, because it is a section without a shortcut (see the header comment). `name` is the
 * name of the stored field.
 */
function GeminiSection({
  t,
  draft,
  disabled,
  onChange,
}: {
  t: Messages
  draft: GeminiOptions
  disabled: boolean
  onChange: (next: GeminiOptions) => void
}) {
  const id = useId()

  return (
    <section className="settings-section" aria-labelledby={`${id}-title`}>
      <h3 className="settings-section-title" id={`${id}-title`}>
        {t.geminiOptions.title}
      </h3>

      <label className="setting">
        <input
          type="checkbox"
          name="autoSend"
          checked={draft.autoSend}
          disabled={disabled}
          onChange={(e) => {
            onChange({ ...draft, autoSend: e.target.checked })
          }}
        />
        <span className="text">
          <span className="label">{t.geminiOptions.autoSend}</span>
        </span>
      </label>
    </section>
  )
}

/**
 * The `Cut values` section (2026-12-14): one dropdown for loading the originals (Ask every time, Always, Never). It has
 * the same markup as the popup theme row and, like the Gemini section, no `data-section`, because it is a section
 * without a shortcut (see the header comment). `name` is the name of the stored field.
 */
function CutValuesSection({
  t,
  draft,
  disabled,
  onChange,
}: {
  t: Messages
  draft: CutValueOptions
  disabled: boolean
  onChange: (next: CutValueOptions) => void
}) {
  const id = useId()
  const text = t.cutValueOptions

  return (
    <section className="settings-section" aria-labelledby={`${id}-title`}>
      <h3 className="settings-section-title" id={`${id}-title`}>
        {text.title}
      </h3>

      <div className="setting choice">
        <span className="text">
          <span className="label-row">
            <label className="label" htmlFor={`${id}-originals`}>
              {text.originals.label}
            </label>
            <span className="select">
              <select
                id={`${id}-originals`}
                name="originals"
                value={draft.originals}
                disabled={disabled}
                onChange={(e) => {
                  onChange({ ...draft, originals: toCutOriginals(e.target.value) })
                }}
              >
                {CUT_ORIGINALS.map((originals) => (
                  <option key={originals} value={originals}>
                    {text.originals[originals]}
                  </option>
                ))}
              </select>
            </span>
          </span>
        </span>
      </div>
    </section>
  )
}

/**
 * The sign-in row in the context of the settings (an allow row on 2026-11-04, a single 'Sign in and remember settings'
 * button since 2026-11-06). It always appears when no account is signed in. Settings are saved to every signed-in
 * account, so with at least one they are already remembered. Clicking it opens the Google window with the last console
 * account as the hint (without one the user picks an account; `cloudBackupEnable` chooses), and signs in. The popup may
 * close meanwhile.
 */
function SettingsCloudLine() {
  const t = useMessages()
  const [shown, setShown] = useState(false)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    if (!hasCloudBackup()) {
      return
    }

    requestCloudBackup('cloudBackupStatus', {})
      .then((status) => {
        setShown(status.available && status.accounts.length === 0)
      })
      .catch((e) => console.log(e))
  }, [])

  if (!shown) {
    return null
  }

  return (
    <div className="settings-cloud">
      <button
        type="button"
        className="text-button"
        disabled={pending}
        onClick={() => {
          setPending(true)
          requestCloudBackup('cloudBackupEnable', { from: 'settings' })
            .then((status) => {
              if (status.accounts.length > 0) {
                setShown(false)
              }
            })
            .catch((e) => console.log(e))
            .finally(() => setPending(false))
        }}
      >
        {pending ? t.cloudBackup.allowing : t.cloudBackup.allowButton}
      </button>
    </div>
  )
}
