import type { ComponentType } from 'react'

import type { FeatureKey, OffFeatures } from '../../utils/featureSwitches'
import { hasGoogleApiPermission } from '../../utils/googleApi'
import type { Messages } from '../../utils/i18n/messages/en'
import type { MockScene } from './consoleMock'
import {
  AddIcon,
  BarChartIcon,
  BoltIcon,
  ChartIcon,
  ColumnsIcon,
  CopyIcon,
  EditIcon,
  ExportIcon,
  GeminiSparkIcon,
  GoToIcon,
  HistoryIcon,
  ImportIcon,
  InfoIcon,
  VisibilityIcon,
  WidenIcon,
} from '../app.content/ui/icons'

// The buttons Firexport adds to the console. The rows on the first screen and in the settings of the popup
// (FeatureRows.tsx) and the view those rows open (FeaturesView.tsx) both draw this one table (2026-11-20), so that it
// is clear at a glance which buttons besides export are added to the console. The two 'How to use' lines before that
// only described exporting from the query builder.
//
// - **The structure is console screen → spot → button**, the order in which a user looks for a button in the console. A
//   screen is a product name in the console's left navigation (Firestore, Authentication; not translated), a spot is a
//   place within that screen (query builder, collection, document …), and a button is what we add at that spot.
// - **The order starts with what is used most** (2026-12-13). Buttons are in the order of how much they are used, and
//   spots in the order of their most used button. Used means **completed** (exported, copied, saved, moved, run,
//   inserted, created); for buttons whose use is viewing, it means viewed (the Console usage page, the query explain
//   card, the user details card). Opening a dialog (`ui_view`) does not count. The two imports have no event for
//   completion, so they are last at their spot. The feature list of the landing site follows the same criterion. The
//   comment next to a button is the event that measures it.
//   **Until it can be measured, a new button goes right after the most used button of its screen.** Added the same day:
//   Query in plain words and showing fields in the list (2.0.2 and 2.0.3, collection), and Columns and Widen table
//   (2.0.2, user list). That made collection the second spot, and Script (view switch) of 2026-12-16 went before it by
//   the same rule.
// - The field for querying in plain words appears above the quick query list: in the filter card of the Panel view and
//   in the quick query box of the query builder and query editor. The box is visible only after clicking Quick query,
//   so only the filter card is shown. Its name is the name of the field (`news.items.queryInWords`, the same as in the
//   news), because the field in the console has only placeholder text.
// - **The text is exactly the text in the console**: the message keys of the buttons, menu items and dialog titles are
//   used as they are (`docRename.menuItem` …), so the name seen in the console and the name here do not drift apart.
//   The only new texts are the names of the spots and the names of the copy buttons that are icon-only in the console
//   (`popup.features`).
// - **The icons are the console's too.** The items inserted into the console's ⋮ menus (`ui/consoleMenu.ts`), the query
//   builder button of the editor, the read meter tab and the Script segment of the view switch carry the logo, so here
//   they do too (`logo`). The two options of adding a user (inside the ⋮ of the split button), which are text without
//   an icon in the console, get an icon for their meaning: + for advanced, import for several at once.
// - **There are no descriptions** (text on screen is only names, states, buttons and errors). The name of a button says
//   what it does.
// - **Plans and Google sign-in are not marked.** Everyone sees these buttons; if one is gated, the console says so on
//   the click.
// - **Every button has a scene in the console preview** (`scenes`, the same day): clicking shows, as it really looks,
//   on which page and where it was added. A scene is a screen and an open overlay of the console drawing
//   (consoleMock.tsx), plus the `data-mock` names of the button to highlight and the place to zoom in on. A button with
//   several places has several scenes, and their names (`label`) become a toggle (exports of rules, indexes and query
//   insights). Export and quick queries appear in both the query builder and the query editor, but only the query
//   builder (Standard, the more common one) is shown.
// - **Each row is one switch** (2026-12-20, utils/featureSwitches.ts). The stored name is the three ids
//   `screen/spot/button` (`featureKeyOf`), so an id does not change once it has shipped. A new button also has to be
//   added to `FEATURE_KEYS` in that file, and its place in the console has to remove it when it is turned off.
// - When a feature is added or removed, this table changes with it. `test/popup.features.test.tsx` pins the order of
//   the screens, spots and buttons, their text in the nine languages, and that the names in the scenes exist in the
//   drawing.

