import {
  DEFAULT_EXPORT_OPTIONS,
  readExportOptions,
  watchExportOptions,
  writeExportOptions,
} from '../../../utils/exportOptions'
import type { ExportOptions } from '../../../utils/exportOptions'

/**
 * The export settings (utils/exportOptions.ts) as screen state: reads them, listens for what other screens save, and
 * lets Save in the settings dialog write them. Shared by the Firestore query view (firestore/useApp.tsx) and the
 * Authentication users screen (auth/useApp.tsx, 2026-10-10). Before 2026-10-10 this was inside firestore/useApp.tsx,
 * and it was moved without changing a character.
 *
 * Until they are read, everything is off. That is a brief moment right after mount, and an export pressed in it
 * produces the same file as before. They are not read when Export is pressed because on the streaming path the save
 * dialog has to be **the first await of the click handler** (onExport in firestore/useApp.tsx).
 *
 * The settings view of the toolbar popup writes to the same place. This tab has to listen for that so that its menu
 * tags and the next export follow right after a save in the popup. Otherwise it would export with the old settings
 * until the tab is refreshed.
 */
export function useExportOptions() {
  const [options, setOptions] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS)

  useEffect(() => {
    let isMounted = true
    // INFO: If a changed value arrives before the first read finishes, it is the newer one. A first read that finishes
    // late does not overwrite it.
    let hasChanged = false

    const unwatch = watchExportOptions((next) => {
      hasChanged = true

      if (isMounted) {
        setOptions(next)
      }
    })

    readExportOptions().then((stored) => {
      if (isMounted && !hasChanged) {
        setOptions(stored)
      }
    })

    return () => {
      isMounted = false
      unwatch()
    }
  }, [])

  // INFO: Save in the settings dialog. The screen state changes only after the write has finished. If it fails it
  // throws and the dialog says so (if only the tags changed although the save failed, the next export would come out in
  // a different shape from the tags).
  const saveOptions = useCallback(async (next: ExportOptions) => {
    await writeExportOptions(next)
    setOptions(next)
  }, [])

  return { options, saveOptions }
}
