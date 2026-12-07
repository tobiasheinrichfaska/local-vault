// Audit wave 26: a close() during the first ring's storage step stops it (nothing written), so the
// `notOpen`/transient answer is true and a retry (`startVault`) finds `setup`, not a ring.
import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

const users = { prefix: 'w26', slots: ['s'], minRounds: 1000, mode: 'users' } as const;
const R = 1000;

function closingEnv(onUpdate: () => void) {
  const env = memoryEnvironment();
  const update = env.updateBundle.bind(env);
  env.updateBundle = (fn) => {
    onUpdate();
    return update(fn);
  };
  return env;
}

describe('close() while the first ring is created', () => {
  it('setupFirstUser: nothing is written, retry gives setup', async () => {
    let v!: ReturnType<typeof createVault>;
    const env = closingEnv(() => void v.close());
    v = createVault(users, env);
    await v.startVault();
    const r = await v.setupFirstUser('alice', 'secret1', R);
    expect(r).toEqual({ kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' });
    expect(await env.readBundle()).toBeUndefined();
    expect((await v.startVault()).kind).toBe('setup');
  });

  it('joinWithEntry: nothing is written either', async () => {
    const src = createVault(users, memoryEnvironment());
    await src.startVault();
    await src.setupFirstUser('alice', 'secret1', R);
    const text = src.userEntry('alice')!;
    let v!: ReturnType<typeof createVault>;
    const env = closingEnv(() => void v.close());
    v = createVault(users, env);
    await v.startVault();
    const r = await v.joinWithEntry(text, 'secret1');
    expect(r).toEqual({ kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' });
    expect(await env.readBundle()).toBeUndefined();
  });
});
