// Audit wave 28 (mutation audit): small pure pieces whose edges no test pinned down.
import { describe, expect, it } from 'vitest';
import {
  MAX_BLOB_CHUNK,
  checkChunkSize,
  headFromBytes,
  headToBytes,
} from '../../src/logic/blobs.ts';
import { validateConfig } from '../../src/logic/config.ts';
import { RwLock } from '../../src/logic/lock.ts';
import { DEFAULT_TEXTS, mergeTexts, resolveTexts } from '../../src/logic/texts.ts';
import {
  LOCK_AFTER_MINUTES,
  checkPassword,
  parseUsersBundle,
  shouldRelock,
  storedNewer,
  usersBundle,
} from '../../src/logic/vault.ts';
import { isQuotaError } from '../../src/io/storage.ts';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('H1: RwLock', () => {
  it('shared waiters behind an exclusive holder all start together when it is released', async () => {
    const lock = new RwLock();
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = lock.run('exclusive', () => gate);
    let active = 0;
    let most = 0;
    const reader = (name: string) =>
      lock.run('shared', async () => {
        order.push(`start ${name}`);
        active++;
        most = Math.max(most, active);
        await tick();
        active--;
      });
    const readers = [reader('a'), reader('b'), reader('c')];
    await tick();
    expect(order).toEqual([]); // all wait for the exclusive holder
    release();
    await first;
    await Promise.all(readers);
    expect(most).toBe(3);
    expect(order).toEqual(['start a', 'start b', 'start c']);
  });

  it('an exclusive waiter behind shared holders waits for all of them and goes before later ones', async () => {
    const lock = new RwLock();
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const s1 = lock.run('shared', () => gate);
    const s2 = lock.run('shared', () => gate);
    const ex = lock.run('exclusive', async () => void log.push('exclusive'));
    const s3 = lock.run('shared', async () => void log.push('late shared'));
    await tick();
    expect(log).toEqual([]);
    release();
    await Promise.all([s1, s2, ex, s3]);
    expect(log).toEqual(['exclusive', 'late shared']);
  });
});

describe('H2/H3: the configuration', () => {
  it('an unknown mode is refused, both known ones and none are taken', () => {
    expect(() => validateConfig({ prefix: 'app', slots: [], mode: 'foo' as never })).toThrow(
      'Invalid vault mode: "foo"',
    );
    expect(() => validateConfig({ prefix: 'app', slots: [], mode: '' as never })).toThrow(
      'Invalid vault mode',
    );
    expect(() => validateConfig({ prefix: 'app', slots: [], mode: 'device' })).not.toThrow();
    expect(() => validateConfig({ prefix: 'app', slots: [], mode: 'users' })).not.toThrow();
    expect(() => validateConfig({ prefix: 'app', slots: [] })).not.toThrow();
  });

  it('every digit is a letter of a prefix or slot name, also right after a hyphen and at the end', () => {
    for (let d = 0; d <= 9; d++) {
      for (const name of [`app-${d}x`, `a-${d}`, `a${d}`, `a${d}-b${d}`, `app-x${d}-${d}`]) {
        expect(() => validateConfig({ prefix: name, slots: [name] }), name).not.toThrow();
      }
    }
    for (const bad of ['1app', '-app', 'app-', 'app--x', 'App', 'a_b', 'a b', '']) {
      expect(() => validateConfig({ prefix: bad, slots: [] }), bad).toThrow('Invalid vault prefix');
      expect(() => validateConfig({ prefix: 'app', slots: [bad] }), bad).toThrow(
        'Invalid slot name',
      );
    }
  });
});

