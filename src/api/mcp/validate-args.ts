/*
 * PROJ-920: validate MCP tool arguments against the tool's JSON `inputSchema` before the
 * handler runs, so a wrongly-typed argument is a -32602 naming the field — never a handler
 * that trips over `input as {...}` and surfaces as -32000 / 500.
 *
 * This covers the JSON Schema subset the hand-written tool schemas actually use: type
 * (string/number/integer/boolean/object/array, or a list of them), nullable, enum,
 * properties/required (recursively), items, min/maxLength, minimum/maximum and
 * min/maxItems. Any other keyword is ignored rather than guessed at. Properties a schema
 * doesn't declare are left alone: services still validate with their Zod schemas, which
 * remain the source of truth for business rules (PROJ-895 will generate these schemas
 * from them).
 *
 * Deliberately lenient where the services already are: numeric strings pass for
 * number/integer (the Zod schemas use z.coerce), and "true"/"1"/"false"/"0"/"" pass for
 * boolean (BooleanQueryParam). Optional nullish arguments skip the preliminary type check, so the
 * handler's own contract determines how to handle the supplied fields. Required-key presence is checked separately
 * from its value, so a present null must satisfy the declared type or `nullable: true`.
 */

import { Array, Iterable, Predicate } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'

type Schema = object &
  Partial<
    Record<
      | 'type'
      | 'properties'
      | 'items'
      | 'enum'
      | 'nullable'
      | 'required'
      | 'minLength'
      | 'maxLength'
      | 'minimum'
      | 'maximum'
      | 'minItems'
      | 'maxItems',
      unknown
    >
  >

export interface ArgIssue {
  path: string
  message: string
}

const argumentIssue = function argumentIssue(path: string, message: string): ArgIssue {
  return fieldsInOrder([
    ['path', path],
    ['message', message],
  ])
}

const typeOf = function typeOf(value: unknown): string {
  const kind = typeof value
  if (Predicate.isNullish(value)) {
    return kind === 'object' ? 'null' : kind
  }
  return globalThis.Array.isArray(value) ? 'array' : kind
}

// Mirrors BooleanQueryParam (schemas/common.ts).
const BOOLEAN_STRINGS = new Set(['true', '1', 'false', '0', ''])

const isNumericString = function isNumericString(value: unknown): boolean {
  return Predicate.isString(value) && /^-?\d+(?:\.\d+)?$/u.test(value.trim())
}

const matchesType = function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'boolean': {
      return Predicate.isBoolean(value) || (Predicate.isString(value) && BOOLEAN_STRINGS.has(value))
    }
    case 'string':
    case 'object':
    case 'array': {
      return typeOf(value) === type
    }
    case 'number': {
      return (Predicate.isNumber(value) && Number.isFinite(value)) || isNumericString(value)
    }
    case 'integer': {
      return (
        (Predicate.isNumber(value) && Number.isInteger(value)) ||
        (isNumericString(value) && Number.isInteger(Number(value)))
      )
    }
    case 'null': {
      return typeOf(value) === 'null'
    }
    default: {
      // Unknown type keyword: don't reject on a guess
      return true
    }
  }
}

const declaredTypes = function declaredTypes(declared: unknown): string[] {
  if (globalThis.Array.isArray(declared)) {
    return declared.filter((item) => Predicate.isString(item))
  }
  return Predicate.isString(declared) ? [declared] : []
}

const validateStringLength = function validateStringLength(
  value: string,
  schema: Schema,
  report: (message: string) => void,
): void {
  if (!Predicate.isNumber(schema.minLength) && !Predicate.isNumber(schema.maxLength)) {
    return
  }
  const length = Iterable.size(value)
  if (Predicate.isNumber(schema.minLength) && length < schema.minLength) {
    report(`must be at least ${schema.minLength} characters`)
  }
  if (Predicate.isNumber(schema.maxLength) && length > schema.maxLength) {
    report(`must be at most ${schema.maxLength} characters`)
  }
}

const validateNumericRange = function validateNumericRange(
  value: number,
  schema: Schema,
  report: (message: string) => void,
): void {
  if (Predicate.isNumber(schema.minimum) && value < schema.minimum) {
    report(`must be >= ${schema.minimum}`)
  }
  if (Predicate.isNumber(schema.maximum) && value > schema.maximum) {
    report(`must be <= ${schema.maximum}`)
  }
}

