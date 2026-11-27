import { Array, Predicate } from 'effect'
import type { JSX, ReactNode } from 'react'

const messages = function messages(value: unknown): string[] {
  if (Predicate.isString(value)) {
    return [value]
  }
  if (globalThis.Array.isArray(value)) {
    return value.flatMap((entry) => messages(entry))
  }
  if (Predicate.isObjectOrArray(value)) {
    if ('message' in value && Predicate.isString(value.message)) {
      return [value.message]
    }
    return Object.values(value).flatMap((entry) => messages(entry))
  }
  return []
}
/**
 * Display Standard Schema issues without inventing a second validation layer.
 *
 * @param {{ errors: Readonly<unknown[]>; children?: ReactNode }} props The validation issues and optional content to display alongside them.
 * @returns {false | JSX.Element} An alert with distinct error messages, or false when no messages are present.
 */
export const FormErrors = ({
  errors,
  children,
}: {
  errors: Readonly<unknown[]>
  children?: ReactNode
}): false | JSX.Element => {
  const text = [...new Set(errors.flatMap((entry) => messages(entry)))]
  return (
    Array.isReadonlyArrayNonEmpty(text) && (
      <div role='alert' className='text-danger-text text-[0.8rem] mb-3'>
        {text.map((message) => (
          <p key={message} className='m-0'>
            {message}
          </p>
        ))}
        {children}
      </div>
    )
  )
}
