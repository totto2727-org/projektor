import { Predicate } from 'effect'

const SEARCH_DEBOUNCE_MS = 300

export const enhanceIssueSearch = (): void => {
  const search = document.querySelector<HTMLInputElement>('form[data-issue-search] input[name="q"]')
  const form = search?.form
  if (Predicate.isNullish(search) || Predicate.isNullish(form)) {
    return
  }

  const initialValue = search.defaultValue
  const timer: { id?: ReturnType<typeof globalThis.setTimeout> } = {}
  const cancel = (): void => {
    if (Predicate.isNotNullish(timer.id)) {
      globalThis.clearTimeout(timer.id)
    }
  }
  const schedule = (event: Event): void => {
    cancel()
    if ((event instanceof InputEvent && event.isComposing) || search.value === initialValue) {
      return
    }
    timer.id = globalThis.setTimeout(() => {
      form.requestSubmit()
    }, SEARCH_DEBOUNCE_MS)
  }
  search.addEventListener('input', schedule)
  search.addEventListener('compositionstart', cancel)
  search.addEventListener('compositionend', schedule)
  form.addEventListener('submit', cancel)
  globalThis.addEventListener('pagehide', cancel)
}
