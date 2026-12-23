// The install cohort week. All the rules of `cohortWeek` are here.
//
// It is the ISO 8601 week: starts on Monday, **week-numbering year**, UTC. With calendar years, installs at the end of
// a year would split into two cohorts (Thursday 2026-12-31 and Friday 2027-01-01 are in the same week but in different
// years).
// It is **sent every time as an event property**, not only on the profile: if it were only on the profile, installs
// where `/engage` is blocked would fall into the `(not set)` bucket.

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Returns the ISO week that contains `date` as `'YYYY-Www'`. A pure function.
 *
 * Algorithm: take the Thursday of the week (Monday to Sunday) that contains the date. The year of that Thursday is the
 * week-numbering year, and the week that contains January 4 of that year is W01. So the week number is the Thursday's
 * day of the year divided by 7, rounded up.
 *
 * Examples: 2026-09-03 → `2026-W36`, 2026-12-31 (Thu) → `2026-W53`, 2027-01-01 (Fri) → `2026-W53`.
 * test/background.identity.test.ts pins these three.
 */
export function isoWeek(date: Date): string {
  // A copy set to UTC midnight. If the local time zone got in, the same moment would be a different week on different
  // devices.
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))

  // In getUTCDay Sunday is 0. In ISO Monday is 1 and Sunday is 7.
  const isoDay = thursday.getUTCDay() || 7
  thursday.setUTCDate(thursday.getUTCDate() + 4 - isoDay)

  const weekYear = thursday.getUTCFullYear()
  const yearStart = Date.UTC(weekYear, 0, 1)
  const week = Math.ceil(((thursday.getTime() - yearStart) / DAY_MS + 1) / 7)

  return `${weekYear}-W${String(week).padStart(2, '0')}`
}
