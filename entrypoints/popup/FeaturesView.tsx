import { useId, useLayoutEffect } from 'react'

import { setFeatureOn, turnOnAllFeatures } from '../../utils/featureSwitches'
import { useOffFeatures } from '../../utils/featureSwitchStore'
import { useMessages } from '../../utils/i18n/current'
import { BackIcon, OpenInNewIcon } from '../app.content/ui/icons'
import { CONSOLE_URL, consoleScreens, FeatureIcon, featureKeyOf } from './consoleFeatures'
import type { ConsoleScreenId } from './consoleFeatures'
import { FeaturePreview } from './FeaturePreview'

// The view of the buttons added to the console (2026-11-20). It opens when a row on the first screen or in settings is
// clicked (FeatureRows.tsx, one row per screen). The table is consoleFeatures.tsx: each screen (Firestore,
// Authentication) has a title, each place in it a small name, and the buttons in that place are listed one per row with
// the console's own icons and text.
//
// - **Every row has a switch** (2026-12-20) that turns the features off and on one by one. Before that they were pills.
//   It is saved the moment it is clicked (utils/featureSwitches.ts), and the button disappears from or returns to open
//   console tabs right away: there is no Save. A row that is off stays in place, dimmed. If saving fails, the switch
//   does not change. When something is off, "Turn all on" is shown at the right end of the header.
// - **Clicking a name unfolds a console preview under that row** (2026-11-20, FeaturePreview.tsx). It shows on which
//   screen and in which place the button appears, as it really looks. One at a time: clicking another name switches to
//   it, and clicking the unfolded name again folds it (`aria-expanded`). Unfolding scrolls so that the whole preview is
//   visible in the body. Rows that are off unfold too, so the user can see what was turned off.
// - The only way to the console is `Open Firebase console` in the footer. It is the same link as that button on the
//   first screen, and it is always visible in the footer rather than in the body, so the user can go right after
//   looking.
// - **Height**: like the settings view, the popup is fixed at 600px and only the body (`.features-body`) scrolls
//   (`.popup.fixed-height` in style.scss). The header and footer are always visible.
// - It opens scrolled so that the screen of the clicked row (`screen`) is at the top of the body: after a click on the
//   Authentication row, it starts at Authentication.
// - **It does not send `ui_view`** (the only one the popup sends is `ui_view` (`popup`) in main.tsx; see the header
//   comment of App.tsx). Neither the names nor the switches send anything.
export function FeaturesView({ screen, onBack }: { screen: ConsoleScreenId; onBack: () => void }) {
  const t = useMessages()
  const id = useId()
  const bodyRef = useRef<HTMLDivElement>(null)
  const off = useOffFeatures()
  /** The row whose preview is unfolded: `screen/place/button`. */
  const [open, setOpen] = useState<string | null>(null)

  useLayoutEffect(() => {
    const body = bodyRef.current
    const section = body?.querySelector<HTMLElement>(`.feature-screen[data-screen="${screen}"]`)

    if (!body || !section || section === body.firstElementChild) {
      return
    }

    body.scrollTop = section.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop
  }, [screen])

  // On unfolding, scrolls so that everything from the clicked row to the bottom of the preview is visible in the body.
  // If that is taller than the body, the whole preview wins (the bottom edge).
  useEffect(() => {
    const body = bodyRef.current
    const row = open ? body?.querySelector<HTMLElement>('.feature-item.open') : null
    const preview = open ? body?.querySelector<HTMLElement>('.feature-preview') : null

    if (!body || !row || !preview) {
      return
    }

    const box = body.getBoundingClientRect()
    const top = row.getBoundingClientRect().top
    const bottom = preview.getBoundingClientRect().bottom
    const delta =
      bottom - top > box.height || bottom > box.bottom ? bottom - box.bottom : top < box.top ? top - box.top : 0

    if (delta === 0) {
      return
    }

    const isReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

    body.scrollBy?.({ top: delta, behavior: isReduced ? 'auto' : 'smooth' })
  }, [open])

  return (
    <main className="view features-view">
      <div className="view-header">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t.common.back}>
          <BackIcon />
        </button>
        <span className="title">{t.popup.features.title}</span>
        {off.size > 0 ? (
          <button
            type="button"
            className="text-button features-all"
            onClick={() => {
              turnOnAllFeatures().catch((e) => console.log(e))
            }}
          >
            {t.popup.features.turnAllOn}
          </button>
        ) : null}
      </div>

      <div className="features-body" ref={bodyRef}>
        {consoleScreens().map((item) => (
          <section key={item.id} className="feature-screen" data-screen={item.id} aria-labelledby={`${id}-${item.id}`}>
            <h3 className="feature-screen-title" id={`${id}-${item.id}`}>
              {item.name}
            </h3>

            {item.spots.map((spot) => (
              <div key={spot.id} className="feature-spot" data-spot={spot.id}>
                <span className="feature-spot-label" id={`${id}-${item.id}-${spot.id}`}>
                  {spot.label(t)}
                </span>
                <ul className="feature-list" aria-labelledby={`${id}-${item.id}-${spot.id}`}>
                  {spot.features.map((feature) => {
                    const key = featureKeyOf(item, spot, feature)
                    const label = feature.label(t)
                    const isOpen = open === key
                    const isOn = !off.has(key)
                    const previewId = `${id}-${item.id}-${spot.id}-${feature.id}-preview`

                    return (
                      <li
                        key={feature.id}
                        className={`feature-item${isOpen ? ' open' : ''}${isOn ? '' : ' off'}`}
                        data-feature={feature.id}
                      >
                        <div className="feature-line">
                          <button
                            type="button"
                            className="feature-name"
                            aria-expanded={isOpen}
                            aria-controls={isOpen ? previewId : undefined}
                            onClick={() => setOpen(isOpen ? null : key)}
                          >
                            <span className="icon">
                              <FeatureIcon name={feature.icon} />
                            </span>
                            <span className="text">{label}</span>
                          </button>
                          <button
                            type="button"
                            role="switch"
                            className="feature-switch"
                            aria-checked={isOn}
                            aria-label={label}
                            onClick={() => {
                              setFeatureOn(key, !isOn).catch((e) => console.log(e))
                            }}
                          >
                            <span />
                          </button>
                        </div>

                        {isOpen ? (
                          <div id={previewId}>
                            <FeaturePreview
                              label={label}
                              scenes={feature.scenes.map((item) => ({ scene: item.scene, label: item.label?.(t) }))}
                            />
                          </div>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </section>
        ))}
      </div>

      <div className="actions features-actions">
        {/* target="_blank" is required (for the same reason as the footer links of App.tsx;
            test/popup.render.test.tsx goes through every view and pins it). */}
        <a className="primary" href={CONSOLE_URL} target="_blank" rel="noopener">
          {t.popup.openConsole}
          <span className="icon">
            <OpenInNewIcon />
          </span>
        </a>
      </div>
    </main>
  )
}
