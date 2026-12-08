// Audit wave 29 (mutation audit, round X): the browser environment against fake-indexeddb, the
// stores a "start anew" must touch, the refused `updateBundle`, the unsubscribe of the signal, foreign
// values in the blob store, a page without `navigator`, the listing of blobs closed mid-way.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { StorageUnavailableError, browserEnvironment } from '../../src/io/environment.ts';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { requestPersistence, storageEstimate } from '../../src/io/storage.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS, mergeTexts } from '../../src/logic/texts.ts';
import { checkPassword, openBundle, seal as sealPiece } from '../../src/logic/vault.ts';

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
});

let n = 0;
let prefix = 'w29';
beforeEach(() => {
  prefix = `w29x${++n}`;
  store.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const bytes = (...v: number[]) => new Uint8Array(v);

/** Puts raw values into the blob store of the prefix's database, past the environment. */
async function putRaw(entries: [IDBValidKey, unknown][]): Promise<void> {
  const db = await new Promise<IDBDatabase>((ok, fail) => {
    const r = indexedDB.open(`${prefix}-vault`);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
  await new Promise<void>((ok) => {
    const tx = db.transaction('blobs', 'readwrite');
    for (const [key, value] of entries) tx.objectStore('blobs').put(value, key);
    tx.oncomplete = () => ok();
  });
  db.close();
}

describe('1: "start anew" on a browser environment touches every store', () => {
  it('device mode: a new key is stored, the slots leave localStorage, the old data is gone', async () => {
    const env = browserEnvironment(prefix);
    const a = createVault({ prefix, slots: ['data'] }, env);
    expect(await a.startVault()).toEqual({ kind: 'open' });
    a.writeSlot('data', 'secret');
    await a.saved();
    expect(store.get(`${prefix}-data`)).toBeDefined();
    const before = await env.readBundle();
    expect(before).toBeDefined();
    await a.startAnew();
    expect(store.has(`${prefix}-data`)).toBe(false);
    const after = await env.readBundle();
    expect(after).toBeDefined();
    expect(after).not.toEqual(before); // a fresh data key: the stored bundle is a new one
    const b = createVault({ prefix, slots: ['data'] }, browserEnvironment(prefix));
    expect(await b.startVault()).toEqual({ kind: 'open' });
    expect(b.readSlot('data')).toBeNull();
    b.writeSlot('data', 'again');
    await b.saved();
    const c = createVault({ prefix, slots: ['data'] }, browserEnvironment(prefix));
    expect(await c.startVault()).toEqual({ kind: 'open' });
    expect(c.readSlot('data')).toBe('again');
  });

  it('users mode: the ring is removed, the next start asks for a setup', async () => {
    const cfg = { prefix, slots: ['data'], mode: 'users' as const };
    const env = browserEnvironment(prefix);
    const a = createVault(cfg, env);
    expect((await a.startVault()).kind).toBe('setup');
    expect((await a.setupFirstUser('anna', 'long enough pw')).kind).toBe('open');
    expect(await env.readBundle()).toBeDefined();
    await a.startAnew();
    expect(await env.readBundle()).toBeUndefined();
    const b = createVault(cfg, browserEnvironment(prefix));
    expect((await b.startVault()).kind).toBe('setup');
  });

  it('the plain store functions: write/read/remove of a slot name and of the bundle', async () => {
    const env = browserEnvironment(prefix);
    env.write(`${prefix}-x`, 'v');
    expect(env.read(`${prefix}-x`)).toBe('v');
    env.remove(`${prefix}-x`);
    expect(env.read(`${prefix}-x`)).toBeNull();
    await env.writeBundle({ m: 'one' } as never);
    expect(await env.readBundle()).toEqual({ m: 'one' });
    await env.clearBundle();
    expect(await env.readBundle()).toBeUndefined();
  });
});

describe('2: updateBundle refuses and accepts', () => {
  it('an update that answers undefined stores nothing and reports written:false', async () => {
    const env = browserEnvironment(prefix);
    await env.writeBundle({ m: 'one' } as never);
    const seen: unknown[] = [];
    const refused = await env.updateBundle((current) => {
      seen.push(current);
      return undefined;
    });
    expect(seen).toEqual([{ m: 'one' }]);
    expect(refused).toEqual({ value: { m: 'one' }, written: false });
    expect(await env.readBundle()).toEqual({ m: 'one' });
    const taken = await env.updateBundle(() => ({ m: 'two' }) as never);
    expect(taken).toEqual({ value: { m: 'two' }, written: true });
    expect(await env.readBundle()).toEqual({ m: 'two' });
  });

  it('an update on an empty store that refuses leaves it empty', async () => {
    const env = browserEnvironment(prefix);
    expect(await env.updateBundle(() => undefined)).toEqual({ value: undefined, written: false });
    expect(await env.readBundle()).toBeUndefined();
  });

  it('setLock after another tab changed the bundle: refused, nothing written', async () => {
    const cfg = { prefix, slots: ['data'] };
    const a = createVault(cfg, browserEnvironment(prefix));
    const b = createVault(cfg, browserEnvironment(prefix));
    await a.startVault();
    await b.startVault();
    expect(await b.setLock('first password', undefined, 100_000)).toBeUndefined();
    const env = browserEnvironment(prefix);
    const stored = await env.readBundle();
    expect(await a.setLock('other password', undefined, 100_000)).toBe(
      DEFAULT_TEXTS.lockChangedElsewhere,
    );
    expect(await env.readBundle()).toEqual(stored);
  });
});

describe('3: the unsubscribe of the signal closes the channel', () => {
  it('closes the BroadcastChannel it opened, once; a post closes its own', () => {
    const opened: { closed: number; onmessage: unknown }[] = [];
    class Stub {
      closed = 0;
      onmessage: unknown = undefined;
      constructor() {
        opened.push(this);
      }
      postMessage() {}
      close() {
        this.closed++;
      }
    }
    vi.stubGlobal('BroadcastChannel', Stub);
    const env = browserEnvironment(prefix);
    const off = env.signal!.subscribe(() => undefined);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.closed).toBe(0);
    off();
    expect(opened[0]!.closed).toBe(1);
    env.signal!.post('x');
    expect(opened).toHaveLength(2);
    expect(opened[1]!.closed).toBe(1);
  });
});

describe('4: foreign values in the blob store are left out of the head listing', () => {
  it('a non-record value and a non-string key are not listed, a record is', async () => {
    const env = browserEnvironment(prefix);
    await env.writeBlob('good', { iv: bytes(1), ct: bytes(2) });
    await putRaw([
      ['plain', 'just text'],
      ['partial', { iv: bytes(1) }],
      ['noiv', { ct: bytes(1) }],
      ['nothing', null],
      [7, { iv: bytes(1), ct: bytes(2) }], // a record under a number key
      ['wrongv', { iv: bytes(1), ct: bytes(2), v: 'two' }],
    ]);
    const heads = await env.listBlobHeads();
    expect(heads.map((h) => h.name)).toEqual(['good']);
    expect(await env.listBlobKeys()).toEqual([
      'good',
      'noiv',
      'nothing',
      'partial',
      'plain',
      'wrongv',
    ]); // string keys only
  });
});

describe('5: a page without navigator', () => {
  it('the locks fall back to the page, the storage helpers answer unknown (no ReferenceError)', async () => {
    // really gone (not just undefined): any bare use of `navigator` would throw a ReferenceError
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Reflect.deleteProperty(globalThis, 'navigator');
    onTestFinished(() => {
      if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    });
    expect(typeof navigator).toBe('undefined');
    expect(() => (globalThis as { navigator?: unknown }).navigator).not.toThrow();
    const env = browserEnvironment(prefix);
    expect(await env.blobLock!('shared', async () => 1)).toBe(1);
    expect(await env.nameLock!('a', async () => 2)).toBe(2);
    expect(await storageEstimate()).toBeUndefined();
    expect(await requestPersistence()).toBe(false);
    const v = createVault({ prefix, slots: ['data'] }, env);
    expect(await v.startVault()).toEqual({ kind: 'open' });
    await v.putBytes('a', bytes(1, 2));
    expect(await v.getBytes('a')).toEqual(bytes(1, 2));
  });

  it('StorageUnavailableError carries its name and message', () => {
    const e = new StorageUnavailableError('no idb');
    expect(e.name).toBe('StorageUnavailableError');
    expect(e.message).toBe('no idb');
    expect(e).toBeInstanceOf(Error);
  });
});

describe('10: listBytesInfo and a close() in the middle of the last blob', () => {
  /** An environment whose `readBlob`/heads are as the memory one, with a hook before the answer of the listing. */
  async function openWithBlobs(names: string[]) {
    const env = memoryEnvironment();
    const v = createVault({ prefix: 'app', slots: ['data'] }, env);
    await v.startVault();
    for (const name of names) await v.putBytes(name, bytes(1, 2, 3));
    return { env, v };
  }

  it('a head: close() while its size is read rejects the listing with notOpen', async () => {
    const { v } = await openWithBlobs(['a']);
    // close() lands while the (only, last) head is being opened: hold the subtle decrypt
    const real = crypto.subtle.decrypt.bind(crypto.subtle);
    let closing: Promise<void> | undefined;
    const spy = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      const out = await real(...(args as Parameters<typeof real>));
      closing ??= v.close();
      await closing;
      return out;
    });
    await expect(v.listBytesInfo()).rejects.toThrow(DEFAULT_TEXTS.notOpen);
    spy.mockRestore();
  });

  it('a one-piece blob: close() while it is opened rejects the listing with notOpen', async () => {
    const { env, v } = await openWithBlobs([]);
    // an earlier format blob, sealed as the code of before blocks did: via a second vault's data
    const legacyName = 'old';
    const key = (await openBundle(
      'app',
      await env.deviceKey(),
      (await env.readBundle()) as never,
    )) as CryptoKey;
    const piece = await sealPiece('app', key, `blob:${legacyName}`, bytes(9, 9));
    await env.writeBlob(legacyName, { iv: piece.iv, ct: piece.ct });
    expect(await v.listBytesInfo()).toEqual([{ name: legacyName, size: 2 }]);
    const real = crypto.subtle.decrypt.bind(crypto.subtle);
    let closing: Promise<void> | undefined;
    const spy = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      const out = await real(...(args as Parameters<typeof real>));
      closing ??= v.close();
      await closing;
      return out;
    });
    await expect(v.listBytesInfo()).rejects.toThrow(DEFAULT_TEXTS.notOpen);
    spy.mockRestore();
  });
});

