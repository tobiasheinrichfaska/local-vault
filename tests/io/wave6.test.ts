// Audit wave 6: joinWithEntry reports a throwing storage as a result; a start anew running in
// parallel with startVault never lets the old key open the vault.
import { describe, expect, it } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const R = 1000;

describe('joinWithEntry', () => {
  it('answers a storage that throws while loading with an error result, not a rejection', async () => {
    const src = memoryEnvironment();
    const a = createVault({ prefix: 'w6', slots: ['data'], mode: 'users', minRounds: R }, src);
    await a.startVault();
    await a.setupFirstUser('anna', 'Annas Passphrase', R);
    const text = a.userEntry('anna') ?? '';

    const env = memoryEnvironment();
    let broken = false;
    const wrapped: VaultEnvironment = {
      ...env,
      read: (n) => {
        if (broken) throw new Error('SecurityError');
        return env.read(n);
      },
    };
    const b = createVault({ prefix: 'w6', slots: ['data'], mode: 'users', minRounds: R }, wrapped);
    expect(await b.startVault()).toEqual({ kind: 'setup' });
    broken = true; // after the ring is created, while the content is loaded
    const result = await b.joinWithEntry(text, 'Annas Passphrase');
    expect(result).toMatchObject({ kind: 'error' });
    expect(JSON.stringify(result)).toContain('SecurityError');
  });
});

describe('startAnew against a parallel start', () => {
  it('startVault during startAnew does not open with the old key', async () => {
    const env = memoryEnvironment();
    const v = createVault({ prefix: 'w6', slots: ['data'], minRounds: R }, env);
    expect((await v.startVault()).kind).toBe('open');
    v.writeSlot('data', 'alt');
    await v.saved();
    const oldBundle = await env.readBundle();

    // hold startAnew between epoch++ and the new bundle
    const gate: { release?: () => void } = {};
    const hold = new Promise<void>((r) => (gate.release = r));
    const slow: VaultEnvironment = {
      ...env,
      clearBlobs: async () => {
        await hold;
        return env.clearBlobs();
      },
    };
    const w = createVault({ prefix: 'w6', slots: ['data'], minRounds: R }, slow);
    expect((await w.startVault()).kind).toBe('open');
    const anew = w.startAnew();
    const start = w.startVault();
    await new Promise((r) => setTimeout(r, 20));
    expect(w.isVaultOpen()).toBe(false);
    gate.release?.();
    await anew;
    const result = await start;
    expect(result.kind).toBe('open');
    expect(await env.readBundle()).not.toEqual(oldBundle);
    expect(w.readSlot('data')).toBeNull();
  });
});

describe('setupFirstUser against a running start anew', () => {
  it('waits for startAnew and then sets up on the cleared storage', async () => {
    const env = memoryEnvironment();
    const gate: { release?: () => void } = {};
    const hold = new Promise<void>((r) => (gate.release = r));
    const slow: VaultEnvironment = {
      ...env,
      clearBundle: async () => {
        await hold;
        return env.clearBundle();
      },
    };
    const cfg = { prefix: 'w6', slots: ['data'], mode: 'users', minRounds: R } as const;
    const v = createVault(cfg, slow);
    await v.startVault();
    await v.setupFirstUser('anna', 'Annas Passphrase', R);
    const anew = v.startAnew();
    const setup = v.setupFirstUser('bernd', 'Bernds Passphrase', R);
    await new Promise((r) => setTimeout(r, 20));
    expect(v.users()).toEqual(['anna']); // not decided before the start anew is done
    gate.release?.();
    await anew;
    expect(await setup).toEqual({ kind: 'open' });
    expect(v.users()).toEqual(['bernd']);
  });
});
