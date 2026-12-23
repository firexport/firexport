import type { ReactNode, RefObject } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import type { QuickQuery } from '../../../../utils/quickQuery'
import { AddIcon, BoltIcon, EditIcon, SaveCurrentIcon } from '../../ui/icons'
import { FirexportBrand } from '../../ui/FirexportLogo'
import { askedFilters, blockOf, describeQuick, quickTitle } from './support'
import type { QuickSurface } from './support'

// The header line and the pills of quick queries, shared by the row in the filter card of the Panel view
// (QuickQueryBar.tsx) and the box in the query builder and editor (QuickQueryButton.tsx). This design was chosen on
// 2026-12-11.
//
// - Header: a lightning bolt · `Quick queries` · (in the box, one field for the scope: the scope in the query builder,
//   the collection field in the editor) … with the logo and `Firexport` at the right end (it is inside the console, so
//   it says whose this is).
// - A pill is a saved quick query. Pills wrap onto the next line. Pressing one runs it. Hovering it (or reaching it
//   from the keyboard) shows ✎ at its corner, which opens the form to edit or delete. A quick query that cannot run in
//   this place is dimmed and does not run (when pressed, the place says why; the title says it too). A quick query that
//   asks for a value has `…` after its name.
// - Dashed pills at the end: `+ New quick query`, and, only when a filter is applied right now, `Save current filter`
//   (a new quick query form filled with those conditions, currentFilter.ts).
// - When there is nothing, only the dashed pills appear: there is no text telling what to do.

export function QuickHead({
  isTitled = true,
  children,
}: {
  /**
   * False when quick queries are turned off in the filter card (QuickQueryBar.tsx): only the logo remains above the
   * natural language field.
   */
  isTitled?: boolean
  children?: ReactNode
}) {
  const t = useMessages()

  return (
    <div className="quick-head">
      {isTitled ? (
        <>
          <span className="icon" aria-hidden="true">
            <BoltIcon />
          </span>
          <span className="title">{t.quickQuery.title}</span>
        </>
      ) : null}
      {children}
      <FirexportBrand size={12} className="brand" />
    </div>
  )
}

export function QuickChips({
  queries,
  surface,
  tabIndex,
  openerRef,
  onPick,
  onEdit,
  addRef,
  onAdd,
  saveRef,
  onSaveCurrent,
}: {
  queries: QuickQuery[]
  /** Decides which pills are dimmed (`blockOf` in support.ts). */
  surface: QuickSurface
  /** -1 while the box is closed. */
  tabIndex?: number
  /** The button of each pill: when asking is canceled, focus returns there (`useAskReturnFocus` in AskForm.tsx). */
  openerRef: (id: string) => (element: HTMLElement | null) => void
  onPick: (query: QuickQuery) => void
  onEdit: (query: QuickQuery, pencil: HTMLElement) => void
  addRef: RefObject<HTMLButtonElement | null>
  onAdd: () => void
  saveRef: RefObject<HTMLButtonElement | null>
  /** Null when no filter is applied right now: that pill is not drawn. */
  onSaveCurrent: (() => void) | null
}) {
  const t = useMessages()
  const texts = t.quickQuery

  return (
    <div className="quick-chips" role="list">
      {queries.map((query) => {
        const block = blockOf(query, surface)

        return (
          <span key={query.id} role="listitem" className={`quick-chip${block === null ? '' : ' blocked'}`}>
            <button
              ref={openerRef(query.id)}
              type="button"
              className="quick-chip-run"
              aria-disabled={block !== null}
              title={quickTitle(query.name, describeQuick(query), block === null ? null : texts.block[block])}
              tabIndex={tabIndex}
              onClick={() => onPick(query)}
            >
              <span className="label">{query.name}</span>
              {askedFilters(query).length > 0 ? <span className="asks">…</span> : null}
            </button>
            <button
              type="button"
              className="quick-chip-edit"
              aria-label={texts.editNamed(query.name)}
              title={texts.edit}
              tabIndex={tabIndex}
              onClick={(event) => onEdit(query, event.currentTarget)}
            >
              <span className="icon">
                <EditIcon />
              </span>
            </button>
          </span>
        )
      })}
      <span role="listitem" className="quick-chip add">
        <button ref={addRef} type="button" className="quick-add" tabIndex={tabIndex} onClick={onAdd}>
          <span className="icon">
            <AddIcon />
          </span>
          {texts.newTitle}
        </button>
      </span>
      {onSaveCurrent === null ? null : (
        <span role="listitem" className="quick-chip add">
          <button
            ref={saveRef}
            type="button"
            className="quick-save-current"
            tabIndex={tabIndex}
            onClick={onSaveCurrent}
          >
            <span className="icon">
              <SaveCurrentIcon />
            </span>
            {texts.saveCurrent}
          </button>
        </span>
      )}
    </div>
  )
}