describe('9: the default texts', () => {
  it('every default text is a non-empty string (title excepted: no heading)', () => {
    for (const [key, value] of Object.entries(DEFAULT_TEXTS)) {
      if (key === 'title') {
        expect(value).toBe('');
        continue;
      }
      const text =
        typeof value === 'function'
          ? (value as (...a: number[]) => string)(7, 9)
          : (value as unknown as string);
      expect(typeof text, key).toBe('string');
      expect(text.trim().length, key).toBeGreaterThan(0);
    }
    expect(DEFAULT_TEXTS.passwordTooShort(8)).toContain('8');
    expect(DEFAULT_TEXTS.lockOnInfo(5)).toContain('5');
    expect(DEFAULT_TEXTS.invalidRounds(1, 2)).toContain('1');
    expect(DEFAULT_TEXTS.notSaved('why')).toContain('why');
    expect(DEFAULT_TEXTS.storageUnreachable('why')).toContain('why');
  });

  const USERS = { prefix: 'app', slots: ['data'], mode: 'users' as const };
  const PW = 'long enough pw';

  it('the vault answers with the literal English texts where an empty one would read as success', async () => {
    // lastUser: the stored ring holds one user only (another tab removed the logged-in one)
    const env = memoryEnvironment();
    const a = createVault(USERS, env);
    await a.startVault();
    await a.setupFirstUser('anna', PW);
    expect(await a.addUser('bert', PW, { user: 'anna', passphrase: PW })).toBeUndefined();
    const b = createVault(USERS, env);
    await b.startVault();
    expect(((await b.loginUser('bert', PW)) as { kind: string }).kind).toBe('open');
    expect(await b.removeUser('anna')).toBeUndefined();
    expect(await a.removeUser('bert')).toBe('The last user cannot be removed.');

    // alreadySetUp: a ring exists when the second instance sets up
    const env2 = memoryEnvironment();
    const c = createVault(USERS, env2);
    const d = createVault(USERS, env2);
    expect((await c.startVault()).kind).toBe('setup');
    expect((await d.startVault()).kind).toBe('setup');
    expect((await c.setupFirstUser('anna', PW)).kind).toBe('open');
    expect(await d.setupFirstUser('bert', PW)).toEqual({
      kind: 'error',
      error: 'The key ring is already set up.',
    });

    // entryUnreadable
    const e = createVault(USERS, memoryEnvironment());
    await e.startVault();
    expect(await e.joinWithEntry('this is no entry', PW)).toEqual({
      kind: 'error',
      error: 'The key entry cannot be read.',
    });
  });

  it('keyDamaged and keyMismatch at the start (device mode), the literal texts', async () => {
    const cfg = { prefix: 'app', slots: ['data'] };
    const damaged = memoryEnvironment();
    await damaged.writeBundle({ junk: 1 } as never);
    expect(await createVault(cfg, damaged).startVault()).toEqual({
      kind: 'error',
      error: 'The key of the data is damaged.',
    });
    const one = memoryEnvironment();
    await createVault(cfg, one).startVault();
    const other = memoryEnvironment(); // another device key
    await other.writeBundle((await one.readBundle()) as never);
    expect(await createVault(cfg, other).startVault()).toEqual({
      kind: 'error',
      error: 'The key of the data does not match this device.',
    });
  });

  it('a slot with a lone surrogate is refused with the literal text, also to onError', async () => {
    const v = createVault({ prefix: 'app', slots: ['data'] }, memoryEnvironment());
    await v.startVault();
    const heard: string[] = [];
    v.onError((e) => heard.push(e));
    v.writeSlot('data', 'ab\ud800');
    await v.saved();
    expect(heard).toEqual([
      'Not saved: the text contains a lone surrogate (not well-formed Unicode).',
    ]);
  });

  it('a transaction that ends without an error object says "Vault not reachable" / "Vault: not stored"', async () => {
    const env = browserEnvironment(prefix);
    await env.writeBundle({ m: 'x' } as never); // the database exists
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction');
    const fake = (end: (tx: Record<string, (e?: unknown) => void>) => void) => () => {
      const tx: Record<string, unknown> = {
        error: null,
        objectStore: () => ({ delete: () => undefined }),
      };
      setTimeout(() => end(tx as never), 0);
      return tx as unknown as IDBTransaction;
    };
    spy.mockImplementationOnce(fake((tx) => tx.onabort!()));
    await expect(env.clearBundle()).rejects.toThrow('Vault: not stored');
    spy.mockImplementationOnce(fake((tx) => tx.onerror!({ target: null })));
    await expect(env.clearBundle()).rejects.toThrow('Vault not reachable');
    spy.mockRestore();
  });
});

