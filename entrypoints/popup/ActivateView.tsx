import type { ChangeEvent } from 'react'

import { useMessages } from '../../utils/i18n/current'
import { formatPassTime } from '../../utils/pass'
import { BackIcon, ErrorIcon, OpenInNewIcon } from '../app.content/ui/icons'
import { passConfirmText, useKeyActivation } from './useKeyActivation'

// The view for entering a license key. This used to be possible **only inside the console** (the license dialog of
// ui/UpgradeDialogs.tsx). A buyer had no way to enter the key outside the console, and that is why this view exists.
//
// It uses the same background path as the console: it asks first with `validateLicenseKey` and then activates with
// `activateLicenseKey`. The background also sends the `purchased` event (license.message.ts). As the comment there
// says, that event does not depend on a tab, so activating in the popup takes the same path.
//
// **It does not import the hook (ui/useUpgrade.ts).** That hook sends `ui_view` (`license_modal`) every time the dialog
// opens, and reusing it in the popup would silently start sending that event from a context with no tab and no account
// email. Only the two wrappers in `utils/` are used here.
//
// 2026-10-07: the flow is in `useKeyActivation.ts` (the same one as 'Start next pass' on the card of an ended pass).
// For a key of the 5-pass pack, it asks once more before activating, stating which pass would start now.

const PURCHASE_URL = 'https://firexport.lemonsqueezy.com/'

// The buyer page of Lemon Squeezy (My Orders): signing in with the email used for the purchase shows the key
// (2026-10-08, the same place as `LicenseLabel` of HomeView).
const MY_ORDERS_URL = 'https://app.lemonsqueezy.com/my-orders/login'

export function ActivateView({ onBack, onActivated }: { onBack: () => void; onActivated: () => Promise<void> }) {
  const t = useMessages()
  const [licenseKey, setLicenseKey] = useState('')
  const { isBusy, error, step, begin, confirm, reset } = useKeyActivation({ onActivated })

  const onChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      if (isBusy) {
        return
      }

      setLicenseKey(e.target.value)
      // When the key changes, both the error and the pass confirmation of the previous key are stale.
      reset()
    },
    [isBusy, reset],
  )

  const isConfirming = step?.kind === 'confirm'

  return (
    <main className="view">
      <div className="view-header">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t.common.back} disabled={isBusy}>
          <BackIcon />
        </button>
        <span className="title">{t.popup.activateTitle}</span>
      </div>

      <p className="blurb">{t.popup.activateBlurb}</p>

      <div className="field">
        {/* Sends someone who lost the key to Lemon Squeezy (2026-10-08). It goes at the end of the existing label
            row, so no row is added. */}
        <div className="label-row">
          <label htmlFor="licenseKey">{t.popup.licenseKey}</label>
          <a className="out-link" href={MY_ORDERS_URL} target="_blank" rel="noopener" title={t.orders.hint}>
            {t.orders.findKey}
            <span className="icon">
              <OpenInNewIcon />
            </span>
          </a>
        </div>
        <input
          className={error ? 'invalid' : ''}
          type="text"
          id="licenseKey"
          placeholder={t.popup.pasteKey}
          value={licenseKey}
          onChange={onChange}
          disabled={isBusy}
          autoComplete="off"
          spellCheck={false}
        />
        {error ? (
          <div className="error-row">
            <span className="icon">
              <ErrorIcon />
            </span>
            <span>{error}</span>
          </div>
        ) : null}
      </div>

      {step?.kind === 'running' ? (
        <div className="confirm" role="status">
          <p>{t.pass.running(formatPassTime(step.endsAt, t.intl))}</p>
        </div>
      ) : null}

      {/* 5-pass pack: activating starts the 72 hours, so it asks once more. During the confirmation these two
          buttons replace the Activate below. */}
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
      ) : null}

      <div className="actions">
        {isConfirming ? null : (
          <button
            type="button"
            className="primary"
            onClick={() => {
              begin(licenseKey).catch((e) => console.log(e))
            }}
            disabled={isBusy || !licenseKey}
          >
            {isBusy ? t.popup.activating : t.popup.activate}
          </button>
        )}
        <a className="secondary" href={PURCHASE_URL} target="_blank" rel="noopener">
          {t.popup.getLicense}
          <span className="icon">
            <OpenInNewIcon />
          </span>
        </a>
      </div>
    </main>
  )
}
