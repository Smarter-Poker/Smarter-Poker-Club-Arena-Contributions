/**
 * Test support for the player HUD law tests (underscore prefix: not a test file). Reads the engine-side HUD
 * sources and returns their EXECUTABLE tokens: identifiers and the text of string literals, with every comment
 * left out, so a law can forbid a word in code while the file headers may still quote the owner order.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SERVER_SRC = join(HERE, '..', '..');

/** every non-test source under services/playerHud/ (whichever lane wrote it) plus handlers/playerHud.ts */
export function playerHudSourceFiles(): string[] {
  const out: string[] = [];
  for (const name of readdirSync(HERE)) {
    if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name) || name.startsWith('_')) continue;
    out.push(join(HERE, name));
  }
  out.push(join(SERVER_SRC, 'handlers', 'playerHud.ts'));
  return out.sort();
}

export interface CodeToken {
  file: string;
  line: number;
  kind: 'identifier' | 'string';
  text: string;
}

export function executableTokens(file: string): CodeToken[] {
  const source = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const out: CodeToken[] = [];
  const rel = relative(SERVER_SRC, file);
  const visit = (node: ts.Node): void => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
      out.push({ file: rel, line, kind: 'identifier', text: node.text });
    else if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      out.push({ file: rel, line, kind: 'string', text: node.text });
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** the parameter names of an exported function declaration of a file */
export function parameterNames(file: string, fn: string): string[] | null {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
  let found: string[] | null = null;
  ts.forEachChild(sf, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === fn)
      found = node.parameters.map((p) => p.name.getText(sf));
  });
  return found;
}
