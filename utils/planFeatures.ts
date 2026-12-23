import { hasGoogleApiPermission } from './googleApi'
import type { Messages } from './i18n/messages/en'

/**
 * The feature lines of the two plan cards. The console's pricing dialog (app.content/ui/UpgradeDialogs.tsx) and the
 * toolbar popup's pricing view (popup/PlansView.tsx) draw **the same lists** (2026-11-20; before that the popup had
 * `popup.planFeatures`, three lines for Advanced). The refund line (lifetime only), the activation limit and the
 * descriptions of the passes are not here: they depend on the chosen term, so the drawing side adds them. The lines of
 * Team Pro (`upgrade.team.features`) are not here either: that is a different card.
 *
 * The lines that use the Google account (import, document history, ID change, user edits) appear only in builds that
 * show those icons (`identity` in the manifest, `hasGoogleApiPermission`): a feature that is not there is not listed
 * (on 2026-10-14 import and the Google connection were hidden until OAuth verification finished, `GOOGLE_API_RELEASE`
 * in scripts/google-api-release.mjs; every build has them since 2026-10-21 (1.4.14)).
 *
 * **The order of the lines is that of the landing site's pricing section** (decided 2026-11-23, see the comment on
 * `basicFeatures` in en.ts). Since 2026-12-13, Free has import after the first line (1 active project), and document
 * history, ID change and user edits after the sixth line of `basicFeatures` (JSON copy). Pro has no Google line: 'All
 * projects' covers every feature. The places are counted in lines of `basicFeatures`, so when lines are added to or
 * removed from that array, change the numbers below too (test/ui.upgrade.test.tsx and test/popup.render.test.tsx pin
 * the English lists as text). Before that (2026-11-23 to 12-13) three lines were inserted in Free (import, the latest 1
 * entry of document history, one project) and two in Pro (the full document history, all projects).
 */
export function planFeatures(t: Messages): { basic: string[]; advanced: string[] } {
  const { basicFeatures: basic, advancedFeatures: advanced } = t.upgrade

  if (!hasGoogleApiPermission()) {
    return { basic, advanced }
  }

  return {
    basic: [
      ...basic.slice(0, 1),
      t.upgrade.importFeature,
      ...basic.slice(1, 6),
      t.upgrade.googleFeature,
      ...basic.slice(6),
    ],
    advanced,
  }
}
