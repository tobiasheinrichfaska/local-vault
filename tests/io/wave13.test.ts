import { describe, expect, it } from 'vitest';
import {
  browserEnvironment,
  memoryEnvironment,
  type VaultEnvironment,
} from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dev = { prefix: 'aw', slots: ['data'], minRounds: 1000 } as const;
const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

describe('Wave 13: close() while startVault waits for a ring/lock change (retry)', () => {
  async function run(withRemoveLock: boolean) {
    const base = memoryEnvironment();
    const seed = createVault(dev, base);
    await seed.startVault();
    await seed.setLock('secret1', undefined, 1000);
    await seed.close();
    const env: VaultEnvironment = {
      ...base,
      updateBundle: async (u) => {
        await pause(100);
        return base.updateBundle(u);
      },
    };
    const v = createVault(dev, env);
    await v.startVault();
    await v.unlock('secret1');
    v.writeSlot('data', 'x'); // a pending write: startVault waits for it
    const sv = v.startVault();
    await ticks(5);
    const rm = withRemoveLock ? v.removeLock('secret1') : undefined;
    await pause(1);
    const c = v.close();
    const [r] = await Promise.all([sv, c, rm]);
    return { r, open: v.isVaultOpen() };
  }

  it('control without a lock change: closed', async () => {
    expect((await run(false)).open).toBe(false);
  });

  it('a lock change on its way when startVault reads: the vault stays closed after close()', async () => {
    const { r, open } = await run(true);
    expect(open).toBe(false);
    expect(r.kind === 'open').toBe(false);
  });
});

describe('Wave 13: a refused lock change does not make startVault read again', () => {
  it('removeLock with a wrong password while startVault waits for a pending write: one read', async () => {
    const base = memoryEnvironment();
    const seed = createVault(dev, base);
    await seed.startVault();
    await seed.setLock('secret1', undefined, 1000);
    await seed.close();
    let reads = 0;
    const env: VaultEnvironment = {
      ...base,
      readBundle: () => {
        reads++;
        return base.readBundle();
      },
    };
    const v = createVault(dev, env);
    await v.startVault();
    await v.unlock('secret1');
    v.writeSlot('data', 'x'); // a pending write: startVault stores it first
    reads = 0;
    const sv = v.startVault();
    await ticks(5);
    expect(await v.removeLock('wrong-password')).toBe(DEFAULT_TEXTS.wrongCurrentPassword);
    expect(await sv).toEqual({ kind: 'locked' });
    expect(reads).toBe(1);
  });
});

describe('Wave 13: StartResult.reason', () => {
  it('no IndexedDB: reason storageUnavailable', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true });
    try {
      const v = createVault(dev, browserEnvironment('aw'));
      const r = await v.startVault();
      expect(r.kind).toBe('error');
      expect(r.kind === 'error' && r.reason).toBe('storageUnavailable');
    } finally {
      if (saved) Object.defineProperty(globalThis, 'indexedDB', saved);
      else delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
  });

  it('a close() that got in the way: reason transient; damaged data: no reason', async () => {
    const env = memoryEnvironment();
    const v = createVault(dev, env);
    const first = v.startVault();
    void v.close();
    const r = await first;
    expect(r).toEqual({ kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' });
    env.write(v.storageName('data'), 'plain');
    const again = await createVault(dev, env).startVault();
    expect(again.kind === 'error' && again.reason).toBeUndefined();
  });
});
