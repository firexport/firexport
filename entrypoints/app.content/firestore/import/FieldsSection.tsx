import { useMemo } from 'react'

import { useMessages } from '../../../../utils/i18n/current'
import type { LoadedFile } from './FirestoreImport'
import { FIELD_TYPES, isFieldName } from './fields'
import type { FieldType, RestValue } from './fields'
import { WRITE_MODES } from './plan'
import type { IdSource, ImportPlan, RowProblem, WriteMode } from './plan'
import { describeRestValue, invalidCountsByField, sampleText } from './preview'

// The fields section of the Firestore import dialog (2026-10-12, unchanged from the old extension page; since
// 2026-10-20 it is the second section, after the data): where the document IDs come from, the type of each field, what
// to do with documents that already exist, and then the first document made from those three choices and the rows that
// will not be sent. FirestoreImport holds the choices, and this only draws them. FirestoreImport rebuilds the plan
// (`plan`) on every choice.

/**
 * How many of the rows that will not be sent are listed on the screen. The rest are in the report file
 * (import/RunSection.tsx).
 */
const PROBLEM_LIST_LIMIT = 20

export function FieldsSection({
  step,
  loaded,
  plan,
  idSource,
  types,
  mode,
  disabled,
  onIdSource,
  onType,
  onMode,
}: {
  /** The number in the section header. */
  step: number
  loaded: LoadedFile
  plan: ImportPlan
  idSource: IdSource
  types: ReadonlyMap<string, FieldType>
  mode: WriteMode
  disabled: boolean
  onIdSource: (next: IdSource) => void
  onType: (column: string, type: FieldType) => void
  onMode: (mode: WriteMode) => void
}) {
  const t = useMessages()
  const texts = t.firestoreImport
  const invalidCounts = useMemo(() => invalidCountsByField(plan.problems), [plan.problems])
  const first = plan.writes[0]
  const firstFields = (first?.write.update as { fields?: { [name: string]: RestValue } } | undefined)?.fields
  const idValue = idSource.kind === 'column' ? `column:${idSource.column}` : idSource.kind

  return (
    <section className="import-section" aria-labelledby="import-fields">
      <h3 id="import-fields" className="import-section-title">
        <span className="import-step">{step}</span>
        {texts.fieldsTitle}
      </h3>

      <div className="field import-id">
        <label htmlFor="import-id-source">{texts.idSource}</label>
        <select
          id="import-id-source"
          className="import-select"
          value={idValue}
          disabled={disabled}
          onChange={(e) => {
            const value = e.target.value
            onIdSource(
              value === 'auto' || value === 'key'
                ? { kind: value }
                : { kind: 'column', column: value.slice('column:'.length) },
            )
          }}
        >
          <option value="auto">{texts.idAuto}</option>
          {loaded.parsed.format === 'json-map' ? <option value="key">{texts.idKey}</option> : null}
          {loaded.stats.map((stat) => (
            <option key={stat.name} value={`column:${stat.name}`}>
              {stat.name}
            </option>
          ))}
        </select>
        <span className="note">{idSource.kind === 'auto' ? texts.idAutoNote : texts.idPathNote}</span>
      </div>

      <div className="import-table-wrap">
        <table className="import-table">
          <thead>
            <tr>
              <th scope="col">{texts.field}</th>
              <th scope="col">{texts.type}</th>
              <th scope="col">{texts.example}</th>
              <th scope="col">
                <span className="import-visually-hidden">{texts.issues}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {loaded.stats.map((stat) => {
              const type = types.get(stat.name) ?? 'auto'
              const isIdColumn = idSource.kind === 'column' && idSource.column === stat.name
              const isNameAllowed = isFieldName(stat.name)
              const invalid = invalidCounts.get(stat.name) ?? 0

              return (
                <tr key={stat.name} className={type === 'skip' ? 'skipped' : undefined}>
                  <th scope="row" className="import-field-name" title={stat.name}>
                    {stat.name === '' ? '""' : stat.name}
                  </th>
                  <td>
                    <select
                      className="import-select compact"
                      aria-label={texts.typeOf(stat.name)}
                      value={type}
                      disabled={disabled || !isNameAllowed}
                      onChange={(e) => onType(stat.name, e.target.value as FieldType)}
                    >
                      {FIELD_TYPES.map((option) => (
                        <option key={option} value={option}>
                          {texts.types[option]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="import-sample" title={sampleText(stat.sample, 2000)}>
                    {sampleText(stat.sample)}
                  </td>
                  <td className="import-issue">
                    {!isNameAllowed ? (
                      <span>{texts.fieldNameNotAllowed}</span>
                    ) : isIdColumn && type === 'skip' ? (
                      <span className="muted">{texts.usedAsId}</span>
                    ) : invalid > 0 ? (
                      <span className="bad">{texts.invalidValues(invalid)}</span>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="note">{texts.typesNote}</p>

      <fieldset className="import-modes" disabled={disabled || idSource.kind === 'auto'}>
        <legend>{texts.modeTitle}</legend>
        {WRITE_MODES.map((option) => (
          <label key={option} className="import-mode">
            <input
              type="radio"
              name="import-mode"
              value={option}
              checked={mode === option}
              onChange={() => onMode(option)}
            />
            <span>
              <span className="import-mode-label">{texts.modes[option].label}</span>
              <span className="note">{texts.modes[option].description}</span>
            </span>
          </label>
        ))}
        {idSource.kind === 'auto' ? <p className="note">{texts.modeAutoId}</p> : null}
      </fieldset>

      {first && firstFields ? (
        <div className="import-preview">
          <h4 className="import-subtitle">{texts.previewTitle(first.row)}</h4>
          <dl>
            <div className="import-preview-row">
              <dt>{texts.previewId}</dt>
              <dd>
                <code>{first.id}</code>
              </dd>
            </div>
            {Object.entries(firstFields).map(([name, value]) => {
              const { kind, text } = describeRestValue(value)

              return (
                <div key={name} className="import-preview-row">
                  <dt title={name}>{name}</dt>
                  <dd>
                    <span className="import-kind">{texts.valueKinds[kind]}</span>
                    <code title={text}>{text}</code>
                  </dd>
                </div>
              )
            })}
          </dl>
        </div>
      ) : null}

      {plan.skippedRows > 0 ? (
        <div className="import-problems">
          <h4 className="import-subtitle bad">{t.importDialog.skippedRows(plan.skippedRows)}</h4>
          <ul>
            {plan.problems.slice(0, PROBLEM_LIST_LIMIT).map((problem) => (
              <li key={problemKey(problem)}>{problemText(t, problem)}</li>
            ))}
          </ul>
          {plan.problems.length > PROBLEM_LIST_LIMIT ? (
            <p className="note">{t.importDialog.moreInReport(plan.problems.length - PROBLEM_LIST_LIMIT)}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

/** The key of the list. A row has one reason per field, so row, reason and field together are unique. */
export function problemKey(problem: RowProblem): string {
  return `${problem.row}:${problem.code}:${'field' in problem ? problem.field : ''}`
}

export function problemText(t: ReturnType<typeof useMessages>, problem: RowProblem): string {
  const texts = t.firestoreImport
  const reason =
    problem.code === 'value_invalid'
      ? texts.problems.valueInvalid(problem.field, texts.types[problem.type])
      : problem.code === 'nested_array'
        ? texts.problems.nestedArray(problem.field)
        : problem.code === 'id_missing'
          ? texts.problems.idMissing
          : problem.code === 'id_invalid'
            ? texts.problems.idInvalid
            : texts.problems.idDuplicate

  return t.importDialog.rowLine(problem.row, problem.id, reason)
}