describe('H4: block size limits', () => {
  it('1 … 64 MiB, whole numbers only', () => {
    expect(MAX_BLOB_CHUNK).toBe(64 * 1024 * 1024);
    expect(checkChunkSize(1)).toBe(true);
    expect(checkChunkSize(2)).toBe(true);
    expect(checkChunkSize(MAX_BLOB_CHUNK - 1)).toBe(true);
    expect(checkChunkSize(MAX_BLOB_CHUNK)).toBe(true);
    expect(checkChunkSize(MAX_BLOB_CHUNK + 1)).toBe(false);
    expect(checkChunkSize(0)).toBe(false);
    expect(checkChunkSize(-1)).toBe(false);
    expect(checkChunkSize(1.5)).toBe(false);
    expect(checkChunkSize(Number.NaN)).toBe(false);
    expect(checkChunkSize(Infinity)).toBe(false);
    expect(checkChunkSize('16')).toBe(false);
    expect(checkChunkSize(undefined)).toBe(false);
  });

  it('the configuration takes the same limits', () => {
    const c = (blobChunkSize: number) => () =>
      validateConfig({ prefix: 'app', slots: [], blobChunkSize });
    expect(c(1)).not.toThrow();
    expect(c(MAX_BLOB_CHUNK)).not.toThrow();
    expect(c(MAX_BLOB_CHUNK + 1)).toThrow('Invalid blobChunkSize');
    expect(c(0)).toThrow('Invalid blobChunkSize');
  });
});

describe('H5: the re-lock rule', () => {
  const MIN = LOCK_AFTER_MINUTES * 60_000;
  it('not before, exactly at and after the limit; no absence is no re-lock', () => {
    expect(shouldRelock(undefined, 123)).toBe(false);
    expect(shouldRelock(1000, 1000)).toBe(false); // away 0
    expect(shouldRelock(1000, 1001)).toBe(false);
    expect(shouldRelock(0, MIN - 1)).toBe(false);
    expect(shouldRelock(0, MIN)).toBe(true);
    expect(shouldRelock(0, MIN + 1)).toBe(true);
    expect(shouldRelock(5000, 5000 + MIN - 1)).toBe(false);
    expect(shouldRelock(5000, 5000 + MIN)).toBe(true);
  });

  it('a clock that went backwards or a time that is no number locks', () => {
    expect(shouldRelock(1000, 999)).toBe(true);
    expect(shouldRelock(1000, Number.NaN)).toBe(true);
    expect(shouldRelock(Number.NaN, 1000)).toBe(true);
  });
});

describe('H6: parseUsersBundle', () => {
  const P = 'wp';
  const entry = {
    user: 'anna',
    rounds: 600_000,
    salt: 'A'.repeat(22),
    iv: 'A'.repeat(16),
    ct: 'A'.repeat(22),
  };
  const good = usersBundle(P, [entry]);

  it('what is not an object is refused, never a TypeError', () => {
    for (const raw of [null, undefined, 'text', 5, true, [], [good]]) {
      expect(() => parseUsersBundle(P, raw)).not.toThrow();
      expect(parseUsersBundle(P, raw)).toBeUndefined();
    }
  });

  it('only kind "users" with an entries array and the right marker is taken', () => {
    expect(parseUsersBundle(P, good)?.entries.length).toBe(1);
    for (const kind of ['password', 'device', 'user', '', undefined, 1]) {
      expect(parseUsersBundle(P, { ...good, kind }), String(kind)).toBeUndefined();
    }
    const { kind: _kind, ...noKind } = good;
    expect(parseUsersBundle(P, noKind)).toBeUndefined();
    for (const entries of [{}, 'abc', 5, null, undefined, { length: 1, 0: entry }]) {
      expect(() => parseUsersBundle(P, { ...good, entries })).not.toThrow();
      expect(parseUsersBundle(P, { ...good, entries })).toBeUndefined();
    }
    expect(parseUsersBundle(P, { ...good, entries: [] })).toBeUndefined();
    expect(parseUsersBundle(P, { ...good, m: 'wp-vault-users:2' })).toBeUndefined();
    expect(parseUsersBundle('other', good)).toBeUndefined();
  });
});

