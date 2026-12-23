import { useMessages } from '../../utils/i18n/current'
import { planFeatures } from '../../utils/planFeatures'
import {
  LIFETIME_ACTIVATION_LIMIT,
  LIST_PRICE_USD,
  PRICING_AUDIENCES,
  type PricingAudience,
  TEAM_PRICE_USD,
} from '../background/analytics/pricing'
import { BackIcon, CheckIcon, OpenInNewIcon } from '../app.content/ui/icons'

// The pricing view. It draws **the same content** as the console's pricing dialog (ui/UpgradeDialogs.tsx) (since
// 2026-11-20 it shows everything about the plans). Before that it drew only Advanced, and its feature lines were the
// three of `popup.planFeatures`, without quick queries, document history, the number of projects or the Basic list. At
// 400px there is no room for cards side by side, so they are stacked.
//
// - The plan names are Free and Pro since 2026-11-23 (before that Basic and Advanced, see the comment on
//   `upgrade.basicName` in en.ts). The `data-plan` of the cards keeps the names used in code.
// - **The Personal / Team toggle** (2026-11-23, like the Personal / Team switch in the landing site's pricing section).
//   It is at the right end of the view header, in the same place and shape as the shortcuts of the settings view
//   (`.settings-jumps`), and stays visible while the body scrolls. The toggle changes the Pro card (`data-audience`)
//   and leaves the Free card as it is. It starts on personal. The toggle in the console's pricing dialog has the same
//   two (`PRICING_AUDIENCES` in pricing.ts).
//   - Personal: one price row (lifetime $19.9, with the activation limit and the 7-day refund under it) and the feature
//     lines of Pro.
//   - Team: Team Pro. It is not sold yet, so the right side of its header says 'Coming soon'. Its one price row is the
//     price per member per month (`TEAM_PRICE_USD`), and its feature lines are the team's three. The buy button in the
//     footer stays the same (it is for personal; the LS store lists what is sold).
//
//   The first version, the same day, had no toggle and showed Team Pro as a third card after Free.
// - **The Pro card comes first**: this view is opened by `See plans` on the first screen without a license, and its
//   button is the way to buy. The first feature line, `Everything in Free`, is answered by the Free card right below.
//   In the dialog, Free is on the left. The price list has one row since 2026-11-23 (before that three: 3-day pass,
//   5-pass pack, lifetime; the passes are no longer sold).
// - The feature lines are the same lists as in the dialog (`utils/planFeatures.ts`; the lines that use the Google
//   account only in builds that show those icons).
// - The two small lines under the lifetime row are what the dialog adds when personal is chosen: the activation limit
//   (`upgrade.activateUpTo`, with the number from `LIFETIME_ACTIVATION_LIMIT` in pricing.ts) and the 7-day refund
//   (`upgrade.refundPolicy`, lifetime only, 2026-10-06). LS decides the real limit per key, and the active card draws
//   that value. From 2026-10-07 to 11-23 the meaning of each pass (`upgrade.termNote`) was shown under the two pass
//   rows.
// - From 2026-11-20 to 23 the last line of the Basic card was the landing site's roadmap (`pricing.basicMore`). It was
//   removed when the landing site dropped every line saying that more features are coming.
//
// The numbers are `LIST_PRICE_USD` and `TEAM_PRICE_USD` in `background/analytics/pricing.ts`. They are the same
// constants as the table the `purchased` event uses to compute revenue, so a price change is made in one place only.
//
// **Height**: fixed at 600px (the maximum height a browser gives a popup), and only the body scrolls (like the settings
// and buttons views, `fixed-height` in App.tsx). The header (logo row and view header) and the footer (the two buttons
// for buying) are always visible. From 2026-10-07 to 11-20 it was 446.9 to 480.5px, so all of it fit in 600px.
//
// The text follows the popup's language (utils/i18n, 2026-09-27).

const PURCHASE_URL = 'https://firexport.lemonsqueezy.com/'

export function PlansView({ onBack, onActivate }: { onBack: () => void; onActivate: () => void }) {
  const t = useMessages()
  const features = planFeatures(t)
  const [audience, setAudience] = useState<PricingAudience>(PRICING_AUDIENCES[0])
  const isTeam = audience === 'team'
  // The number goes in bold in the place of `{limit}`. Word order differs by language, so the sentence cannot be cut
  // into a front and a back part (header comment of en.ts).
  const [limitBefore, limitAfter] = t.upgrade.activateUpTo.split('{limit}')

  return (
    <main className="view plans-view">
      <div className="view-header">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t.common.back}>
          <BackIcon />
        </button>
        <span className="title">{t.popup.plan}</span>
        <div className="settings-jumps" role="radiogroup" aria-label={t.popup.plan}>
          {PRICING_AUDIENCES.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={audience === option}
              className={`settings-jump${audience === option ? ' active' : ''}`}
              data-audience={option}
              onClick={() => {
                setAudience(option)
              }}
            >
              {t.upgrade.audience[option]}
            </button>
          ))}
        </div>
      </div>

      <div className="plans-body">
        <section className="card plan-card" data-plan="advanced" data-audience={audience}>
          <div className="plan-head">
            <div className="plan-badge advanced">
              <span className="dot" />
              {t.upgrade.advancedName}
            </div>
            {/* Team Pro is not sold yet (2026-11-23). */}
            {isTeam ? <span className="plan-price">{t.upgrade.team.comingSoon}</span> : null}
          </div>

          <ul className="plans">
            {isTeam ? (
              <li>
                <span className="term">
                  <span>{t.upgrade.team.perMember}</span>
                </span>
                <span className="price">{`$${TEAM_PRICE_USD}`}</span>
              </li>
            ) : (
              <li>
                <span className="term">
                  <span>{t.upgrade.term.lifetime}</span>
                  <span className="note">
                    {limitBefore}
                    <strong>{LIFETIME_ACTIVATION_LIMIT}</strong>
                    {limitAfter}
                  </span>
                  <span className="note">{t.upgrade.refundPolicy}</span>
                </span>
                <span className="price">{`$${LIST_PRICE_USD.lifetime}`}</span>
              </li>
            )}
          </ul>

          <FeatureList lines={isTeam ? t.upgrade.team.features : features.advanced} />
        </section>

        <section className="card plan-card" data-plan="basic">
          <div className="plan-head">
            <div className="plan-badge">
              <span className="dot" />
              {t.upgrade.basicName}
            </div>
            <span className="plan-price">$0</span>
          </div>

          <FeatureList lines={features.basic} />
        </section>
      </div>

      <div className="actions plans-actions">
        {/* Without target="_blank" the checkout page opens inside the 400px popup, and the popup closes the moment
            it loses focus. test/popup.render.test.tsx pins this. */}
        <a className="primary" href={PURCHASE_URL} target="_blank" rel="noopener">
          {t.popup.getLicense}
          <span className="icon">
            <OpenInNewIcon />
          </span>
        </a>
        <button type="button" className="secondary" onClick={onActivate}>
          {t.popup.haveKey}
        </button>
      </div>
    </main>
  )
}

function FeatureList({ lines }: { lines: string[] }) {
  return (
    <ul className="features">
      {lines.map((feature) => (
        <li key={feature}>
          <span className="icon">
            <CheckIcon />
          </span>
          <span>{feature}</span>
        </li>
      ))}
    </ul>
  )
}
