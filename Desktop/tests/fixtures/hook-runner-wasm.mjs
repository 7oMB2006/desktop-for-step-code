// Tiny, import-free binary fixtures so tests do not require a WAT toolchain.
const unsigned = value => {
  const bytes = [];
  for (; value > 127; value = Math.floor(value / 128)) bytes.push(value % 128 + 128);
  return [...bytes, value];
};
const signed = value => {
  const bytes = [];
  for (let n = BigInt(value);;) {
    const byte = Number(n & 127n);
    n >>= 7n;
    if (n === 0n && byte < 64 || n === -1n && byte >= 64) return [...bytes, byte];
    bytes.push(byte | 128);
  }
};
const vector = (elements, bytes) => [...unsigned(elements), ...bytes];
const section = (id, bytes) => [id, ...vector(bytes.length, bytes)];
const name = str => vector(Buffer.byteLength(str), Buffer.from(str));
const exportItem = (label, kind, index) => [...name(label), kind, ...unsigned(index)];
const body = (instructions, locals = []) => {
  const code = [...vector(locals.length, locals.flatMap(type => [1, type])), ...instructions, 0x0b];
  return vector(code.length, code);
};
const i32 = n => [0x41, ...signed(BigInt.asIntN(32, BigInt(n)))];
const i64 = n => [0x42, ...signed(BigInt.asIntN(64, BigInt(n)))];
const loop = [0x03, 0x40, 0x0c, 0, 0x0b, ...i64(0)];

// Test exact UTF-8 tokens in the bounded input without a WASM toolchain.
function contains(token) {
  const bytes = [...Buffer.from(token)];
  if (bytes.length === 0) throw new Error('Expected a nonempty fixture token');
  const compareAtCursor = bytes.flatMap((byte, offset) => [
    0x20, 0, 0x20, 2, 0x6a, 0x2d, 0, ...unsigned(offset), ...i32(byte), 0x46,
    ...(offset ? [0x71] : []),
  ]);
  return [
    0x02, 0x7f, // block (result i32)
    ...i32(0), 0x20, 1, ...i32(bytes.length), 0x49, 0x0d, 0, 0x1a,
    ...i32(0), 0x21, 2,
    0x03, 0x40, // loop over offsets where the whole token fits
    ...i32(1), ...compareAtCursor, 0x0d, 1, 0x1a,
    0x20, 2, ...i32(1), 0x6a, 0x22, 2, 0x20, 1, ...i32(bytes.length), 0x6b, 0x4d, 0x0d, 0,
    0x0b, ...i32(0), 0x0b,
  ];
}

export function hookFixtureWasm(result = { kind: 'continue' }, options = {}) {
  const output = Buffer.from(options.raw ?? JSON.stringify(result));
  const ptr = 16384;
  const out = options.pointer ?? ptr;
  const length = options.length ?? output.length;
  const emptyPtr = ptr + output.length;
  const memory = options.memoryFlags ?? 1;
  const offset = options.imported ? 1 : 0;
  const prefix = options.imported ? section(2, vector(1, [...name('wasi_snapshot_preview1'), ...name('fd_write'), 0, 2])) : [];
  const responses = [output];
  let nextResponse = emptyPtr;
  const branches = (options.cases ?? []).flatMap(({ tokens, response }) => {
    if (!tokens.length) throw new Error('Expected at least one fixture token per case');
    const bytes = Buffer.from(JSON.stringify(response));
    const responsePtr = nextResponse;
    nextResponse += bytes.length;
    responses.push(bytes);
    return [...tokens.flatMap((token, index) => [...contains(token), ...(index ? [0x71] : [])]),
      0x04, 0x40, ...i64((BigInt(responsePtr) << 32n) + BigInt(bytes.length)), 0x0f, 0x0b];
  });
  const hook = options.cases ? [...branches, ...i64((BigInt(out) << 32n) + BigInt(length))]
    : options.mode === 'spin' ? loop
    : options.mode === 'trap' ? [0]
    : options.mode === 'echo' ? [0x20, 1, 0xad] // i64.extend_i32_u($input_length), pointer is 0.
    : options.mode === 'branch' ? [
      0x20, 0, 0x2d, 0, 6, ...i32('w'.charCodeAt(0)), 0x46, 0x04, 0x7e,
      ...i64((BigInt(ptr) << 32n) + BigInt(output.length)), 0x05, ...i64((BigInt(emptyPtr) << 32n) + 4n), 0x0b,
    ]
    : i64((BigInt(out) << 32n) + BigInt(length));
  const types = [
    [0x60, 1, 0x7f, 1, 0x7f],
    [0x60, 2, 0x7f, 0x7f, 1, options.resultType ?? 0x7e],
    [0x60, 0, 0],
  ];
  return Buffer.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, vector(types.length, types.flat())),
    ...prefix,
    ...section(3, vector(options.start ? 3 : 2, options.start ? [0, 1, 2] : [0, 1])),
    ...section(5, vector(1, [memory, 1, ...(memory & 1 ? unsigned(options.pages ?? 4) : [])])),
    ...section(7, vector(3, [...exportItem('memory', 2, 0), ...exportItem('dfsc_alloc', 0, offset),
      ...exportItem('dfsc_hook', 0, 1 + offset)])),
    ...(options.start ? section(8, unsigned(2 + offset)) : []),
    ...section(10, vector(options.start ? 3 : 2, [...body(i32(options.allocation ?? 0)), ...body(hook, options.cases ? [0x7f] : []),
      ...(options.start ? body([0]) : [])])),
    ...section(11, vector(options.mode === 'branch' ? 2 : 1, [
      0, ...i32(ptr), 0x0b, ...vector(nextResponse - ptr, responses.flatMap(bytes => [...bytes])), ...(options.mode === 'branch'
        ? [0, ...i32(emptyPtr), 0x0b, 4, ...Buffer.from('null')] : []),
    ])),
  ]);
}
