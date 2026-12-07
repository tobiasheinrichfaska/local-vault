import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

describe('Wave 14: a lock/ring change with slow key derivation racing startVault', () => {
  it('device mode: startVault never ends open without a password while the lock got written', async () => {
    const base = memoryEnvironment();
    const cfg = { prefix: 'aw', slots: ['data'], minRounds: 1000 } as const;
    const v = createVault(cfg, base);
    await v.startVault();
    v.writeSlot('data', 'x'); // pending write: startVault waits for it
    const sv = v.startVault();
    await ticks(3);
    const sl = v.setLock('secret1', undefined, 1000000); // slow PBKDF2 before the key write
    const [r, s] = await Promise.all([sv, sl]);
    expect(s).toBeUndefined();
    expect(v.isLockOn()).toBe(true);
    // the lock is on: the vault is not open without the password
    expect(r.kind).not.toBe('open');
    expect(v.isVaultOpen()).toBe(false);
  });

  it('users mode: startVault does not take over a ring that a running change replaces', async () => {
    const base = memoryEnvironment();
    const cfg = { prefix: 'aw', slots: ['data'], minRounds: 1000, mode: 'users' } as const;
    const v = createVault(cfg, base);
    expect((await v.startVault()).kind).toBe('setup');
    await v.setupFirstUser('alice', 'secret1', 1000);
    v.writeSlot('data', 'x');
    const sv = v.startVault();
    await ticks(3);
    const add = v.addUser('bob', 'secret2', { user: 'alice', passphrase: 'secret1' }, 1000000);
    const [r, a] = await Promise.all([sv, add]);
    expect(a).toBeUndefined();
    expect(r.kind === 'open').toBe(false);
    // the ring this instance holds is the stored one (it contains bob)
    const fresh = createVault(cfg, base);
    await fresh.startVault();
    expect(await fresh.loginUser('bob', 'secret2')).toEqual({ kind: 'open' });
  });
});
