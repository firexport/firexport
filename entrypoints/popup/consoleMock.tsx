import type { ReactNode } from 'react'

import type { Messages } from '../../utils/i18n/messages/en'
import {
  ArrowUpIcon,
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
  MoreIcon,
  VisibilityIcon,
  WidenIcon,
} from '../app.content/ui/icons'
import { MockIcon } from './consoleMockIcons'
import type { MockIconName } from './consoleMockIcons'

// The console preview (2026-11-20): clicking a name in the button view shows, as it really looks, on which page and
// where the button was added. One console screen is drawn as a **scaled-down replica of 1280×800** (`ConsoleMock`), and
// that replica is shown twice (`FeaturePreview`): above, the whole screen reduced to the width of the popup with the
// place of the button highlighted (which page, which position), and below, that place zoomed in (what it really looks
// like).
//
// - **The dimensions come from the mirror console of the onboarding tour (demo/src/styles.css, deleted together with
//   the tour on 2026-11-23)**, values measured in the real console (1280×800) on 2026-09-22: navigation 0–256, rail
//   1224–1280, top bar 48, tab bar y 120–160, canvas bar y 196–236, card y 252, panels 248 and 249, panel header 45 ….
//   The colors are the popup's tokens (`--fx-*`, values measured in the console; header comment of style.scss).
// - **Text drawn by the console is a gray bar** (`T`). The console draws in the user's language, and the console's text
//   has not been collected for the nine languages; a bar is not wrong in any language. **Data (collections, document
//   IDs, fields, code) and product names (Firestore, Authentication), on the other hand, are real text**, because they
//   are not translated.
// - **What belongs to Firexport is real text and icons**: exactly the message keys used in the console (`t`), with the
//   look of the console version scaled down (the blue pill of Export, the icon buttons in the panel header, the logo
//   items in the ⋮ menus …).
// - Highlighting is done by `FeaturePreview`, not by this drawing; the drawing only puts a `data-mock` name on each
//   place. A scene (`MockScene`) picks what to highlight (`target`) and where to zoom in (`focus`) by those names.
// - The whole drawing is decoration (`aria-hidden`): the name of the row that opened it says what it shows. It cannot
//   be clicked (`pointer-events: none`).

export const MOCK_WIDTH = 1280
export const MOCK_HEIGHT = 800

export type MockPage = 'panel' | 'query' | 'editor' | 'rules' | 'indexes' | 'insights' | 'auth'

/**
 * What is open on top of the screen: the filter card, a ⋮ menu, the query explain tab, the add user menu, a hovered
 * user row.
 */
export type MockOverlay =
  | 'filter'
  | 'collection-menu'
  | 'doc-menu'
  | 'explain'
  | 'add-user-menu'
  | 'row-hover'
  | 'user-menu'

export type MockScene = {
  page: MockPage
  overlay?: MockOverlay
  /** What to highlight: the `data-mock` of the button. */
  target: string
  /**
   * Where to zoom in: the `data-mock` of the row, card or menu that contains the button. With several, the rectangle
   * that covers them all (a ⋮ and the menu it opened).
   */
  focus: string | readonly string[]
}

/** A place for text drawn by the console: a bar of the given width (px). */
function T({ w }: { w: number }) {
  return <span className="cm-t" style={{ width: w }} />
}

function Icon({ name, size }: { name: MockIconName; size?: number }) {
  return <MockIcon name={name} size={size} />
}

/**
 * The logo from the extension assets. Carried by the items inserted into the console's ⋮ menus, the query builder of
 * the editor, the read meter tab and the Script segment of the view switch.
 */
function Logo({ size = 16 }: { size?: number }) {
  return <img className="cm-logo" src="/icon/32.png" alt="" width={size} height={size} />
}

/**
 * An icon button of Firexport (panel header, 'Add document' row), with the size and color of the console's icon
 * buttons.
 */
