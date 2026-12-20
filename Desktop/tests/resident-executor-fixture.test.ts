import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { readJson, writeExclusiveJson } = await import(
  new URL('../scripts/resident-executor-fixture.mjs', import.meta.url).href);

test('child birth publication is complete and exclusive', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dfsc-birth-test-'));
  try {
    for (let i = 0; i < 100; i++) {
      const path = join(directory, `${i}.json`);
      const birth = { pid: i, nonce: 'fixture' };
      let finished = false;
      const publication = writeExclusiveJson(path, birth).then(
        () => { finished = true; return { ok: true as const }; },
        (error: unknown) => { finished = true; return { ok: false as const, error }; });
      let observed;
      while (!observed && !finished) observed = await readJson(path);
      const result = await publication;
      if (!result.ok) throw result.error;
      observed ??= await readJson(path);
      assert.deepEqual(observed, birth);
      await assert.rejects(writeExclusiveJson(path, { pid: -1 }), { code: 'EEXIST' });
      assert.deepEqual(await readJson(path), birth);
    }
    assert.equal((await readdir(directory)).some(name => name.endsWith('.tmp')), false);
    const malformed = join(directory, 'malformed.json');
    await writeFile(malformed, '{');
    await assert.rejects(readJson(malformed), SyntaxError);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