export type FeatureIconName =
  | 'export'
  | 'bolt'
  | 'barChart'
  | 'chart'
  | 'logo'
  | 'goto'
  | 'import'
  | 'copy'
  | 'edit'
  | 'history'
  | 'info'
  | 'add'
  | 'spark'
  | 'visibility'
  | 'columns'
  | 'widen'

export type FeatureScene = {
  scene: MockScene
  /** The text of the toggle when there are several scenes. */
  label?: (t: Messages) => string
}

export type ConsoleFeature = {
  /** The name used by the tests and by `data-feature`. Unique within its spot. */
  id: string
  icon: FeatureIconName
  label: (t: Messages) => string
  scenes: readonly FeatureScene[]
  /**
   * Does not appear in the console of a build without Google sign-in (no `identity` in the manifest); `consoleScreens`
   * leaves it out.
   */
  needsGoogle?: true
}

/** For a single scene. */
const at = (scene: MockScene): readonly FeatureScene[] => [{ scene }]

export type FeatureSpot = {
  id: string
  label: (t: Messages) => string
  features: readonly ConsoleFeature[]
}

export type ConsoleScreenId = 'firestore' | 'auth'

export type ConsoleScreen = {
  id: ConsoleScreenId
  /** The product name in the console's navigation. Not translated (a rule in the header comment of en.ts). */
  name: string
  spots: readonly FeatureSpot[]
}

/**
 * The first screen of the Firebase console: `Open Firebase Console` on the first screen and in the button view. It is a
 * plain link without the `tabs` permission (an added permission would turn off existing installs until they consent
 * again).
 */
export const CONSOLE_URL = 'https://console.firebase.google.com/'

/** An option inside the ⋮ of the Add user split button: `Add user › Advanced`. */
const addUserOption = (t: Messages, option: string) => `${t.authAddUser.button} › ${option}`

