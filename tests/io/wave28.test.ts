// Audit wave 28 (mutation audit): every gap the mutation run found gets a test that fails with the
// mutation and passes without it. Races are made by hooks on the environment (held key writes, held
// reads) and by gates on single WebCrypto calls; each test names the line it guards.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  browserEnvironment,
  memoryEnvironment,
  type VaultEnvironment,
} from '../../src/io/environment.ts';
import { createVault, type Vault } from '../../src/io/vault.ts';
import {
  chunkPrefix,
  headSlot,
  headToBytes,
  HEAD_VERSION,
  type BlobHead,
} from '../../src/logic/blobs.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';
import { openBundle, seal as sealPiece } from '../../src/logic/vault.ts';

const ls = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
  },
});

const R = 1000;
const ALICE = 'alice-secret';
const BOB = 'bob-secret1';
const PW = 'lock-secret1';
const dev = { prefix: 'w28', slots: ['s', 't'], minRounds: R } as const;
const usr = { ...dev, mode: 'users' } as const;
const small = { ...dev, blobChunkSize: 16 } as const;
const NOT_OPEN = { kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' };

afterEach(() => vi.restoreAllMocks());

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
const bytes = (n: number, seed = 1) =>
  Uint8Array.from({ length: n }, (_, i) => (i * 7 + seed) & 255);

/** The environment with hooks on the bundle reads/writes and a counter of slot reads. */
function hooked(base: ReturnType<typeof memoryEnvironment>) {
  const h = {
    reads: 0,
    slotReads: 0,
    beforeRead: undefined as undefined | (() => Promise<void>),
    afterRead: undefined as undefined | (() => Promise<void>),
    beforeUpdate: undefined as undefined | (() => Promise<void>),
    afterUpdate: undefined as undefined | (() => Promise<void>),
  };
  const env: VaultEnvironment = {
    ...base,
    readBundle: async () => {
      h.reads++;
      const before = h.beforeRead;
      h.beforeRead = undefined;
      if (before) await before();
      const value = await base.readBundle();
      const after = h.afterRead;
      h.afterRead = undefined;
      if (after) await after();
      return value;
    },
    updateBundle: async (fn) => {
      const before = h.beforeUpdate;
      h.beforeUpdate = undefined;
      if (before) await before();
      const result = await base.updateBundle(fn);
      const after = h.afterUpdate;
      h.afterUpdate = undefined;
      if (after) await after();
      return result;
    },
    read: (name) => {
      h.slotReads++;
      return base.read(name);
    },
  };
  return { env, h, base };
}

/** Holds the first call of one `crypto.subtle` method (after `gate()` was made) until `release()`. */
function gate(method: 'encrypt' | 'deriveKey' | 'generateKey', nth = 1) {
  const real = (crypto.subtle[method] as (...a: unknown[]) => Promise<unknown>).bind(crypto.subtle);
  const reached = deferred();
  const open = deferred();
  let calls = 0;
  vi.spyOn(crypto.subtle, method).mockImplementation(((...a: unknown[]) => {
    if (++calls !== nth) return real(...a);
    reached.resolve();
    return open.promise.then(() => real(...a));
  }) as never);
  return { reached: reached.promise, release: () => open.resolve() };
}

/** A hold on the next `beforeUpdate` of `h`: resolves `entered` when the key write is under way. */
function holdUpdate(h: ReturnType<typeof hooked>['h']) {
  const entered = deferred();
  const hold = deferred();
  h.beforeUpdate = async () => {
    entered.resolve();
    await hold.promise;
  };
  return { entered: entered.promise, release: hold.resolve };
}

async function dataKeyOf(base: VaultEnvironment, prefix: string) {
  return (await openBundle(
    prefix,
    await base.deviceKey(),
    (await base.readBundle()) as never,
  )) as CryptoKey;
}

async function usersAlice(extra = false) {
  const base = memoryEnvironment();
  const { env, h } = hooked(base);
  const v = createVault(usr, env);
  await v.startVault();
  expect((await v.setupFirstUser('alice', ALICE, R)).kind).toBe('open');
  if (extra)
    expect(await v.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R)).toBe(undefined);
  return { base, env, h, v };
}

async function deviceOpen(lock = false) {
  const base = memoryEnvironment();
  const { env, h } = hooked(base);
  const v = createVault(dev, env);
  await v.startVault();
  if (lock) expect(await v.setLock(PW, undefined, R)).toBeUndefined();
  return { base, env, h, v };
}

