import type { ActivationInfo } from '../../utils'
import { useMessages } from '../../utils/i18n/current'
import type { Messages } from '../../utils/i18n/messages/en'
import { formatPassTime } from '../../utils/pass'
import type { PassInfo } from '../../utils/pass'
import { variantOf } from '../background/analytics/pricing'
import { ErrorIcon, OpenInNewIcon } from '../app.content/ui/icons'
import type { LicenseState } from './App'
import { CONSOLE_URL } from './consoleFeatures'
import type { ConsoleScreenId } from './consoleFeatures'
import { FeatureRows } from './FeatureRows'
import { passConfirmText, useKeyActivation } from './useKeyActivation'

// The first screen of the popup. The top has the buttons added to the console (one row per screen, `FeatureRows`) and
// the button that goes to the console; the bottom has the license status.
//
// **The order is the point.** Without a license this screen used to be the single line `License is not activated.`, and
// someone who clicked the icon right after installing stopped there. So the console comes first, on free and paid plans
// alike. Until 2026-11-20 that place held two lines, "go to the query builder and export"; now it shows the buttons
// added to each console screen, because the extension does more than export.
//
// The console link (`CONSOLE_URL`, consoleFeatures.tsx) is a plain link and does not use the `tabs` permission. An
// added permission turns off every existing install until the user consents again.
//
// The text follows the popup's language (utils/i18n, 2026-09-27). **The height is a contract**: the number of lines can
// differ by language, so translations are kept no longer than the English (see the header comment of
// utils/i18n/messages/en.ts).

const PURCHASE_URL = 'https://firexport.lemonsqueezy.com/'

// Lemon Squeezy's page for buyers (My Orders). Signing in with the email used for the purchase shows the keys, receipts
// and activations (2026-10-08, `LicenseLabel`).
const MY_ORDERS_URL = 'https://app.lemonsqueezy.com/my-orders/login'

export function HomeView({
  license,
  onRetry,
  onDeactivated,
  onSeePlans,
  onActivate,
  onSeeFeatures,
}: {
  license: LicenseState
  onRetry: () => Promise<void>
  onDeactivated: () => void
  onSeePlans: () => void
  onActivate: () => void
  /** A console screen row at the top: opens the buttons view starting at that screen (FeaturesView.tsx). */
  onSeeFeatures: (screen: ConsoleScreenId) => void
}) {
  const t = useMessages()

  return (
    <main className="view">
      <section>
        <h2 className="section-title">{t.popup.features.title}</h2>
        <FeatureRows onOpen={onSeeFeatures} />
        <div className="actions">
          <a className="primary" href={CONSOLE_URL} target="_blank" rel="noopener">
            {t.popup.openConsole}
            <span className="icon">
              <OpenInNewIcon />
            </span>
          </a>
        </div>
      </section>

      <section>
        <h2 className="section-title">{t.popup.plan}</h2>
        <LicenseCard license={license} onRetry={onRetry} onDeactivated={onDeactivated} onActivate={onActivate} />
      </section>

      {license.status === 'none' ? (
        <div className="actions">
          <button type="button" className="secondary" onClick={onSeePlans}>
            {t.popup.seePlans}
          </button>
          <button type="button" className="secondary" onClick={onActivate}>
            {t.popup.activateKey}
          </button>
        </div>
      ) : null}
    </main>
  )
}

function LicenseCard({
  license,
  onRetry,
  onDeactivated,
  onActivate,
}: {
  license: LicenseState
  onRetry: () => Promise<void>
  onDeactivated: () => void
  onActivate: () => void
}) {
  const t = useMessages()

  if (license.status === 'loading') {
    return (
      <div className="card">
        <div className="skeleton" role="status" aria-label={t.popup.checkingLicense}>
          <span />
          <span />
          <span />
        </div>
      </div>
    )
  }

  if (license.status === 'error') {
    return (
      <div className="card">
        <div className="error-row">
          <span className="icon">
            <ErrorIcon />
          </span>
          <span>{license.message || t.popup.errorOccurred}</span>
        </div>
        <div className="actions">
          <button
            type="button"
            className="secondary"
            onClick={() => {
              onRetry().catch((e) => console.log(e))
            }}
          >
            {t.common.tryAgain}
          </button>
        </div>
      </div>
    )
  }

  if (license.status === 'none') {
    return <BasicCard />
  }

  // INFO: The 5-pass pack (2026-10-07). A key whose pass has ended is still valid at LS, so it arrives as active rather
  // than 'none', and is split off here into the 'ended' card. That card starts the next pass with the same key.
  if (license.activation.pass?.ended) {
    return (
      <EndedPass
        activation={license.activation}
        pass={license.activation.pass}
        onActivate={onActivate}
        onReload={onRetry}
        onRemoved={onDeactivated}
      />
    )
  }

  return (
    <ActiveLicense
      activation={license.activation}
      onDeactivated={onDeactivated}
      onActivate={onActivate}
      onReload={onRetry}
    />
  )
}

