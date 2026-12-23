import type { ChangeEvent } from 'react'
import type { GatedLicense } from '../../../utils'
import { requestGetEndedPass } from '../../../utils'
import { getMessages } from '../../../utils/i18n/current'
import {
  LIFETIME_ACTIVATION_LIMIT,
  LIST_PRICE_USD,
  PRICING_AUDIENCES,
  type PricingAudience,
  TEAM_PRICE_USD,
} from '../../background/analytics/pricing'
import { useKeyActivation } from '../../popup/useKeyActivation'
import { trackUiView } from '../views'

// The list prices (`LIST_PRICE_USD`) and the choices of the Personal / Team toggle (`PRICING_AUDIENCES`) are in
// background/analytics/pricing.ts. They are kept outside the content script because two places draw them: the pricing
// dialog in the console and the toolbar popup. The activation limit of the lifetime license
// (`LIFETIME_ACTIVATION_LIMIT`) has been there too since 2026-11-20.

/**
 * Where the pricing dialog was opened from. Sent as `from` in the `ui_view` (`pricing_modal`) when the dialog opens
 * (2026-09-21). **It becomes a contract the moment it ships** (docs/analytics.md). `license_modal` is Back in the
 * license dialog. `quick_query` is a user who has used up the free quick queries (3 until 2026-11-17, 1 since then)
 * pressing the `+` of quick queries (2026-10-23, firestore/quickQuery/dialogHost.tsx). `doc_history` is a free user
 * with a connected Google account pressing 'See plans' on the locked screen of the document history dialog (2026-10-23,
 * firestore/history/DocHistoryDialog.tsx). `google_project` is a Basic user pressing [Activate all projects] in the
 * Google permission dialog of a project other than the free project ('active project' on screen) (2026-11-18,
 * ui/ProjectGate.tsx). `project_limit` is a free user pressing a feature in a project that is not the active project
 * (or while there is no active project yet) (2026-12-13, plan/projectPlan.ts); in that case `feature` (the feature
 * pressed) and `access` (`locked` | `unclaimed`) are sent as well.
 */
export type UpgradeSource =
  | 'export_menu'
  | 'export_notice'
  | 'license_modal'
  | 'quick_query'
  | 'doc_history'
  | 'google_project'
  | 'project_limit'

/**
 * What the license dialog draws when the key of a 5-pass pack is entered (2026-10-07). It comes from the verdict of
 * `validateLicenseKey` in the background (`PassCheck` in utils/pass.ts).
 * - `confirm`: activating starts pass number `number` right now. The Activate button becomes 'Start pass', and
 *   `/activate` is sent only after one more press.
 * - `running`: this key is already running in this profile. It is not activated (activating again would use up one more
 *   pass).
 */
export type PassPrompt =
  | { kind: 'confirm'; number: number; total: number; endsAt?: number }
  | { kind: 'running'; endsAt: number }

/**
 * The band at the top of the pricing dialog when a pass of this profile's 5-pass pack has ended (`requestGetEndedPass`
 * in utils/index.ts).
 */
export type EndedPass = { licenseKey: string; number: number; total: number; left: number }

