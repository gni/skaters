import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from './openapi/node_modules/typescript/lib/typescript.js';

const root = fileURLToPath(new URL('../src/', import.meta.url));
const violations = new Set();

function* walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (['.ts', '.tsx'].includes(extname(path))) yield path;
  }
}

function check(path, source, node, specifier) {
  if (!specifier || !ts.isStringLiteralLike(specifier)) return;
  const value = specifier.text;
  const target = value.startsWith('@/') ? resolve(root, value.slice(2)) : value.startsWith('.') ? resolve(dirname(path), value) : null;
  if (!target) return;
  const [layer, feature] = relative(root, path).split(sep);
  const [targetLayer, targetFeature, ...subpath] = relative(root, target).split(sep);
  const sharedViolation = layer === 'shared' && ['app', 'features', 'pages'].includes(targetLayer);
  const featureViolation = layer === 'features' && (
    ['app', 'pages'].includes(targetLayer) ||
    (targetLayer === 'features' && feature !== targetFeature && subpath.length > 0 && !['index', 'index.ts'].includes(subpath.join('/')))
  );
  const privateViolation = targetLayer === 'features' && targetFeature === 'admin' && !(layer === 'features' && feature === 'admin');
  if (sharedViolation || featureViolation || privateViolation) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    violations.add(`${relative(root, path)}:${line}: ${value}`);
  }
}

for (const path of walk(root)) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) check(path, source, node, node.moduleSpecifier);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) check(path, source, node, node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(source);
}

if (violations.size) {
  console.error(`Invalid frontend imports:\n${[...violations].sort().join('\n')}`);
  process.exitCode = 1;
} else {
  console.log('Frontend import boundary check passed');
}
