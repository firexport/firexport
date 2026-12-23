import { useEffect, useLayoutEffect, useState } from 'react'
import type { KeyboardEvent } from 'react'

import { useMessages } from '../../../utils/i18n/current'
import { formatPassTime } from '../../../utils/pass'
import { planFeatures } from '../../../utils/planFeatures'
import { passConfirmText } from '../../popup/useKeyActivation'
import { claimProject, useProjectPlan } from '../plan/projectPlan'
import { trackConsoleTool } from '../views'
import { BackIcon, CheckIcon, CloseIcon, ErrorIcon, OpenInNewIcon } from './icons'
import { useTopLayer } from './useTopLayer'
import { isUserGesture } from './userGesture'
import type { GestureEvent } from './userGesture'
import { PRICING_AUDIENCES } from '../../background/analytics/pricing'
import type { useUpgrade } from './useUpgrade'

// The upgrade UI. It draws two dialogs: the pricing dialog (`.overlay`, plan comparison and Personal / Team toggle) and
// the license dialog (`.dimmed`, key input and activation). useUpgrade holds all state and behavior, and this component
// only draws. Attach it with `<UpgradeDialogs {...useUpgrade({ onActivated })} />`; any UI element that calls `open`
// can open it.
//
// The styles are the `.overlay` / `.dimmed` blocks of firestore/style.scss. The same stylesheet goes into every shadow
// root this content script creates, so it looks the same on whatever surface it is attached to.
//
// Both dialogs go to the top layer when opened (useTopLayer). The reason is in the comments of ui/useTopLayer.ts.
//
// The toggle is Personal / Team (2026-11-23: the same two as in the toggle put into the popup's pricing view, and the
// Personal / Team switch of the landing site; `PricingAudience` in pricing.ts). The Free card stays the same and the
// Pro card changes. Personal is the lifetime license ($19.9 · Lifetime, Upgrade via license, refund and activation
// limit lines), and Team is Team Pro (price per member per month, `upgrade.team.features`, a disabled 'Coming soon'
// button, since it is not sold yet). From 2026-10-06 to 11-23 it was a period toggle (3-day pass, 5-pass pack,
// lifetime). Passes stopped being sold that same day. The band for a profile where a pass of the 5-pass pack has ended
// (`EndedPassBand`) stays, for keys already bought.
// From 2026-09-03 to 10-06 there was an **advance notice** (`.notice`) of the pricing change above the toggle. It was
// removed when the change took effect.
//
// The plan names have been Free and Pro since 2026-11-23 (Basic and Advanced before). The same day '(One-Time Purchase,
// No Subscription)' next to the title was removed, because Team is paid monthly and it was no longer true. The roadmap
// line at the end of the Free list (2026-10-06) was also removed that day, because the landing site dropped every line
// saying 'more features to come'.
//
// The text follows the console's language (utils/i18n, 2026-09-27). The plan names (Free, Pro) and the `$` prices stay
// as they are.
//
// **2026-12-13, active project** (plan/projectPlan.ts; the only limit of the free plan is 1 active project). It reads
// the verdict on this tab's project and adds two things, the same wherever it was opened from (a blocked feature, or
// the upgrade item of the Export menu).
// - **If another project is active** (`locked`), the one-project limit line is at the very top ('The free plan works
//   only in the active project ({ID}).'; it has said which project is active since the fourth version, 2026-11-18). The
//   popup is the only place to change the active project.
// - **If there is no active project yet** (`unclaimed`), 'The free plan can activate only one project.' is at the very
//   top, and [Activate this project ({ID})] takes the place of 'Current Plan' on the Free card. That is the
//   confirmation (the first project used is not chosen automatically). Clicking it sets the project and closes the
//   dialog. The feature that was blocked has to be clicked again (things like that feature's save dialog only open
//   where they were first clicked). Since 2026-12-15 a blocked feature opens the confirmation dialog instead of this
//   one (plan/ClaimProjectDialog.tsx; an activate button inside a price table is easy to miss), so this button is shown
//   only in a pricing dialog the user opened (the upgrade item of the Export menu and so on).

