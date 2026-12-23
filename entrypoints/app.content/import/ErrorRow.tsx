import { ErrorIcon } from '../ui/icons'

/**
 * One red line (2026-10-12, the same as on the old extension page). The console stylesheet (firestore/style.scss)
 * defines the class only inside the import dialog (`.import-dialog`).
 */
export function ErrorRow({ text }: { text: string }) {
  return (
    <div className="error-row" role="alert">
      <span className="icon">
        <ErrorIcon />
      </span>
      <span>{text}</span>
    </div>
  )
}
