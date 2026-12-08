// Audit wave 33 (mutation audit round B2).
import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS as T } from '../../src/logic/texts.ts';

const R = 1000;
const usr = { prefix: 'w33', slots: ['s'], minRounds: R, mode: 'users' } as const;

describe('wave 33', () => {
  it('setupFirstUser with a ring in memory answers alreadySetUp before it looks at name, passphrase or rounds (io/vault.ts: `if (ring) return alreadySetUp`)', async () => {
    const v = createVault(usr, memoryEnvironment());
    await v.startVault();
    expect((await v.setupFirstUser('alice', 'alice-secret', R)).kind).toBe('open');
    const already = { kind: 'error', error: T.alreadySetUp };
    // an invalid name, a weak passphrase and a bad round count would each give their own text without the early return
    expect(await v.setupFirstUser('', 'alice-secret', R)).toEqual(already);
    expect(await v.setupFirstUser('bob', 'abc', R)).toEqual(already);
    expect(await v.setupFirstUser('bob', 'bob-secret1', 1)).toEqual(already);
  });
});
