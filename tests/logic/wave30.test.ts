// Audit wave 30 (mutation audit round Y): pure pieces whose edges no test pinned down.
import { describe, expect, it, vi } from 'vitest';
import { fromBase64url } from '../../src/logic/base64url.ts';
import { MAX_BLOB_CHUNK, headFromBytes, headToBytes } from '../../src/logic/blobs.ts';
import {
  bundleWithLock,
  createDataKey,
  createDeviceKey,
  createUserEntry,
  open,
  openText,
  seal,
  parseUsersBundle,
  storedMode,
  userEntryFromText,
  userEntryToText,
  usersBundle,
} from '../../src/logic/vault.ts';

const P = 'app';
const b64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const enc = (s: string) => new TextEncoder().encode(s);

describe('W30 blobs: headFromBytes', () => {
  const good = { gen: '0123456789abcdef', count: 1, size: 5, chunk: 8 };
  it('the JSON null (and other non-objects) is no head and does not throw', () => {
    for (const text of ['null', '5', '"x"', 'true']) {
      expect(() => headFromBytes(enc(text))).not.toThrow();
      expect(headFromBytes(enc(text))).toBeUndefined();
    }
  });
  it('the generation is exactly 16 hex digits, anchored at both ends', () => {
    expect(headFromBytes(headToBytes(good))).toEqual(good);
    for (const gen of ['zz0123456789abcdef', '0123456789abcdefzz', '0123456789abcde', '']) {
      expect(headFromBytes(headToBytes({ ...good, gen }))).toBeUndefined();
    }
  });
});

