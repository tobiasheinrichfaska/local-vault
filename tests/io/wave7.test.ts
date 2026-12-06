// Audit wave 7: a startVault that is already past the wait for a running "start anew" must not
// take the old bundle / ring over the fresh state (unlock/loginUser would open with a dead key).
import { describe, expect, it } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const R = 1000;
const PW = 'Ein Passwort';

/** An environment whose first readBundle returns the stored value, but only after `release()`. */
function heldReadBundle(env: VaultEnvironment) {
  const gate: { release?: () => void; reached?: () => void } = {};
  const hold = new Promise<void>((r) => (gate.release = r));
  const reached = new Promise<void>((r) => (gate.reached = r));
  let armed = false;
  const wrapped: VaultEnvironment = {
    ...env,
    readBundle: async () => {
      const value = await env.readBundle(); // the old state
      if (armed) {
        armed = false;
        gate.reached?.();
        await hold;
      }
      return value;
    },
  };
  return { wrapped, arm: () => (armed = true), reached, release: () => gate.release?.() };
}

describe('startVault overtaken by startAnew (device mode)', () => {
  it('does not take the old bundle over: unlock cannot open with the old key', async () => {
    const env = memoryEnvironment();
    const first = createVault({ prefix: 'w7', slots: ['data'], minRounds: R }, env);
    expect((await first.startVault()).kind).toBe('open');
    expect(await first.setLock(PW, undefined, R)).toBeUndefined();
    first.writeSlot('data', 'alt');
    await first.saved();

    const held = heldReadBundle(env);
    const v = createVault({ prefix: 'w7', slots: ['data'], minRounds: R }, held.wrapped);
    held.arm();
    const start = v.startVault();
    await held.reached; // startVault is past `while (anew)`, waiting for IndexedDB
    await v.startAnew(); // completes meanwhile
    held.release();
    expect((await start).kind).toBe('error');

    expect(v.isVaultOpen()).toBe(false);
    // the old password no longer matters: what unlock may open is the fresh, empty state
    await v.unlock(PW);
    if (v.isVaultOpen()) expect(v.readSlot('data')).toBeNull();

    // the state read anew is the fresh one: open, empty, and what is written survives a restart
    expect((await v.startVault()).kind).toBe('open');
    expect(v.readSlot('data')).toBeNull();
    expect(v.isLockOn()).toBe(false);
    v.writeSlot('data', 'neu');
    await v.saved();
    const again = createVault({ prefix: 'w7', slots: ['data'], minRounds: R }, env);
    expect((await again.startVault()).kind).toBe('open');
    expect(again.readSlot('data')).toBe('neu');
  });
});

describe('startVault overtaken by startAnew (users mode)', () => {
  it('does not take the old ring over: loginUser finds no old entry', async () => {
    const env = memoryEnvironment();
    const first = createVault({ prefix: 'w7', slots: ['data'], mode: 'users', minRounds: R }, env);
    await first.startVault();
    await first.setupFirstUser('anna', 'Annas Passphrase', R);

    const held = heldReadBundle(env);
    const v = createVault(
      { prefix: 'w7', slots: ['data'], mode: 'users', minRounds: R },
      held.wrapped,
    );
    held.arm();
    const start = v.startVault();
    await held.reached;
    await v.startAnew();
    held.release();
    expect((await start).kind).toBe('error');

    expect(v.users()).toEqual([]);
    const login = await v.loginUser('anna', 'Annas Passphrase');
    expect(login).toMatchObject({ kind: 'error' });
    expect(v.isVaultOpen()).toBe(false);
    expect(await v.startVault()).toEqual({ kind: 'setup' });
  });
});