describe('storedNewer: version numbers', () => {
  it('another version number of this package marker is "newer", whatever its digits', () => {
    const m = (v: string, kind = 'bundle') => ({ m: `p-vault-${kind}:${v}` });
    for (const kind of ['bundle', 'users']) {
      for (const v of ['2', '9', '10', '11', '12', '19', '21', '100', '999999']) {
        expect(storedNewer('p', m(v, kind)), `${kind}:${v}`).toBe(true);
      }
      for (const v of ['1', '0', '01', '', '-1', '1.5', 'x', '1000000', '2x']) {
        expect(storedNewer('p', m(v, kind)), `${kind}:${v}`).toBe(false);
      }
    }
    expect(storedNewer('p', { m: 'p-vault:12' })).toBe(false);
    expect(storedNewer('p', { m: 'q-vault-bundle:2' })).toBe(false);
    expect(storedNewer('p', null)).toBe(false);
    expect(storedNewer('p', { m: 5 })).toBe(false);
  });
});

describe('H7: texts and their fallbacks', () => {
  const texts = {
    passwordTooShort: DEFAULT_TEXTS.passwordTooShort,
    passwordsDiffer: DEFAULT_TEXTS.passwordsDiffer,
  };
  it('checkPassword uses the app text for a lone surrogate, the default when there is none', () => {
    const lone = `abc\ud800def`;
    expect(checkPassword(lone, lone, { ...texts, passwordNotWellFormed: 'custom text' })).toBe(
      'custom text',
    );
    expect(checkPassword(lone, lone, texts)).toBe(DEFAULT_TEXTS.passwordNotWellFormed);
    expect(checkPassword(lone, lone)).toBe(DEFAULT_TEXTS.passwordNotWellFormed);
    expect(
      checkPassword('abcdefg', 'abcdefg', { ...texts, passwordNotWellFormed: 'custom text' }),
    ).toBe(undefined);
  });

  it('resolveTexts/mergeTexts: no override, an override and an explicit undefined', () => {
    expect(resolveTexts()).toEqual(DEFAULT_TEXTS);
    expect(resolveTexts(undefined)).toEqual(DEFAULT_TEXTS);
    expect(resolveTexts({ notOpen: 'closed' }).notOpen).toBe('closed');
    expect(resolveTexts({ notOpen: 'closed' }).slotUnreadable).toBe(DEFAULT_TEXTS.slotUnreadable);
    expect(resolveTexts({ notOpen: undefined } as never).notOpen).toBe(DEFAULT_TEXTS.notOpen);
    expect(mergeTexts(DEFAULT_TEXTS).notOpen).toBe(DEFAULT_TEXTS.notOpen);
  });
});

describe('H10: the head is read strictly as UTF-8', () => {
  const head = { gen: '0123456789abcdef', count: 2, size: 20, chunk: 16 };
  it('a good head round trips; the same JSON with an invalid byte in a string is refused', () => {
    expect(headFromBytes(headToBytes(head))).toEqual(head);
    const json = new TextEncoder().encode(JSON.stringify({ ...head, x: 'A' }));
    expect(headFromBytes(json)).toEqual(head);
    const bad = Uint8Array.from(json);
    bad[json.length - 3] = 0xff; // the "A"
    expect(headFromBytes(bad)).toBeUndefined();
  });
});

describe('H11: isQuotaError follows the chain of causes five deep', () => {
  const chain = (depth: number) => {
    let e: unknown = { name: 'QuotaExceededError' };
    for (let i = 0; i < depth; i++) e = { name: 'Error', cause: e };
    return e;
  };
  it('found at the fifth link, not at the sixth', () => {
    expect(isQuotaError(chain(0))).toBe(true);
    expect(isQuotaError(chain(1))).toBe(true);
    expect(isQuotaError(chain(3))).toBe(true);
    expect(isQuotaError(chain(4))).toBe(true);
    expect(isQuotaError(chain(5))).toBe(false);
    expect(isQuotaError(chain(8))).toBe(false);
  });
  it('the other spellings still count, plain errors do not', () => {
    expect(isQuotaError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
    expect(isQuotaError({ name: 'DOMException', code: 22 })).toBe(true);
    expect(isQuotaError({ name: 'DOMException', code: 1014 })).toBe(true);
    expect(isQuotaError({ code: 22 })).toBe(false);
    expect(isQuotaError(new Error('x'))).toBe(false);
    expect(isQuotaError(undefined)).toBe(false);
  });
});
