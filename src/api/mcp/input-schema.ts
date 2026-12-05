import { Predicate } from 'effect'

import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import type { MCPTool } from './types.ts'

export { fieldsInOrder } from '#contracts/ordered-fields.ts'

type InputSchema = MCPTool['inputSchema']

export const requireStringArgument = (value: unknown, name: string): string => {
  if (!Predicate.isString(value)) {
    throw new ValidationError(validationIssues([], { [name]: ['must be a string'] }))
  }
  return value
}

export const optionalStringArgument = (value: unknown, name: string): string | undefined =>
  Predicate.isNullish(value) ? undefined : requireStringArgument(value, name)

export const objectInputSchema = function objectInputSchema(
  properties?: Readonly<Record<string, unknown>>,
): InputSchema {
  if (Predicate.isNullish(properties)) {
    return { type: 'object' }
  }
  return fieldsInOrder([
    ['type', 'object'],
    ['properties', properties],
  ])
}

export const requiredObjectInputSchema = function requiredObjectInputSchema(
  required: string[],
  properties: Readonly<Record<string, unknown>>,
): InputSchema {
  return fieldsInOrder([
    ['type', 'object'],
    ['required', required],
    ['properties', properties],
  ])
}

type DescribedPropertyType = 'boolean' | 'number' | 'object' | 'string'

export const describedInputProperty = function describedInputProperty(
  type: DescribedPropertyType,
  description: string,
): InputSchema {
  return fieldsInOrder([
    ['type', type],
    ['description', description],
  ])
}
