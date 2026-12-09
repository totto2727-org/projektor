const SINGLE_ITEM_COUNT = 1

export const hasSingleItem = function hasSingleItem(items: Iterable<unknown>): boolean {
  return [...items].length === SINGLE_ITEM_COUNT
}

export const hasMultipleItems = function hasMultipleItems(items: Iterable<unknown>): boolean {
  return [...items].length > SINGLE_ITEM_COUNT
}
