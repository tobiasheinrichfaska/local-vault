// Audit wave 17: listBytesInfo skips planted records whose name is not a valid blob name
// (like listBytes), so a name it lists can always be read or removed.
import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

describe('listBytesInfo name filter', () => {
  it('does not list a planted record under an invalid name', async () => {
    const env = memoryEnvironment();
    const v = createVault({ prefix: 'w17', slots: ['a'], minRounds: 1 }, env);
    await v.startVault();
    await v.putBytes('doc', new Uint8Array(10).fill(1));
    env.blobs.set('Evil Name', { iv: new Uint8Array(12), ct: new Uint8Array(40) });
    expect(await v.listBytes()).toEqual(['doc']);
    expect((await v.listBytesInfo()).map((i) => i.name)).toEqual(['doc']);
  });
});
