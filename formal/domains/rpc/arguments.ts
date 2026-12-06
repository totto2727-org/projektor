import { Array, Data, Order, Predicate } from 'effect'
import { API, ElementFlags, SignatureKind, SymbolFlags, TypeFlags } from 'typescript/unstable/sync'
import type { Checker, Project, Symbol as CompilerSymbol, TupleType, Type } from 'typescript/unstable/sync'

const UnsupportedPort = Data.TaggedError('UnsupportedPort')<{ message: string }>
const invalid = (message: string): never => {
  throw new UnsupportedPort({ message })
}
const required = <A>(value: A | undefined, message: string): A => value ?? invalid(message)
const primitives = new Map<TypeFlags, string>([
  [TypeFlags.String, 'string'],
  [TypeFlags.Number, 'number'],
  [TypeFlags.Boolean, 'boolean'],
  [TypeFlags.Unknown, 'unvalidated'],
  [TypeFlags.Undefined, 'absent'],
  [TypeFlags.Null, 'null'],
])
type Ref = string | { literal: string | number | boolean }
interface Slot {
  value: Ref
  optional: boolean
}
type Shape =
  | { union: Ref[] }
  | { fields: Record<string, Slot>; indexes?: { key: Ref; value: Ref }[] }
  | { list: Ref }
  | { tuple: Slot[] }
const byName = (left: CompilerSymbol, right: CompilerSymbol): number => Order.String(left.name, right.name)
const single = 1
// TS 7.0.2 omits this field on the native empty tuple despite its declared type.
const asPlatformFlags = (value: TupleType['elementFlags'] | undefined): TupleType['elementFlags'] => value ?? []
class PortTypes {
  private checker: Checker
  public definitions = new Map<string, Shape>()
  #names = new Map<string, string>()
  #cache = new Map<number, string>()
  public constructor(checker: Checker) {
    this.checker = checker
  }
  private encode(input: Type | undefined): Ref {
    const type = required(input, 'Unresolved input')
    if (type.isErrorType()) {
      return invalid('Unresolved compiler type')
    }
    const primitive = primitives.get(type.flags)
    if (Predicate.isNotNullish(primitive)) {
      return primitive
    }
    if (type.isLiteralType()) {
      if (Predicate.isBigInt(type.value)) {
        return invalid('Unmodeled BigInt literal')
      }
      return { literal: type.value }
    }
    const cached = this.#cache.get(type.id)
    if (Predicate.isNotNullish(cached)) {
      return cached
    }
    const shape = this.structure(type)
    const key = JSON.stringify(shape)
    const name = this.#names.get(key) ?? `shape-${this.definitions.size + single}`
    this.#names.set(key, name)
    this.definitions.set(name, shape)
    this.#cache.set(type.id, name)
    return name
  }
  private slots(input: Type | undefined): Slot[] {
    const type = required(input, 'Unresolved positional arguments')
    if (!this.checker.isTupleType(type) || !type.isTypeReference()) {
      return invalid('Expected a positional argument tuple')
    }
    const target = type.getTarget()
    if (!target.isTupleType()) {
      return invalid('Missing tuple layout')
    }
    const flags = asPlatformFlags(target.elementFlags)
    const elements = this.checker.getTypeArguments(type)
    if (
      flags.length !== elements.length ||
      flags.some((flag) => flag !== ElementFlags.Required && flag !== ElementFlags.Optional)
    ) {
      return invalid('Unknown or variable tuple layout')
    }
    return elements.map((element, index) => ({
      value: this.encode(element),
      optional: flags[index] === ElementFlags.Optional,
    }))
  }
  private field(property: CompilerSymbol): [string, Slot] {
    // oxlint-disable-next-line no-bitwise -- The compiler encodes SymbolFlags in a bitmask.
    const optional = Boolean(property.flags & SymbolFlags.Optional)
    return [property.name, { value: this.encode(this.checker.getTypeOfSymbol(property)), optional }]
  }
  private structure(type: Type): Shape {
    if (type.isUnionType()) {
      const alternatives = type.getTypes().map((member) => this.encode(member))
      return {
        union: alternatives.toSorted((left, right) => Order.String(JSON.stringify(left), JSON.stringify(right))),
      }
    }
    if (this.checker.isTupleType(type)) {
      return { tuple: this.slots(type) }
    }
    if (this.checker.isArrayType(type) && type.isTypeReference()) {
      return { list: this.encode(this.checker.getTypeArguments(type)[0]) }
    }
    if (!type.isObjectType() && !type.isIntersectionType()) {
      return invalid(`Unsupported argument: ${this.checker.typeToString(type)}`)
    }
    if (
      [SignatureKind.Call, SignatureKind.Construct].some((kind) =>
        Array.isReadonlyArrayNonEmpty(this.checker.getSignaturesOfType(type, kind)),
      )
    ) {
      return invalid('A callable is not a portable argument')
    }
    const properties = this.checker.getPropertiesOfType(type).toSorted(byName)
    const fields = Object.fromEntries(properties.map((property) => this.field(property)))
    const indexes = this.checker
      .getIndexInfosOfType(type)
      .map((index) => ({ key: this.encode(index.keyType), value: this.encode(index.valueType) }))
    return Array.isArrayNonEmpty(indexes) ? { fields, indexes } : { fields }
  }
  public method(operation: CompilerSymbol): [string, Slot[]] {
    const type = required(this.checker.getTypeOfSymbol(operation), operation.name)
    const signatures = this.checker.getSignaturesOfType(type, SignatureKind.Call)
    if (signatures.length !== single) {
      return invalid(`Expected exactly one dispatch signature: ${operation.name}`)
    }
    const [signature] = signatures
    const parameters = signature.getParameters()
    if (!signature.hasRestParameter || parameters.length !== single) {
      return invalid(`Unexpected operation declaration: ${operation.name}`)
    }
    return [operation.name, this.slots(this.checker.getTypeOfSymbol(parameters[0]))]
  }
}
const collect = (project: Project): string => {
  const { checker } = project
  const file = required(project.program.getSourceFile(`${process.cwd()}/src/core/contract.ts`), 'Missing Core contract')
  const module = required(checker.getSymbolAtLocation(file), 'Missing Core module')
  const declaration = checker.getExportsOfModule(module).find((symbol) => symbol.name === 'CoreRpcShape')
  const shape = checker.getDeclaredTypeOfSymbol(required(declaration, 'Missing CoreRpcShape'))
  const operations = checker.getPropertiesOfType(shape).toSorted(byName)
  const types = new PortTypes(checker)
  const methods = Object.fromEntries(operations.map((operation) => types.method(operation)))
  return JSON.stringify({
    format: 'projektor-native-arguments/v1',
    methods,
    types: Object.fromEntries(types.definitions),
  })
}
const config = `${process.cwd()}/tsconfig.json`
const compiler = new API({ cwd: process.cwd() })
try {
  const project = required(
    compiler.updateSnapshot({ openProjects: [config] }).getProject(config),
    'Missing compiler project',
  )
  process.stdout.write(`${collect(project)}\n`)
} finally {
  compiler.close()
}
