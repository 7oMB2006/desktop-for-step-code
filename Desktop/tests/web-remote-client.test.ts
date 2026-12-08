import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = ts.createSourceFile('main.tsx', readFileSync(new URL('../web-remote/main.tsx', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const javascript = (value: string) => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function find(predicate: (node: ts.Node) => boolean) {
  let result: ts.Node | undefined;
  const visit = (node: ts.Node) => { if (predicate(node)) result = node; else ts.forEachChild(node, visit); };
  visit(source); assert.ok(result); return result;
}

test('a ready effect committed before reconnect cannot borrow the new connection generation', async () => {
  const effect = find(node => ts.isCallExpression(node) && node.expression.getText(source) === 'useEffect'
    && !!node.arguments[0]?.getText(source).includes('loadCatalog(version,')) as ts.CallExpression;
  const calls: number[] = [], loads: number[] = [], opens: string[] = [];
  const invoke = new Function('connection', 'generation', 'run', 'loadCatalog', 'lastSession', 'matchMedia', 'desktopQuery', 'setOverlay',
    javascript(`return ${effect.arguments[0].getText(source)};`));
  const run = (work: () => Promise<void>, version: number) => { calls.push(version); return work(); };
  const load = async (version: number) => { loads.push(version); };
  const environment = [{ current: undefined }, () => ({ matches: false }), '(min-width: 1080px)', (overlay: string) => opens.push(overlay)];
  await invoke({ phase: 'ready', generation: 1 }, { current: 2 }, run, load, ...environment)();
  assert.deepEqual(calls, []);
  assert.deepEqual(loads, []);
  assert.deepEqual(opens, []);
  await invoke({ phase: 'ready', generation: 2 }, { current: 2 }, run, load, ...environment)();
  assert.deepEqual(calls, [2]); assert.deepEqual(loads, [2]);
  assert.deepEqual(opens, ['directory']);
});

test('stale work cannot clear current errors or dispatch a catalog request', async () => {
  const run = find(node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'run') as ts.VariableDeclaration;
  let touched = 0;
  const invoke = new Function('mounted', 'generation', 'setError', javascript(`return ${run.initializer!.getText(source)};`))(
    { current: true }, { current: 2 }, () => { touched++; });
  await invoke(async () => { touched++; }, 1);
  assert.equal(touched, 0);
  const catalog = find(node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'loadCatalog') as ts.VariableDeclaration;
  const load = new Function('mounted', 'generation', 'request', javascript(`return ${catalog.initializer!.getText(source)};`))(
    { current: true }, { current: 2 }, async () => { touched++; });
  await load(1);
  assert.equal(touched, 0);
});
