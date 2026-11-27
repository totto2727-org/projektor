import { Number } from 'effect'

const FIRST_OCCURRENCE_INDEX = 0

/**
 * Stable identities for immutable query inputs, including repeated name/value pairs.
 *
 * @param {string} search The URL query string to parse.
 * @param {Readonly<string[]>} omitted The parameter names to exclude from the resulting fields.
 * @returns {{ name: string; value: string; key: string }[]} The ordered query inputs with a distinct key for each occurrence.
 */
export const queryFields = function queryFields(
  search: string,
  omitted: Readonly<string[]> = [],
): { name: string; value: string; key: string }[] {
  const occurrences = new Map<string, number>()
  return [...new URLSearchParams(search)]
    .filter(([name]) => !omitted.includes(name))
    .map(([name, value]) => {
      const pair = JSON.stringify([name, value])
      const occurrence = occurrences.get(pair) ?? FIRST_OCCURRENCE_INDEX
      occurrences.set(pair, Number.increment(occurrence))
      return { name, value, key: `${pair}:${occurrence}` }
    })
}