function OurIcon({ mock, children }: { mock: string; children: ReactNode }) {
  return (
    <span className="cm-icon-button cm-ours" data-mock={mock}>
      <span className="cm-glyph">{children}</span>
    </span>
  )
}

/** Firexport's Export: the blue pill (icon and text) and ⋮. */
function ExportControl({ t, mock }: { t: Messages; mock: string }) {
  return (
    <span className="cm-export cm-ours" data-mock={mock}>
      <span className="cm-export-main">
        <span className="cm-glyph">
          <ExportIcon />
        </span>
        {t.export.label}
      </span>
      <span className="cm-export-more">
        <span className="cm-glyph">
          <MoreIcon />
        </span>
      </span>
    </span>
  )
}

/** Firexport's quick query button (query builder and editor): a bolt and text. */
function QuickQueryControl({ t, mock }: { t: Messages; mock: string }) {
  return (
    <span className="cm-text-control cm-ours" data-mock={mock}>
      <span className="cm-glyph">
        <BoltIcon />
      </span>
      {t.quickQuery.title}
    </span>
  )
}

/** A ⋮ menu of the console: Firexport's item (logo and text) comes first, the rest are the console's items (bars). */
function ConsoleMenu({ mock, item, label, style }: { mock: string; item: string; label: string; style: object }) {
  return (
    <div className="cm-menu" data-mock={mock} style={style}>
      <span className="cm-menu-item cm-ours" data-mock={item}>
        <Logo />
        {label}
      </span>
      <span className="cm-menu-item">
        <T w={92} />
      </span>
      <span className="cm-menu-item">
        <T w={64} />
      </span>
      <span className="cm-menu-item">
        <T w={78} />
      </span>
    </div>
  )
}

export function ConsoleMock({ scene, t }: { scene: MockScene; t: Messages }) {
  const isAuth = scene.page === 'auth'

  return (
    <div className="cm" aria-hidden="true" data-page={scene.page}>
      <Nav product={isAuth ? 'auth' : 'firestore'} />
      <div className="cm-main">
        <div className="cm-topbar">
          <T w={128} />
          <span className="cm-chip-bar">
            <T w={220} />
          </span>
        </div>
        {isAuth ? <AuthBar /> : <FirestoreBar page={scene.page} t={t} />}
        <div className="cm-canvas">
          {scene.page === 'panel' ? (
            <PanelPage t={t} overlay={scene.overlay} />
          ) : scene.page === 'query' ? (
            <QueryPage t={t} overlay={scene.overlay} />
          ) : scene.page === 'editor' ? (
            <EditorPage t={t} />
          ) : scene.page === 'rules' ? (
            <RulesPage t={t} />
          ) : scene.page === 'indexes' ? (
            <IndexesPage t={t} />
          ) : scene.page === 'insights' ? (
            <InsightsPage t={t} />
          ) : (
            <AuthPage t={t} overlay={scene.overlay} />
          )}
        </div>
      </div>
      <Rail />
    </div>
  )
}

/* ------------------------------------------------------------------ Frame */

function Nav({ product }: { product: 'firestore' | 'auth' }) {
  return (
    <div className="cm-nav">
      <div className="cm-brand">
        <span className="cm-brand-mark" />
        <T w={72} />
      </div>
      <div className="cm-nav-item">
        <Icon name="home_outline" />
        <T w={110} />
      </div>
      <div className="cm-nav-divider" />
      <div className="cm-nav-title">
        <T w={84} />
      </div>
      <div className={`cm-nav-item${product === 'auth' ? ' is-active' : ''}`}>
        <Icon name="group" />
        Authentication
      </div>
      <div className={`cm-nav-item${product === 'firestore' ? ' is-active' : ''}`}>
        <Icon name="stacks" />
        Firestore Database
      </div>
      {[96, 120, 88, 104].map((width) => (
        <div key={width} className="cm-nav-item">
          <span className="cm-nav-dot" />
          <T w={width} />
        </div>
      ))}
      <div className="cm-nav-divider" />
      {[112, 90, 126].map((width) => (
        <div key={width} className="cm-nav-item">
          <span className="cm-nav-dot" />
          <T w={width} />
        </div>
      ))}
    </div>
  )
}

