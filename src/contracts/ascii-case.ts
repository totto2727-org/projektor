import { RegExp } from 'effect'

/**
 * Escape literal text for use outside a character class, folding only ASCII letters.
 *
 * @param {string} literal Text to match, including any punctuation.
 * @returns {string} A Unicode regular expression fragment with ASCII case pairs.
 */
export const asciiCaseInsensitiveSource = function asciiCaseInsensitiveSource(literal: string): string {
  return RegExp.escape(literal).replaceAll(/[A-Za-z]/gu, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`)
}

export const asciiCaseInsensitivePattern = function asciiCaseInsensitivePattern(literal: string): globalThis.RegExp {
  return new globalThis.RegExp(asciiCaseInsensitiveSource(literal), 'u')
}
