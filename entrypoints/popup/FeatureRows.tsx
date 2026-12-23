import { useOffFeatures } from '../../utils/featureSwitchStore'
import { useMessages } from '../../utils/i18n/current'
import { consoleScreens, FeatureIcon, screenIcons } from './consoleFeatures'
import type { ConsoleScreenId } from './consoleFeatures'

/**
 * One row per console screen (Firestore, Authentication), with the icons of the buttons added to that screen
 * (2026-11-20, consoleFeatures.tsx). Clicking it opens the buttons view starting at that screen. The top of the first
 * screen and the top of the settings view (2026-12-20) draw the same rows. Until 2026-11-20 this place on the first
 * screen held two lines of "how to use" (go to the query builder and export); export is now one feature among several.
 *
 * **Only the icons of what is on are shown** (2026-12-20, utils/featureSwitches.ts). When everything on that screen is
 * off, `Off` is shown in place of the icons.
 *
 * **The height is a contract.** The two rows must take less height than the text of the earlier two lines: the first
 * screen with the active card's deactivation confirmation unfolded comes closest to 600px (see the header comment of
 * App.tsx). The icons all go on one line and are cut off if they overflow (`overflow: hidden` on the icon column). The
 * names (product names) are not translated, so they are the same in every language.
 */
export function FeatureRows({ onOpen }: { onOpen: (screen: ConsoleScreenId) => void }) {
  const t = useMessages()
  const off = useOffFeatures()

  return (
    <div className="feature-rows">
      {consoleScreens().map((screen) => {
        const icons = screenIcons(screen, off)

        return (
          <button
            key={screen.id}
            type="button"
            className="feature-row"
            data-screen={screen.id}
            onClick={() => onOpen(screen.id)}
          >
            <span className="name">{screen.name}</span>
            {icons.length === 0 ? (
              <span className="off">{t.popup.features.off}</span>
            ) : (
              <span className="icons" aria-hidden="true">
                {icons.map((icon) => (
                  <span key={icon} className="icon">
                    <FeatureIcon name={icon} />
                  </span>
                ))}
              </span>
            )}
            <span className="chevron" aria-hidden="true" />
          </button>
        )
      })}
    </div>
  )
}
