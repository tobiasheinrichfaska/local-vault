// Audit wave 22: getBytesChunks binds to the session at the call; a user name is judged by its NFC
// form (`isNewUserName`, exported); pins for the password check order, the isWellFormed fallback and
// old passwords that hold a lone surrogate.
import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';
import { checkPassword, isNewUserName, isUserName, isWellFormed } from '../../src/logic/vault.ts';
import * as pkg from '../../src/index.ts';

const base = { prefix: 'w22', slots: ['s'], minRounds: 1000 } as const;
const users = { ...base, mode: 'users' } as const;
const R = 1000;
// U+1100 U+1161 U+11A8 compose to one syllable: 66 code points raw, 22 under NFC
const grows = '각'.repeat(22);
const composed = grows.normalize('NFC');

describe('getBytesChunks binds to the session at the call', () => {
  it('a close and restart between the call and the first step: no data of the new session', async () => {
    const v = createVault(base, memoryEnvironment());
    await v.startVault();
    await v.putBytes('a', new Uint8Array([1, 2, 3]));
    const it = v.getBytesChunks('a');
    await v.close();
    await v.startVault();
    const got: Uint8Array[] = [];
    await expect(
      (async () => {
        for await (const part of it) got.push(part);
      })(),
    ).rejects.toThrow(DEFAULT_TEXTS.notOpen);
    expect(got).toEqual([]);
    // a call made in the new session works
    const again: Uint8Array[] = [];
    for await (const part of v.getBytesChunks('a')) again.push(part);
    expect(again).toHaveLength(1);
  });

  it('a call on a closed vault stays refused after a restart', async () => {
    const v = createVault(base, memoryEnvironment());
    await v.startVault();
    await v.putBytes('a', new Uint8Array([1]));
    await v.close();
    const it = v.getBytesChunks('a');
    await v.startVault();
    await expect(it[Symbol.asyncIterator]().next()).rejects.toThrow(DEFAULT_TEXTS.notOpen);
  });
});

describe('user names are judged by their NFC form', () => {
  it('a name longer raw but within 64 under NFC is taken', async () => {
    expect([...grows].length).toBe(66);
    expect([...composed].length).toBe(22);
    expect(isUserName(grows)).toBe(false); // as stored: the raw rule stays
    expect(isNewUserName(grows)).toBe(true);
    const v = createVault(users, memoryEnvironment());
    await v.startVault();
    const r = await v.setupFirstUser(grows, 'secret1', R);
    expect(r.kind).not.toBe('error');
    expect(v.users()).toEqual([composed]);
  });

  it('the NFD spelling of an existing long NFC name is "userExists", not "invalidUser"', async () => {
    const v = createVault(users, memoryEnvironment());
    await v.startVault();
    await v.setupFirstUser(composed, 'secret1', R);
    const by = { user: composed, passphrase: 'secret1' };
    expect(await v.addUser(grows, 'secret2', by, R)).toBe(DEFAULT_TEXTS.userExists);
  });

  it('a name that grows past 64 under NFC, or a huge raw name, is refused', () => {
    expect(isNewUserName('̈́'.repeat(64))).toBe(false);
    expect(isNewUserName('a'.repeat(65))).toBe(false);
    expect(isNewUserName('a'.repeat(5000))).toBe(false);
    expect(isNewUserName('')).toBe(false);
    expect(isNewUserName(' a')).toBe(false);
    expect(isNewUserName(5)).toBe(false);
    expect(isNewUserName('a'.repeat(64))).toBe(true);
  });

  it('is exported', () => {
    expect(pkg.isNewUserName).toBe(isNewUserName);
  });
});

describe('checkPassword order', () => {
  it('too short before not well-formed before different', () => {
    expect(checkPassword('ab\ud800', 'ab\ud800')).toBe(DEFAULT_TEXTS.passwordTooShort(6));
    expect(checkPassword('abc\ud800def', 'abc\ud800def')).toBe(DEFAULT_TEXTS.passwordNotWellFormed);
    expect(checkPassword('abc\ud800def', 'other')).toBe(DEFAULT_TEXTS.passwordNotWellFormed);
    expect(checkPassword('abcdef', 'abcdeg')).toBe(DEFAULT_TEXTS.passwordsDiffer);
    expect(checkPassword('abcdef', 'abcdef')).toBeUndefined();
  });
});

