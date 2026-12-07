// Audit wave 23: a new user name with a lone surrogate is refused (stored ones stay readable); the raw
// length caps of `isNewUserName` keep `normalize()` away from huge input.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';
import { isNewUserName } from '../../src/logic/vault.ts';

const users = { prefix: 'w23', slots: ['s'], minRounds: 1000, mode: 'users' } as const;
const R = 1000;

afterEach(() => vi.restoreAllMocks());

describe('a new user name with a lone surrogate', () => {
  it('isNewUserName refuses it, pairs stay fine', () => {
    expect(isNewUserName('a\ud800')).toBe(false);
    expect(isNewUserName('a\udc00')).toBe(false);
    expect(isNewUserName('\ud800a')).toBe(false);
    expect(isNewUserName('a\u{1F600}')).toBe(true);
  });

  it('setupFirstUser and addUser answer invalidUser', async () => {
    const v = createVault(users, memoryEnvironment());
    await v.startVault();
    const bad = await v.setupFirstUser('a\ud800', 'secret1', R);
    expect(bad).toEqual({ kind: 'error', error: DEFAULT_TEXTS.invalidUser });
    expect(v.users()).toEqual([]);
    const ok = await v.setupFirstUser('alice', 'secret1', R);
    expect(ok.kind).not.toBe('error');
    expect(await v.addUser('b\udc00', 'secret2', { user: 'alice', passphrase: 'secret1' }, R)).toBe(
      DEFAULT_TEXTS.invalidUser,
    );
    expect(v.users()).toEqual(['alice']);
  });

  it('a stored name with a lone surrogate still logs in', async () => {
    const saved = Object.getOwnPropertyDescriptor(String.prototype, 'isWellFormed');
    const env = memoryEnvironment();
    const a = createVault(users, env);
    await a.startVault();
    Object.defineProperty(String.prototype, 'isWellFormed', {
      value: () => true,
      configurable: true,
      writable: true,
    });
    try {
      const r = await a.setupFirstUser('a\ud800', 'secret1', R);
      expect(r.kind).not.toBe('error');
    } finally {
      if (saved) Object.defineProperty(String.prototype, 'isWellFormed', saved);
      else delete (String.prototype as unknown as { isWellFormed?: unknown }).isWellFormed;
    }
    await a.close();
    const b = createVault(users, env);
    await b.startVault();
    const login = await b.loginUser('a\ud800', 'secret1');
    expect(login && login.kind).toBe('open');
  });
});

describe('raw length caps keep normalize() away from huge input', () => {
  it('over 4096 UTF-16 units: neither the code point walk nor normalize runs', () => {
    const norm = vi.spyOn(String.prototype, 'normalize');
    const walk = vi.spyOn(String.prototype, Symbol.iterator);
    expect(isNewUserName('a'.repeat(4097))).toBe(false);
    expect(norm).not.toHaveBeenCalled();
    expect(walk).not.toHaveBeenCalled();
    expect(isNewUserName('a')).toBe(true);
    expect(norm).toHaveBeenCalled();
  });

  it('over 1024 code points (within 4096 units): no normalize call', () => {
    const spy = vi.spyOn(String.prototype, 'normalize');
    const long = '\u{1F600}'.repeat(1025); // 2050 units, 1025 code points
    expect(long.length).toBeLessThanOrEqual(4096);
    expect(isNewUserName(long)).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});