describe('9b: an empty app text never reads as "no problem"', () => {
  it('an empty text or a function answering "" keeps the English default (title stays free)', async () => {
    const v = createVault(
      {
        prefix: 'app',
        slots: ['data'],
        texts: {
          passwordTooShort: () => '',
          passwordsDiffer: '',
          wrongCurrentPassword: '',
          notSaved: () => '',
          title: '',
        },
      },
      memoryEnvironment(),
    );
    await v.startVault();
    expect(v.texts.passwordsDiffer).toBe('The two entries differ.');
    expect(v.texts.passwordTooShort(6)).toBe(DEFAULT_TEXTS.passwordTooShort(6));
    expect(checkPassword('abc', 'abc', v.texts)).toBe(DEFAULT_TEXTS.passwordTooShort(6));
    // the short password is refused, the lock stays off
    expect(await v.setLock('abc', undefined, 100_000)).toBe(DEFAULT_TEXTS.passwordTooShort(6));
    expect(v.isLockOn()).toBe(false);
    expect(await v.setLock('long enough', undefined, 100_000)).toBeUndefined();
    expect(await v.setLock('another long', '', 100_000)).toBe(DEFAULT_TEXTS.wrongCurrentPassword);
    expect(v.isLockOn()).toBe(true);
  });

  it('mergeTexts: a real text and a function answering something are taken, title may be empty', () => {
    const merged = mergeTexts(
      { ...DEFAULT_TEXTS, title: 'T' },
      { title: '', notOpen: 'zu', notSaved: (r) => `nicht: ${r}`, lockOnInfo: () => '' },
    );
    expect(merged.title).toBe('');
    expect(merged.notOpen).toBe('zu');
    expect(merged.notSaved('x')).toBe('nicht: x');
    expect(merged.lockOnInfo(5)).toBe(DEFAULT_TEXTS.lockOnInfo(5));
  });
});
