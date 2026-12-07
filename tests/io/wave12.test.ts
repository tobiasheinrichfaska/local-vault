import { describe, expect, it } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dev = { prefix: 'aw', slots: ['data'], minRounds: 1000 } as const;
const usersCfg = { prefix: 'app', slots: ['data'], mode: 'users', minRounds: 1000 } as const;
const ANNA = 'Annas Passphrase';
const BERND = 'Bernds Passphrase';
const R = 1000;

describe('Wave 12: close() called twice', () => {
  for (const which of ['startVault', 'unlock', 'loginUser'] as const) {
    it(`${which} called while close #1 runs, then close #2: vault stays closed`, async () => {
      const base = memoryEnvironment();
      const cfg = which === 'loginUser' ? usersCfg : dev;
      const seed = createVault(cfg, base);
      await seed.startVault();
      if (which === 'unlock') await seed.setLock('secret1');
      if (which === 'loginUser') await seed.setupFirstUser('anna', ANNA, R);
      await seed.close();
      let slow = false;
      const env: VaultEnvironment = {
        ...base,
        write: (n, v) => base.write(n, v),
      };
      const v = createVault(cfg, env);
      await v.startVault();
      if (which === 'unlock') await v.unlock('secret1');
      if (which === 'loginUser') await v.loginUser('anna', ANNA);
      // make close #1 slow: a pending ring change/lock change? use pending write with slow seal -> use blob write
      const slowEnv = env as { writeBlob: VaultEnvironment['writeBlob'] };
      const orig = base.writeBlob;
      slowEnv.writeBlob = async (k, r) => {
        if (slow) await pause(60);
        return orig(k, r);
      };
      slow = true;
      void v.putBytes('b', new Uint8Array(10)).catch(() => {});
      const c1 = v.close();
      const opening =
        which === 'startVault'
          ? v.startVault()
          : which === 'unlock'
            ? v.unlock('secret1')
            : v.loginUser('anna', ANNA);
      await pause(5);
      const c2 = v.close();
      await Promise.all([c1, c2]);
      await opening;
      expect(v.isVaultOpen()).toBe(false);
    });
  }
});

const lateUpdate = (
  base: VaultEnvironment,
  ms: number,
  gate: { on: boolean },
): VaultEnvironment => ({
  ...base,
  updateBundle: async (u) => {
    const r = await base.updateBundle(u);
    if (gate.on) await pause(ms);
    return r;
  },
});

describe('Wave 12: startAnew vs ring/lock change whose result arrives late', () => {
  it('addUser committed, startAnew finishes before addUser returns: no dead ring in memory', async () => {
    const base = memoryEnvironment();
    const gate = { on: false };
    const v = createVault(usersCfg, lateUpdate(base, 80, gate));
    await v.startVault();
    await v.setupFirstUser('anna', ANNA, R);
    gate.on = true;
    const add = v.addUser('bernd', BERND, { user: 'anna', passphrase: ANNA }, R);
    await pause(40);
    gate.on = false;
    await v.startAnew();
    await add;
    expect(await base.readBundle()).toBeUndefined();
    expect(v.users()).toEqual([]);
    expect(v.isLockOn()).toBe(false);
  });

  it('setLock committed, startAnew finishes before it returns: memory bundle == stored bundle', async () => {
    const base = memoryEnvironment();
    const gate = { on: false };
    const v = createVault(dev, lateUpdate(base, 80, gate));
    await v.startVault();
    gate.on = true;
    const lock = v.setLock('secret1', undefined, R);
    await pause(40);
    gate.on = false;
    await v.startAnew();
    await lock;
    await v.startVault().then(() => undefined);
    // a second instance on the same storage tells what is really stored
    const w = createVault(dev, base);
    const r = await w.startVault();
    expect(r).toEqual({ kind: 'open' });
    expect(v.isLockOn()).toBe(w.isLockOn());
  });

  it('removeUser(bernd) committed but result late: bernd logs in meanwhile', async () => {
    const base = memoryEnvironment();
    const gate = { on: false };
    const seed = createVault(usersCfg, base);
    await seed.startVault();
    await seed.setupFirstUser('anna', ANNA, R);
    await seed.addUser('bernd', BERND, { user: 'anna', passphrase: ANNA }, R);
    const v = createVault(usersCfg, lateUpdate(base, 80, gate));
    await v.startVault();
    await v.loginUser('anna', ANNA);
    gate.on = true;
    const rm = v.removeUser('bernd');
    await pause(30);
    const login = await v.loginUser('bernd', BERND);
    await rm;
    const stored = await base.readBundle();
    const names = (stored as { entries: { user: string }[] }).entries.map((e) => e.user);
    expect(names).toEqual(['anna']);
    expect(login).not.toEqual({ kind: 'open' });
    expect(v.currentUser()).not.toBe('bernd');
  });
});

describe('Wave 12: startVault vs removeLock', () => {
  it('startVault reading the old bundle while removeLock writes: memory == stored', async () => {
    const base = memoryEnvironment();
    const seed = createVault(dev, base);
    await seed.startVault();
    await seed.setLock('secret1', undefined, R);
    await seed.close();
    const v = createVault(dev, base);
    await v.startVault();
    await v.unlock('secret1');
    const env: VaultEnvironment = {
      ...base,
      readBundle: async () => {
        const r = await base.readBundle();
        await pause(60);
        return r;
      },
    };
    // v2 shares storage but is a different instance; use same instance instead:
    const v3 = createVault(dev, env);
    await v3.startVault();
    await v3.unlock('secret1');
    const rm = v3.removeLock('secret1');
    const sv = v3.startVault();
    await Promise.all([rm, sv]);
    const w = createVault(dev, base);
    const stored = await w.startVault();
    expect(stored).toEqual({ kind: 'open' }); // lock was removed
    expect(v3.isLockOn()).toBe(false);
  });
});
