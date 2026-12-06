// Audit wave 8: three mutants of the mutation audit that no test caught.
//
// (c) close() waits for a running ring/lock change (`await chain`): addUser started without await
//     is finished when close() returns.
// (e) loginUser/unlock store unsaved slot values first (`if (opened) await saved()`): a slot write
//     that is still being sealed (held here by gating crypto.subtle.encrypt) is not lost when the
//     login opens the new state meanwhile.
// (f) work(): `waiting.clear()` after "opened changed / closed" (two places) vs `continue`: not
//     reachable, equivalent in practice. Every transition of `opened` (startVault, unlock, loginUser,
//     close, start anew) first waits for the running work (`saved()` / `await running`), and
//     writeSlot throws while nothing is open, so no entry of a new state can be in `waiting` while
//     an old work is still sealing; the only gap is one microtask between `saved()` settling and
//     the next statement, which no test can steer. Nothing is tested for (f).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const R = 1000;
const ANNA = 'Annas Passphrase';
const BERND = 'Bernds Passphrase';
const PW = 'Ein Passwort';
const cfg = { prefix: 'w8', slots: ['data'], minRounds: R } as const;

/** Holds every crypto.subtle.encrypt call while armed; `release()` lets them all through. */
function gateEncrypt() {
  const real = crypto.subtle.encrypt.bind(crypto.subtle);
  let armed = false;
  let release!: () => void;
  const open = new Promise<void>((r) => (release = r));
  let reachedResolve!: () => void;
  const reached = new Promise<void>((r) => (reachedResolve = r));
  vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(
    async (...args: Parameters<typeof real>) => {
      if (armed) {
        reachedResolve();
        await open;
      }
      return real(...args);
    },
  );
  return { arm: () => (armed = true), reached, release: () => release() };
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => vi.restoreAllMocks());

describe('close waits for a ring change on its way', () => {
  it('addUser without await is finished when close() returns', async () => {
    const env = memoryEnvironment();
    const v = createVault({ ...cfg, mode: 'users' }, env);
    await v.startVault();
    await v.setupFirstUser('anna', ANNA);
    let done = false;
    const add = v
      .addUser('bernd', BERND, { user: 'anna', passphrase: ANNA })
      .finally(() => (done = true));
    await pause(0); // the change is under way (a queued one that has not started is refused by close)
    expect(done).toBe(false);
    await v.close();
    expect(done).toBe(true);
    expect(await add).toBeUndefined();
    expect(v.users()).toEqual(['anna', 'bernd']);
    // and it is stored
    const again = createVault({ ...cfg, mode: 'users' }, env);
    await again.startVault();
    expect(again.users()).toEqual(['anna', 'bernd']);
  });
});

describe('login stores an unsaved slot value first', () => {
  it('users mode: a slot value still being sealed survives loginUser', async () => {
    const env = memoryEnvironment();
    const v = createVault({ ...cfg, mode: 'users' }, env);
    await v.startVault();
    await v.setupFirstUser('anna', ANNA);
    const gate = gateEncrypt();
    gate.arm();
    v.writeSlot('data', 'wichtig');
    await gate.reached; // sealing is held
    const login = v.loginUser('anna', ANNA);
    await pause(100); // the key derivation is done long before
    gate.release();
    expect(await login).toEqual({ kind: 'open' });
    expect(v.readSlot('data')).toBe('wichtig');
    await v.saved();
    const again = createVault({ ...cfg, mode: 'users' }, env);
    await again.startVault();
    expect(await again.loginUser('anna', ANNA)).toEqual({ kind: 'open' });
    expect(again.readSlot('data')).toBe('wichtig');
  });

  it('device mode: a slot value still being sealed survives unlock', async () => {
    const env = memoryEnvironment();
    const v = createVault(cfg, env);
    await v.startVault();
    expect(await v.setLock(PW, undefined, R)).toBeUndefined();
    const gate = gateEncrypt();
    gate.arm();
    v.writeSlot('data', 'wichtig');
    await gate.reached;
    const unlock = v.unlock(PW);
    await pause(100);
    gate.release();
    expect(await unlock).toEqual({ kind: 'open' });
    expect(v.readSlot('data')).toBe('wichtig');
    await v.saved();
    const again = createVault(cfg, env);
    await again.startVault();
    expect(await again.unlock(PW)).toEqual({ kind: 'open' });
    expect(again.readSlot('data')).toBe('wichtig');
  });
});
