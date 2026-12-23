import { DEFAULT_CUT_VALUE_OPTIONS, readCutValueOptions, watchCutValueOptions } from '../../../utils/cutValueOptions'
import type { CutOriginals } from '../../../utils/cutValueOptions'

/**
 * `originals` of the cut value setting (utils/cutValueOptions.ts) as screen state: reads it and listens for what other
 * screens save (the settings view of the popup, "Don’t show again" in another tab). It works the same way as the hook
 * for the export settings (ui/useExportOptions.ts), for the same reason: storage is not read at the moment Export is
 * pressed.
 *
 * Until it is read, it is the default (`ask`). That is a brief moment right after mount, and an export pressed in it
 * only opens the dialog one extra time (it never errs on the side of reading without asking).
 */
export function useCutOriginals(): CutOriginals {
  const [originals, setOriginals] = useState<CutOriginals>(DEFAULT_CUT_VALUE_OPTIONS.originals)

  useEffect(() => {
    let isMounted = true
    // INFO: If a changed value arrives before the first read finishes, it is the newer one. A first read that finishes
    // late does not overwrite it.
    let hasChanged = false

    const unwatch = watchCutValueOptions((next) => {
      hasChanged = true

      if (isMounted) {
        setOriginals(next.originals)
      }
    })

    readCutValueOptions().then((stored) => {
      if (isMounted && !hasChanged) {
        setOriginals(stored.originals)
      }
    })

    return () => {
      isMounted = false
      unwatch()
    }
  }, [])

  return originals
}