// ------------------------------------------------------------------------------------------ D1 / D3
describe('D1: a damaged one-piece blob', () => {
  const tampered = async () => {
    const env = memoryEnvironment();
    const v = createVault(dev, env);
    await v.startVault();
    await env.writeBlob('f', { iv: new Uint8Array(12), ct: new Uint8Array(40) });
    return { env, v };
  };

  it('getBytesChunks throws at the first (only) block and gives nothing', async () => {
    const { v } = await tampered();
    const parts: Uint8Array[] = [];
    await expect(
      (async () => {
        for await (const p of v.getBytesChunks('f')) parts.push(p);
      })(),
    ).rejects.toThrow(DEFAULT_TEXTS.slotUnreadable);
    expect(parts).toEqual([]);
  });

  it('getBytes throws for it too', async () => {
    const { v } = await tampered();
    await expect(v.getBytes('f')).rejects.toThrow(DEFAULT_TEXTS.slotUnreadable);
  });

  it('D3: listBytesInfo lists it with size 0 (as an unopenable head), a readable one with its plain size', async () => {
    const { env, v } = await tampered();
    const key = await dataKeyOf(env, dev.prefix);
    const plain = bytes(33);
    const piece = await sealPiece(dev.prefix, key, 'blob:g', plain);
    await env.writeBlob('g', { iv: piece.iv, ct: piece.ct });
    await env.writeBlob('h', { iv: piece.iv, ct: piece.ct }); // sealed for the name g, stored under h
    await v.putBytes('i', bytes(5));
    expect(await v.listBytesInfo()).toEqual([
      { name: 'f', size: 0 },
      { name: 'g', size: 33 },
      { name: 'h', size: 0 },
      { name: 'i', size: 5 },
    ]);
  });
});

