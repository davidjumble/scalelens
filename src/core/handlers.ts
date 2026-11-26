/**
 * Finds SQS Lambda handlers: tracked functions whose first parameter is typed `SQSEvent`.
 *
 * Catches:
 *   (event: SQSEvent) => ...          (event: lambda.SQSEvent) => ...
 *   const handler: SQSHandler = async (event) => ...
 *   JSDoc `@param {SQSEvent} event`  (for plain JavaScript)
 *
 * Deliberately misses: handlers wrapped by middleware (`middy(fn)`), handlers whose event type
 * is an alias of SQSEvent, and untyped JavaScript handlers (we can't tell an SQS event apart).
 */
import * as ts from 'typescript';
import type { FunctionInfo, IoGraph } from './ioGraph';

/** `SQSEvent`, `lambda.SQSEvent` or `import('aws-lambda').SQSEvent` → "SQSEvent". */
function typeNameText(type: ts.TypeNode | undefined): string | undefined {
  if (!type) return undefined;
  const name = ts.isTypeReferenceNode(type) ? type.typeName : ts.isImportTypeNode(type) ? type.qualifier : undefined;
  if (!name) return undefined;
  return ts.isIdentifier(name) ? name.text : name.right.text;
}

function isSqsEventType(type: ts.TypeNode | undefined): boolean {
  return typeNameText(type) === 'SQSEvent';
}

/** `const handler: SQSHandler = ...` or `Handler<SQSEvent, ...>`. */
function isSqsHandlerVariable(f: FunctionInfo): boolean {
  let p: ts.Node = f.node;
  while (p.parent && (ts.isParenthesizedExpression(p.parent) || ts.isAsExpression(p.parent) || ts.isSatisfiesExpression(p.parent))) {
    p = p.parent;
  }
  const decl = p.parent;
  if (!decl || !ts.isVariableDeclaration(decl) || !decl.type || !ts.isTypeReferenceNode(decl.type)) return false;
  const name = typeNameText(decl.type);
  if (name === 'SQSHandler') return true;
  return name === 'Handler' && isSqsEventType(decl.type.typeArguments?.[0]);
}

export function isSqsHandler(f: FunctionInfo): boolean {
  const first = f.node.parameters[0];
  if (first && (isSqsEventType(first.type) || isSqsEventType(ts.getJSDocType(first)))) return true;
  return isSqsHandlerVariable(f);
}

export function findSqsHandlers(io: IoGraph): FunctionInfo[] {
  return io.functions.filter(isSqsHandler);
}

/** The node where the handler's body starts (for "signature" ranges). */
export function bodyStart(f: FunctionInfo): ts.Node {
  return f.node.body ?? f.node;
}
