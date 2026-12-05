export const parseStoryPoints = function parseStoryPoints(value: string): number | undefined {
  // oxlint-disable-next-line unicorn/prefer-number-coercion -- Story points accept a decimal prefix followed by text.
  const num = Number.parseFloat(value)
  if (Number.isNaN(num)) {
    return undefined
  }
  return num
}