// Lemon Squeezy's page for buyers (My Orders): signing in with the email used for the purchase shows the key
// (2026-10-08, the same place as the same link in the activation view of the popup).
const MY_ORDERS_URL = 'https://app.lemonsqueezy.com/my-orders/login'

export function UpgradeDialogs({
  isPricingModalOpened,
  isLicenseModalOpened,
  onCloseClicked,
  onLicenseClicked,
  onPurchaseClicked,
  licenseKey,
  licenseKeyError,
  isActivating,
  onLicenseKeyChanged,
  onBackClicked,
  onCancelClicked,
  onActivateClicked,
  audience,
  onClickAudience,
  price,
  isTeam,
  activationLimit,
  refundable,
  passPrompt,
  endedPass,
  nextPass,
  openedSource,
}: ReturnType<typeof useUpgrade>) {
  const t = useMessages()
  const overlayRef = useTopLayer(isPricingModalOpened)
  const dimmedRef = useTopLayer(isLicenseModalOpened)
  const project = useProjectPlan()
  const [claim, setClaim] = useState<'idle' | 'claiming' | 'failed'>('idle')

  // INFO: Closing clears the earlier failure line, so the next opening asks anew.
  useEffect(() => {
    if (!isPricingModalOpened) {
      setClaim('idle')
    }
  }, [isPricingModalOpened])

  const projectLine =
    project.projectId === null
      ? null
      : project.access === 'locked'
        ? t.googleProject.limit(project.freeProject ?? '')
        : project.access === 'unclaimed'
          ? t.googleProject.claimLimit
          : null
  const claimable = project.access === 'unclaimed' ? project.projectId : null

  const onClaimClicked = (event: GestureEvent) => {
    if (claimable === null || claim === 'claiming' || !isUserGesture(event)) {
      return
    }

    const source = openedSource()

    setClaim('claiming')
    claimProject(claimable).then(
      (claimed) => {
        if (!claimed) {
          // INFO: Meanwhile another project became active in another tab. The verdict changes and the top line becomes
          // the one-project limit line, so no failure line is shown.
          setClaim('idle')
          return
        }

        trackConsoleTool('project_claim', source)
        setClaim('idle')
        onCloseClicked()
      },
      (e) => {
        console.log(e)
        setClaim('failed')
      },
    )
  }

  // When switching between the pricing and license dialogs, the clicked button (`Upgrade via license`, Back) is inside
  // the dialog being hidden, so focus dropped to `<body>` (measured 2026-10-27). The scrolling box of the newly shown
  // dialog takes it. Focus that is elsewhere (such as on the button that opened the dialog) is left alone. This comes
  // after the two hooks above, so the new dialog is already in the top layer.
  useLayoutEffect(() => {
    const shown = isLicenseModalOpened ? dimmedRef.current : isPricingModalOpened ? overlayRef.current : null
    const hidden = shown === dimmedRef.current ? overlayRef.current : dimmedRef.current

    if (shown === null || hidden === null) {
      return
    }

    const outer = document.activeElement
    // The actual focus, following open shadows down. If it is inside the dialog being hidden, it is about to drop to
    // `<body>`.
    let inner = outer

    while (inner?.shadowRoot?.activeElement) {
      inner = inner.shadowRoot.activeElement
    }

    if (outer === null || outer === document.body || (inner !== null && hidden.contains(inner))) {
      shown.querySelector<HTMLElement>('.modal')?.focus({ preventScroll: true })
    }
  }, [isPricingModalOpened, isLicenseModalOpened])
  // The number goes in bold in the place of `{limit}`. Word order differs by language, so the sentence cannot be cut
  // into a front and a back part (header comment of en.ts).
  const [limitBefore, limitAfter] = t.upgrade.activateUpTo.split('{limit}')
  // INFO: The feature lines of the two cards are the same list as in the pricing view of the toolbar popup
  // (utils/planFeatures.ts, 2026-11-20). The lines for what is done with a Google account (import, document history, ID
  // changes, user edits) are shown only in builds where those icons are shown.
  const { basic: basicFeatures, advanced: advancedFeatures } = planFeatures(t)

  // INFO: The confirmation and the "already running" state of the 5-pass pack (2026-10-07). It takes the place of the
  // information line of the license dialog (`licenseInfo`, 'the key arrives by email after the purchase'). That
  // information is no use to someone who has already entered a key, and the dialog height (348px) is fixed, so one more
  // line would make it scroll.
  const passNotice =
    passPrompt === null
      ? null
      : passPrompt.kind === 'confirm'
        ? passConfirmText(t, passPrompt)
        : t.pass.running(formatPassTime(passPrompt.endsAt, t.intl))
  const isConfirmingPass = passPrompt?.kind === 'confirm'

  return (
    <>
      {/* INFO: The overlay and the dialog can take focus (tabIndex -1), so clicking text or an empty place keeps
          focus here and not on `<body>`. An Escape that had dropped to `<body>` detached the panel filter card open
          below the pricing dialog of quick queries and killed the filter icon (measured 2026-10-27; the host only
          stops keys that come from inside it).
          Clicks inside the dialog go to the scrolling dialog, so arrow keys and PageDown scroll it. The license
          dialog (`.dimmed`) works the same way. */}
      <div
        ref={overlayRef}
        popover="manual"
        tabIndex={-1}
        className={`overlay ${isPricingModalOpened ? 'active' : ''}`}
      >
        <div className="modal" tabIndex={-1}>
          <div className="header">
            <div className="left">
              <div className="title">{t.upgrade.pricingTitle}</div>
            </div>
            <div className="right">
              <div
                role="button"
                tabIndex={0}
                aria-label={t.common.close}
                onClick={onCloseClicked}
                onKeyDown={onEnterOrSpace(onCloseClicked)}
                className="icon"
              >
                <CloseIcon />
              </div>
            </div>
          </div>

          <div className="body">
            {/* 2026-12-13: why the free plan is blocked in this project (see the header comment). The ways to fix it
                are [Activate this project] on the Free card, or Pro. */}
            {projectLine !== null ? (
              <div className="project-limit" role="status">
                <span>{projectLine}</span>
                {claim === 'failed' ? <span className="error-text">{t.googleProject.activateFailed}</span> : null}
              </div>
            ) : null}

            {/* 2026-10-07: if a pass of the 5-pass pack has ended in this profile, says so before the ways to buy
                and starts the next pass with the stored key (useUpgrade.ts). */}
            {endedPass ? <EndedPassBand endedPass={endedPass} nextPass={nextPass} /> : null}

            <div className="toggle-group">
              {PRICING_AUDIENCES.map((option) => (
                <div key={option} className={`toggle ${option === audience ? 'active' : ''}`}>
                  <button
                    type="button"
                    onClick={() => {
                      onClickAudience(option)
                    }}
                  >
                    <span className="label">{t.upgrade.audience[option]}</span>
                  </button>
                </div>
              ))}
            </div>

            <div className="plans">
              <div className="plan">
                <div className="top">
                  <div className="name">{t.upgrade.basicName}</div>
                  <div className="price-group">
                    <div className="price">$0</div>
                  </div>
                  {/* If there is no active project yet, this button is that confirmation (2026-12-13, see the header
                      comment). */}
                  {claimable !== null ? (
                    <button type="button" className="cta" disabled={claim === 'claiming'} onClick={onClaimClicked}>
                      {claim === 'claiming' ? t.googleProject.activating : t.googleProject.activateProject(claimable)}
                    </button>
                  ) : (
                    <div className="current">{t.upgrade.currentPlan}</div>
                  )}
                </div>

                <div className="bottom">
                  {basicFeatures.map((feature) => (
                    <div key={feature} className="feature">
                      <div className="icon">
                        <CheckIcon />
                      </div>
                      <div className="description">{feature}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className={`plan${isTeam ? ' team' : ''}`}>
                <div className="top">
                  <div className="name">{t.upgrade.advancedName}</div>
                  <div className="price-group">
                    <div className="price">{`$${price}`}</div>
                    {/* After the price: lifetime for Personal (paid once), per member per month for Team. The toggle
                        no longer states the period, so it is stated here. */}
                    <div className="duration">{isTeam ? t.upgrade.team.perMember : t.upgrade.term.lifetime}</div>
                  </div>
                  {/* Team Pro is not sold yet (2026-11-23). The button is disabled and says so, and does not go to
                      the license dialog. */}
                  {isTeam ? (
                    <button type="button" className="cta" disabled>
                      {t.upgrade.team.comingSoon}
                    </button>
                  ) : (
                    <button type="button" onClick={onLicenseClicked} className="cta">
                      {t.upgrade.viaLicense}
                    </button>
                  )}
                </div>

                <div className="bottom">
                  {/* On 2026-09-26~27 a line for the read meter was here. It was removed on 2026-09-28, when the
                      meter was opened to everyone.
                      Since 2026-09-29, features that do not depend on the plan are listed on the Free card (Basic
                      until 2026-11-23), and this list covers them with its first line, 'Everything in Free'.
                      On 2026-09-30 the indexes line (firestore.indexes.json) was added, making four. Rules export
                      was free, so it was only on the Free card.
                      On 2026-10-06 the refund line was taken out, making three. Refunds are for the lifetime license
                      only, so that line is shown below only when the toggle is on lifetime (since 2026-11-23, always
                      unless it is Team).
                      Since 2026-12-13 the list is two lines, 'Everything in Free' and 'All projects': the only limit
                      of the free plan is 1 active project, so the indexes line is on the Free card too. */}
                  {(isTeam ? t.upgrade.team.features : advancedFeatures).map((feature) => (
                    <div key={feature} className="feature">
                      <div className="icon">
                        <CheckIcon />
                      </div>
                      <div className="description">{feature}</div>
                    </div>
                  ))}

                  {refundable ? (
                    <div className="feature">
                      <div className="icon">
                        <CheckIcon />
                      </div>
                      <div className="description">{t.upgrade.refundPolicy}</div>
                    </div>
                  ) : null}

                  {/* The activation limit line of the lifetime license. From 2026-10-07 to 11-23, choosing one of
                      the two passes showed the description of that pass (`upgrade.termNote`) here. It was removed
                      because passes are no longer sold. Team does not have it. */}
                  {isTeam ? null : (
                    <div className="feature">
                      <div className="icon">
                        <CheckIcon />
                      </div>
                      <div className="description">
                        {limitBefore}
                        <strong className="highlight-number"> {activationLimit} </strong>
                        {limitAfter}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div ref={dimmedRef} popover="manual" tabIndex={-1} className={`dimmed ${isLicenseModalOpened ? 'active' : ''}`}>
        <div className="modal" tabIndex={-1}>
          <div className="header">
            <div className="left">
              <div
                role="button"
                tabIndex={0}
                aria-label={t.common.back}
                onClick={onBackClicked}
                onKeyDown={onEnterOrSpace(onBackClicked)}
                className="icon"
              >
                <BackIcon />
              </div>
              <div className="title">{t.upgrade.viaLicense}</div>
            </div>
            <div className="right"></div>
          </div>

          <div className="body">
            <div className={`information${passNotice ? ' pass' : ''}`} role={passNotice ? 'status' : undefined}>
              {passNotice ?? t.upgrade.licenseInfo}
            </div>

            <div className="license">
              {/* Sends someone who lost their key to Lemon Squeezy (2026-10-08). It goes at the end of the existing
                  label row, because the dialog height (348px) is fixed.
                  noreferrer: keeps the console address (project ID, collection path) from being passed on as Referer
                  (for the same reason as the roadmap link of the pricing dialog). */}
              <div className="label-row">
                <label htmlFor="licenseKey">{t.upgrade.licenseKey}</label>
                <a href={MY_ORDERS_URL} target="_blank" rel="noopener noreferrer" title={t.orders.hint}>
                  {t.orders.findKey}
                  <span className="icon">
                    <OpenInNewIcon />
                  </span>
                </a>
              </div>
              <input
                className={licenseKeyError ? 'invalid' : ''}
                type="text"
                id="licenseKey"
                placeholder={t.upgrade.pasteKey}
                value={licenseKey}
                onChange={onLicenseKeyChanged}
                disabled={isActivating}
              />
              <div className="error">
                {licenseKeyError ? (
                  <>
                    <div className="icon">
                      <ErrorIcon />
                    </div>
                    <div className="message">{licenseKeyError}</div>
                  </>
                ) : null}
              </div>
            </div>
          </div>

          <div className="footer">
            <div className="left">
              <div
                role="button"
                tabIndex={0}
                onClick={onPurchaseClicked}
                onKeyDown={onEnterOrSpace(onPurchaseClicked)}
                className="purchase"
              >
                {t.upgrade.getLicense}
              </div>
            </div>

            <div className="right">
              <button type="button" onClick={onCancelClicked} className="secondary" disabled={isActivating}>
                {t.upgrade.later}
              </button>
              <button type="button" onClick={onActivateClicked} className="primary" disabled={isActivating}>
                {isActivating ? <span className="loader" /> : null}
                {isConfirmingPass ? t.pass.start : t.upgrade.activate}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

/**
 * The band at the top of the pricing dialog (2026-10-07): a pass of this profile has ended. If any are left, 'Start
 * next pass (m left)' runs confirmation → activation with the stored key (the same hook as the ended card of the popup,
 * popup/useKeyActivation.ts). If none are left, it says that all are used, and the ways to buy are the dialog itself,
 * right below.
 */
function EndedPassBand({
  endedPass,
  nextPass,
}: {
  endedPass: NonNullable<ReturnType<typeof useUpgrade>['endedPass']>
  nextPass: ReturnType<typeof useUpgrade>['nextPass']
}) {
  const t = useMessages()
  const { isBusy, error, step, begin, confirm, reset } = nextPass

  return (
    <div className="pass-ended" role="status">
      <div className="text">
        <strong>{t.pass.ended(endedPass.number, endedPass.total)}</strong>
        {step?.kind === 'confirm' ? <span>{passConfirmText(t, step)}</span> : null}
        {endedPass.left === 0 ? <span>{t.pass.usedUp(endedPass.total)}</span> : null}
        {error ? <span className="error-text">{error}</span> : null}
      </div>

      {endedPass.left > 0 ? (
        <div className="actions">
          {step?.kind === 'confirm' ? (
            <>
              <button type="button" className="secondary" onClick={reset} disabled={isBusy}>
                {t.common.cancel}
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  confirm().catch((e) => console.log(e))
                }}
                disabled={isBusy}
              >
                {isBusy ? <span className="loader" /> : null}
                {t.pass.start}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="primary"
              onClick={() => {
                begin(endedPass.licenseKey).catch((e) => console.log(e))
              }}
              disabled={isBusy}
            >
              {isBusy ? <span className="loader" /> : null}
              {t.pass.startNext(endedPass.left)}
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}

// INFO: The three places above have onClick on a div. They are not changed to button because style.scss separates
// styles by tag name, as in `button.primary, div.primary`. Changing the tag would change the appearance, and the result
// can only be checked inside the Firebase Console, so there is no way to verify it here. So the tags stay, and only
// keyboard handling is added.
function onEnterOrSpace(handler: () => void) {
  return (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handler()
    }
  }
}
