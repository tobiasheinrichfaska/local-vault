import { describe, expect, it } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const users = { prefix: 'aw', slots: ['data'], minRounds: 1000, mode: 'users' } as const;
const device = { prefix: 'aw', slots: ['data'], minRounds: 1000 } as const;

describe('Wave 16: a start anew during the first ring is derived leaves nothing behind', () => {
  it('setupFirstUser: start anew while the entry is derived writes no ring', async () => {
    const env = memoryEnvironment();
    const v = createVault(users, env);
    await v.startVault();
    const p = v.setupFirstUser('a', 'secret1', 500_000);
    await wait(5); // the key derivation is running
    await v.startAnew();
    const r = await p;
    expect(r).toMatchObject({ kind: 'error', reason: 'transient' });
    expect(v.users()).toEqual([]);
    expect(v.isVaultOpen()).toBe(false);
    expect(await env.readBundle()).toBeUndefined();
    // consistent for a fresh instance, and the setup can simply be repeated
    const fresh = createVault(users, env);
    expect((await fresh.startVault()).kind).toBe('setup');
    expect((await v.startVault()).kind).toBe('setup');
    expect(await v.setupFirstUser('a', 'secret1', 1000)).toEqual({ kind: 'open' });
  });

  it('joinWithEntry: start anew while the entry is opened writes no ring', async () => {
    const src = createVault(users, memoryEnvironment());
    await src.startVault();
    await src.setupFirstUser('a', 'secret1', 500_000);
    const text = src.userEntry('a')!;
    const env = memoryEnvironment();
    const v = createVault(users, env);
    await v.startVault();
    const p = v.joinWithEntry(text, 'secret1');
    await wait(5);
    await v.startAnew();
    const r = await p;
    expect(r).toMatchObject({ kind: 'error', reason: 'transient' });
    expect(v.users()).toEqual([]);
    expect(await env.readBundle()).toBeUndefined();
    const fresh = createVault(users, env);
    expect((await fresh.startVault()).kind).toBe('setup');
  });
});

describe('Wave 16: guards that were only held by mutation-free paths', () => {
  it('M1 unlock: a lock change that runs while unlocking makes the unlock try again', async () => {
    const env = memoryEnvironment();
    const v = createVault(device, env);
    await v.startVault();
    expect(await v.setLock('secret1', undefined, 600_000)).toBeUndefined();
    const unlock = v.unlock('secret1'); // slow: 600 000 rounds
    await wait(5);
    expect(await v.removeLock('secret1')).toBeUndefined(); // written while unlock derives
    const r = await unlock;
    expect(r).toMatchObject({ kind: 'error', reason: 'transient' });
    // the next opening sees the changed state
    expect(await v.startVault()).toEqual({ kind: 'open' });
  }, 30000);

  /** An environment that counts `updateBundle` and `readBundle` calls (`delay`: ms before a read answers). */
  function counting(delay = 0) {
    const base = memoryEnvironment();
    const n = { updates: 0, reads: 0 };
    const env: VaultEnvironment = {
      ...base,
      updateBundle: (u) => {
        n.updates++;
        return base.updateBundle(u);
      },
      readBundle: async () => {
        n.reads++;
        if (delay) await wait(delay);
        return base.readBundle();
      },
    };
    return { base, env, n };
  }

  it('M2 addUser: a start anew before the ring step stops without touching the storage', async () => {
    const c = counting();
    const v = createVault(users, c.env);
    await v.startVault();
    await v.setupFirstUser('alice', 'secret1', 1000);
    const before = c.n.updates;
    const add = v.addUser('bob', 'secret2', { user: 'alice', passphrase: 'secret1' }, 1_000_000);
    await ticks(2);
    await v.startAnew();
    const mark = c.n.updates; // (the start anew itself may use the storage)
    expect(await add).toBeTypeOf('string');
    expect(c.n.updates).toBe(mark);
    expect(mark).toBe(before);
    expect(await c.base.readBundle()).toBeUndefined();
  });

  it('M2 changeUserPassphrase: a start anew before the ring step stops without touching the storage', async () => {
    const c = counting();
    const v = createVault(users, c.env);
    await v.startVault();
    await v.setupFirstUser('alice', 'secret1', 1000);
    const before = c.n.updates;
    const change = v.changeUserPassphrase('alice', 'secret1', 'secret2', 1_000_000);
    await ticks(2);
    await v.startAnew();
    expect(await change).toBeTypeOf('string');
    expect(c.n.updates).toBe(before);
    expect(await c.base.readBundle()).toBeUndefined();
  });

  it('M3: a refused ring change moves no key generation (a running startVault reads once)', async () => {
    const c = counting(30);
    const a = createVault(users, c.env);
    await a.startVault();
    await a.setupFirstUser('alice', 'secret1', 1000);
    // another instance adds bob: this one's view of the ring is now old
    const b = createVault(users, c.env);
    await b.startVault();
    await b.loginUser('alice', 'secret1');
    expect(
      await b.addUser('bob', 'secret2', { user: 'alice', passphrase: 'secret1' }, 1000),
    ).toBeUndefined();
    a.writeSlot('data', 'x'); // pending: startVault waits for it
    const reads = c.n.reads;
    const sv = a.startVault();
    await ticks(3);
    // refused in the storage step (bob exists there), nothing written
    const add = a.addUser('bob', 'secret3', { user: 'alice', passphrase: 'secret1' }, 1_000_000);
    const [r, s] = await Promise.all([sv, add]);
    expect(s).toBeTypeOf('string');
    expect(r.kind).toBe('locked');
    expect(c.n.reads - reads).toBe(1);
  }, 30000);
});