export const CONSOLE_SCREENS: readonly ConsoleScreen[] = [
  {
    id: 'firestore',
    name: 'Firestore',
    spots: [
      {
        // The result card and query box of the query builder (Standard) and the query editor (Enterprise). The query
        // builder button appears only in the editor.
        id: 'query',
        label: (t) => t.popup.features.spots.query,
        features: [
          {
            // `export`(firestore·firestore_editor)
            id: 'export',
            icon: 'export',
            label: (t) => t.export.label,
            scenes: at({ page: 'query', target: 'export', focus: 'results-head' }),
          },
          {
            // A new button (2026-12-20, 2.0.7: Ask Gemini about a query explain, app.content/firestore/explainGemini/).
            // Until it can be measured, it goes right after the most used button of this screen (Export). The ✦ in the
            // console's query explain code block is only an icon (tooltip `quickQuery.askGemini`), so its name is the
            // one in the news (`news.items.explainGemini`), as with the field for querying in plain words. It also
            // appears in the query explain of the query editor and of scripts, but only the query builder is shown.
            id: 'explain-gemini',
            icon: 'spark',
            label: (t) => t.news.items.explainGemini,
            scenes: at({ page: 'query', overlay: 'explain', target: 'explain-gemini', focus: 'explain-block' }),
          },
          {
            // A new button (2026-12-15, result chart: app.content/firestore/chart/). Until it can be measured, it goes
            // right after the most used button of this screen (Export). It also appears on the results of the editor,
            // but only the query builder is shown (the same as Export).
            id: 'result-chart',
            icon: 'barChart',
            label: (t) => t.resultChart.button,
            scenes: at({ page: 'query', target: 'result-chart', focus: 'results-head' }),
          },
          {
            // Viewing the card (`query_explain` of `ui_view`; it appears when the query explain tab is opened)
            id: 'query-explain',
            icon: 'chart',
            label: (t) => t.queryExplain.title,
            scenes: at({ page: 'query', overlay: 'explain', target: 'explain-card', focus: 'explain-block' }),
          },
          {
            // `run` of `quick_query`
            id: 'quick-query',
            icon: 'bolt',
            label: (t) => t.quickQuery.title,
            scenes: at({ page: 'query', target: 'quick-query', focus: 'qb-actions' }),
          },
          {
            // `insert` of `editor_builder`
            id: 'editor-builder',
            icon: 'logo',
            label: (t) => t.builder.open,
            scenes: at({ page: 'editor', target: 'editor-builder', focus: 'editor-actions' }),
          },
        ],
      },
      {
        // The end of the view switch at the top right of the data screen (`Panel view | Query builder`, on Enterprise
        // `Panel view | Query editor`). A MongoDB-compatible database has no view switch.
        id: 'view-switch',
        label: (t) => t.popup.features.spots.viewSwitch,
        features: [
          {
            // A new button (2026-12-16, Script: app.content/firestore/jsQuery/). Until it can be measured, it goes
            // right after the most used button of this screen (Export), so this spot comes right after the query
            // builder and editor. It also appears in the query builder, but only the Panel view (the first view of the
            // data screen) is shown.
            id: 'script',
            needsGoogle: true,
            icon: 'logo',
            label: (t) => t.jsQuery.entry,
            scenes: at({ page: 'panel', target: 'script', focus: 'view-switch' }),
          },
        ],
      },
      {
        // A collection in the Panel view: the field for querying in plain words and the quick queries in the filter
        // card, the buttons for showing fields in the list and for the document ID go-to in the header, Change
        // collection ID in the ⋮, and the import in the 'Add document' row.
        id: 'collection',
        label: (t) => t.common.collection,
        features: [
          {
            // New (2.0.3): `run` of `quick_query_gemini`
            id: 'query-in-words',
            icon: 'spark',
            label: (t) => t.news.items.queryInWords,
            scenes: at({
              page: 'panel',
              overlay: 'filter',
              target: 'filter-question',
              focus: ['collection-head', 'filter-quick'],
            }),
          },
          {
            // New (2.0.2): `list_fields`
            id: 'list-fields',
            icon: 'visibility',
            label: (t) => t.panelListFields.title,
            scenes: at({ page: 'panel', target: 'list-fields', focus: 'collection-head' }),
          },
          {
            // `doc_jump`
            id: 'go-to',
            icon: 'goto',
            label: (t) => t.panelGoTo.title,
            scenes: at({ page: 'panel', target: 'go-to', focus: 'collection-head' }),
          },
          {
            // `run` of `quick_query` (counted together with the query builder; the spots were not told apart)
            id: 'quick-query',
            icon: 'bolt',
            label: (t) => t.quickQuery.title,
            scenes: at({
              page: 'panel',
              overlay: 'filter',
              target: 'filter-quick',
              focus: ['collection-head', 'filter-quick'],
            }),
          },
          {
            // `renamed` of `collection_rename`
            id: 'collection-rename',
            needsGoogle: true,
            icon: 'logo',
            label: (t) => t.collectionRename.menuItem,
            scenes: at({
              page: 'panel',
              overlay: 'collection-menu',
              target: 'collection-rename',
              focus: ['collection-head', 'collection-menu'],
            }),
          },
          {
            // There is no event for completion (only `firestore_import`, for opening the dialog)
            id: 'import',
            needsGoogle: true,
            icon: 'import',
            label: (t) => t.importDialog.runTitle,
            scenes: at({ page: 'panel', target: 'import', focus: 'collection-add' }),
          },
        ],
      },
      {
        // The very end of the Firestore tab bar. It also appears on screens other than Data.
        id: 'tabs',
        label: (t) => t.popup.features.spots.tabs,
        features: [
          {
            // `open` of `read_meter`
            id: 'read-meter',
            icon: 'logo',
            label: (t) => t.readMeterTab.text,
            scenes: at({ page: 'panel', target: 'read-meter', focus: 'read-meter' }),
          },
        ],
      },
      {
        // A document in the Panel view: copy, edit and history in the header, and Change document ID in the ⋮ of the
        // row and of the header.
        id: 'document',
        label: (t) => t.common.document,
        features: [
          {
            // `copy`(firestore_panel)
            id: 'copy',
            icon: 'copy',
            label: (t) => t.popup.features.copyJson,
            scenes: at({ page: 'panel', target: 'copy', focus: 'document-head' }),
          },
          {
            // `renamed` of `doc_rename`
            id: 'doc-rename',
            needsGoogle: true,
            icon: 'logo',
            label: (t) => t.docRename.menuItem,
            scenes: at({
              page: 'panel',
              overlay: 'doc-menu',
              target: 'doc-rename',
              focus: ['document-head', 'doc-menu'],
            }),
          },
          {
            // `saved` of `doc_edit`
            id: 'edit',
            icon: 'edit',
            label: (t) => t.docEdit.title,
            scenes: at({ page: 'panel', target: 'edit', focus: 'document-head' }),
          },
          {
            // `loaded` of `doc_history`
            id: 'history',
            needsGoogle: true,
            icon: 'history',
            label: (t) => t.docHistory.title,
            scenes: at({ page: 'panel', target: 'history', focus: 'document-head' }),
          },
        ],
      },
      {
        id: 'rules-indexes',
        label: (t) =>
          [t.popup.features.pages.rules, t.popup.features.pages.indexes, t.popup.features.pages.insights].join(' · '),
        features: [
          {
            // `export`(firestore_rules·firestore_indexes·firestore_query_insights)
            id: 'export',
            icon: 'export',
            label: (t) => t.export.label,
            scenes: [
              {
                scene: { page: 'rules', target: 'rules-export', focus: 'rules-actions' },
                label: (t) => t.popup.features.pages.rules,
              },
              {
                scene: { page: 'indexes', target: 'indexes-export', focus: 'indexes-actions' },
                label: (t) => t.popup.features.pages.indexes,
              },
              {
                scene: { page: 'insights', target: 'insights-export', focus: 'insights-bar' },
                label: (t) => t.popup.features.pages.insights,
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'auth',
    name: 'Authentication',
    spots: [
      {
        // On hovering a user row: the info icon, and editing the user in the ⋮ of the row.
        id: 'user',
        label: (t) => t.authEditUser.user,
        features: [
          {
            // Opening the card (`auth_user_details` of `ui_view`)
            id: 'user-details',
            icon: 'info',
            label: (t) => t.authUserDetails.open,
            scenes: at({ page: 'auth', overlay: 'row-hover', target: 'user-details', focus: 'user-row' }),
          },
          {
            // `saved` of `auth_edit_user`
            id: 'edit-user',
            needsGoogle: true,
            icon: 'logo',
            label: (t) => t.authEditUser.menuItem,
            scenes: at({
              page: 'auth',
              overlay: 'user-menu',
              target: 'edit-user',
              focus: ['user-row-actions', 'user-menu'],
            }),
          },
        ],
      },
      {
        // The action bar of the users card: Columns and Widen table after Export, Export, and the 'Add user' split
        // button.
        id: 'users',
        label: (t) => t.popup.features.spots.users,
        features: [
          {
            // New (2.0.2): `auth_columns`
            id: 'auth-columns',
            icon: 'columns',
            label: (t) => t.authTable.columns,
            scenes: at({ page: 'auth', target: 'auth-columns', focus: 'auth-actions' }),
          },
          {
            // New (2.0.2): `auth_table_expand`
            id: 'auth-expand',
            icon: 'widen',
            label: (t) => t.authTable.expand,
            scenes: at({ page: 'auth', target: 'auth-expand', focus: 'auth-actions' }),
          },
          {
            // `export`(auth_users)
            id: 'export',
            icon: 'export',
            label: (t) => t.export.label,
            scenes: at({ page: 'auth', target: 'auth-export', focus: 'auth-actions' }),
          },
          {
            // `created` of `auth_add_user`
            id: 'add-user-advanced',
            needsGoogle: true,
            icon: 'add',
            label: (t) => addUserOption(t, t.authAddUser.options.advanced.title),
            scenes: at({
              page: 'auth',
              overlay: 'add-user-menu',
              target: 'add-advanced',
              focus: ['add-user', 'add-user-menu'],
            }),
          },
          {
            // There is no event for completion (only `bulk`, for choosing the import dialog)
            id: 'add-user-bulk',
            needsGoogle: true,
            icon: 'import',
            label: (t) => addUserOption(t, t.authAddUser.options.bulk.title),
            scenes: at({
              page: 'auth',
              overlay: 'add-user-menu',
              target: 'add-bulk',
              focus: ['add-user', 'add-user-menu'],
            }),
          },
        ],
      },
    ],
  },
]

/**
 * What really appears in the console of this build. In the official build that is the whole table. A spot that lost all
 * its buttons is left out altogether.
 */
export function consoleScreens(): readonly ConsoleScreen[] {
  if (hasGoogleApiPermission()) {
    return CONSOLE_SCREENS
  }

  return CONSOLE_SCREENS.map((screen) => ({
    ...screen,
    spots: screen.spots
      .map((spot) => ({ ...spot, features: spot.features.filter((feature) => !feature.needsGoogle) }))
      .filter((spot) => spot.features.length > 0),
  }))
}

/**
 * The name for turning it on and off: exactly its place in this table. `test/popup.features.test.tsx` pins that the
 * table and `FEATURE_KEYS` match.
 */
export function featureKeyOf(screen: ConsoleScreen, spot: FeatureSpot, feature: ConsoleFeature): FeatureKey {
  return `${screen.id}/${spot.id}/${feature.id}` as FeatureKey
}

/**
 * The icons of the enabled buttons of that screen, each once, in the order of first appearance. Drawn by the rows on
 * the first screen and in the settings (FeatureRows.tsx). Empty if all are turned off.
 */
export function screenIcons(screen: ConsoleScreen, off: OffFeatures): FeatureIconName[] {
  const icons: FeatureIconName[] = []

  for (const spot of screen.spots) {
    for (const feature of spot.features) {
      if (!off.has(featureKeyOf(screen, spot, feature)) && !icons.includes(feature.icon)) {
        icons.push(feature.icon)
      }
    }
  }

  return icons
}

/**
 * One icon. The logo is an extension asset path (the popup is an extension page, so `runtime.getURL` is not needed; the
 * same as the header logo in App.tsx).
 */
export function FeatureIcon({ name }: { name: FeatureIconName }) {
  if (name === 'logo') {
    return <img className="logo" src="/icon/32.png" alt="" aria-hidden="true" width={14} height={14} />
  }

  const Icon = ICONS[name]

  return <Icon />
}

const ICONS: { [name in Exclude<FeatureIconName, 'logo'>]: ComponentType } = {
  export: ExportIcon,
  bolt: BoltIcon,
  barChart: BarChartIcon,
  chart: ChartIcon,
  goto: GoToIcon,
  import: ImportIcon,
  copy: CopyIcon,
  edit: EditIcon,
  history: HistoryIcon,
  info: InfoIcon,
  add: AddIcon,
  spark: GeminiSparkIcon,
  visibility: VisibilityIcon,
  columns: ColumnsIcon,
  widen: WidenIcon,
}
