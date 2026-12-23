import { useMessages } from '../../../../utils/i18n/current'
import { AddCircleIcon, RemoveCircleIcon, UndoIcon } from '../../ui/icons'
import { CLAIM_KINDS, isClaimChangedHere, isClaimContainer, withClaimKind, withNewClaimChild } from './model'
import type { ClaimKind, ClaimNode, ClaimParent, ClaimProblems, ClaimValue } from './model'

// The key and value rows of custom claims (2026-10-24; taken out of ClaimsDialog.tsx on 2026-10-26, because the
// advanced "Add user" dialog (auth/addUser/AddUserDialog.tsx) takes the claims of the user to create in the same rows).
// They have the same look and marks as `FieldRow` in the dialog that edits all fields of a document (a blue bar on new
// and changed rows, a red bar and undo on deleted rows). The texts are those of `authClaims`: both dialogs use the same
// words.

export type ChangeClaim = (id: string, update: (node: ClaimNode) => ClaimNode | null) => void

export function ClaimRows({
  nodes,
  parent,
  problems,
  onChange,
}: {
  nodes: ClaimNode[]
  parent: ClaimParent
  problems: ClaimProblems
  onChange: ChangeClaim
}) {
  if (nodes.length === 0) {
    return null
  }

  return (
    <ul className="doc-edit-rows">
      {nodes.map((node, index) => (
        <ClaimRow key={node.id} node={node} index={index} parent={parent} problems={problems} onChange={onChange} />
      ))}
    </ul>
  )
}

/**
 * One row: the same look and marks as `FieldRow` in the document edit dialog (a blue bar on new and changed rows, a red
 * bar and undo on deleted rows).
 */
function ClaimRow({
  node,
  index,
  parent,
  problems,
  onChange,
}: {
  node: ClaimNode
  index: number
  parent: ClaimParent
  problems: ClaimProblems
  onChange: ChangeClaim
}) {
  const t = useMessages()
  const texts = t.authClaims
  const problem = problems.get(node.id)
  const state = node.deleted
    ? ' is-deleted'
    : node.initial === null
      ? ' is-new'
      : isClaimChangedHere(node)
        ? ' is-changed'
        : ''

  return (
    <li className={`doc-edit-row${state}`}>
      <div className="doc-edit-line">
        {parent === 'array' ? (
          <span className="doc-edit-index">{index}</span>
        ) : (
          <label className="doc-edit-cell doc-edit-name">
            <span className="doc-edit-label">{parent === 'claims' ? texts.claim : texts.key}</span>
            <input
              type="text"
              value={node.name}
              disabled={node.deleted}
              className={problem?.name ? 'invalid' : undefined}
              aria-invalid={problem?.name ? true : undefined}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                const name = event.target.value
                onChange(node.id, (current) => ({ ...current, name }))
              }}
            />
          </label>
        )}
        {parent === 'array' ? null : <span className="doc-edit-eq">=</span>}
        <label className="doc-edit-cell doc-edit-type">
          <span className="doc-edit-label">{texts.type}</span>
          <select
            value={node.value.kind}
            disabled={node.deleted}
            onChange={(event) => {
              const kind = event.target.value as ClaimKind
              onChange(node.id, (current) => withClaimKind(current, kind))
            }}
          >
            {CLAIM_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>
        {node.deleted ? (
          <button
            type="button"
            className="doc-edit-icon-button"
            aria-label={texts.restore}
            title={texts.restore}
            onClick={() => {
              onChange(node.id, (current) => ({ ...current, deleted: false }))
            }}
          >
            <span className="icon">
              <UndoIcon />
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="doc-edit-icon-button"
            aria-label={texts.remove}
            title={texts.remove}
            onClick={() => {
              // A new row disappears; a row that was already there is marked as deleted (which can be undone).
              onChange(node.id, (current) => (current.initial === null ? null : { ...current, deleted: true }))
            }}
          >
            <span className="icon">
              <RemoveCircleIcon />
            </span>
          </button>
        )}
      </div>
      {problem?.name ? <p className="doc-edit-problem">{texts.problems[problem.name]}</p> : null}
      {node.deleted ? null : (
        <>
          <ClaimValueEditor
            value={node.value}
            invalid={problem?.value !== undefined}
            onChange={(value) => {
              onChange(node.id, (current) => ({ ...current, value }))
            }}
          />
          {problem?.value ? <p className="doc-edit-problem">{texts.problems.number}</p> : null}
          {isClaimContainer(node.value) ? (
            <div className="doc-edit-children">
              <ClaimRows nodes={node.value.children} parent={node.value.kind} problems={problems} onChange={onChange} />
              <AddButton
                label={node.value.kind === 'array' ? texts.addItem : texts.addKey}
                onClick={() => {
                  onChange(node.id, withNewClaimChild)
                }}
              />
            </div>
          ) : null}
        </>
      )}
    </li>
  )
}

export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="doc-edit-add" onClick={onClick}>
      <span className="icon">
        <AddCircleIcon />
      </span>
      {label}
    </button>
  )
}

/**
 * The value field for each type. Objects, arrays and null have no field. A boolean is the JSON text (`true`, `false`)
 * as is and is not translated.
 */
function ClaimValueEditor({
  value,
  invalid,
  onChange,
}: {
  value: ClaimValue
  invalid: boolean
  onChange: (value: ClaimValue) => void
}) {
  const texts = useMessages().authClaims

  switch (value.kind) {
    case 'object':
    case 'array':
    case 'null':
      return null

    case 'string':
      return (
        <div className="doc-edit-value">
          <label className="doc-edit-cell doc-edit-wide">
            <span className="doc-edit-label">{texts.value}</span>
            <input
              type="text"
              value={value.text}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                onChange({ kind: 'string', text: event.target.value })
              }}
            />
          </label>
        </div>
      )

    case 'number':
      return (
        <div className="doc-edit-value">
          <label className="doc-edit-cell">
            <span className="doc-edit-label">{texts.value}</span>
            <input
              type="text"
              inputMode="decimal"
              value={value.text}
              className={invalid ? 'invalid' : undefined}
              aria-invalid={invalid ? true : undefined}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                onChange({ kind: 'number', text: event.target.value })
              }}
            />
          </label>
        </div>
      )

    case 'boolean':
      return (
        <div className="doc-edit-value">
          <label className="doc-edit-cell">
            <span className="doc-edit-label">{texts.value}</span>
            <select
              value={value.value ? 'true' : 'false'}
              onChange={(event) => {
                onChange({ kind: 'boolean', value: event.target.value === 'true' })
              }}
            >
              <option value="true">true</option>
              <option value="false">false</option>
            </select>
          </label>
        </div>
      )
  }
}
