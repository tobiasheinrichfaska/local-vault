// Audit wave 21: a user name that grows past 64 code points under NFC is refused as invalid (never a
// raw RangeError / "storage not reachable"); every Promise method rejects instead of throwing
// synchronously; writeSlot and new passwords refuse lone surrogates.
import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

const base = { prefix: 'w21', slots: ['s'], minRounds: 1000 } as const;
const users = { ...base, mode: 'users' } as const;
const R = 1000;
const wide = '̈́'.repeat(64); // 64 code points, 128 after NFC

describe('name check after NFC', () => {
  it('setupFirstUser answers invalidUser', async () => {
    const v = createVault(users, memoryEnvironment());
    await v.startVault();
    expect(await v.setupFirstUser(wide, 'secret1', R)).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.invalidUser,
    });
    expect(v.users()).toEqual([]);
  });

  it('addUser returns invalidUser', async () => {
    const v = createVault(users, memoryEnvironment());
    await v.startVault();
    await v.setupFirstUser('alice', 'secret1', R);
    const by = { user: 'alice', passphrase: 'secret1' };
    expect(await v.addUser(wide, 'secret2', by, R)).toBe(DEFAULT_TEXTS.invalidUser);
  });
});

describe('Promise methods reject, never throw synchronously', () => {
  it('users methods in device mode', async () => {
    const v = createVault(base, memoryEnvironment());
    await v.startVault();
    const by = { user: 'x', passphrase: 'secret1' };
    await expect(v.addUser('a', 'secret1', by)).rejects.toThrow(DEFAULT_TEXTS.notUsersMode);
    await expect(v.removeUser('a')).rejects.toThrow(DEFAULT_TEXTS.notUsersMode);
    await expect(v.changeUserPassphrase('a', 'b', 'secret1')).rejects.toThrow(
      DEFAULT_TEXTS.notUsersMode,
    );
    await expect(v.setupFirstUser('a', 'secret1', R)).rejects.toThrow();
  });

  it('users methods on a vault that is not open', async () => {
    const v = createVault(users, memoryEnvironment());
    const by = { user: 'x', passphrase: 'secret1' };
    await expect(v.addUser('a', 'secret1', by)).rejects.toThrow();
    await expect(v.removeUser('a')).rejects.toThrow();
    await expect(v.changeUserPassphrase('a', 'b', 'secret1')).rejects.toThrow();
  });

  it('blob methods with a bad name or a closed vault', async () => {
    const v = createVault(base, memoryEnvironment());
    await v.startVault();
    await expect(v.getBytes('BAD NAME')).rejects.toThrow();
    await expect(v.putBytes('BAD NAME', new Uint8Array(1))).rejects.toThrow();
    await expect(v.removeBytes('BAD NAME')).rejects.toThrow();
    const chunks = v.getBytesChunks('BAD NAME'); // no synchronous throw
    await expect(chunks[Symbol.asyncIterator]().next()).rejects.toThrow();
    await v.close();
    await expect(v.listBytes()).rejects.toThrow();
    await expect(v.listBytesInfo()).rejects.toThrow();
    await expect(v.sweepBlobs()).rejects.toThrow();
    await expect(v.setLock('secret1')).rejects.toThrow();
    await expect(v.removeLock('secret1')).rejects.toThrow();
    const closed = v.getBytesChunks('ok');
    await expect(closed[Symbol.asyncIterator]().next()).rejects.toThrow();
  });
});

describe('lone surrogates', () => {
  it('writeSlot refuses and reports', async () => {
    const v = createVault(base, memoryEnvironment());
    await v.startVault();
    const seen: string[] = [];
    v.onError((e) => seen.push(e));
    expect(v.writeSlot('s', 'a\ud800b')).toBe(DEFAULT_TEXTS.slotNotWellFormed);
    expect(v.readSlot('s')).toBeNull();
    expect(seen).toEqual([DEFAULT_TEXTS.slotNotWellFormed]);
    expect(v.writeSlot('s', 'a\u{1F600}b')).toBeUndefined(); // a pair is fine
    await v.saved();
    expect(v.readSlot('s')).toBe('a\u{1F600}b');
  });

  it('a new password with a lone surrogate is refused', async () => {
    const v = createVault(base, memoryEnvironment());
    await v.startVault();
    expect(await v.setLock('abc\ud800def')).toBe(DEFAULT_TEXTS.passwordNotWellFormed);
    expect(v.isLockOn()).toBe(false);
  });

  it('users mode refuses such a passphrase when setting it', async () => {
    const v = createVault(users, memoryEnvironment());
    await v.startVault();
    expect(await v.setupFirstUser('alice', 'abc\udc00def', R)).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.passwordNotWellFormed,
    });
  });
});
