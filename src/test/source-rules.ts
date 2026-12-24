// Reads the source as TypeScript reads it, for rules that no type or lint setting covers.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** Application source below `dir` (relative to src/), tests and test helpers left out. */
export function sourceFiles(dir = '.'): { path: string; content: string }[] {
  return readdirSync(join(SRC, dir), { recursive: true, encoding: 'utf8' })
    .map((name) => relative(SRC, join(SRC, dir, name)))
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$|^test\//.test(path))
    .map((path) => ({ path, content: readFileSync(join(SRC, path), 'utf8') }));
}

const parse = (content: string) =>
  ts.createSourceFile('file.tsx', content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function awaitsOneOf(node: ts.Node, checks: readonly string[]): boolean {
  if (
    ts.isAwaitExpression(node) &&
    ts.isCallExpression(node.expression) &&
    checks.includes(node.expression.expression.getText())
  ) {
    return true;
  }
  return ts.forEachChild(node, (child) => awaitsOneOf(child, checks) || undefined) ?? false;
}

const has = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false);

/**
 * The runtime exports of a module that do not await one of `checks` in their own body. An
 * export of any other shape than `export function` counts too: it cannot be looked into.
 */
export function unguardedExports(content: string, checks: readonly string[]): string[] {
  return parse(content).statements.flatMap((statement) => {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) return [];
    if (ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)) {
      return [statement.getText()];
    }
    if (!has(statement, ts.SyntaxKind.ExportKeyword)) return [];
    if (!ts.isFunctionDeclaration(statement)) return [statement.getText()];
    if (statement.body && awaitsOneOf(statement.body, checks)) return [];
    const isDefault = has(statement, ts.SyntaxKind.DefaultKeyword);
    return [isDefault ? 'default' : (statement.name?.text ?? 'default')];
  });
}

/** The names of a module's runtime exports, or the statement where it has no plain name. */
export const runtimeExports = (content: string): string[] => unguardedExports(content, []);

/** True when the default export is a function that awaits one of `checks`. */
export function defaultExportAwaits(content: string, checks: readonly string[]): boolean {
  return parse(content).statements.some(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      has(statement, ts.SyntaxKind.DefaultKeyword) &&
      statement.body !== undefined &&
      awaitsOneOf(statement.body, checks),
  );
}

/** Lines holding a 'use server' directive that is not the first thing of the file. */
export function inlineServerDirectives(content: string): number[] {
  const file = parse(content);
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isExpressionStatement(node) &&
      ts.isStringLiteral(node.expression) &&
      node.expression.text === 'use server' &&
      node !== file.statements[0]
    ) {
      lines.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}