function Rail() {
  return (
    <div className="cm-rail">
      <span className="cm-avatar" />
      <Icon name="notifications" />
      <Icon name="help" />
      <Icon name="settings" />
    </div>
  )
}

/**
 * The console's tabs in the tab bar (Data, Rules, Indexes, Disaster Recovery, Usage, Query insights): bars whose widths
 * follow the text of the English console.
 */
const FIRESTORE_TABS = [36, 40, 52, 112, 44, 104]

function FirestoreBar({ page, t }: { page: MockPage; t: Messages }) {
  const active = page === 'rules' ? 1 : page === 'indexes' ? 2 : page === 'insights' ? 5 : 0

  return (
    <div className="cm-feature">
      <div className="cm-crumb">
        Cloud Firestore
        <Icon name="chevron_right" size={16} />
      </div>
      <div className="cm-title-row">
        <span className="cm-title">
          <T w={132} />
        </span>
        <span className="cm-context-chip">
          (default)
          <Icon name="arrow_drop_down" />
        </span>
        <span className="cm-gemini">
          <T w={300} />
        </span>
      </div>
      <div className="cm-tabs" data-mock="tabs">
        {FIRESTORE_TABS.map((width, index) => (
          <span key={width} className={`cm-tab${index === active ? ' is-active' : ''}`}>
            <T w={width} />
          </span>
        ))}
        <span className="cm-tab cm-read-meter cm-ours" data-mock="read-meter">
          <Logo />
          {t.readMeterTab.text}
          <Icon name="open_in_new" size={14} />
        </span>
      </div>
    </div>
  )
}

function AuthBar() {
  return (
    <div className="cm-feature cm-auth-feature">
      <div className="cm-title-row">
        <span className="cm-title">Authentication</span>
      </div>
      <div className="cm-tabs">
        {[40, 104, 76, 44, 60].map((width, index) => (
          <span key={width} className={`cm-tab${index === 0 ? ' is-active' : ''}`}>
            <T w={width} />
          </span>
        ))}
      </div>
    </div>
  )
}

/**
 * The canvas bar of the Data tab: a bar at the left end; at the right end the view toggle (Panel view | Query builder |
 * Firexport's Script, with logo and text) and ⋮.
 */
function CanvasBar({ view, t }: { view: 'panel' | 'query'; t: Messages }) {
  return (
    <div className="cm-canvas-bar">
      <span className="cm-cloud">
        <T w={150} />
      </span>
      <span className="cm-view-toggle" data-mock="view-switch">
        <span className={view === 'panel' ? 'is-active' : undefined}>
          <T w={66} />
        </span>
        <span className={view === 'query' ? 'is-active' : undefined}>
          <T w={86} />
        </span>
        <span className="cm-ours" data-mock="script">
          <Logo />
          {t.jsQuery.entry}
        </span>
      </span>
      <Icon name="more_vert" />
    </div>
  )
}

/* ------------------------------------------------------------------ Data: Panel view */

const DOCUMENT_IDS = ['o_1042', 'o_1041', 'o_1040', 'o_1039', 'o_1038', 'o_1037', 'o_1036', 'o_1035']

const FIELDS: Array<[string, string]> = [
  ['createdAt', 'November 2, 2026 at 9:41:07 AM UTC+9'],
  ['currency', '"KRW"'],
  ['customer', '"Ada Lovelace"'],
  ['email', '"ada@example.com"'],
  ['items', '3'],
  ['status', '"paid"'],
  ['total', '48000'],
]

