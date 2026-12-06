import { describe, expect, it } from 'vitest';
import { browserEnvironment, memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const R = 1000;
const dev = { prefix: 'aw', slots: ['data'], minRounds: 1000 } as const;
const usersCfg = { prefix: 'app', slots: ['data'], mode: 'users', minRounds: 1000 } as const;
const ANNA = 'Annas Passphrase';
const BERND = 'Bernds Passphrase';

describe('close() while an opening waits for a start anew', () => {
  for (const which of ['startVault', 'unlock'] as const) {
    it(`${which} called before close() does not open the vault after it`, async () => {
      const base = memoryEnvironment();
      const seed = createVault(dev, base);
      await seed.startVault();
      if (which === 'unlock') await seed.setLock('secret1');
      await seed.close();
      const env = {
        ...base,
        clearBlobs: async () => {
          await pause(50);
          return base.clearBlobs();
        },
      };
      const v = createVault(dev, env);
      await v.startVault();
      const anew = v.startAnew();
      const opening = which === 'startVault' ? v.startVault() : v.unlock('secret1');
      await pause(5);
      await v.close();
      await anew;
      const r = await opening;
      expect(v.isVaultOpen()).toBe(false);
      expect(r).not.toEqual({ kind: 'open' });
    });
  }
});

async function twoUsers() {
  const env = memoryEnvironment();
  const v = createVault(usersCfg, env);
  await v.startVault();
  await v.setupFirstUser('anna', ANNA, R);
  expect(await v.addUser('bernd', BERND, { user: 'anna', passphrase: ANNA }, R)).toBeUndefined();
  const w = createVault(usersCfg, env);
  await w.startVault();
  await w.loginUser('anna', ANNA);
  return w;
}

describe('login overlapping ring changes', () => {
  it('loginUser(bernd) while removeUser(bernd) does not log in the removed user', async () => {
    const w = await twoUsers();
    const login = w.loginUser('bernd', BERND);
    const rm = w.removeUser('bernd');
    await Promise.all([login, rm]);
    expect(w.users()).toEqual(['anna']);
    expect(w.currentUser()).not.toBe('bernd');
  });

  it('changeUserPassphrase(anna) while loginUser(bernd) does not change annas passphrase for bernd', async () => {
    const w = await twoUsers();
    const ch = w.changeUserPassphrase('anna', ANNA, 'Neue Passphrase 1', R);
    const login = w.loginUser('bernd', BERND);
    const [c, l] = await Promise.all([ch, login]);
    // the login waits for the change (openings run after the ring changes before them): annas change
    // is done with anna logged in, then bernd logs in with his own entry
    expect(c).toBeUndefined();
    expect(l).toEqual({ kind: 'open' });
    expect(w.currentUser()).toBe('bernd');
  });
});

describe('untyped JS input in the users API', () => {
  it('gives texts, not TypeErrors', async () => {
    const w = await twoUsers();
    const by = { user: 'anna', passphrase: ANNA };
    const u = undefined as never;
    expect(await w.addUser('c', 'Cs Passphrase', u, R)).toBe(DEFAULT_TEXTS.wrongCurrentPassword);
    expect(await w.addUser(null as never, 'Cs Passphrase', by, R)).toBe(DEFAULT_TEXTS.invalidUser);
    expect(await w.addUser('c', 'Cs Passphrase', { user: 'anna', passphrase: u }, R)).toBe(
      DEFAULT_TEXTS.wrongCurrentPassword,
    );
    expect(await w.addUser('c', u, by, R)).toBe(DEFAULT_TEXTS.passwordTooShort(6));
    expect(await w.removeUser(u)).toBe(DEFAULT_TEXTS.unknownUser);
    expect(await w.changeUserPassphrase('anna', u, 'Neue Passphrase 1', R)).toBe(
      DEFAULT_TEXTS.wrongCurrentPassword,
    );
    expect(await w.changeUserPassphrase('anna', ANNA, u, R)).toBe(
      DEFAULT_TEXTS.passwordTooShort(6),
    );
    expect(w.userEntry(u)).toBeUndefined();
    expect(await w.loginUser(u, 'x')).toBe(false);
    expect(await w.loginUser('anna', u)).toBe(false);
  });
});

describe('missing browser APIs give texts, not TypeErrors', () => {
  it('no indexedDB: the start reports indexedDbUnavailable', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true });
    try {
      const v = createVault(dev, browserEnvironment('aw'));
      const r = await v.startVault();
      expect(r.kind).toBe('error');
      expect(JSON.stringify(r)).toContain(DEFAULT_TEXTS.indexedDbUnavailable);
      expect(JSON.stringify(r)).not.toContain('reading');
    } finally {
      if (saved) Object.defineProperty(globalThis, 'indexedDB', saved);
      else delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
  });

  it('no crypto.subtle: the start reports cryptoUnavailable', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: (a: unknown) => a },
      configurable: true,
    });
    try {
      const v = createVault(dev, memoryEnvironment());
      expect(await v.startVault()).toEqual({
        kind: 'error',
        error: DEFAULT_TEXTS.cryptoUnavailable,
        reason: 'cryptoUnavailable',
      });
    } finally {
      if (saved) Object.defineProperty(globalThis, 'crypto', saved);
    }
  });
});
