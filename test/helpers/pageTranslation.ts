/**
 * The shape of the console after a browser translator has changed it (2026-11-02). The texts are real: they were read
 * after running the Google Translate engine on the users screen and the query builder screen of `firexport-test`.
 * Changes `translated-ltr` and `lang` on `<html>` and the `aria-label`s of the paginator. The text of the cells is not
 * included, because no test needs it (the code stops before scraping).
 */
const PAGINATOR_LABELS = {
  vi: { previous: 'Trang trước', next: 'Trang tiếp theo' },
  ru: { previous: 'Предыдущая страница', next: 'Следующая страница' },
}

/**
 * `engine: 'google'` is exactly what was measured. `'attributes-only'` is a translator that leaves no mark on `<html>`:
 * the failure seen in Edge (`vi`) may have this shape, but Edge's marks could not be measured. It pins the path that
 * detects a translation from `aria-label` alone, without a mark.
 *
 * The paginator must be drawn before this is called. It gives the buttons the Angular Material classes, as in the real
 * console (the fake consoles draw only the aria-label).
 */
export function translatePage({
  language = 'vi',
  engine = 'google',
}: {
  language?: keyof typeof PAGINATOR_LABELS
  engine?: 'google' | 'attributes-only'
} = {}) {
  const labels = PAGINATOR_LABELS[language]
  const previous = document.querySelector('mat-paginator button[aria-label="Previous page"]')
  const next = document.querySelector('mat-paginator button[aria-label="Next page"]')

  previous?.classList.add('mat-mdc-paginator-navigation-previous')
  previous?.setAttribute('aria-label', labels.previous)
  next?.classList.add('mat-mdc-paginator-navigation-next')
  next?.setAttribute('aria-label', labels.next)

  document.documentElement.lang = language

  if (engine === 'google') {
    document.documentElement.classList.add('translated-ltr')
  }
}

/**
 * `<html>` stays between tests, so call this in afterEach. Other tests assume there is no `lang` (`console_lang: ''`).
 */
export function resetPageTranslation() {
  document.documentElement.classList.remove('translated-ltr', 'translated-rtl')
  document.documentElement.removeAttribute('lang')
}
