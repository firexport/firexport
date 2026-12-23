import type { ReactNode } from 'react'

// The section before any data is read (2026-10-20). If steps 2 and 3 only appeared once step 1 is done, the numbers
// would make no sense, so all three steps are shown from the start. The number and name are the same as in the section
// after reading, drawn dimmed, with one line about what comes there. Once data is read, the surface draws the real
// section (fields, columns, import) in this place. The heading id is the real section's id plus `-pending`, so that
// `section[aria-labelledby="import-run"]` always points at the real run section (the tests find the run section with
// it; so did the onboarding demo, removed on 2026-11-23).

export function PendingSection({
  id,
  step,
  title,
  note,
  children,
}: {
  /**
   * The heading id: the real section's id plus `-pending` (`import-fields-pending`, `import-columns-pending`,
   * `import-run-pending`).
   */
  id: string
  step: number
  title: string
  /** What happens here once data is read, in one line. */
  note: string
  children?: ReactNode
}) {
  return (
    <section className="import-section pending" aria-labelledby={id}>
      <h3 id={id} className="import-section-title">
        <span className="import-step">{step}</span>
        {title}
      </h3>
      <p className="note">{note}</p>
      {children}
    </section>
  )
}