// The state of the upgrade flow. Two steps: the pricing dialog (plan comparison), then the license dialog (entering and
// activating a key). UpgradeDialogs.tsx draws it, and anything can open it. Today that is '🚀 Upgrade' in the more menu
// of ExportButton and the button of the card after an export ('Get original values' of ExportNotice in Firestore, 'Get
// firestore.indexes.json' of TableFileNotice for indexes; both are `export_notice`). An export button on another
// surface or any other UI element only has to call `open`, passing where it is (`UpgradeSource`).
//
// The license state itself is not here. It belongs to the surface (useFirestoreApp), and this hook is only one of the
// ways to change it, so after a successful activation it hands the new license to onActivated and is done.
export function useUpgrade({
  onActivated,
}: {
  /** Called when activation succeeds. This is where the surface replaces its license state. */
  onActivated: (license: GatedLicense) => void
}) {
  const [isPricingModalOpened, setIsPricingModalOpened] = useState(false)
  const [isLicenseModalOpened, setIsLicenseModalOpened] = useState(false)

  // INFO: Where the pricing dialog was opened from. It is a ref and not state because the effect below reads it only
  // once, on "it opened": a change of this value must not send the event again. The two ways to open (open, Back) write
  // it right before they change the state.
  const openedFromRef = useRef<UpgradeSource>('export_menu')
  // INFO: What is sent along with where it was opened from: `feature` and `access` for `project_limit` (2026-12-13).
  // Empty for the others.
  const openedPropsRef = useRef<{ [key: string]: string }>({})

  // INFO: One `ui_view` each time a dialog opens (2026-09-17). It looks at the state and not at the button handlers so
  // that every way of opening counts: the pricing dialog opens through `open` and also through Back in the license
  // dialog. Both are opened by a press of the user, so they are not reduced to a single event like the more menu
  // (ExportButton). `from` says which way it was (2026-09-21); without it there is no telling whether the export card
  // sends people to the pricing dialog.
  useEffect(() => {
    if (isPricingModalOpened) {
      trackUiView('pricing_modal', { ...openedPropsRef.current, from: openedFromRef.current })
    }
  }, [isPricingModalOpened])

  useEffect(() => {
    if (isLicenseModalOpened) {
      trackUiView('license_modal')
    }
  }, [isLicenseModalOpened])

  // INFO: The 5-pass pack (2026-10-07). When a pass of this profile has ended, the pricing dialog says so **before the
  // ways to buy** and lets the user start the next pass with the stored key, so that a buyer whose pass ends while
  // working in the console does not have to look up the key in the mail again (the license dialog) or buy again. When
  // the key is not one whose pass has ended, the background returns null without the network. The flow is the same hook
  // as the ended card in the popup (popup/useKeyActivation.ts).
  const [endedPass, setEndedPass] = useState<EndedPass | null>(null)

  useEffect(() => {
    if (!isPricingModalOpened) {
      return
    }

    let isCurrent = true

    requestGetEndedPass()
      .then((ended) => {
        if (isCurrent) {
          setEndedPass(ended)
        }
      })
      .catch((e) => console.log(e))

    return () => {
      isCurrent = false
    }
  }, [isPricingModalOpened])

  /**
   * Reads the stored license again and hands it to the surface: when the next pass has started (here or elsewhere) or
   * is already running.
   */
  const refreshLicense = useCallback(async () => {
    const license = await requestGetLicense()

    if (license) {
      onActivated(license)
    }

    setEndedPass(null)
  }, [onActivated])

  const nextPass = useKeyActivation({
    onActivated: useCallback(async () => {
      await refreshLicense()
      setIsPricingModalOpened(false)
      alert(getMessages().upgrade.activated)
    }, [refreshLicense]),
    onRunning: refreshLicense,
  })

  const { reset: resetNextPass } = nextPass

  useEffect(() => {
    if (!isPricingModalOpened) {
      resetNextPass()
    }
  }, [isPricingModalOpened, resetNextPass])

  const open = useCallback((from: UpgradeSource, props: { [key: string]: string } = {}) => {
    openedFromRef.current = from
    openedPropsRef.current = props
    setIsPricingModalOpened(true)
  }, [])

  const onCloseClicked = useCallback(() => {
    setIsPricingModalOpened(false)
  }, [])

  const onLicenseClicked = useCallback(() => {
    setIsPricingModalOpened(false)
    setIsLicenseModalOpened(true)
  }, [])

  const onPurchaseClicked = useCallback(() => {
    window.open('https://firexport.lemonsqueezy.com/', '_blank')
  }, [])

  const [licenseKey, setLicenseKey] = useState('')
  const [licenseKeyError, setLicenseKeyError] = useState('')
  const [isActivating, setIsActivating] = useState(false)
  const [passPrompt, setPassPrompt] = useState<PassPrompt | null>(null)

  // INFO: The total number of passes in the verdict that was confirmed. When the activation comes back as
  // 'PassesUsedUp' (the last pass was used in another browser in the meantime), the message uses this number.
  const passTotalRef = useRef<number | null>(null)

  const onLicenseKeyChanged = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      if (isActivating) {
        return
      }

      setLicenseKey(e.target.value)
      // When the key changes, the verdict on the previous key is stale.
      setPassPrompt(null)

      if (licenseKeyError) {
        setLicenseKeyError('')
      }
    },
    [licenseKeyError, isActivating],
  )

  const onBackClicked = useCallback(() => {
    if (!isActivating) {
      setLicenseKey('')
      setPassPrompt(null)
    }

    setLicenseKeyError('')
    setIsLicenseModalOpened(false)
    openedFromRef.current = 'license_modal'
    openedPropsRef.current = {}
    setIsPricingModalOpened(true)
  }, [isActivating])

  const onCancelClicked = useCallback(() => {
    if (isActivating) {
      return
    }

    setLicenseKey('')
    setLicenseKeyError('')
    setPassPrompt(null)
    setIsLicenseModalOpened(false)
  }, [isActivating])

  /**
   * Sends `/activate` and closes the dialog on success. Throws on failure, and the caller turns it into a message.
   * `pass` marks an activation for which the pass was confirmed.
   */
  const activate = useCallback(
    async (pass = false) => {
      const license = await requestActivateLicenseKey(licenseKey, { pass })

      onActivated(license)
      setLicenseKey('')
      setPassPrompt(null)
      setIsLicenseModalOpened(false)
      setIsPricingModalOpened(false)

      alert(getMessages().upgrade.activated)
    },
    [licenseKey, onActivated],
  )

  const showActivationError = useCallback((e: unknown) => {
    console.log(e)

    const messages = getMessages()
    const defaultMessage = messages.upgrade.unknownError

    if (!(e instanceof Error)) {
      setLicenseKeyError(defaultMessage)
      return
    }

    if (e.name === 'PassesUsedUp') {
      setPassPrompt(null)
      setLicenseKeyError(passTotalRef.current !== null ? messages.pass.usedUp(passTotalRef.current) : e.message)
      return
    }

    setLicenseKeyError(e.name === 'KnownError' ? e.message || defaultMessage : defaultMessage)
  }, [])

  const onActivateClicked = useCallback(async () => {
    if (isActivating || !licenseKey) {
      return
    }

    setLicenseKeyError('')
    setIsActivating(true)

    try {
      // INFO: The second press, after the pass was confirmed. Only then is `/activate` sent (that one call is one
      // pass).
      if (passPrompt?.kind === 'confirm') {
        await activate(true)
        return
      }

      const { error, valid, pass } = await requestValidateLicenseKey(licenseKey)

      if (!valid) {
        setLicenseKeyError(error || getMessages().upgrade.invalidKey)
        return
      }

      // INFO: The key of a 5-pass pack (2026-10-07). Activation is the start of the 72 hours, so it is not activated
      // right away: the dialog says which pass it is and asks for one more press. A key that is already running (the
      // background answered without calling LS) is not activated. When all are used up, the message gives that number
      // instead of the English error from LS.
      if (pass) {
        if (pass.status === 'running') {
          setPassPrompt({ kind: 'running', endsAt: pass.endsAt })
          // This tab may not have known about that pass (it was started elsewhere), so the stored license is read again
          // to bring the surface in line.
          await refreshLicense()
          return
        }

        if (pass.status === 'usedUp') {
          setPassPrompt(null)
          setLicenseKeyError(getMessages().pass.usedUp(pass.total))
          return
        }

        passTotalRef.current = pass.total
        setPassPrompt({
          kind: 'confirm',
          number: pass.number,
          total: pass.total,
          ...(typeof pass.endsAt === 'number' ? { endsAt: pass.endsAt } : {}),
        })
        return
      }

      await activate()
    } catch (e) {
      showActivationError(e)
    } finally {
      setIsActivating(false)
    }
  }, [licenseKey, isActivating, passPrompt, activate, showActivationError, refreshLicense])

  // Personal and Team (2026-11-23, `PricingAudience` in pricing.ts, the same two as in the pricing view of the popup).
  // Personal is the Pro lifetime license, Team is Team Pro (not sold yet). From 2026-10-06 to 11-23 this was a term
  // toggle (3-day pass, 5-pass pack, lifetime; passes stopped being sold that same day), and before that 1 month, 1
  // year and lifetime.
  const [audience, setAudience] = useState<PricingAudience>(PRICING_AUDIENCES[0])

  const onClickAudience = useCallback((next: PricingAudience) => {
    setAudience(next)
  }, [])

  /** Team is selected: the Pro card draws the price and rows of Team Pro and the button is disabled. */
  const isTeam = audience === 'team'

  // INFO: The numbers come from the list price table (pricing.ts). It is the same constant the purchased event values
  // revenue with, so a price change is made in one place. Personal is the lifetime price, Team is the price per member
  // per month.
  const price = isTeam ? TEAM_PRICE_USD : LIST_PRICE_USD.lifetime

  // INFO: The number in the activation limit row of the lifetime license (`LIFETIME_ACTIVATION_LIMIT` in pricing.ts,
  // also drawn by the pricing view of the popup). From 2026-10-07 to 11-23, selecting one of the two passes showed the
  // description of that pass (`upgrade.termNote`) instead of the limit row. It was removed because passes are no longer
  // sold.
  const activationLimit = LIFETIME_ACTIVATION_LIMIT

  // INFO: The 7-day refund is for the lifetime license only (2026-10-06). The pricing dialog draws the refund row only
  // when this is true; Team does not have it.
  const refundable = !isTeam

  /**
   * Where the currently open pricing dialog was opened from and what was sent along with it. Included in the
   * `console_tool` of [Activate this project ({ID})] (2026-12-13, UpgradeDialogs.tsx).
   */
  const openedSource = useCallback(
    (): { [key: string]: string } => ({ ...openedPropsRef.current, from: openedFromRef.current }),
    [],
  )

  return {
    isPricingModalOpened,
    isLicenseModalOpened,
    open,
    openedSource,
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
  }
}
