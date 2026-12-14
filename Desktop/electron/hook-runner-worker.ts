import { isMainThread, Worker, workerData, parentPort } from 'node:worker_threads';
import {
  hookInputBytes, hookManagedDeadlineMs, hookMemoryPages, hookModuleBytes, hookOutputBytes, hookTableEntries, hookWorkerExit,
} from './hook-runner-abi';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const invalid = () => { throw new Error('invalid-module'); };

class Section {
  constructor(readonly bytes: Uint8Array, private offset = 0) {}
  get done() { return this.offset === this.bytes.length; }
  byte() {
    if (this.offset >= this.bytes.length) return invalid();
    return this.bytes[this.offset++];
  }
  take(size: number) {
    if (size > this.bytes.length - this.offset) return invalid();
    const slice = this.bytes.subarray(this.offset, this.offset + size);
    this.offset += size;
    return slice;
  }
  uint() {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = this.byte();
      if (shift === 28 && byte > 15) return invalid();
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    return invalid();
  }
  vector<T>(limit: number, item: () => T): T[] {
    const count = this.uint();
    if (count > limit) return invalid();
    return Array.from({ length: count }, item);
  }
}

// The engine validates instructions and references. These section checks enforce
// the narrower ABI, including limits not exposed by the stable WebAssembly API.
function checkSections(bytes: Uint8Array) {
  const wasm = new Section(bytes, 8);
  const types: string[] = [];
  const functions: number[] = [];
  const signatures = new Map<string, number>();
  let memory = false;
  while (!wasm.done) {
    const id = wasm.byte(), section = new Section(wasm.take(wasm.uint()));
    if (id === 1) {
      types.push(...section.vector(4096, () => {
        if (section.byte() !== 0x60) return invalid();
        const params = section.vector(128, () => section.byte());
        const results = section.vector(32, () => section.byte());
        return `${params.join(',')}:${results.join(',')}`;
      }));
    } else if (id === 2) {
      if (section.uint() !== 0) return invalid();
    } else if (id === 3) {
      functions.push(...section.vector(4096, () => section.uint()));
    } else if (id === 4) {
      const count = section.uint();
      if (count > 1) return invalid();
      if (count) {
        if (![0x70, 0x6f].includes(section.byte())) return invalid();
        const flags = section.uint(), min = section.uint();
        if (flags > 1 || min > hookTableEntries || (flags === 1 && section.uint() > hookTableEntries)) return invalid();
      }
    } else if (id === 5) {
      // Exactly one explicitly bounded, non-shared 32-bit memory.
      if (section.uint() !== 1 || section.uint() !== 1) return invalid();
      const min = section.uint(), max = section.uint();
      if (min < 1 || max < min || max > hookMemoryPages) return invalid();
      memory = true;
    } else if (id === 7) {
      section.vector(512, () => {
        const name = utf8.decode(section.take(section.uint()));
        const kind = section.byte(), index = section.uint();
        if (kind === 0) signatures.set(name, index);
      });
    } else if (id === 8) return invalid(); // Check before instantiation: no implicit execution.
    else continue;
    if (!section.done) return invalid();
  }
  const signature = (name: string) => types[functions[signatures.get(name) ?? -1]];
  if (!memory || signature('dfsc_alloc') !== '127:127' || signature('dfsc_hook') !== '127,127:126') return invalid();
}

type Reply = { code: number; output?: string };

function execute(packet: Uint8Array): Reply {
  const { invalidModule, invalidInput, invalidOutput, failed } = hookWorkerExit;
  if (packet.byteLength < 5 || packet[0] > 1) return { code: invalidInput };
  const moduleSize = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getUint32(1, true);
  if (moduleSize < 8 || moduleSize > hookModuleBytes || moduleSize > packet.byteLength - 5) return { code: invalidModule };
  const input = packet.subarray(5 + moduleSize);
  if (input.byteLength > hookInputBytes || (packet[0] === 0 && input.byteLength !== 0)) return { code: invalidInput };
  const bytes = packet.subarray(5, 5 + moduleSize);
  let module: WebAssembly.Module;
  try {
    checkSections(bytes);
    module = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>);
    if (WebAssembly.Module.imports(module).length !== 0
      || !WebAssembly.Module.exports(module).some(entry => entry.name === 'memory' && entry.kind === 'memory'))
      return { code: invalidModule };
  } catch { return { code: invalidModule }; }
  if (!packet[0]) return { code: 0, output: 'null' };

  try {
    const { memory, dfsc_alloc: alloc, dfsc_hook: hook } = new WebAssembly.Instance(module, {}).exports as {
      memory: WebAssembly.Memory; dfsc_alloc: (length: number) => number; dfsc_hook: (ptr: number, length: number) => bigint;
    };
    const begin = alloc(input.byteLength) >>> 0;
    if (begin > memory.buffer.byteLength - input.byteLength) return { code: invalidOutput };
    new Uint8Array(memory.buffer, begin, input.byteLength).set(input);
    // i64 is signed in JavaScript; the ABI's two halfwords are unsigned.
    const result = BigInt.asUintN(64, hook(begin, input.byteLength));
    const ptr = Number(result >> 32n), length = Number(result & 0xffffffffn);
    if (length === 0 || length > hookOutputBytes || ptr > memory.buffer.byteLength - length)
      return { code: invalidOutput };
    try { return { code: 0, output: utf8.decode(new Uint8Array(memory.buffer, ptr, length)) }; }
    catch { return { code: invalidOutput }; }
  } catch { return { code: failed }; }
}

async function launch() {
  const maxPacket = 5 + hookModuleBytes + hookInputBytes;
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    length += chunk.byteLength;
    if (length > maxPacket) { process.exitCode = hookWorkerExit.invalidInput; return; }
    chunks.push(chunk);
  }
  // This file runs as a fixed `node -e` program from the installed application.
  // A second watchdog survives if the owning Electron process exits unexpectedly.
  const source = process.execArgv.at(-1);
  if (!source || process.execArgv.at(-2) !== '-e') { process.exitCode = hookWorkerExit.failed; return; }
  const worker = new Worker(source, { eval: true, workerData: Buffer.concat(chunks, length), env: {} });
  const timer = setTimeout(() => process.exit(hookWorkerExit.deadline), hookManagedDeadlineMs);
  worker.once('message', (reply: Reply) => {
    if (reply.code) process.exitCode = reply.code;
    else process.stdout.write(reply.output!);
  });
  worker.once('error', () => { process.exitCode = hookWorkerExit.failed; });
  worker.once('exit', code => {
    clearTimeout(timer);
    if (code && !process.exitCode) process.exitCode = hookWorkerExit.failed;
  });
}

if (isMainThread) void launch().catch(() => { process.exitCode = hookWorkerExit.failed; });
else parentPort!.postMessage(execute(workerData as Uint8Array));
