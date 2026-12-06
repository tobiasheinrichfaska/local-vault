import { describe, expect, it } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const cfg = { prefix: 'aw', slots: ['data'], minRounds: 1000, mode: 'users' } as const;

/** An environment whose next `updateBundle` pauses after it has stored, until `release()`. */
function pausing() {
  const base = memoryEnvironment();
  let armed = false;
  let reached!: () => void;
  const reachedP = new Promise<void>((r) => (reached = r));
  let release!: () => void;
  const releaseP = new Promise<void>((r) => (release = r));
  const env: VaultEnvironment = {
    ...base,
    updateBundle: async (update) => {
      const result = await base.updateBundle(update);
      if (armed) {
        armed = false;
        reached();
        await releaseP;
      }
      return result;
    },
  };
  return { base, env, arm: () => (armed = true), reachedP, release };
}

describe('Wave 15: a start anew that runs through a ring change leaves no ghost ring', () => {
  it('setupFirstUser: start anew between the stored ring and its return', async () => {
    const p = pausing();
    const v = createVault(cfg, p.env);
    await v.startVault();
    p.arm();
    const setup = v.setupFirstUser('carol', 'secret1', 1000);
    await p.reachedP;
    await v.startAnew(); // clears the stored ring
    p.release();
    const r = await setup;
    expect(r.kind).toBe('error');
    expect(v.users()).toEqual([]);
    expect(v.isVaultOpen()).toBe(false);
    expect(await p.base.readBundle()).toBeUndefined();
    // no login against a ghost ring
    expect(await v.loginUser('carol', 'secret1')).not.toMatchObject({ kind: 'open' });
    expect(v.isVaultOpen()).toBe(false);
  });

  it('changeUserPassphrase: start anew began while the key was derived (no ghost ring)', async () => {
    const base = memoryEnvironment();
    let gate: Promise<void> | undefined;
    let touched!: () => void;
    const touchedP = new Promise<void>((r) => (touched = r));
    let release!: () => void;
    const releaseP = new Promise<void>((r) => (release = r));
    let armed = false;
    const env: VaultEnvironment = {
      ...base,
      clearBlobs: async () => {
        await gate;
        return base.clearBlobs();
      },
      updateBundle: async (update) => {
        const result = await base.updateBundle(update);
        if (armed) {
          touched();
          await releaseP; // the result comes back only after the start anew has finished
        }
        return result;
      },
    };
    const v = createVault(cfg, env);
    await v.startVault();
    await v.setupFirstUser('alice', 'secret1', 1000);
    armed = true;
    let open!: () => void;
    gate = new Promise<void>((r) => (open = r));
    const change = v.changeUserPassphrase('alice', 'secret1', 'secret2', 300_000);
    await ticks(2); // the key derivation is running
    const anew = v.startAnew(); // counts as started; the storage is not yet cleared
    // without the guard the change reaches the storage meanwhile; with it, it never does
    await Promise.race([touchedP, new Promise((r) => setTimeout(r, 1500))]);
    open();
    await anew;
    release();
    expect(await change).toBeTypeOf('string');
    expect(v.users()).toEqual([]);
    expect(await base.readBundle()).toBeUndefined();
    expect(v.isVaultOpen()).toBe(false);
  }, 20000);

  it('addUser: start anew while the voucher key is being derived writes nothing', async () => {
    const base = memoryEnvironment();
    const v = createVault(cfg, base);
    await v.startVault();
    await v.setupFirstUser('alice', 'secret1', 1000);
    const add = v.addUser('bob', 'secret2', { user: 'alice', passphrase: 'secret1' }, 1_000_000);
    await ticks(2);
    await v.startAnew();
    expect(await add).toBeTypeOf('string');
    expect(v.users()).toEqual([]);
    expect(await base.readBundle()).toBeUndefined();
  });

  it('removeUser/changeUserPassphrase: start anew between the stored ring and its return', async () => {
    const p = pausing();
    const v = createVault(cfg, p.env);
    await v.startVault();
    await v.setupFirstUser('alice', 'secret1', 1000);
    p.arm();
    const change = v.changeUserPassphrase('alice', 'secret1', 'secret2', 1000);
    await p.reachedP;
    await v.startAnew();
    p.release();
    expect(await change).toBeTypeOf('string');
    expect(v.users()).toEqual([]);
    expect(await p.base.readBundle()).toBeUndefined();
  });
});

const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