class ArgumentValidator {
  public issues: ArgIssue[] = []

  private validateArray(value: unknown[], schema: Schema, path: string): void {
    if (Predicate.isNumber(schema.minItems) && value.length < schema.minItems) {
      this.issues.push(argumentIssue(path, `must have at least ${schema.minItems} items`))
    }
    if (Predicate.isNumber(schema.maxItems) && value.length > schema.maxItems) {
      this.issues.push(argumentIssue(path, `must have at most ${schema.maxItems} items`))
    }
    const { items } = schema
    if (Predicate.isObject(items)) {
      value.forEach((item, index) => {
        this.validateValue(item, items, `${path}[${index}]`)
      })
    }
  }

  private validateScalarConstraints(value: unknown, schema: Schema, path: string): void {
    const report = (message: string): void => {
      this.issues.push(argumentIssue(path, message))
    }
    if (Predicate.isString(value)) {
      validateStringLength(value, schema, report)
    }
    if (Predicate.isNumber(value) || isNumericString(value)) {
      validateNumericRange(Number(value), schema, report)
    }
  }

  private hasTypeOrEnumIssue(value: unknown, schema: Schema, path: string): boolean {
    if (typeOf(value) === 'null' && schema.nullable === true) {
      return true
    }

    const types = declaredTypes(schema.type)
    if (Array.isArrayNonEmpty(types) && !types.some((type) => matchesType(value, type))) {
      this.issues.push(argumentIssue(path, `must be ${types.join(' or ')}, got ${typeOf(value)}`))
      return true
    }

    if (globalThis.Array.isArray(schema.enum) && !schema.enum.some((allowed) => allowed === value)) {
      this.issues.push(
        argumentIssue(path, `must be one of ${schema.enum.map((allowed) => JSON.stringify(allowed)).join(', ')}`),
      )
      return true
    }
    return false
  }

  private validateValue(value: unknown, schema: Schema, path: string): void {
    if (this.hasTypeOrEnumIssue(value, schema, path)) {
      return
    }

    if (globalThis.Array.isArray(value)) {
      this.validateArray(value, schema, path)
    }
    this.validateScalarConstraints(value, schema, path)
    if (Predicate.isObject(value)) {
      this.validateObject(value, schema, path)
    }
  }

  public validateObject(obj: Record<string, unknown>, schema: Schema, path: string): void {
    const prefix = path ? `${path}.` : ''
    if (globalThis.Array.isArray(schema.required)) {
      Iterable.forEach(schema.required, (key) => {
        if (Predicate.isString(key) && !Object.hasOwn(obj, key)) {
          this.issues.push(argumentIssue(`${prefix}${key}`, 'is required'))
        }
      })
    }
    const props = schema.properties
    if (!Predicate.isObjectOrArray(props)) {
      return
    }
    const required = new Set(globalThis.Array.isArray(schema.required) ? schema.required : [])
    Iterable.forEach(Object.entries<unknown>(props), ([key, sub]) => {
      const value = obj[key]
      if (!Object.hasOwn(obj, key) || !Predicate.isObjectOrArray(sub)) {
        return
      }
      if (Predicate.isNullish(value) && !required.has(key)) {
        // The handler's input contract decides whether to normalize or reject a supplied nullish value.
        return
      }
      this.validateValue(value, sub, `${prefix}${key}`)
    })
  }
}

/**
 * Validate a tool call's `arguments` object against the tool's inputSchema.
 *
 * @param {Record<string, unknown>} inputSchema The tool schema to apply at the MCP boundary.
 * @param {Record<string, unknown>} args The parsed arguments received from the caller.
 * @returns {ArgIssue[]} The failed checks with their argument paths. An empty list means the arguments passed.
 */
export const validateToolArgs = function validateToolArgs(
  inputSchema: Record<string, unknown>,
  args: Record<string, unknown>,
): ArgIssue[] {
  const validator = new ArgumentValidator()
  validator.validateObject(args, inputSchema, '')
  return validator.issues
}
