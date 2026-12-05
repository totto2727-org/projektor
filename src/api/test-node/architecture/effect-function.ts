import { Predicate } from 'effect'
import * as ts from 'typescript/unstable/ast'

const importedEffect = (source: ts.SourceFile, name: string): boolean =>
  source.statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== 'effect'
    ) {
      return false
    }
    const bindings = statement.importClause?.namedBindings
    return Boolean(
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some(
        (item) =>
          !item.isTypeOnly && (item.propertyName?.text ?? item.name.text) === 'Effect' && item.name.text === name,
      ),
    )
  })

const GENERATOR_ARGUMENT = 0

export const effectGenerator = function effectGenerator(
  source: ts.SourceFile,
  initializer: ts.Expression,
): ts.FunctionExpression | undefined {
  if (!ts.isCallExpression(initializer) || !ts.isCallExpression(initializer.expression)) {
    return undefined
  }
  const factory = initializer.expression.expression
  const body = initializer.arguments.at(GENERATOR_ARGUMENT)
  return ts.isPropertyAccessExpression(factory) &&
    factory.name.text === 'fn' &&
    ts.isIdentifier(factory.expression) &&
    importedEffect(source, factory.expression.text) &&
    Predicate.isNotNullish(body) &&
    ts.isFunctionExpression(body) &&
    body.asteriskToken
    ? body
    : undefined
}