/**
 * The card for when there is no license: the plan name (Free since 2026-11-23) and one line. From 2026-10-06 to 11-23 a
 * second line opened the landing site's roadmap ('More free features are on the way. See the roadmap.'). It was removed
 * together with the same line in the console's pricing dialog and the pricing view, when the landing site dropped every
 * line saying that more features are coming.
 */
function BasicCard() {
  const t = useMessages()

  return (
    <div className="card">
      <div className="plan-badge">
        <span className="dot" />
        {t.upgrade.basicName}
      </div>
      <p className="blurb">{t.popup.basicBlurb}</p>
    </div>
  )
}

function ActiveLicense({
  activation,
  onDeactivated,
  onActivate,
  onReload,
}: {
  activation: ActivationInfo
  onDeactivated: () => void
  onActivate: () => void
  onReload: () => Promise<void>
}) {
  const t = useMessages()
  const [isConfirming, setIsConfirming] = useState(false)
  const [isDeactivating, setIsDeactivating] = useState(false)
  const [error, setError] = useState('')
  const pass = activation.pass ?? null
  const passEndsAt = pass?.endsAt ?? null

  // INFO: If the pass ends while the popup is open, it reads again and switches to the 'ended' card. No timer is set
  // when more than an hour is left: the popup does not stay open that long, and setTimeout has an upper limit too.
  useEffect(() => {
    if (passEndsAt === null) {
      return
    }

    const delay = passEndsAt - Date.now()

    if (delay > 60 * 60 * 1000) {
      return
    }

    const timer = setTimeout(() => {
      onReload().catch((e) => console.log(e))
    }, Math.max(0, delay) + 1000)

    return () => {
      clearTimeout(timer)
    }
  }, [passEndsAt, onReload])

  const onConfirm = useCallback(async () => {
    setError('')
    setIsDeactivating(true)

    try {
      await requestDeactivateLicense()
      setIsConfirming(false)
      onDeactivated()
    } catch (e) {
      console.log(e)
      // The background refused to deactivate a pass key (there is no button, so this is reached only from an outdated
      // screen).
      setError(
        e instanceof Error && e.name === 'PassNoDeactivate'
          ? t.pass.noDeactivate
          : e instanceof Error
            ? e.message
            : String(e),
      )
    } finally {
      setIsDeactivating(false)
    }
  }, [onDeactivated, t])

  return (
    <div className="card">
      <div className="plan-badge advanced">
        <span className="dot" />
        {t.popup.advancedTier(tierLabel(t, activation))}
      </div>

      {pass ? (
        <PassFacts activation={activation} pass={pass} />
      ) : (
        <dl className="facts">
          {/* The masking still keeps only the first 8 characters: the dev license stub uses those eight characters
              (`FIREXPOR…`) as the mark that tells it apart from a real one (background/devLicense.ts).
              **Only this row is full width.** A LemonSqueezy key has 36 characters, one more than fits in the value
              cell (about 276px), so the last asterisk dropped to the next line (measured 2026-09-23). Instead of
              shortening the value, the label and value were stacked. */}
          <LicenseLabel />
          <dd className="wide key">{maskLicenseKey(activation.licenseKey)}</dd>

          <dt>{t.popup.activations}</dt>
          {/* Passing a key without a limit (LS's `activation_limit` is null) to `activationsOf` makes `n(null)`
              throw, and the whole popup goes blank (2026-11-07). */}
          <dd>
            {activation.activationLimit === null
              ? t.popup.activationsUnlimited(activation.activationUsage)
              : t.popup.activationsOf(activation.activationUsage, activation.activationLimit)}
          </dd>

          <dt>{t.popup.expires}</dt>
          <dd>{activation.expiresAt ? new Date(activation.expiresAt).toLocaleString(t.intl) : t.popup.never}</dd>

          <dt>{t.popup.activated}</dt>
          <dd>{new Date(activation.activatedAt).toLocaleString(t.intl)}</dd>
        </dl>
      )}

      {error ? (
        <div className="actions">
          <span className="error-row">
            <span className="icon">
              <ErrorIcon />
            </span>
            <span>{error}</span>
          </span>
        </div>
      ) : null}

      {pass ? (
        // INFO: A pass key has no Deactivate: deactivating at LS gives the usage back and revives a used pass (the
        // background refuses it too). 'Use another key' first says that switching keys ends the running pass here. That
        // text takes the same place and the same height as the deactivation confirmation (popup 600px).
        isConfirming ? (
          <div className="confirm">
            <p>{t.pass.switchWarning}</p>
            <div className="actions">
              <button type="button" className="secondary" onClick={() => setIsConfirming(false)}>
                {t.popup.keepIt}
              </button>
              <button type="button" className="primary" onClick={onActivate}>
                {t.popup.useAnotherKey}
              </button>
            </div>
          </div>
        ) : (
          <div className="actions">
            <button type="button" className="text-button" onClick={() => setIsConfirming(true)}>
              {t.popup.useAnotherKey}
            </button>
          </div>
        )
      ) : isConfirming ? (
        // This used to be an `alert()`. In the popup an alert blocks the browser UI and does not let us choose the
        // confirmation text either, so the question is asked inside the same card.
        <div className="confirm">
          <p>{t.popup.deactivateConfirm}</p>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => setIsConfirming(false)}
              disabled={isDeactivating}
            >
              {t.popup.keepIt}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                onConfirm().catch((e) => console.log(e))
              }}
              disabled={isDeactivating}
            >
              {isDeactivating ? t.popup.deactivating : t.popup.deactivate}
            </button>
          </div>
        </div>
      ) : (
        <div className="actions">
          <button type="button" className="text-button danger" onClick={() => setIsConfirming(true)}>
            {t.popup.deactivate}
          </button>
          <span className="sep" aria-hidden="true">
            ·
          </span>
          <button type="button" className="text-button" onClick={onActivate}>
            {t.popup.useAnotherKey}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * The plan name on the active card. If the variant is known, it is the name in the price list (3-day pass, 5 passes,
 * lifetime: `upgrade.term`, 2026-10-07). If it is unknown, or one of the old 1 month and 1 year terms, it is still
 * decided by the expiry time: Lifetime without one, Subscription with one. LemonSqueezy does not give the tier name.
 */
function tierLabel(t: Messages, activation: ActivationInfo): string {
  const { tier } = variantOf(activation.variantId)

  if (tier === 'pass' || tier === 'pass_5' || tier === 'lifetime') {
    return t.upgrade.term[tier]
  }

  return activation.expiresAt ? t.popup.subscription : t.popup.lifetime
}

/**
 * The details of the running pass: the key, which pass it is and when it ends, and by when the remaining passes must be
 * started. They replace the three rows for activation count, expiry and activation time (one row fewer, so that the
 * 'Use another key' warning below fits in the same height as the deactivation confirmation).
 */
function PassFacts({ activation, pass }: { activation: ActivationInfo; pass: PassInfo }) {
  const t = useMessages()
  const useBy = formatPassTime(pass.keyExpiresAt, t.intl)

  return (
    <dl className="facts">
      <dt className="wide">{t.popup.license}</dt>
      <dd className="wide key">{maskLicenseKey(activation.licenseKey)}</dd>

      <dt>{t.pass.label}</dt>
      <dd>{t.pass.ofEnds(pass.number, pass.total, formatPassTime(pass.endsAt, t.intl))}</dd>

      {useBy ? (
        <>
          <dt>{t.pass.useBy}</dt>
          <dd>{useBy}</dd>
        </>
      ) : null}
    </dl>
  )
}

/**
 * The card of a key whose pass has ended (2026-10-07). This profile is on Basic; the key and the instance stay in
 * storage (the record of used passes). If passes are left, it starts the next one with the same key (after a
 * confirmation, useKeyActivation.ts); if not, it says they are used up and sends the user to the store.
 */
function EndedPass({
  activation,
  pass,
  onActivate,
  onReload,
  onRemoved,
}: {
  activation: ActivationInfo
  pass: PassInfo
  onActivate: () => void
  onReload: () => Promise<void>
  /** After "Remove this key": the popup goes back to having no license (Basic). */
  onRemoved: () => void
}) {
  const t = useMessages()
  const [isRemoving, setIsRemoving] = useState(false)
  const [removeError, setRemoveError] = useState('')

  // INFO: Removes a used-up key from this profile only (2026-10-08). It is not an LS deactivation, so used passes stay
  // used, and the ledger stays, so entering the same key again says 'used up'. It does not ask for confirmation,
  // because there is nothing to undo (entering the key again gives the same card).
  const onRemove = useCallback(async () => {
    setRemoveError('')
    setIsRemoving(true)

    try {
      await requestRemovePassKey()
      onRemoved()
    } catch (e) {
      console.log(e)
      setRemoveError(e instanceof Error ? e.message : String(e))
    } finally {
      setIsRemoving(false)
    }
  }, [onRemoved])
  // 'running': in the meantime the next pass was started somewhere else (a synced device, the console). Reading again
  // turns this into the running card.
  const { isBusy, error, step, begin, confirm, reset } = useKeyActivation({
    onActivated: onReload,
    onRunning: onReload,
  })
  // With no passes left, the 'use by' line has no meaning.
  const useBy = pass.left > 0 ? formatPassTime(pass.keyExpiresAt, t.intl) : ''

  return (
    <div className="card">
      <div className="plan-badge">
        <span className="dot" />
        {t.pass.ended(pass.number, pass.total)}
      </div>

      <dl className="facts">
        <dt className="wide">{t.popup.license}</dt>
        <dd className="wide key">{maskLicenseKey(activation.licenseKey)}</dd>

        {useBy ? (
          <>
            <dt>{t.pass.useBy}</dt>
            <dd>{useBy}</dd>
          </>
        ) : null}
      </dl>

      {error ? (
        <div className="actions">
          <span className="error-row">
            <span className="icon">
              <ErrorIcon />
            </span>
            <span>{error}</span>
          </span>
        </div>
      ) : null}

      {step?.kind === 'confirm' ? (
        <div className="confirm">
          <p>{passConfirmText(t, step)}</p>
          <div className="actions">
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
              {isBusy ? t.popup.activating : t.pass.start}
            </button>
          </div>
        </div>
      ) : pass.left > 0 ? (
        <div className="actions">
          <button
            type="button"
            className="primary"
            onClick={() => {
              begin(activation.licenseKey).catch((e) => console.log(e))
            }}
            disabled={isBusy}
          >
            {t.pass.startNext(pass.left)}
          </button>
          <button type="button" className="text-button" onClick={onActivate} disabled={isBusy}>
            {t.popup.useAnotherKey}
          </button>
        </div>
      ) : (
        <>
          <p className="blurb">{t.pass.usedUp(pass.total)}</p>
          {removeError ? (
            <div className="actions">
              <span className="error-row">
                <span className="icon">
                  <ErrorIcon />
                </span>
                <span>{removeError}</span>
              </span>
            </div>
          ) : null}
          <div className="actions">
            {/* target="_blank" is required (for the same reason as the footer links of App.tsx;
                test/popup.render.test.tsx goes through every view and pins it). */}
            <a className="primary" href={PURCHASE_URL} target="_blank" rel="noopener">
              {t.popup.getLicense}
              <span className="icon">
                <OpenInNewIcon />
              </span>
            </a>
            <button type="button" className="text-button" onClick={onActivate} disabled={isRemoving}>
              {t.popup.useAnotherKey}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                onRemove().catch((e) => console.log(e))
              }}
              disabled={isRemoving}
            >
              {t.pass.removeKey}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/**
 * The `License` row of the license card: the label and the Lemon Squeezy link at the end of the row (2026-10-08).
 * Signing in with the email used for the purchase shows the keys, receipts and activations; the route table of that
 * page also has a way to delete an activation (instance).
 * **It is only on active cards that are not passes.** The two cards of the 5-pass pack (`PassFacts`, `EndedPass`) keep
 * the earlier label: deleting an instance on that page lowers LS's usage and revives a used pass, so we do not send
 * users that way (decided the same day). **It sits on a label row that already existed, so the card height is
 * unchanged**: the active card with its deactivation confirmation unfolded comes closest to 600px.
 */
function LicenseLabel() {
  const t = useMessages()

  return (
    <dt className="wide label-row">
      {t.popup.license}
      {/* target="_blank" is required (for the same reason as the footer links of App.tsx; test/popup.render.test.tsx
          goes through every view and pins it). */}
      <a className="out-link" href={MY_ORDERS_URL} target="_blank" rel="noopener" title={t.orders.hint}>
        {t.orders.manage}
        <span className="icon">
          <OpenInNewIcon />
        </span>
      </a>
    </dt>
  )
}

/**
 * Keeps only the first 8 characters and covers the rest with asterisks. 8 characters or fewer stay as they are (the
 * behavior has not changed).
 */
export function maskLicenseKey(licenseKey: string): string {
  if (licenseKey.length <= 8) {
    return licenseKey
  }

  return licenseKey.slice(0, 8) + '*'.repeat(licenseKey.length - 8)
}
