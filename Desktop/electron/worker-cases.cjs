const variant = require('@jitl/quickjs-singlefile-cjs-release-sync').default;
const { newQuickJSWASMModuleFromVariant } = require('quickjs-emscripten-core');

// Single-use process. No loader, host functions, job pump or project paths.
// Never dump guest objects/exceptions or evaluate the expected result in guest JS.
async function run() {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  const { source, cases } = JSON.parse(input);
  const wasm = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(8 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  const deadline = Date.now() + 1000;
  runtime.setInterruptHandler(() => Date.now() >= deadline);
  const vm = runtime.newContext();
  const scalar = v => v === null ? vm.null : typeof v === 'string' ? vm.newString(v)
    : typeof v === 'number' ? vm.newNumber(v) : v ? vm.true : vm.false;
  const module = vm.evalCode(source, 'subject.mjs', { type: 'module' });
  if (module.error) throw Error();
  const results = [];
  for (const { name, args, expected } of cases) {
    const fn = vm.getProp(module.value, name);
    if (vm.typeof(fn) !== 'function') throw Error();
    const result = vm.callFunction(fn, vm.undefined, ...args.map(scalar));
    if (result.error || Date.now() >= deadline || runtime.hasPendingJob()) throw Error();
    results.push(vm.sameValue(result.value, scalar(expected)));
  }
  process.stdout.write(JSON.stringify(results));
}
run().catch(() => { process.exitCode = 1; });
