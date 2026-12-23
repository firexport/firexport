import { createShadowRootUi } from '#imports'
import type { ContentScriptContext, ShadowRootContentScriptUi } from '#imports'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'

import { UpgradeDialogs } from '../ui/UpgradeDialogs'
import { useUpgrade } from '../ui/useUpgrade'
import { ClaimProjectDialog } from './ClaimProjectDialog'
import type { ClaimRequest } from './ClaimProjectDialog'
import { currentProjectPlan, setPlanDialogOpener } from './projectPlan'
import type { ProjectFeature } from './projectPlan'

// The host of the pricing dialog that a blocked feature opens (2026-12-13, projectPlan.ts). When there is no active
// project yet (`unclaimed`), it is a confirmation dialog instead of the pricing dialog (2026-12-15,
// ClaimProjectDialog.tsx). Console features are roots mounted separately per screen, so instead of attaching a dialog
// to each feature, **one** is kept at the end of `<body>`: the same place as the cloud save toast
// (cloudBackupToast.tsx) and the import dialog (import/dialogHost.tsx), in a closed shadow root. It is made on the
// first open and stays after closing (the next open reuses it). The pricing dialogs of the screens (such as the upgrade
// in the Export menu) still belong to those screens; it is the same component (UpgradeDialogs), so appearance and
// behavior are the same. When a license is activated here, the screens listen to the license entry in storage and read
// it again (licenseGate.ts), so there is nothing to hand over.
//
// The dialog is a popover in the top layer (useTopLayer.ts). Its entry points are buttons outside dialogs, so it is
// never opened from inside a `showModal()` (a popover outside the `showModal()` cannot be clicked).

export const PLAN_DIALOG_HOST_NAME = 'firexport-plan-dialog'

type PlanDialogRequest = { seq: number; feature: ProjectFeature; access: 'unclaimed' | 'locked' }

let context: ContentScriptContext | null = null
let host: ShadowRootContentScriptUi<{ root: Root }> | null = null
let creating: Promise<void> | null = null
let request: PlanDialogRequest | null = null
let seq = 0
let isShown = false
const listeners = new Set<() => void>()

/**
 * The context of the content script. The entry point (index.ts) passes it from `main`. The gatekeeper (`allowInProject`
 * in projectPlan.ts) opens the dialog through this host.
 */
export function setPlanDialogContext(ctx: ContentScriptContext): void {
  context = ctx
  setPlanDialogOpener((next) => {
    openPlanDialog(next).catch((e) => console.log(e))
  })
}

async function openPlanDialog(next: Omit<PlanDialogRequest, 'seq'>): Promise<void> {
  const ctx = context

  if (ctx === null || ctx.isInvalid) {
    return
  }

  await ensureHost(ctx)

  if (ctx.isInvalid) {
    return
  }

  pushRequest(next)
}

function pushRequest(next: Omit<PlanDialogRequest, 'seq'>): void {
  seq += 1
  request = { ...next, seq }

  for (const listener of listeners) {
    listener()
  }
}

async function ensureHost(ctx: ContentScriptContext): Promise<void> {
  if (host?.shadowHost?.isConnected) {
    return
  }

  if (creating === null) {
    creating = (async () => {
      host?.remove()
      host = await createShadowRootUi(ctx, {
        name: PLAN_DIALOG_HOST_NAME,
        mode: 'closed',
        // INFO: The dialog goes to the top layer, so where the host sits does not matter. style.scss sets its height to
        // 0 (so that no extra line appears at the end of `<body>`).
        position: 'inline',
        anchor: 'body',
        append: 'last',
        onMount(shadowBody: HTMLElement) {
          const container = document.createElement('div')
          shadowBody.append(container)
          const root = createRoot(container)
          root.render(<PlanDialogs />)
          return { root }
        },
        onRemove(mounted) {
          mounted?.root.unmount()
        },
      })
      host.mount()
    })().finally(() => {
      creating = null
    })
  }

  await creating
}

/**
 * Whether this host's pricing, license or confirmation dialog is up. It is a popover, so focus stays on the button that
 * was clicked. Where that button closes its own box on Escape (the quick query rows of the panel's filter card), this
 * is checked so that the card under the dialog is not closed (for the same reason as `isQuickQueryUpgradeOpen` in
 * quickQuery/dialogStore.ts). The host is a closed shadow root, so the answer comes from state, not from the DOM.
 */
export function isPlanDialogOpen(): boolean {
  return isShown
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function getRequest(): PlanDialogRequest | null {
  return request
}

/** The dialogs, drawn by the host. Tests draw them without the host (a closed shadow root). */
export function PlanDialogs() {
  const current = useSyncExternalStore(subscribe, getRequest, getRequest)
  const upgrade = useUpgrade({ onActivated: noop })
  const { open } = upgrade
  const [claim, setClaim] = useState<ClaimRequest | null>(null)
  const isOpen = upgrade.isPricingModalOpened || upgrade.isLicenseModalOpened || claim !== null

  useEffect(() => {
    isShown = isOpen
  }, [isOpen])

  // INFO: Opens once per request (`seq`), so clicking the same feature again opens it again. When there is no active
  // project yet, it is the confirmation dialog, and the project is the one in the current URL.
  useEffect(() => {
    if (current === null) {
      return
    }

    const { projectId } = currentProjectPlan()

    if (current.access === 'unclaimed' && projectId !== null) {
      setClaim({ feature: current.feature, projectId, serial: current.seq })
    } else {
      open('project_limit', { feature: current.feature, access: current.access })
    }
  }, [current, open])

  const closeClaim = useCallback(() => {
    setClaim(null)
  }, [])

  const onLocked = useCallback(
    (feature: ProjectFeature) => {
      open('project_limit', { feature, access: 'locked' })
    },
    [open],
  )

  return (
    <>
      <UpgradeDialogs {...upgrade} />
      <ClaimProjectDialog request={claim} onClose={closeClaim} onLocked={onLocked} />
    </>
  )
}

function noop() {}

/**
 * Tests only: makes a request without the host (the second half of `openPlanDialog`). `null` clears the previous
 * request (so that a newly drawn dialog does not open it).
 */
export function pushPlanDialogRequestForTest(next: Omit<PlanDialogRequest, 'seq'> | null): void {
  if (next === null) {
    request = null
    return
  }

  pushRequest(next)
}
