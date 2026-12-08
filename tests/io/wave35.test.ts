import { describe, expect, it } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

// Wave 35: the retry loop of startVault (`if (closedMeanwhile())` after `await keysIdle()`).
// First reading is overtaken by a lock change (RETRY); close() comes in while that change is held;
// the loop must answer notOpen and not read again. Without the check the second startOnce sees
// `closing` cleared (close finished with the change) and opens the vault after the close.
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dev = { prefix: 'aw', slots: ['data'], minRounds: 1000 } as const;

describe('Wave 35: close() while startVault waits to read again', () => {
  it('answers notOpen, reads once, and the vault stays closed', async () => {
    const base = memoryEnvironment();
    const seed = createVault(dev, base);
    await seed.startVault();
    await seed.setLock('secret1', undefined, 1000);
    await seed.close();

    let reads = 0;
    let readDone: () => void = () => {};
    const firstRead = new Promise<void>((r) => (readDone = r));
    let release: () => void = () => {};
    const hold = new Promise<void>((r) => (release = r));
    let entered: () => void = () => {};
    const inChange = new Promise<void>((r) => (entered = r));
    let armed = false;
    const env: VaultEnvironment = {
      ...base,
      readBundle: async () => {
        const value = await base.readBundle();
        if (armed && ++reads === 1) readDone();
        return value;
      },
      updateBundle: async (u) => {
        if (armed) {
          entered();
          await hold;
        }
        return base.updateBundle(u);
      },
    };
    const v = createVault(dev, env);
    await v.startVault();
    await v.unlock('secret1');
    v.writeSlot('data', 'x'); // pending: startVault's start waits for it, the lock change begins meanwhile
    armed = true;
    const sv = v.startVault();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const rm = v.removeLock('secret1');
    await Promise.all([inChange, firstRead]); // the read is done, the held change makes it a RETRY
    await pause(5);
    const c = v.close();
    await pause(5);
    release();
    const [r] = await Promise.all([sv, c, rm]);
    expect(r).toEqual({ kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' });
    expect(reads).toBe(1);
    expect(v.isVaultOpen()).toBe(false);
    expect(() => v.readSlot('data')).toThrow();
  });
});