// ------------------------------------------------------------------------------------------ D2
describe('D2: closed from the call of close() on', () => {
  it('currentUser() and isVaultOpen() answer at once; the user is back after a login', async () => {
    const { v } = await usersAlice();
    expect(v.currentUser()).toBe('alice');
    expect(v.isVaultOpen()).toBe(true);
    const c = v.close();
    expect(v.currentUser()).toBeUndefined();
    expect(v.isVaultOpen()).toBe(false);
    await c;
    expect(v.currentUser()).toBeUndefined();
    expect(v.isVaultOpen()).toBe(false);
    expect((await v.loginUser('alice', ALICE)) as unknown).toEqual({ kind: 'open' });
    expect(v.currentUser()).toBe('alice');
    expect(v.isVaultOpen()).toBe(true);
  });

  it('a vault that never opened has no user and is not open', async () => {
    const v = createVault(usr, memoryEnvironment());
    expect(v.currentUser()).toBeUndefined();
    expect(v.isVaultOpen()).toBe(false);
    await v.startVault();
    expect(v.currentUser()).toBeUndefined();
    expect(v.isVaultOpen()).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------ G1
describe('G1: startVault (users) reads again when a key write ran during the reading', () => {
  it('the ring read before the write is not taken over: a second read, the new user is there', async () => {
    const { h, v } = await usersAlice();
    const g = gate('encrypt');
    v.writeSlot('s', 'x'); // keeps the vault open while startVault waits for it
    await g.reached;
    const start = v.startVault();
    await tick();
    const update = holdUpdate(h);
    const add = v.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R);
    await update.entered;
    h.reads = 0;
    g.release(); // the slot is stored, startVault reads the ring: bob is not in it yet
    await vi.waitFor(() => expect(h.reads).toBe(1));
    await tick();
    update.release(); // ... and now bob is written
    expect(await add).toBeUndefined();
    expect(await start).toEqual({ kind: 'locked' });
    expect(h.reads).toBe(2);
    expect([...v.users()].sort()).toEqual(['alice', 'bob']);
  });
});

// ------------------------------------------------------------------------------------------ G2
describe('G2: a start anew during setLock/removeLock', () => {
  it('setLock: the dead bundle does not become the view (no lock after the start anew)', async () => {
    const { h, v } = await deviceOpen();
    const entered = deferred();
    const hold = deferred();
    h.afterUpdate = async () => {
      entered.resolve(); // the lock bundle is written, its result is not back yet
      await hold.promise;
    };
    const set = v.setLock(PW, undefined, R);
    await entered.promise;
    await v.startAnew();
    hold.resolve();
    await set;
    expect(v.isLockOn()).toBe(false);
    expect((await v.startVault()).kind).toBe('open');
    expect(v.isLockOn()).toBe(false);
  });

  it('removeLock: the dead bundle does not become the view (lock stays off after the start anew)', async () => {
    const { h, v } = await deviceOpen(true);
    const entered = deferred();
    const hold = deferred();
    h.afterUpdate = async () => {
      entered.resolve();
      await hold.promise;
    };
    const off = v.removeLock(PW);
    await entered.promise;
    await v.startAnew();
    hold.resolve();
    await off;
    expect(v.isLockOn()).toBe(false);
    expect((await v.startVault()).kind).toBe('open');
  });

  it('sanity: without a start anew setLock/removeLock do change the view', async () => {
    const { v } = await deviceOpen();
    expect(await v.setLock(PW, undefined, R)).toBeUndefined();
    expect(v.isLockOn()).toBe(true);
    expect(await v.removeLock(PW)).toBeUndefined();
    expect(v.isLockOn()).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------ G3
describe('G3: the restarts of a block read', () => {
  /** Instance `w` writes through the plain environment; instance `r` reads through `wrap`. */
  async function pair(wrap: (env: VaultEnvironment) => VaultEnvironment) {
    const base = memoryEnvironment();
    const w = createVault(small, base);
    await w.startVault();
    const r = createVault(small, wrap(base));
    await r.startVault();
    return { base, w, r };
  }
  const collect = async (v: Vault, name = 'f') => {
    const parts: Uint8Array[] = [];
    let error: unknown;
    try {
      for await (const p of v.getBytesChunks(name)) parts.push(p);
    } catch (e) {
      error = e;
    }
    return { parts, error };
  };
  const flat = (parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
  const guard = (reads: { f: number }) => {
    if (reads.f > 40) throw new Error('runaway');
  };

  it('a head that moves again and again: the read is restarted twice, then fails (getBytesChunks and getBytes)', async () => {
    const base = memoryEnvironment();
    const w = createVault(small, base);
    await w.startVault();
    const heads: Awaited<ReturnType<typeof base.readBlob>>[] = [];
    for (let i = 0; i < 12; i++) {
      await w.putBytes('f', bytes(40, i));
      heads.push(await base.readBlob('f'));
    }
    for (const how of ['chunks', 'bytes'] as const) {
      const reads = { f: 0 };
      const env: VaultEnvironment = {
        ...base,
        readBlob: async (k) => {
          if (k === 'f') {
            guard(reads);
            return heads[reads.f++ % heads.length];
          }
          return undefined; // every block is gone: the swept blocks of the head that moved
        },
      };
      const r = createVault(small, env);
      await r.startVault();
      reads.f = 0;
      if (how === 'chunks') {
        const { parts, error } = await collect(r);
        expect(parts).toEqual([]);
        expect(String(error)).toContain(DEFAULT_TEXTS.slotUnreadable);
      } else {
        await expect(r.getBytes('f')).rejects.toThrow(DEFAULT_TEXTS.slotUnreadable);
      }
      // read 1 + 1 look at the head after the first failure, 2 + 2 the second, the third failure ends it
      expect(reads.f).toBe(5);
    }
  });

  it('a block that is damaged while the head stays: no restart (the head is read, then looked at once)', async () => {
    const reads = { f: 0 };
    const { base, w, r } = await pair((env) => ({
      ...env,
      readBlob: async (k) => {
        if (k === 'f') {
          guard(reads);
          reads.f++;
        }
        return env.readBlob(k);
      },
    }));
    await w.putBytes('f', bytes(48));
    for (const index of [0, 1]) {
      const key = [...base.blobs.keys()].find(
        (k) => k.startsWith('~f#') && k.endsWith(`#${index}`),
      )!;
      const good = base.blobs.get(key)!;
      base.blobs.set(key, { iv: new Uint8Array(12), ct: new Uint8Array(32) });
      reads.f = 0;
      const { parts, error } = await collect(r);
      expect(parts.length).toBe(index);
      expect(String(error)).toContain(DEFAULT_TEXTS.slotUnreadable);
      // (after a block was given there is no look at the head at all)
      expect(reads.f).toBe(index === 0 ? 2 : 1);
      reads.f = 0;
      await expect(r.getBytes('f')).rejects.toThrow(DEFAULT_TEXTS.slotUnreadable);
      expect(reads.f).toBe(2);
      base.blobs.set(key, good);
    }
  });

  it('after a block was given the read is never restarted (no repeated bytes), even if the head moved', async () => {
    const base = memoryEnvironment();
    const w = createVault(small, base);
    await w.startVault();
    await w.putBytes('f', bytes(48, 1));
    const first = await base.readBlob('f');
    const firstBlocks = new Map([...base.blobs].filter(([k]) => k.startsWith(chunkPrefix('f'))));
    await w.putBytes('f', bytes(48, 2));
    const second = await base.readBlob('f');
    const reads = { f: 0 };
    const env: VaultEnvironment = {
      ...base,
      readBlob: async (k) => {
        if (k === 'f') {
          guard(reads);
          return reads.f++ === 0 ? first : second;
        }
        const old = firstBlocks.get(k);
        // the second block of the old write is gone (the other tab swept it)
        return old && !k.endsWith('#1') ? old : undefined;
      },
    };
    const r = createVault(small, env);
    await r.startVault();
    reads.f = 0;
    const { parts, error } = await collect(r);
    expect(parts.length).toBe(1);
    expect(flat(parts)).toEqual(bytes(48, 1).subarray(0, 16));
    expect(String(error)).toContain(DEFAULT_TEXTS.slotUnreadable);
    expect(reads.f).toBe(1); // no look at the head, no new start
  });

  it('a write of another tab meanwhile: the read starts over and gives the new content once', async () => {
    let other: Vault | undefined;
    let swapped = false;
    const { w, r } = await pair((env) => ({
      ...env,
      readBlob: async (k) => {
        if (k.startsWith('~f#') && !swapped) {
          swapped = true;
          await other!.putBytes('f', bytes(40, 9));
        }
        return env.readBlob(k);
      },
    }));
    other = w;
    await w.putBytes('f', bytes(40, 1));
    const { parts, error } = await collect(r);
    expect(error).toBeUndefined();
    expect(flat(parts)).toEqual(bytes(40, 9));
    expect(swapped).toBe(true);
  });

  it('the blob removed meanwhile: the read ends quietly with nothing', async () => {
    let other: Vault | undefined;
    let swapped = false;
    const { w, r } = await pair((env) => ({
      ...env,
      readBlob: async (k) => {
        if (k.startsWith('~f#') && !swapped) {
          swapped = true;
          await other!.removeBytes('f');
        }
        return env.readBlob(k);
      },
    }));
    other = w;
    await w.putBytes('f', bytes(40, 1));
    const { parts, error } = await collect(r);
    expect(error).toBeUndefined();
    expect(parts).toEqual([]);
  });

  it('the blob replaced meanwhile by one of the earlier one-piece format: it is read as that, once', async () => {
    const plain = bytes(30, 5);
    let swapped = false;
    const { base, w, r } = await pair((env) => ({
      ...env,
      readBlob: async (k) => {
        if (k.startsWith('~f#') && !swapped) {
          swapped = true;
          const key = await dataKeyOf(env, small.prefix);
          const piece = await sealPiece(small.prefix, key, 'blob:f', plain);
          await env.removeBlobs(await env.listBlobKeys(chunkPrefix('f')));
          await env.writeBlob('f', { iv: piece.iv, ct: piece.ct });
        }
        return env.readBlob(k);
      },
    }));
    await w.putBytes('f', bytes(40, 1));
    const { parts, error } = await collect(r);
    expect(error).toBeUndefined();
    expect(parts.length).toBe(1);
    expect(flat(parts)).toEqual(plain);
    expect((await base.readBlob('f'))?.v).toBeUndefined();
  });

  it('a head with invalid UTF-8 under the real key is unreadable, not silently decoded (H10)', async () => {
    const env = memoryEnvironment();
    const v = createVault(small, env);
    await v.startVault();
    await v.putBytes('f', bytes(20));
    const key = await dataKeyOf(env, small.prefix);
    const real = await env.readBlob('f');
    expect(real?.v).toBe(HEAD_VERSION);
    const head: BlobHead = { gen: '0123456789abcdef', count: 2, size: 20, chunk: 16 };
    const json = new TextEncoder().encode(
      JSON.stringify({
        gen: head.gen,
        count: head.count,
        size: head.size,
        chunk: head.chunk,
        x: 'A',
      }),
    );
    const at = json.length - 3; // the 'A' of "x":"A"
    const bad = Uint8Array.from(json);
    bad[at] = 0xff;
    expect(() => new TextDecoder('utf-8', { fatal: true }).decode(bad)).toThrow();
    // the same bytes with a valid character in that place are a good head
    const sealedBad = await sealPiece(small.prefix, key, headSlot('f'), bad);
    await env.writeBlob('f', { v: HEAD_VERSION, iv: sealedBad.iv, ct: sealedBad.ct });
    await expect(v.getBytes('f')).rejects.toThrow(DEFAULT_TEXTS.slotUnreadable);
    expect(await v.listBytesInfo()).toEqual([{ name: 'f', size: 0 }]);
    const sealedGood = await sealPiece(small.prefix, key, headSlot('f'), headToBytes(head));
    await env.writeBlob('f', { v: HEAD_VERSION, iv: sealedGood.iv, ct: sealedGood.ct });
    expect(await v.listBytesInfo()).toEqual([{ name: 'f', size: 20 }]);
  });
});

// ------------------------------------------------------------------------------------------ G4
describe('G4: changes of the ring on what is stored', () => {
  it('a stored ring that cannot be read: addUser/removeUser/changeUserPassphrase answer keyDamaged and leave it', async () => {
    const { base, v } = await usersAlice(true);
    const garbage = { m: 'something else' };
    await base.writeBundle(garbage as never);
    expect(await v.addUser('carl', 'carl-secret1', { user: 'alice', passphrase: ALICE }, R)).toBe(
      DEFAULT_TEXTS.keyDamaged,
    );
    expect(await v.removeUser('bob')).toBe(DEFAULT_TEXTS.keyDamaged);
    expect(await v.changeUserPassphrase('alice', ALICE, 'new-secret1', R)).toBe(
      DEFAULT_TEXTS.keyDamaged,
    );
    expect(await base.readBundle()).toBe(garbage);
  });

  it('a foreign (device) bundle where the first ring should go: configuration, never "damaged" (a later joinWithEntry works)', async () => {
    const src = createVault(usr, memoryEnvironment());
    await src.startVault();
    await src.setupFirstUser('alice', ALICE, R);
    const text = src.userEntry('alice')!;
    const foreign = memoryEnvironment();
    const dv = createVault(dev, foreign);
    await dv.startVault();
    const deviceBundle = await foreign.readBundle();

    const base = memoryEnvironment();
    const v = createVault(usr, base);
    expect(await v.startVault()).toEqual({ kind: 'setup' });
    await base.writeBundle(deviceBundle as never); // another tab (of the other mode) was faster
    const first = await v.setupFirstUser('carl', 'carl-secret1', R);
    expect(first).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.modeMismatch,
      reason: 'configuration',
    });
    await base.clearBundle();
    const joined = await v.joinWithEntry(text, ALICE);
    expect(joined).toEqual({ kind: 'open' });
  });

  it('startVault: a foreign (other mode) bundle is configuration, not damage: a later joinWithEntry is not refused as damaged', async () => {
    const src = createVault(usr, memoryEnvironment());
    await src.startVault();
    await src.setupFirstUser('alice', ALICE, R);
    const text = src.userEntry('alice')!;
    const foreign = memoryEnvironment();
    await createVault(dev, foreign).startVault();
    const base = memoryEnvironment();
    await base.writeBundle((await foreign.readBundle()) as never);
    const v = createVault(usr, base);
    expect(await v.startVault()).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.modeMismatch,
      reason: 'configuration',
    });
    await base.clearBundle();
    expect(await v.joinWithEntry(text, ALICE)).toEqual({ kind: 'open' });
  });

  it('a damaged bundle where the first ring should go: keyDamaged and it stays damaged for a retry', async () => {
    const base = memoryEnvironment();
    const v = createVault(usr, base);
    expect(await v.startVault()).toEqual({ kind: 'setup' });
    await base.writeBundle({ m: 'junk' } as never);
    expect(await v.setupFirstUser('carl', 'carl-secret1', R)).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.keyDamaged,
    });
    await base.clearBundle();
    // damaged is remembered until a start anew or a new reading: no ring is written on top of it
    expect(await v.setupFirstUser('carl', 'carl-secret1', R)).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.keyDamaged,
    });
    expect(await base.readBundle()).toBeUndefined();
  });

  it('changeUserPassphrase: the user was removed in another tab meanwhile -> unknownUser (no TypeError)', async () => {
    const base = memoryEnvironment();
    const a = createVault(usr, base);
    await a.startVault();
    await a.setupFirstUser('alice', ALICE, R);
    await a.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R);
    const b = createVault(usr, base);
    await b.startVault();
    expect(await b.loginUser('bob', BOB)).toEqual({ kind: 'open' });
    expect(await b.removeUser('alice')).toBeUndefined();
    expect(await a.changeUserPassphrase('alice', ALICE, 'new-secret1', R)).toBe(
      DEFAULT_TEXTS.unknownUser,
    );
  });

  it('addUser: the one who vouches was removed in another tab meanwhile -> ringChanged', async () => {
    const base = memoryEnvironment();
    const a = createVault(usr, base);
    await a.startVault();
    await a.setupFirstUser('alice', ALICE, R);
    await a.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R);
    const b = createVault(usr, base);
    await b.startVault();
    await b.loginUser('bob', BOB);
    expect(await b.removeUser('alice')).toBeUndefined();
    expect(await a.addUser('carl', 'carl-secret1', { user: 'alice', passphrase: ALICE }, R)).toBe(
      DEFAULT_TEXTS.ringChanged,
    );
  });

  it('joinWithEntry/setupFirstUser: with a ring in memory or a damaged one, the answer is decided before the entry is looked at', async () => {
    const src = createVault(usr, memoryEnvironment());
    await src.startVault();
    await src.setupFirstUser('alice', ALICE, R);
    const text = src.userEntry('alice')!;
    // a ring is there (start found it): alreadySetUp, also for a wrong passphrase and an unreadable entry
    const base = memoryEnvironment();
    const a = createVault(usr, base);
    await a.startVault();
    await a.setupFirstUser('alice', ALICE, R);
    await a.close();
    expect((await a.startVault()).kind).toBe('locked');
    expect(await a.joinWithEntry(text, 'wrong-pass1')).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.alreadySetUp,
    });
    expect(await a.joinWithEntry('not an entry', 'x')).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.alreadySetUp,
    });
    // a damaged ring: keyDamaged first
    const bad = memoryEnvironment();
    await bad.writeBundle({ m: 'junk' } as never);
    const d = createVault(usr, bad);
    expect((await d.startVault()).kind).toBe('error');
    expect(await d.joinWithEntry('not an entry', 'x')).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.keyDamaged,
    });
    expect(await d.joinWithEntry(text, 'wrong-pass1')).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.keyDamaged,
    });
  });
});

