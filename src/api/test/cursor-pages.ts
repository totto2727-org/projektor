import { isNonEmptyText } from '#contracts/non-empty-text.ts'

const MAX_CURSOR_PAGES = 10

export const collectCursorPages = async function collectCursorPages<Page>(
  readPage: (cursor?: string) => Promise<{ page: Page; next?: string }>,
): Promise<Page[]> {
  const pages: Page[] = []
  const collect = async (cursor?: string): Promise<void> => {
    const { page, next } = await readPage(cursor)
    pages.push(page)
    if (pages.length < MAX_CURSOR_PAGES && isNonEmptyText(next)) {
      await collect(next)
    }
  }
  await collect()
  return pages
}
