import { useMessages } from '../../utils/i18n/current'
import type { Messages } from '../../utils/i18n/messages/en'
import { formatPassTime } from '../../utils/pass'

// The flow that attaches a key. Shared by the popup's activation view (ActivateView) and 'Start next pass' on the card
// of an ended pass (HomeView) (2026-10-07).
//
// The order is the same as before: ask with `validateLicenseKey` first, then attach with `activateLicenseKey`. For a
// 5-pass key it asks once more in between, because the activation is the very moment the 72 hours of that pass start,
// and it cannot be undone. When the background says that the key is already running in this profile (it answered
// without calling LS), the key is not attached. When all passes are used, it says so with their number instead of the
// English error of LS. A key that is not a pass is attached right away, as before.
//
// The license dialog in the console (app.content/ui/useUpgrade.ts) has the same flow, but **that hook is not imported
// here**, because it sends `ui_view` every time the dialog opens (see the header comment of ActivateView). In the other
// direction, the console's pricing dialog **does use this hook**: the band that starts the next pass with the stored
// key in a profile whose pass has ended (`.pass-ended` in UpgradeDialogs.tsx) has the same flow as the popup's ended
// card (2026-10-07).

/**
 * `confirm.endsAt` exists only when the key expires sooner than 72 hours from now (`PassCheck` in utils/pass.ts). The
 * confirmation then names that time.
 */
export type PassStep =
  | { kind: 'confirm'; number: number; total: number; endsAt?: number }
  | { kind: 'running'; endsAt: number }
  | null

/**
 * The confirmation text of a pass, shared by two places in the popup and two dialogs in the console. When the key
 * expires sooner than 72 hours from now, it names that time instead of '72 hours' (`pass.confirmUntil`).
 */
export function passConfirmText(t: Messages, prompt: { number: number; total: number; endsAt?: number }): string {
  const until = typeof prompt.endsAt === 'number' ? formatPassTime(prompt.endsAt, t.intl) : ''

  return until ? t.pass.confirmUntil(prompt.number, prompt.total, until) : t.pass.confirm(prompt.number, prompt.total)
}

export function useKeyActivation({
  onActivated,
  onRunning,
}: {
  onActivated: () => Promise<void>
  /**
   * For when the background answers 'already running in this profile'. If given, it is called instead of showing that
   * notice, so that the card of an ended pass can read again a pass that was started on another device in the meantime
   * and turn into the running card. Without it (the activation view) the notice is drawn.
   */
  onRunning?: () => Promise<void>
}) {
  const t = useMessages()
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState('')
  const [step, setStep] = useState<PassStep>(null)

  // The key being confirmed and its total number of passes. The confirm button attaches this key.
  const keyRef = useRef('')
  const totalRef = useRef<number | null>(null)

  const errorText = useCallback(
    (e: unknown) => {
      if (e instanceof Error && e.name === 'PassesUsedUp' && totalRef.current !== null) {
        return t.pass.usedUp(totalRef.current)
      }

      return e instanceof Error ? e.message : String(e)
    },
    [t],
  )

  const activate = useCallback(
    async (key: string, pass = false) => {
      await requestActivateLicenseKey(key, { pass })
      setStep(null)
      await onActivated()
    },
    [onActivated],
  )

  /** Starts with one key. Leading and trailing spaces are dropped, because they come along when pasting. */
  const begin = useCallback(
    async (rawKey: string) => {
      const key = rawKey.trim()

      if (isBusy || !key) {
        return
      }

      setError('')
      setStep(null)
      setIsBusy(true)

      try {
        // INFO: It asks first because `/activate` uses up one of the activations **irreversibly**. A wrong key must not
        // burn one. The order is the same as in the console's flow.
        const { error: validationError, valid, pass } = await requestValidateLicenseKey(key)

        if (!valid) {
          setError(validationError || t.popup.invalidKey)
          return
        }

        if (pass) {
          if (pass.status === 'running') {
            if (onRunning) {
              await onRunning()
              return
            }

            setStep({ kind: 'running', endsAt: pass.endsAt })
            return
          }

          if (pass.status === 'usedUp') {
            setError(t.pass.usedUp(pass.total))
            return
          }

          keyRef.current = key
          totalRef.current = pass.total
          setStep({
            kind: 'confirm',
            number: pass.number,
            total: pass.total,
            ...(typeof pass.endsAt === 'number' ? { endsAt: pass.endsAt } : {}),
          })
          return
        }

        await activate(key)
      } catch (e) {
        console.log(e)
        setError(errorText(e))
      } finally {
        setIsBusy(false)
      }
    },
    [isBusy, activate, errorText, onRunning, t],
  )

  /** The confirmation of a pass. This one call is `/activate`, and it is one pass. */
  const confirm = useCallback(async () => {
    if (isBusy || step?.kind !== 'confirm') {
      return
    }

    setError('')
    setIsBusy(true)

    try {
      // `pass: true` tells the background that this activation was confirmed as a pass (so it can say 'All N passes
      // used' even when the limit error of LS has no meta).
      await activate(keyRef.current, true)
    } catch (e) {
      console.log(e)
      setStep(null)
      setError(errorText(e))
    } finally {
      setIsBusy(false)
    }
  }, [isBusy, step, activate, errorText])

  const reset = useCallback(() => {
    setStep(null)
    setError('')
  }, [])

  return { isBusy, error, step, begin, confirm, reset }
}