function PanelPage({ t, overlay }: { t: Messages; overlay?: MockOverlay }) {
  return (
    <>
      <CanvasBar view="panel" t={t} />
      <div className="cm-card cm-panels">
        <div className="cm-crumbs">
          <Icon name="home_outline" />
          <Icon name="keyboard_arrow_right" size={20} />
          <span>orders</span>
          <Icon name="keyboard_arrow_right" size={20} />
          <span className="is-current">o_1042</span>
        </div>
        <div className="cm-cols">
          <div className="cm-col">
            <div className="cm-head">
              <Icon name="stacks" size={20} />
              <span className="cm-head-label">(default)</span>
              <span className="cm-tools">
                <Icon name="info" size={16} />
              </span>
            </div>
            <div className="cm-add">
              <Icon name="add" size={20} />
              <T w={104} />
            </div>
            <ul className="cm-list">
              {['carts', 'coupons', 'customers', 'orders', 'products', 'reviews'].map((name) => (
                <li key={name} className={name === 'orders' ? 'is-selected' : undefined}>
                  {name}
                  {name === 'orders' ? <Icon name="keyboard_arrow_right" size={20} /> : null}
                </li>
              ))}
            </ul>
          </div>

          <div className="cm-col">
            <div className="cm-head" data-mock="collection-head">
              <Icon name="collections_bookmark" size={20} />
              <span className="cm-head-label">orders</span>
              <span className="cm-tools">
                <OurIcon mock="go-to">
                  <GoToIcon />
                </OurIcon>
                <OurIcon mock="list-fields">
                  <VisibilityIcon />
                </OurIcon>
                <span className={`cm-icon-button${overlay === 'filter' ? ' is-pressed' : ''}`}>
                  <Icon name="filter_list" />
                </span>
                <span className={`cm-icon-button${overlay === 'collection-menu' ? ' is-pressed' : ''}`}>
                  <Icon name="more_vert" />
                </span>
              </span>
            </div>
            <div className="cm-add" data-mock="collection-add">
              <Icon name="add" size={20} />
              <T w={92} />
              <span className="cm-push">
                <OurIcon mock="import">
                  <ImportIcon />
                </OurIcon>
              </span>
            </div>
            <ul className="cm-list">
              {DOCUMENT_IDS.map((id) => (
                <li key={id} className={id === 'o_1042' ? 'is-selected' : undefined}>
                  {id}
                  {id === 'o_1042' ? <Icon name="keyboard_arrow_right" size={20} /> : null}
                </li>
              ))}
            </ul>

            {overlay === 'filter' ? <FilterCard t={t} /> : null}
            {overlay === 'collection-menu' ? (
              <ConsoleMenu
                mock="collection-menu"
                item="collection-rename"
                label={t.collectionRename.menuItem}
                style={{ top: 40, right: 6 }}
              />
            ) : null}
          </div>

          <div className="cm-col cm-col-fields">
            <div className="cm-head" data-mock="document-head">
              <Icon name="drive_document" size={20} />
              <span className="cm-head-label">o_1042</span>
              <span className="cm-tools">
                <OurIcon mock="copy">
                  <CopyIcon />
                </OurIcon>
                <OurIcon mock="edit">
                  <EditIcon />
                </OurIcon>
                <OurIcon mock="history">
                  <HistoryIcon />
                </OurIcon>
                <span className={`cm-icon-button${overlay === 'doc-menu' ? ' is-pressed' : ''}`}>
                  <Icon name="more_vert" />
                </span>
              </span>
            </div>
            <div className="cm-add">
              <Icon name="add" size={20} />
              <T w={104} />
            </div>
            <div className="cm-fields">
              <div className="cm-add">
                <Icon name="add" size={20} />
                <T w={64} />
              </div>
              <dl>
                {FIELDS.map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}:</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>

            {overlay === 'doc-menu' ? (
              <ConsoleMenu
                mock="doc-menu"
                item="doc-rename"
                label={t.docRename.menuItem}
                style={{ top: 40, right: 6 }}
              />
            ) : null}
          </div>
        </div>
      </div>
    </>
  )
}

