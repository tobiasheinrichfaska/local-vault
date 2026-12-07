// Audit wave 18: unlock/loginUser decide on the stored bundle/ring, not on this instance's older
// view; a wrong `mode` on existing data is named (reason `configuration`), not "damaged".
import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

const base = { prefix: 'w18', slots: ['a'], minRounds: 1 } as const;

describe('unlock reads the stored bundle', () => {
  it('never opens without the password after another tab turned the lock on', async () => {
    const env = memoryEnvironment();
    const a = createVault(base, env);
    const b = createVault(base, env);
    expect((await a.startVault()).kind).toBe('open');
    expect((await b.startVault()).kind).toBe('open');
    expect(await b.setLock('abcdefg', undefined, 1)).toBeUndefined();
    await a.close();
    expect(await a.unlock('totally wrong')).toBe(false);
    expect(a.isVaultOpen()).toBe(false);
    expect((await a.unlock('abcdefg')) || { kind: '' }).toEqual({ kind: 'open' });
    expect(a.isLockOn()).toBe(true);
  });
});

describe('loginUser reads the stored ring', () => {
  it('refuses the old passphrase after another tab changed it', async () => {
    const env = memoryEnvironment();
    const cfg = { ...base, mode: 'users' } as const;
    const x = createVault(cfg, env);
    const y = createVault(cfg, env);
    await x.startVault();
    expect((await x.setupFirstUser('anna', 'old passphrase', 1)).kind).toBe('open');
    await y.startVault();
    expect(
      await x.changeUserPassphrase('anna', 'old passphrase', 'new passphrase', 1),
    ).toBeUndefined();
    expect(await y.loginUser('anna', 'old passphrase')).toBe(false);
    expect(await y.loginUser('anna', 'new passphrase')).toEqual({ kind: 'open' });
  });
});

describe('wrong mode on existing data', () => {
  it('names the mode problem, no start-anew reason', async () => {
    const env = memoryEnvironment();
    const dev = createVault(base, env);
    await dev.startVault();
    const users = createVault({ ...base, mode: 'users' }, env);
    expect(await users.startVault()).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.modeMismatch,
      reason: 'configuration',
    });

    const env2 = memoryEnvironment();
    const u = createVault({ ...base, mode: 'users' }, env2);
    await u.startVault();
    await u.setupFirstUser('anna', 'a passphrase', 1);
    const d = createVault(base, env2);
    expect(await d.startVault()).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.modeMismatch,
      reason: 'configuration',
    });
  });
});
