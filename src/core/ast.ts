/** Small syntax helpers shared by the I/O graph and the rules. Syntax only: no type checker. */
import * as ts from 'typescript';
import type { Range } from './types';

export function parseSource(text: string, fileName: string): ts.SourceFile {
  const lower = fileName.toLowerCase();
  const kind = lower.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : lower.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : /\.[cm]?js$/.test(lower)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, /* setParentNodes */ true, kind);
}

/**
 * Pre-order walk over `node` and its descendants. Returning `false` from `visit`
 * skips that node's children.
 */
export function walk(node: ts.Node, visit: (n: ts.Node) => boolean | void): void {
  if (visit(node) === false) return;
  ts.forEachChild(node, (child) => {
    walk(child, visit);
  });
}

/** True if any node in the subtree (including `node`) matches. Stops early. */
export function someDescendant(node: ts.Node, pred: (n: ts.Node) => boolean, skip?: (n: ts.Node) => boolean): boolean {
  let found = false;
  walk(node, (n) => {
    if (found) return false;
    if (n !== node && skip?.(n)) return false;
    if (pred(n)) {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

/** Function-like nodes that have a body (excludes signatures and function types). */
export function isFunctionNode(n: ts.Node): n is FunctionNode {
  return (
    ts.isFunctionDeclaration(n) ||
    ts.isFunctionExpression(n) ||
    ts.isArrowFunction(n) ||
    ts.isMethodDeclaration(n) ||
    ts.isConstructorDeclaration(n) ||
    ts.isGetAccessorDeclaration(n) ||
    ts.isSetAccessorDeclaration(n)
  );
}

export function isLoop(n: ts.Node): n is ts.IterationStatement {
  return (
    ts.isForStatement(n) ||
    ts.isForOfStatement(n) ||
    ts.isForInStatement(n) ||
    ts.isWhileStatement(n) ||
    ts.isDoStatement(n)
  );
}

/** Removes wrappers that don't change the value: (x), x as T, x!, x satisfies T, <T>x. */
export function strip(e: ts.Expression): ts.Expression {
  let cur = e;
  for (;;) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isTypeAssertionExpression(cur)
    ) {
      cur = cur.expression;
    } else {
      return cur;
    }
  }
}

/** `a.b.c(...)` → "a.b.c"; `this.x` → "this.x". Undefined for anything dynamic. */
export function dottedName(e: ts.Expression): string | undefined {
  const s = strip(e);
  if (ts.isIdentifier(s)) return s.text;
  if (s.kind === ts.SyntaxKind.ThisKeyword) return 'this';
  if (ts.isPropertyAccessExpression(s)) {
    const left = dottedName(s.expression);
    return left === undefined ? undefined : `${left}.${s.name.text}`;
  }
  return undefined;
}

/** Last segment of a callee: `foo()` → "foo", `a.b.foo()` → "foo". */
export function calleeName(call: ts.CallExpression): string | undefined {
  const s = strip(call.expression);
  if (ts.isIdentifier(s)) return s.text;
  if (ts.isPropertyAccessExpression(s)) return s.name.text;
  return undefined;
}

export function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  if (ts.isPrivateIdentifier(name)) return name.text;
  return undefined;
}

export type Tri = 'yes' | 'no' | 'unknown';

/**
 * Does the object literal define `name`? A spread (`...base`) or computed key we can't read
 * makes the answer 'unknown' unless the property is also written out explicitly.
 */
export function hasProperty(obj: ts.ObjectLiteralExpression, name: string): Tri {
  let unknown = false;
  for (const p of obj.properties) {
    if (ts.isSpreadAssignment(p)) {
      unknown = true;
      continue;
    }
    if (!p.name) continue;
    const text = propertyNameText(p.name);
    if (text === undefined) {
      unknown = true;
      continue;
    }
    if (text === name) return 'yes';
  }
  return unknown ? 'unknown' : 'no';
}

export function getProperty(obj: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined {
  return obj.properties.find((p) => p.name !== undefined && propertyNameText(p.name) === name);
}

export function rangeFromPositions(sf: ts.SourceFile, start: number, end: number): Range {
  const s = sf.getLineAndCharacterOfPosition(start);
  const e = sf.getLineAndCharacterOfPosition(end);
  return { startLine: s.line, startCol: s.character, endLine: e.line, endCol: e.character };
}

/** Range of a node, excluding leading trivia (comments, whitespace). */
export function rangeOf(sf: ts.SourceFile, node: ts.Node): Range {
  return rangeFromPositions(sf, node.getStart(sf), node.getEnd());
}

/** Text range from the start of `from` to the start of `until` with trailing whitespace trimmed. */
export function headerRange(sf: ts.SourceFile, from: ts.Node, until: ts.Node): Range {
  const start = from.getStart(sf);
  let end = until.getStart(sf);
  const text = sf.text;
  while (end > start && /\s/.test(text[end - 1]!)) end--;
  return rangeFromPositions(sf, start, end);
}

/** Function-like ancestors of `node`, innermost first. */
export function enclosingFunctions(node: ts.Node): FunctionNode[] {
  const out: FunctionNode[] = [];
  for (let p = node.parent; p; p = p.parent) {
    if (isFunctionNode(p)) out.push(p);
  }
  return out;
}

export function hasExportModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
}

/** Reads a numeric literal (including `-1`, `1_000`, `(3)`). */
export function numericValue(e: ts.Expression): number | undefined {
  const s = strip(e);
  if (ts.isNumericLiteral(s)) return Number(s.text);
  if (ts.isPrefixUnaryExpression(s) && s.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(s.operand)) {
    return -Number(s.operand.text);
  }
  return undefined;
}