describe('isWellFormed without the native method', () => {
  it('fallback accepts pairs and refuses a lone high or low surrogate anywhere', () => {
    const proto = String.prototype as unknown as { isWellFormed?: () => boolean };
    const saved = Object.getOwnPropertyDescriptor(String.prototype, 'isWellFormed');
    try {
      delete proto.isWellFormed;
      expect(typeof proto.isWellFormed).toBe('undefined');
      expect(isWellFormed('plain')).toBe(true);
      expect(isWellFormed('')).toBe(true);
      expect(isWellFormed('a\u{1F600}b')).toBe(true);
      expect(isWellFormed('\u{1F600}')).toBe(true);
      expect(isWellFormed('\ud800')).toBe(false);
      expect(isWellFormed('\udc00')).toBe(false);
      expect(isWellFormed('\ud800abc')).toBe(false); // high at the start
      expect(isWellFormed('abc\ud800')).toBe(false); // high at the end
      expect(isWellFormed('\udc00abc')).toBe(false); // low at the start
      expect(isWellFormed('abc\udc00')).toBe(false); // low at the end
      expect(isWellFormed('a\ud800b')).toBe(false);
      expect(isWellFormed('a\udc00b')).toBe(false);
      expect(isWellFormed('\udc00\ud800')).toBe(false); // reversed pair
      expect(isWellFormed('\ud800𐀀')).toBe(false);
      expect(isWellFormed('𐀀\udc00')).toBe(false);
    } finally {
      if (saved) Object.defineProperty(String.prototype, 'isWellFormed', saved);
    }
    expect(typeof proto.isWellFormed).toBe(saved ? 'function' : 'undefined');
  });
});

describe('an earlier password with a lone surrogate still works', () => {
  const old = 'ab\ud800cdef';
  /** Runs `fn` with the native check switched off (the setters refuse such a password otherwise). */
  async function unchecked<T>(fn: () => Promise<T>): Promise<T> {
    const saved = Object.getOwnPropertyDescriptor(String.prototype, 'isWellFormed');
    Object.defineProperty(String.prototype, 'isWellFormed', {
      value: () => true,
      configurable: true,
      writable: true,
    });
    try {
      return await fn();
    } finally {
      if (saved) Object.defineProperty(String.prototype, 'isWellFormed', saved);
      else delete (String.prototype as unknown as { isWellFormed?: unknown }).isWellFormed;
    }
  }

  it('device mode: unlock and removeLock', async () => {
    const env = memoryEnvironment();
    const a = createVault(base, env);
    await a.startVault();
    expect(await unchecked(() => a.setLock(old))).toBeUndefined();
    await a.close();
    const b = createVault(base, env);
    expect((await b.startVault()).kind).toBe('locked');
    expect(await b.unlock('wrong-password')).toBe(false);
    const opened = await b.unlock(old);
    expect(opened && opened.kind).toBe('open');
    expect(await b.removeLock(old)).toBeUndefined();
    expect(b.isLockOn()).toBe(false);
  });

  it('users mode: loginUser and changeUserPassphrase', async () => {
    const env = memoryEnvironment();
    const a = createVault(users, env);
    await a.startVault();
    const r = await unchecked(() => a.setupFirstUser('alice', old, R));
    expect(r.kind).not.toBe('error');
    await a.close();
    const b = createVault(users, env);
    await b.startVault();
    const login = await b.loginUser('alice', old);
    expect(login && login.kind).toBe('open');
    expect(await b.changeUserPassphrase('alice', old, 'new-secret')).toBeUndefined();
    await b.close();
    const c = createVault(users, env);
    await c.startVault();
    expect(await c.loginUser('alice', old)).toBe(false);
    const again = await c.loginUser('alice', 'new-secret');
    expect(again && again.kind).toBe('open');
  });
});