// ------------------------------------------------------------------------------------------ G5
describe('G5: an opening that is overtaken by close()/start anew answers notOpen, whatever else changed', () => {
  // ---- users mode, startVault
  it('startOnce (users) after the read: a start anew + a key write that ran meanwhile -> notOpen, no second read', async () => {
    const { h, v } = await usersAlice();
    const g = gate('encrypt');
    v.writeSlot('s', 'x');
    await g.reached;
    const start = v.startVault();
    await tick();
    const update = holdUpdate(h);
    const add = v.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R);
    await update.entered;
    const readEntered = deferred();
    const readHold = deferred();
    h.beforeRead = async () => {
      readEntered.resolve();
      await readHold.promise;
    };
    g.release();
    await readEntered.promise;
    update.release();
    expect(await add).toBeUndefined(); // a key write ran
    const anew = v.startAnew(); // and the state was started anew
    readHold.resolve();
    expect(await start).toEqual(NOT_OPEN);
    await anew;
  });

  it('startOnce (users) after waiting for the changes on their way: close() meanwhile -> notOpen, nothing taken over', async () => {
    const { h, v } = await usersAlice();
    const g = gate('encrypt');
    v.writeSlot('s', 'x');
    await g.reached;
    const start = v.startVault();
    await tick();
    const update = holdUpdate(h);
    const refused = v.removeUser('nobody'); // only refused: moves nothing
    await update.entered;
    h.reads = 0;
    g.release();
    await vi.waitFor(() => expect(h.reads).toBe(1));
    await tick();
    const closed = v.close();
    update.release();
    expect(await refused).toBe(DEFAULT_TEXTS.unknownUser);
    expect(await start).toEqual(NOT_OPEN);
    await closed;
    expect(h.reads).toBe(1);
  });

  // ---- device mode, startVault
  it('startOnce (device) after the read: a start anew + a key write that ran meanwhile -> notOpen', async () => {
    const { h, v } = await deviceOpen();
    const g = gate('encrypt');
    v.writeSlot('s', 'x');
    await g.reached;
    const start = v.startVault();
    await tick();
    const update = holdUpdate(h);
    const set = v.setLock(PW, undefined, R);
    await update.entered;
    const readEntered = deferred();
    const readHold = deferred();
    h.beforeRead = async () => {
      readEntered.resolve();
      await readHold.promise;
    };
    g.release();
    await readEntered.promise;
    update.release();
    expect(await set).toBeUndefined();
    const anew = v.startAnew();
    readHold.resolve();
    expect(await start).toEqual(NOT_OPEN);
    await anew;
  });

  it('startOnce (device) after waiting for the changes on their way: close() meanwhile -> notOpen', async () => {
    const base = memoryEnvironment();
    const other = createVault(dev, base);
    await other.startVault();
    const { env, h } = hooked(base);
    const v = createVault(dev, env);
    await v.startVault(); // open, no lock
    expect(await other.setLock(PW, undefined, R)).toBeUndefined(); // v's view is old now
    const g = gate('encrypt');
    v.writeSlot('s', 'x');
    await g.reached;
    const start = v.startVault();
    await tick();
    const update = holdUpdate(h);
    const refused = v.setLock('third-secret', undefined, R); // refused: changed elsewhere
    await update.entered;
    h.reads = 0;
    g.release();
    await vi.waitFor(() => expect(h.reads).toBe(1));
    await tick();
    const closed = v.close();
    update.release();
    expect(await refused).toBe(DEFAULT_TEXTS.lockChangedElsewhere);
    expect(await start).toEqual(NOT_OPEN);
    await closed;
  });

  it('first start: close() while the key is made -> notOpen and nothing is stored', async () => {
    const base = memoryEnvironment();
    const v = createVault(dev, base);
    const g = gate('generateKey', 2); // 1: the device key, 2: the data key
    const start = v.startVault();
    await g.reached;
    const closed = v.close();
    g.release();
    expect(await start).toEqual(NOT_OPEN);
    await closed;
    expect(await base.readBundle()).toBeUndefined();
  });

  it('first start: close() while the bundle is stored -> notOpen, the bundle another tab stored is not taken over', async () => {
    const lockSrc = memoryEnvironment();
    const lv = createVault(dev, lockSrc);
    await lv.startVault();
    await lv.setLock(PW, undefined, R);
    const lockBundle = await lockSrc.readBundle();
    const { env, h, base } = hooked(memoryEnvironment());
    const v = createVault(dev, env);
    h.beforeUpdate = async () => {
      await base.writeBundle(lockBundle as never); // another tab was faster, with a lock
      void v.close();
    };
    expect(await v.startVault()).toEqual(NOT_OPEN);
    expect(v.isLockOn()).toBe(false);
  });

  // ---- unlock
  it('unlock after the read: a key write + close() meanwhile -> notOpen, not ringChanged', async () => {
    const { h, v } = await deviceOpen(true);
    h.beforeRead = async () => {
      expect(await v.setLock('newpass1', PW, R)).toBeUndefined();
      void v.close();
    };
    expect(await v.unlock('whatever')).toEqual(NOT_OPEN);
  });

  it('unlock after waiting for the changes on their way: close() meanwhile -> notOpen, the view stays', async () => {
    const base = memoryEnvironment();
    const { env, h } = hooked(base);
    const v = createVault(dev, env);
    await v.startVault();
    expect(await v.setLock(PW, undefined, R)).toBeUndefined();
    const b = createVault(dev, base);
    await b.startVault();
    await b.unlock(PW);
    expect(await b.setLock('newpass1', PW, R)).toBeUndefined(); // v's view is old now
    const update = holdUpdate(h);
    let refused!: Promise<string | undefined>;
    h.beforeRead = async () => {
      refused = v.setLock('third-secret', PW, R); // refused: changed elsewhere
    };
    const r = v.unlock('wrong-password');
    await update.entered;
    await tick();
    const closed = v.close();
    update.release();
    expect(await refused).toBe(DEFAULT_TEXTS.lockChangedElsewhere);
    expect(await r).toEqual(NOT_OPEN);
    await closed;
  });

  it('unlock after the content was read: a key write + close() meanwhile -> notOpen, not ringChanged', async () => {
    const { v } = await deviceOpen(true);
    const g = gate('deriveKey');
    const r = v.unlock(PW);
    await g.reached;
    expect(await v.setLock('newpass1', PW, R)).toBeUndefined();
    void v.close();
    g.release();
    expect(await r).toEqual(NOT_OPEN);
  });

  it('unlock after the content was read: close() while the changes on their way are awaited -> notOpen, not open', async () => {
    const base = memoryEnvironment();
    const { env, h } = hooked(base);
    const v = createVault(dev, env);
    await v.startVault();
    expect(await v.setLock(PW, undefined, R)).toBeUndefined();
    const b = createVault(dev, base);
    await b.startVault();
    await b.unlock(PW);
    expect(await b.setLock('newpass1', PW, R)).toBeUndefined();
    const g = gate('deriveKey');
    const r = v.unlock('newpass1');
    await g.reached;
    const update = holdUpdate(h);
    const refused = v.setLock('third-secret', PW, R);
    await update.entered;
    h.slotReads = 0;
    g.release();
    await vi.waitFor(() => expect(h.slotReads).toBe(dev.slots.length));
    await tick();
    const closed = v.close();
    update.release();
    expect(await refused).toBe(DEFAULT_TEXTS.lockChangedElsewhere);
    expect(await r).toEqual(NOT_OPEN);
    await closed;
    expect(v.isVaultOpen()).toBe(false);
  });

  // ---- loginUser
  it('loginUser after the read: a key write + close() meanwhile -> notOpen, not ringChanged', async () => {
    const { h, v } = await usersAlice(true);
    h.beforeRead = async () => {
      expect(await v.removeUser('bob')).toBeUndefined();
      void v.close();
    };
    expect(await v.loginUser('alice', ALICE)).toEqual(NOT_OPEN);
  });

  it('loginUser after waiting for the changes on their way: close() meanwhile -> notOpen (a wrong passphrase is not asked)', async () => {
    const { h, v } = await usersAlice(true);
    const update = holdUpdate(h);
    let refused!: Promise<string | undefined>;
    h.beforeRead = async () => {
      refused = v.removeUser('nobody');
    };
    const r = v.loginUser('alice', 'wrong-secret1');
    await update.entered;
    await tick();
    const closed = v.close();
    update.release();
    expect(await refused).toBe(DEFAULT_TEXTS.unknownUser);
    expect(await r).toEqual(NOT_OPEN);
    await closed;
  });

  it('loginUser after the content was read: close() while the changes on their way are awaited -> notOpen, not open', async () => {
    const { h, v } = await usersAlice(true);
    const g = gate('deriveKey');
    const r = v.loginUser('bob', BOB);
    await g.reached;
    const update = holdUpdate(h);
    const refused = v.removeUser('nobody');
    await update.entered;
    h.slotReads = 0;
    g.release();
    await vi.waitFor(() => expect(h.slotReads).toBe(usr.slots.length));
    await tick();
    const closed = v.close();
    update.release();
    expect(await refused).toBe(DEFAULT_TEXTS.unknownUser);
    expect(await r).toEqual(NOT_OPEN);
    await closed;
    expect(v.isVaultOpen()).toBe(false);
    expect(v.currentUser()).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------ G6
describe('G6: pending slot writes racing close()/start anew', () => {
  it('no error is reported and nothing is written for the old key', async () => {
    for (const how of ['anew', 'close'] as const) {
      const base = memoryEnvironment();
      const v = createVault(dev, base);
      await v.startVault();
      const errors: string[] = [];
      v.onError((e) => errors.push(e));
      v.writeSlot('s', 'one');
      v.writeSlot('t', 'two');
      const done = how === 'anew' ? v.startAnew() : v.close();
      await done;
      await v.saved();
      expect(errors).toEqual([]);
      if (how === 'anew') expect(base.read('w28-s')).toBeNull();
    }
  });
});

// ------------------------------------------------------------------------------------------ H8
describe('H8: start anew waits for the blobs to be cleared', () => {
  it('startAnew resolves only after clearBlobs, and a failing clearBlobs reaches the caller', async () => {
    const base = memoryEnvironment();
    let cleared = false;
    const slow: VaultEnvironment = {
      ...base,
      clearBlobs: async () => {
        await new Promise((r) => setTimeout(r, 15));
        cleared = true;
      },
    };
    const v = createVault(dev, slow);
    await v.startVault();
    await v.startAnew();
    expect(cleared).toBe(true);

    const failing: VaultEnvironment = {
      ...base,
      clearBlobs: async () => {
        await new Promise((r) => setTimeout(r, 5));
        throw new Error('clear failed');
      },
    };
    const w = createVault(dev, failing);
    await w.startVault();
    await expect(w.startAnew()).rejects.toThrow('clear failed');
  });

  it('the browser environment: clearBlobs resolves after the transaction and passes its failure on', async () => {
    const env = browserEnvironment('h8x');
    await env.writeBlob('a', { iv: new Uint8Array(12), ct: new Uint8Array(20) });
    await env.clearBlobs();
    expect(await env.listBlobKeys()).toEqual([]);
    const spy = vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => {
      throw new Error('clear refused');
    });
    await expect(env.clearBlobs()).rejects.toThrow('clear refused');
    spy.mockRestore();
  });
});