/**
 * The console's filter card, opened by the filter icon of a collection. The top three rows are Firexport's quick
 * queries (title row, the field for querying in plain words, pills and +), and below them are the console's fields
 * (bars).
 */
function FilterCard({ t }: { t: Messages }) {
  return (
    <div className="cm-filter" data-mock="filter-card">
      <div className="cm-filter-quick cm-ours" data-mock="filter-quick">
        <span className="cm-filter-quick-title">
          <span className="cm-glyph">
            <BoltIcon />
          </span>
          {t.quickQuery.title}
        </span>
        <span className="cm-question" data-mock="filter-question">
          <span className="cm-question-spark">
            <GeminiSparkIcon />
          </span>
          <span className="cm-question-text">{t.quickQuery.questionPlaceholder}</span>
          <span className="cm-question-send">
            <span className="cm-glyph">
              <ArrowUpIcon />
            </span>
          </span>
        </span>
        <span className="cm-filter-pills">
          <span className="cm-pill">createdAt ↓</span>
          <span className="cm-pill">status == paid</span>
          <span className="cm-pill cm-pill-add">
            <Icon name="add" size={16} />
          </span>
        </span>
      </div>
      <div className="cm-filter-console">
        <span className="cm-input">
          <T w={60} />
        </span>
        <span className="cm-input">
          <T w={90} />
        </span>
        <span className="cm-input">
          <T w={70} />
        </span>
        <div className="cm-filter-actions">
          <span className="cm-btn-text">
            <T w={40} />
          </span>
          <span className="cm-btn-filled">
            <T w={36} />
          </span>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ Data: query builder */

const RESULT_ROWS: Array<[string, string, string, string]> = [
  ['o_1042', '"Ada Lovelace"', '"paid"', '48000'],
  ['o_1041', '"Alan Turing"', '"paid"', '12500'],
  ['o_1040', '"Grace Hopper"', '"refunded"', '30900'],
  ['o_1039', '"Edsger Dijkstra"', '"paid"', '7200'],
  ['o_1038', '"Barbara Liskov"', '"pending"', '64000'],
  ['o_1037', '"Donald Knuth"', '"paid"', '15800'],
]

function ResultsTable() {
  return (
    <table className="cm-table">
      <thead>
        <tr>
          <th>Document ID</th>
          <th>customer</th>
          <th>status</th>
          <th>total</th>
        </tr>
      </thead>
      <tbody>
        {RESULT_ROWS.map(([id, customer, status, total]) => (
          <tr key={id}>
            <td>{id}</td>
            <td>{customer}</td>
            <td>{status}</td>
            <td>{total}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function QueryPage({ t, overlay }: { t: Messages; overlay?: MockOverlay }) {
  const isExplain = overlay === 'explain'

  return (
    <>
      <CanvasBar view="query" t={t} />
      <div className="cm-card cm-query">
        <div className="cm-qb-actions" data-mock="qb-actions">
          <span className="cm-btn-filled">
            <T w={28} />
          </span>
          <span className="cm-btn-text">
            <T w={36} />
          </span>
          <QuickQueryControl t={t} mock="quick-query" />
          <span className="cm-push">
            <T w={70} />
          </span>
        </div>
        <div className="cm-qb-fields">
          <span className="cm-field">
            <T w={76} />
            <span className="cm-input cm-select">
              <T w={64} />
              <Icon name="arrow_drop_down" />
            </span>
          </span>
          <span className="cm-field">
            <T w={30} />
            <span className="cm-input cm-path">/orders</span>
          </span>
        </div>
        <div className="cm-qb-clauses">
          <span className="cm-clause">
            <T w={52} />
            <span className="cm-input">createdAt</span>
            <span className="cm-input">
              <T w={72} />
            </span>
          </span>
          <span className="cm-clause">
            <T w={36} />
            <span className="cm-input">100</span>
          </span>
        </div>
      </div>

      <div className="cm-card cm-results">
        <div className="cm-results-tabs">
          <span className={isExplain ? undefined : 'is-active'}>
            <T w={52} />
          </span>
          <span className={isExplain ? 'is-active' : undefined}>
            <T w={88} />
          </span>
        </div>
        {isExplain ? (
          <ExplainBlock t={t} />
        ) : (
          <>
            <div className="cm-results-head" data-mock="results-head">
              <span className="cm-results-title">
                <T w={112} />
              </span>
              <ExportControl t={t} mock="export" />
              <OurIcon mock="result-chart">
                <BarChartIcon />
              </OurIcon>
              <span className="cm-push">
                <Icon name="view_column" />
              </span>
            </div>
            <ResultsTable />
          </>
        )}
      </div>
    </>
  )
}

/**
 * The console's code block in the 'Query explain' tab: at the top right are Firexport's Ask Gemini (✦) and display mode
 * button (Visual) and the console's copy, and inside is Firexport's summary card.
 */
function ExplainBlock({ t }: { t: Messages }) {
  return (
    <div className="cm-explain" data-mock="explain-block">
      <div className="cm-explain-tools">
        <span className="cm-icon-button cm-ours" data-mock="explain-gemini">
          <span className="cm-glyph">
            <GeminiSparkIcon />
          </span>
        </span>
        <span className="cm-icon-button cm-ours" data-mock="explain-view">
          <span className="cm-glyph">
            <ChartIcon />
          </span>
        </span>
        <span className="cm-icon-button">
          <Icon name="content_copy" size={20} />
        </span>
      </div>
      <div className="cm-explain-card cm-ours" data-mock="explain-card">
        <span className="cm-explain-brand">
          <Logo size={14} />
          {t.queryExplain.title}
        </span>
        <span className="cm-explain-stats">
          <span>
            <small>{t.queryExplain.returned}</small>6
          </span>
          <span>
            <small>{t.queryExplain.reads}</small>6
          </span>
          <span>
            <small>{t.queryExplain.serverTime}</small>12ms
          </span>
        </span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ Query editor (Enterprise) */

function EditorPage({ t }: { t: Messages }) {
  return (
    <>
      <div className="cm-card cm-editor">
        <div className="cm-editor-head" data-mock="editor-actions">
          <T w={120} />
          <span className="cm-push cm-editor-buttons">
            <span className="cm-text-control cm-ours" data-mock="editor-builder">
              <Logo size={14} />
              {t.builder.open}
            </span>
            <QuickQueryControl t={t} mock="editor-quick-query" />
            <span className="cm-btn-text">
              <T w={32} />
            </span>
            <span className="cm-btn-filled">
              <T w={28} />
            </span>
          </span>
        </div>
        <pre className="cm-code">
          {
            'db.pipeline()\n  .collection("orders")\n  .where(field("status").equal("paid"))\n  .sort(field("createdAt").descending())\n  .limit(50)'
          }
        </pre>
      </div>
      <div className="cm-card cm-results">
        <div className="cm-results-tabs">
          <span className="is-active">
            <T w={52} />
          </span>
          <span>
            <T w={88} />
          </span>
        </div>
        <div className="cm-results-head">
          <span className="cm-results-title">
            <T w={112} />
          </span>
          <ExportControl t={t} mock="editor-export" />
          <OurIcon mock="editor-result-chart">
            <BarChartIcon />
          </OurIcon>
        </div>
        <ResultsTable />
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ Rules, indexes, query insights */

function RulesPage({ t }: { t: Messages }) {
  return (
    <>
      <div className="cm-canvas-bar">
        <span className="cm-push">
          <T w={108} />
        </span>
      </div>
      <div className="cm-card cm-rules">
        <div className="cm-rules-versions">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <span key={index} className={`cm-rules-version${index === 0 ? ' is-selected' : ''}`}>
              {index === 0 ? <Icon name="star" size={12} /> : <span className="cm-rules-mark" />}
              <T w={150} />
            </span>
          ))}
          <span className="cm-rules-playground">
            <Icon name="tune" />
            <T w={120} />
          </span>
        </div>
        <div className="cm-rules-main">
          <div className="cm-rules-actions" data-mock="rules-actions">
            <span className="cm-push">
              <ExportControl t={t} mock="rules-export" />
            </span>
          </div>
          <pre className="cm-code cm-code-numbered">
            {[
              "rules_version = '2';",
              '',
              'service cloud.firestore {',
              '  match /databases/{database}/documents {',
              '    match /orders/{orderId} {',
              '      allow read, write: if request.auth != null;',
              '    }',
              '  }',
              '}',
            ].map((line, index) => (
              <span key={index} className="cm-code-line">
                <span className="cm-code-number">{index + 1}</span>
                {line}
              </span>
            ))}
          </pre>
        </div>
      </div>
    </>
  )
}

function IndexesPage({ t }: { t: Messages }) {
  return (
    <>
      <div className="cm-canvas-bar">
        <span className="cm-view-toggle">
          <span className="is-active">
            <T w={56} />
          </span>
          <span>
            <T w={70} />
          </span>
        </span>
      </div>
      <div className="cm-card cm-indexes">
        <div className="cm-card-actions" data-mock="indexes-actions">
          <span className="cm-push cm-card-actions-end">
            <span className="cm-btn-text">
              <T w={72} />
            </span>
            <ExportControl t={t} mock="indexes-export" />
          </span>
        </div>
        <table className="cm-table">
          <thead>
            <tr>
              <th>
                <T w={84} />
              </th>
              <th>
                <T w={120} />
              </th>
              <th>
                <T w={72} />
              </th>
              <th>
                <T w={44} />
              </th>
            </tr>
          </thead>
          <tbody>
            {[
              ['orders', 'status ↑  createdAt ↓'],
              ['orders', 'customer ↑  total ↓'],
              ['reviews', 'productId ↑  rating ↓'],
              ['carts', 'uid ↑  updatedAt ↓'],
            ].map(([collection, fields]) => (
              <tr key={fields}>
                <td>{collection}</td>
                <td>{fields}</td>
                <td>
                  <T w={64} />
                </td>
                <td>
                  <T w={44} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function InsightsPage({ t }: { t: Messages }) {
  return (
    <>
      <div className="cm-canvas-bar cm-insights-bar" data-mock="insights-bar">
        <span className="cm-input cm-select">
          <T w={88} />
          <Icon name="arrow_drop_down" />
        </span>
        <ExportControl t={t} mock="insights-export" />
      </div>
      <div className="cm-card cm-chart">
        <svg viewBox="0 0 880 150" preserveAspectRatio="none" aria-hidden="true">
          <polyline points="0,120 80,110 160,118 240,80 320,92 400,60 480,74 560,40 640,58 720,30 800,46 880,20" />
        </svg>
      </div>
      <div className="cm-card cm-insights-table">
        <table className="cm-table">
          <thead>
            <tr>
              <th>
                <T w={120} />
              </th>
              <th>
                <T w={60} />
              </th>
              <th>
                <T w={72} />
              </th>
            </tr>
          </thead>
          <tbody>
            {['/orders where status == * order by createdAt', '/orders/*/items', '/reviews where productId == *'].map(
              (query) => (
                <tr key={query}>
                  <td>{query}</td>
                  <td>
                    <T w={40} />
                  </td>
                  <td>
                    <T w={52} />
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ Authentication > Users */

const USERS: Array<[string, MockIconName, string]> = [
  ['ada@example.com', 'mail', 'Xk2mQ9pL0aB3cD4eF5gH6iJ7kL8m'],
  ['alan@example.com', 'account_circle', 'Rt7nW1qZ2yX3vU4tS5rQ6pO7nM8l'],
  ['grace@example.com', 'mail', 'Hb4kP8sD2fG6hJ0kL3zX7cV1bN5m'],
  ['edsger@example.com', 'mail', 'Mq3wE5rT7yU9iO1pA2sD4fG6hJ8k'],
  ['barbara@example.com', 'account_circle', 'Zp9oI8uY7tR6eW5qA4sD3fG2hJ1k'],
]

function AuthPage({ t, overlay }: { t: Messages; overlay?: MockOverlay }) {
  const hovered = overlay === 'row-hover' || overlay === 'user-menu'

  return (
    <div className="cm-card cm-auth">
      <div className="cm-auth-actions" data-mock="auth-actions">
        <span className="cm-search">
          <Icon name="search" />
          <T w={300} />
        </span>
        <span className="cm-split-wrap">
          <span className="cm-split cm-ours" data-mock="add-user">
            <span className="cm-split-main">{t.authAddUser.button}</span>
            <span className={`cm-split-more${overlay === 'add-user-menu' ? ' is-pressed' : ''}`}>
              <span className="cm-glyph">
                <MoreIcon />
              </span>
            </span>
          </span>
          {overlay === 'add-user-menu' ? (
            <span className="cm-dropdown cm-ours" data-mock="add-user-menu">
              {(['basic', 'advanced', 'bulk'] as const).map((option) => (
                <span key={option} className="cm-dropdown-item" data-mock={`add-${option}`}>
                  <span className="cm-dropdown-title">{t.authAddUser.options[option].title}</span>
                  <span className="cm-dropdown-hint">{t.authAddUser.options[option].hint}</span>
                </span>
              ))}
            </span>
          ) : null}
        </span>
        <ExportControl t={t} mock="auth-export" />
        <OurIcon mock="auth-columns">
          <ColumnsIcon />
        </OurIcon>
        <OurIcon mock="auth-expand">
          <WidenIcon />
        </OurIcon>
        <span className="cm-icon-button">
          <Icon name="refresh" />
        </span>
        <span className="cm-icon-button">
          <Icon name="more_vert" />
        </span>
      </div>
      <table className="cm-table cm-auth-table">
        <thead>
          <tr>
            <th>
              <T w={60} />
            </th>
            <th>
              <T w={64} />
            </th>
            <th>
              <T w={56} />
            </th>
            <th>
              <T w={64} />
            </th>
            <th>
              <T w={64} />
            </th>
            <th />
          </tr>
        </thead>
        <tbody>
          {USERS.map(([email, provider, uid], index) => {
            const isHovered = hovered && index === 0

            return (
              <tr
                key={email}
                className={isHovered ? 'is-hovered' : undefined}
                data-mock={isHovered ? 'user-row' : undefined}
              >
                <td>{email}</td>
                <td>
                  <Icon name={provider} size={20} />
                </td>
                <td>
                  <T w={76} />
                </td>
                <td>
                  <T w={76} />
                </td>
                <td className="cm-uid">{uid}</td>
                <td className="cm-row-actions" data-mock={isHovered ? 'user-row-actions' : undefined}>
                  {isHovered ? (
                    <span className="cm-row-icons">
                      <OurIcon mock="user-details">
                        <InfoIcon />
                      </OurIcon>
                      <span className="cm-icon-button">
                        <Icon name="content_copy" size={20} />
                      </span>
                      <span className={`cm-icon-button${overlay === 'user-menu' ? ' is-pressed' : ''}`}>
                        <Icon name="more_vert" size={20} />
                      </span>
                    </span>
                  ) : null}
                  {isHovered && overlay === 'user-menu' ? (
                    <ConsoleMenu
                      mock="user-menu"
                      item="edit-user"
                      label={t.authEditUser.menuItem}
                      style={{ top: 44, right: 8 }}
                    />
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