describe('W30 users: createUserEntry', () => {
  it('refuses an invalid name with a RangeError and a non-string with a RangeError, not a TypeError', async () => {
    const data = await createDataKey();
    for (const bad of ['', ' x', 'x ', 'a\nb', 'a'.repeat(65)]) {
      await expect(createUserEntry(P, bad, 'secret1', data)).rejects.toBeInstanceOf(RangeError);
    }
    for (const bad of [undefined, null, 5, {}] as unknown as string[]) {
      await expect(createUserEntry(P, bad, 'secret1', data)).rejects.toBeInstanceOf(RangeError);
    }
  });
  it('stores the name NFC-normalised', async () => {
    const data = await createDataKey();
    const e = await createUserEntry(P, 'Amélie', 'secret1', data);
    expect(e.user).toBe('Amélie');
  });
  it('derives the password key as non-extractable', async () => {
    const data = await createDataKey();
    const spy = vi.spyOn(crypto.subtle, 'deriveKey');
    try {
      await createUserEntry(P, 'ann', 'secret1', data);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![3]).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('W30 users: strict base64url fields', () => {
  it('an entry field with a foreign character at either end or inside is refused', async () => {
    const data = await createDataKey();
    const e = await createUserEntry(P, 'ann', 'secret1', data);
    expect(userEntryFromText(P, userEntryToText(P, e))).toEqual(e);
    for (const field of ['salt', 'iv', 'ct'] as const) {
      for (const make of [
        (v: string) => v + '!',
        (v: string) => '!' + v,
        (v: string) => v.slice(0, 5) + '!' + v.slice(5),
      ]) {
        const broken = { ...e, [field]: make(e[field]) };
        expect(userEntryFromText(P, userEntryToText(P, broken))).toBeUndefined();
      }
    }
  });
});

describe('W30 users: storedMode and parseUsersBundle', () => {
  it('storedMode knows null, arrays and primitives without throwing', () => {
    for (const raw of [null, undefined, [], 5, 'x', true]) {
      expect(() => storedMode(P, raw)).not.toThrow();
      expect(storedMode(P, raw)).toBeUndefined();
    }
    expect(storedMode(P, { m: `${P}-vault-bundle:1` })).toBe('device');
    expect(storedMode(P, { m: `${P}-vault-users:1` })).toBe('users');
    expect(storedMode(P, { m: 'other-vault-users:1' })).toBeUndefined();
  });
  it('parseUsersBundle returns the ring with kind users and its marker', async () => {
    const data = await createDataKey();
    const e = await createUserEntry(P, 'ann', 'secret1', data);
    const ring = parseUsersBundle(P, usersBundle(P, [e]));
    expect(ring).toEqual({ m: `${P}-vault-users:1`, kind: 'users', entries: [e] });
    expect(ring?.kind).toBe('users');
    expect(parseUsersBundle(P, { ...usersBundle(P, [e]), kind: 'device' })).toBeUndefined();
    expect(parseUsersBundle(P, { ...usersBundle(P, [e]), kind: '' })).toBeUndefined();
    expect(parseUsersBundle(P, null)).toBeUndefined();
  });
});

describe('W30 blobs: the head is strict', () => {
  const good = { gen: '0123456789abcdef', count: 1, size: 5, chunk: 8 };
  it('a generation that is a number is refused although its digits look like hex', () => {
    const bytes = enc(JSON.stringify({ ...good, gen: 1234567890123456 }));
    expect(headFromBytes(bytes)).toBeUndefined();
  });
  it('a block size above the largest one is refused although the count fits', () => {
    const chunk = MAX_BLOB_CHUNK + 1;
    expect(headFromBytes(headToBytes({ ...good, chunk }))).toBeUndefined();
    expect(headFromBytes(headToBytes({ ...good, chunk: MAX_BLOB_CHUNK }))).toBeDefined();
  });
});

describe('W30 users: odd entries in a stored ring', () => {
  it('a ring whose entries are not objects is refused, never a TypeError', async () => {
    const data = await createDataKey();
    const e = await createUserEntry(P, 'ann', 'secret1', data);
    for (const odd of [null, 5, 'x', [], undefined]) {
      const ring = { ...usersBundle(P, [e]), entries: [e, odd] };
      expect(() => parseUsersBundle(P, ring)).not.toThrow();
      expect(parseUsersBundle(P, ring)).toBeUndefined();
    }
  });
  it('the developer messages of the refusals', async () => {
    const data = await createDataKey();
    await expect(createUserEntry(P, '', 'secret1', data)).rejects.toThrow('Invalid user name');
    await expect(createUserEntry(P, 'ann', 'secret1', data, 5)).rejects.toThrow(
      'Invalid number of rounds',
    );
    await expect(bundleWithLock(P, await createDeviceKey(), data, 'secret1', 5)).rejects.toThrow(
      'Invalid number of rounds',
    );
  });
});

describe('W30 stored formats', () => {
  it('the bundle of a password lock is sealed for the slot "data-key"', async () => {
    const device = await createDeviceKey();
    const data = await createDataKey();
    const b = await bundleWithLock(P, device, data, 'secret1', 1000, 1000);
    const piece = { iv: fromBase64url(b.iv), ct: fromBase64url(b.ct) };
    expect(await open(P, device, 'data-key', piece)).toBeDefined();
    expect(await open(P, device, 'other', piece)).toBeUndefined();
  });

  it('a sealed text whose plain bytes are not UTF-8 is not opened (no replacement characters)', async () => {
    const key = await createDataKey();
    const { iv, ct } = await seal(P, key, 'slot', new Uint8Array([0xff, 0xfe, 0x41]));
    const raw = JSON.stringify({ m: `${P}-vault:1`, iv: b64(iv), ct: b64(ct) });
    expect(await openText(P, key, 'slot', raw)).toBeUndefined();
    const ok = await seal(P, key, 'slot', new TextEncoder().encode('fine'));
    const rawOk = JSON.stringify({ m: `${P}-vault:1`, iv: b64(ok.iv), ct: b64(ok.ct) });
    expect(await openText(P, key, 'slot', rawOk)).toBe('fine');
  });

  it('base64url refuses other characters with its message', () => {
    expect(() => fromBase64url('ab+/')).toThrow('not base64url');
  });
});
