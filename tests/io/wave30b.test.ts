// Audit wave 30 (mutation audit round Y), part 2: the refusals, races and boundaries of the vault
// instance that the mutation run found open. Each test names the code it guards. Races are made by
// hooks on the environment and by gates on single WebCrypto calls.
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault, type Vault } from '../../src/io/vault.ts';
import { HEAD_VERSION, headToBytes, type BlobHead } from '../../src/logic/blobs.ts';
import { DEFAULT_TEXTS as T } from '../../src/logic/texts.ts';
import { openBundle, seal as sealPiece } from '../../src/logic/vault.ts';

const R = 1000;
const ALICE = 'alice-secret';
const BOB = 'bob-secret1';
const PW = 'lock-secret1';
const dev = { prefix: 'w30b', slots: ['s', 't'], minRounds: R } as const;
const usr = { ...dev, mode: 'users' } as const;
const NOT_OPEN = { kind: 'error', error: T.notOpen, reason: 'transient' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const ticks = async (n = 5) => {
  for (let i = 0; i < n; i++) await tick();
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
const bytes = (n: number, seed = 1) =>
  Uint8Array.from({ length: n }, (_, i) => (i * 7 + seed) & 255);

type Mem = ReturnType<typeof memoryEnvironment>;
type Hooks = {
  beforeUpdate?: (() => Promise<void>) | undefined;
  afterUpdate?: (() => Promise<void>) | undefined;
  beforeWriteBlob?: (() => Promise<void>) | undefined;
  beforeClear?: (() => Promise<void>) | undefined;
  updateCalls: number;
  deaf: boolean;
  writes: string[];
};
function hooked(base: Mem) {
  const h: Hooks = { updateCalls: 0, deaf: false, writes: [] };
  const env: VaultEnvironment = {
    ...base,
    updateBundle: async (fn) => {
      h.updateCalls++;
      if (h.deaf) return { value: undefined, written: false };
      const before = h.beforeUpdate;
      h.beforeUpdate = undefined;
      if (before) await before();
      const result = await base.updateBundle(fn);
      const after = h.afterUpdate;
      h.afterUpdate = undefined;
      if (after) await after();
      return result;
    },
    clearBlobs: async () => {
      const before = h.beforeClear;
      h.beforeClear = undefined;
      if (before) await before();
      return base.clearBlobs();
    },
    write: (name, value) => {
      h.writes.push(name);
      base.write(name, value);
    },
    writeBlob: async (k, r) => {
      const before = h.beforeWriteBlob;
      h.beforeWriteBlob = undefined;
      if (before) await before();
      return base.writeBlob(k, r);
    },
  };
  return { env, h, base };
}

/** Holds the nth `crypto.subtle` call of `method` (counted from now) until `release()`. */
function gate(method: 'encrypt' | 'deriveKey' | 'decrypt', nth = 1) {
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

async function dataKeyOf(base: Mem, prefix: string) {
  return (await openBundle(
    prefix,
    await base.deviceKey(),
    (await base.readBundle()) as never,
  )) as CryptoKey;
}

async function usersAlice(extra = false) {
  const base = memoryEnvironment();
  const hk = hooked(base);
  const v = createVault(usr, hk.env);
  await v.startVault();
  expect((await v.setupFirstUser('alice', ALICE, R)).kind).toBe('open');
  if (extra)
    expect(await v.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R)).toBe(undefined);
  return { ...hk, v };
}
async function deviceOpen(lock = false) {
  const base = memoryEnvironment();
  const hk = hooked(base);
  const v = createVault(dev, hk.env);
  await v.startVault();
  if (lock) expect(await v.setLock(PW, undefined, R)).toBeUndefined();
  return { ...hk, v };
}
/** A device vault with the lock on, closed and started again (locked), on its own storage. */
async function deviceLocked() {
  const base = memoryEnvironment();
  const first = createVault(dev, base);
  await first.startVault();
  expect(await first.setLock(PW, undefined, R)).toBeUndefined();
  await first.close();
  const hk = hooked(base);
  const v = createVault(dev, hk.env);
  expect((await v.startVault()).kind).toBe('locked');
  return { ...hk, v };
}

// ------------------------------------------------------------------------------------ rounds default
describe('W30 roundsOf: the default is the standard count, or the configured lowest if that is higher', () => {
  it('a minRounds above the standard 600 000 still lets setupFirstUser (no count given) succeed', async () => {
    const base = memoryEnvironment();
    const v = createVault({ ...usr, minRounds: 650_000 }, base);
    await v.startVault();
    expect((await v.setupFirstUser('alice', ALICE)).kind).toBe('open');
    const ring = (await base.readBundle()) as { entries: { rounds: number }[] };
    expect(ring.entries[0]!.rounds).toBe(650_000);
  });
});

// ------------------------------------------------------------------------------ messages of other tabs
describe('W30 onExternalChange: only well-formed messages of another instance are delivered', () => {
  it('foreign, malformed and own messages are ignored; a proper one is heard', async () => {
    const base = memoryEnvironment();
    const v = createVault(dev, base);
    const heard: string[] = [];
    v.onExternalChange((c) => heard.push(c.kind));
    const post = (m: string) => base.signal.post(m);
    post('not json');
    post('5');
    post('null');
    post('"x"');
    post('[1]');
    post(JSON.stringify({ v: 2, from: 'x', kind: 'keys' }));
    post(JSON.stringify({ v: 1, from: 5, kind: 'keys' }));
    post(JSON.stringify({ v: 1, kind: 'keys' }));
    post(JSON.stringify({ v: 1, from: 'x', kind: 'other' }));
    post(JSON.stringify({ v: 1, from: 'x' }));
    await ticks();
    expect(heard).toEqual([]);
    post(JSON.stringify({ v: 1, from: 'x', kind: 'keys' }));
    post(JSON.stringify({ v: 1, from: 'x', kind: 'startAnew' }));
    await ticks();
    expect(heard).toEqual(['keys', 'startAnew']);
  });

  it('an instance without a signal still works (announcing is best effort)', async () => {
    const base = memoryEnvironment();
    const { signal: _signal, ...rest } = base;
    const v = createVault(dev, rest);
    expect(await v.startVault()).toEqual({ kind: 'open' });
    expect(await v.setLock(PW, undefined, R)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------- a fresh instance
describe('W30 a fresh users instance', () => {
  it('needs no startVault before the first setup (nothing is "damaged" at the beginning)', async () => {
    const v = createVault(usr, memoryEnvironment());
    expect((await v.setupFirstUser('alice', ALICE, R)).kind).toBe('open');
  });
  it('joinWithEntry likewise', async () => {
    const a = createVault(usr, memoryEnvironment());
    await a.startVault();
    await a.setupFirstUser('alice', ALICE, R);
    const entry = a.userEntry('alice')!;
    const b = createVault(usr, memoryEnvironment());
    expect(await b.joinWithEntry(entry, ALICE)).toEqual({ kind: 'open' });
  });
});

// -------------------------------------------------------------------------------- close in progress
describe('W30 an opening that begins while close() is still storing answers notOpen', () => {
  it('unlock', async () => {
    const { v, h } = await deviceOpen(true);
    const hold = deferred();
    const entered = deferred();
    h.beforeWriteBlob = async () => {
      entered.resolve();
      await hold.promise;
    };
    const put = v.putBytes('b', bytes(3));
    await entered.promise;
    const closed = v.close(); // waits for the write
    const unlocked = v.unlock(PW);
    await ticks();
    hold.resolve();
    await put;
    await closed;
    expect(await unlocked).toEqual(NOT_OPEN);
    expect(v.isVaultOpen()).toBe(false);
  });
});

// ------------------------------------------------------------------------------- epoch of the counts
describe('W30 an opening that began before a close and a start anew never opens afterwards', () => {
  for (const order of ['close, anew', 'anew, close'] as const) {
    it(order, async () => {
      const { v } = await deviceLocked();
      const g = gate('deriveKey', 1);
      const unlocked = v.unlock(PW);
      await g.reached;
      if (order === 'close, anew') {
        await v.close();
        await v.startAnew();
      } else {
        await v.startAnew();
        await v.close();
      }
      g.release();
      expect(await unlocked).toEqual(NOT_OPEN);
      expect(v.isVaultOpen()).toBe(false);
    });
  }
});

// ----------------------------------------------------------------------------- openings and changes
describe('W30 openings wait for every ring change on its way', () => {
  it('a change queued while the opening waits is waited for too', async () => {
    const { v, h } = await usersAlice();
    const hold = deferred();
    const entered = deferred();
    h.beforeUpdate = async () => {
      entered.resolve();
      await hold.promise;
    };
    const g = gate('deriveKey', 3); // 1, 2: addUser; 3: the passphrase change
    const added = v.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R);
    await entered.promise;
    const login = v.loginUser('alice', ALICE);
    await tick(); // the opening is now waiting for the first change; the second comes after
    const changed = v.changeUserPassphrase('alice', ALICE, 'alice-new-secret', R);
    await ticks();
    hold.resolve();
    await g.reached; // the second change is under way, held
    await ticks();
    g.release();
    expect(await added).toBeUndefined();
    expect(await changed).toBeUndefined();
    // the opening saw the new passphrase: the old one is simply wrong (not "the ring changed")
    expect(await login).toBe(false);
  });

  it('a start anew that is still under way when the wait ends is waited for too', async () => {
    const { v, h, base } = await deviceOpen(true);
    const clearing = deferred();
    const clearHold = deferred();
    h.beforeClear = async () => {
      clearing.resolve();
      await clearHold.promise;
    };
    const g = gate('deriveKey', 1);
    const wrong = v.removeLock('wrong-pass-1'); // a change that refuses: no key written
    await g.reached;
    const started = v.startVault();
    await tick(); // the opening waits for the change
    const anew = v.startAnew();
    await clearing.promise; // the start anew is under way and held
    g.release();
    expect(await wrong).toBe(T.wrongCurrentPassword);
    await ticks(); // the opening has its turn: it must not go ahead of the start anew
    clearHold.resolve();
    await anew;
    expect(await started).toEqual({ kind: 'open' }); // the fresh state, not the old locked one
    expect(v.isLockOn()).toBe(false);
    v.writeSlot('s', 'after');
    await v.saved();
    const other = createVault(dev, base);
    expect(await other.startVault()).toEqual({ kind: 'open' });
    expect(other.readSlot('s')).toBe('after');
  });
});

describe('W30 a login that meets a change of the ring answers ringChanged', () => {
  const login = async (during: (v: Vault) => Promise<unknown>) => {
    const { v } = await usersAlice(true);
    await v.close();
    expect((await v.startVault()).kind).toBe('locked');
    expect(await v.loginUser('alice', ALICE)).toMatchObject({ kind: 'open' });
    const g = gate('deriveKey', 1);
    const again = v.loginUser('bob', BOB); // still open as alice: a second login is under way
    await g.reached;
    await during(v);
    g.release();
    return { v, result: await again };
  };
  const RING_CHANGED = { kind: 'error', error: T.ringChanged, reason: 'transient' };

  it('the passphrase of the user was changed meanwhile', async () => {
    // (bob logs in; alice changes her own entry: the ring moved, bob's entry is the same)
    const { result } = await login((v) =>
      v.changeUserPassphrase('alice', ALICE, 'alice-new-secret', R),
    );
    expect(result).toEqual(RING_CHANGED);
  });
  it('the user was removed meanwhile', async () => {
    const { v, result } = await login((v) => v.removeUser('bob'));
    expect(result).toEqual(RING_CHANGED);
    expect(v.currentUser()).toBeUndefined();
  });
  it('another user was added meanwhile (his own entry unchanged, but the keys moved)', async () => {
    const { result } = await login((v) =>
      v.addUser('carol', 'carol-secret1', { user: 'alice', passphrase: ALICE }, R),
    );
    expect(result).toEqual(RING_CHANGED);
  });
});

describe('W30 users mode: unreadable slots on login', () => {
  it('a plain value in a slot gives dataUnreadable, the vault counts as open for the rest', async () => {
    const { base, v } = await usersAlice();
    await v.close();
    base.raw.set('w30b-s', 'plain text, never sealed');
    expect((await v.startVault()).kind).toBe('locked');
    expect(await v.loginUser('alice', ALICE)).toEqual({ kind: 'error', error: T.dataUnreadable });
    expect(v.isVaultOpen()).toBe(true);
    expect(() => v.readSlot('s')).toThrow(T.slotUnreadable);
  });
});

// ------------------------------------------------------------------------------------ writer vs anew
describe('W30 a value being sealed when a start anew comes is never written', () => {
  it('no write reaches the storage after the start anew', async () => {
    const { v, h, base } = await deviceOpen();
    const g = gate('encrypt', 1);
    v.writeSlot('s', 'secret');
    await g.reached;
    const anew = v.startAnew();
    await ticks();
    g.release();
    await anew;
    expect(h.writes).toEqual([]); // not even a write that the removal would take away again
    expect(base.raw.has('w30b-s')).toBe(false);
  });
});

// -------------------------------------------------------------------------------------- sameBundle
describe('W30 a lock change refuses when the stored bundle differs in any single field', () => {
  const flip = (s: string) => s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');
  type Stored = Record<string, unknown> & { kind: string; rounds?: number };
  const tamper = {
    iv: (b: Stored) => ({ ...b, iv: flip(b.iv as string) }),
    ct: (b: Stored) => ({ ...b, ct: flip(b.ct as string) }),
    salt: (b: Stored) => ({ ...b, salt: flip(b.salt as string) }),
    ivPassword: (b: Stored) => ({ ...b, ivPassword: flip(b.ivPassword as string) }),
    rounds: (b: Stored) => ({ ...b, rounds: (b.rounds as number) + 1 }),
    'kind (device-shaped)': (b: Stored) => {
      const { salt: _s, rounds: _r, ivPassword: _i, ...rest } = b;
      return { ...rest, kind: 'device' };
    },
  } as const;
  for (const [field, make] of Object.entries(tamper)) {
    it(`lock on, only ${field} differs: removeLock answers lockChangedElsewhere`, async () => {
      const { v, base } = await deviceOpen(true);
      await base.writeBundle(make((await base.readBundle()) as Stored) as never);
      expect(await v.removeLock(PW)).toBe(T.lockChangedElsewhere);
    });
  }
  for (const field of ['iv', 'ct'] as const) {
    it(`lock off, only ${field} differs: setLock answers lockChangedElsewhere`, async () => {
      const { v, base } = await deviceOpen(false);
      await base.writeBundle(tamper[field]((await base.readBundle()) as Stored) as never);
      expect(await v.setLock(PW, undefined, R)).toBe(T.lockChangedElsewhere);
    });
  }
  it('lock off, only the kind differs (a password-shaped bundle with the same iv and ct)', async () => {
    const { v, base } = await deviceOpen(false);
    const stored = (await base.readBundle()) as Stored;
    await base.writeBundle({
      ...stored,
      kind: 'password',
      salt: 'A'.repeat(22),
      ivPassword: 'A'.repeat(16),
      rounds: R,
    } as never);
    expect(await v.setLock(PW, undefined, R)).toBe(T.lockChangedElsewhere);
  });
  it('an unchanged bundle is changed', async () => {
    const { v } = await deviceOpen(true);
    expect(await v.removeLock(PW)).toBeUndefined();
  });
  it('an environment that stores nothing and says so: notSaved, not "changed elsewhere"', async () => {
    const { v, h } = await deviceOpen(false);
    h.deaf = true;
    expect(await v.setLock(PW, undefined, R)).toBe(T.notSaved(T.notStarted));
  });
});

// ---------------------------------------------------------------------------------- perName serial
describe('W30 writes of one blob name run one after another within the instance (no nameLock needed)', () => {
  const withoutNameLock = () => {
    const base = memoryEnvironment();
    const { nameLock: _n, ...rest } = base;
    let active = 0;
    let most = 0;
    let calls = 0;
    const hold = { at: 0, promise: undefined as Promise<void> | undefined };
    const env: VaultEnvironment = {
      ...rest,
      writeBlob: async (k, r) => {
        calls++;
        active++;
        most = Math.max(most, active);
        try {
          if (calls === hold.at && hold.promise) await hold.promise;
          await tick();
          await base.writeBlob(k, r);
        } finally {
          active--;
        }
      },
    };
    return { env, hold, most: () => most };
  };

  it('two puts of one name never overlap', async () => {
    const { env, most } = withoutNameLock();
    const v = createVault(dev, env);
    await v.startVault();
    await Promise.all([v.putBytes('b', bytes(5)), v.putBytes('b', bytes(6, 2))]);
    expect(most()).toBe(1);
  });

  it('a third call waits for the second even after the first has finished', async () => {
    const { env, hold, most } = withoutNameLock();
    const v = createVault(dev, env);
    await v.startVault();
    const release = deferred();
    hold.at = 3; // A: calls 1, 2; B: calls 3 (held), 4
    hold.promise = release.promise;
    const a = v.putBytes('b', bytes(5));
    const b = v.putBytes('b', bytes(6, 2));
    await a;
    await ticks();
    const c = v.putBytes('b', bytes(7, 3));
    await ticks(10);
    release.resolve();
    await Promise.all([b, c]);
    expect(most()).toBe(1);
  });
});

// ------------------------------------------------------------------------------------- lock modes
describe('W30 the blob lock is taken in the right mode', () => {
  it('writes and removals shared, sweep and start anew exclusive', async () => {
    const base = memoryEnvironment();
    const modes: string[] = [];
    const env: VaultEnvironment = {
      ...base,
      blobLock: (mode, work) => {
        modes.push(mode);
        return base.blobLock(mode, work);
      },
    };
    const v = createVault(dev, env);
    await v.startVault();
    await v.putBytes('b', bytes(3));
    expect(modes).toEqual(['shared']);
    await v.removeBytes('b');
    expect(modes).toEqual(['shared', 'shared']);
    await v.sweepBlobs();
    expect(modes).toEqual(['shared', 'shared', 'exclusive']);
    await v.startAnew();
    expect(modes).toEqual(['shared', 'shared', 'exclusive', 'exclusive']);
  });
});

// ---------------------------------------------------------------------------- start: environment
describe('W30 start', () => {
  it('a page without crypto at all: cryptoUnavailable, not a TypeError', async () => {
    const v = createVault(dev, memoryEnvironment());
    vi.stubGlobal('crypto', undefined);
    expect(await v.startVault()).toEqual({
      kind: 'error',
      error: T.cryptoUnavailable,
      reason: 'cryptoUnavailable',
    });
  });

  it('an existing bundle is read, never rewritten: a second start makes no key write', async () => {
    const base = memoryEnvironment();
    const first = hooked(base);
    const a = createVault(dev, first.env);
    await a.startVault();
    expect(first.h.updateCalls).toBe(1);
    const second = hooked(base);
    const b = createVault(dev, second.env);
    expect(await b.startVault()).toEqual({ kind: 'open' });
    expect(second.h.updateCalls).toBe(0);
  });

  it('a bundle that another tab stored damaged in the meantime: keyDamaged, nothing is overwritten', async () => {
    const base = memoryEnvironment();
    const { env, h } = hooked(base);
    h.beforeUpdate = async () => {
      await base.writeBundle({ m: 'w30b-vault-bundle:1', kind: 'device', iv: 'x', ct: 'y' });
    };
    const v = createVault(dev, env);
    expect(await v.startVault()).toEqual({ kind: 'error', error: T.keyDamaged });
    expect(await base.readBundle()).toEqual({
      m: 'w30b-vault-bundle:1',
      kind: 'device',
      iv: 'x',
      ct: 'y',
    });
  });

  it('users mode: a storage error while reading the ring is storageUnreachable', async () => {
    const base = memoryEnvironment();
    const v = createVault(usr, {
      ...base,
      readBundle: async () => {
        throw new Error('disk gone');
      },
    });
    expect(await v.startVault()).toEqual({
      kind: 'error',
      error: T.storageUnreachable('disk gone'),
    });
  });
});

describe('W30 unlock', () => {
  it('in users mode: notDeviceMode', async () => {
    const { v } = await usersAlice();
    expect(await v.unlock('whatever')).toEqual({ kind: 'error', error: T.notDeviceMode });
  });
  it('before startVault: notStarted', async () => {
    const v = createVault(dev, memoryEnvironment());
    expect(await v.unlock(PW)).toEqual({ kind: 'error', error: T.notStarted });
  });
  it('a storage error while reading the bundle: storageUnreachable', async () => {
    const base = memoryEnvironment();
    const first = createVault(dev, base);
    await first.startVault();
    await first.setLock(PW, undefined, R);
    await first.close();
    let broken = false;
    const v = createVault(dev, {
      ...base,
      readBundle: async () => {
        if (broken) throw new Error('disk gone');
        return base.readBundle();
      },
    });
    expect((await v.startVault()).kind).toBe('locked');
    broken = true;
    expect(await v.unlock(PW)).toEqual({ kind: 'error', error: T.storageUnreachable('disk gone') });
  });
});

describe('W30 setup and changes: failures of the storage and of the crypto', () => {
  it('a ring change whose storage step throws answers notSaved', async () => {
    const { v, env } = await usersAlice(true);
    (env as { updateBundle: VaultEnvironment['updateBundle'] }).updateBundle = async () => {
      throw new Error('disk gone');
    };
    expect(await v.removeUser('bob')).toBe(T.notSaved('disk gone'));
  });

  it('the first ring: a storage error is notSaved', async () => {
    const base = memoryEnvironment();
    const v = createVault(usr, {
      ...base,
      updateBundle: async () => {
        throw new Error('disk gone');
      },
    });
    await v.startVault();
    expect(await v.setupFirstUser('alice', ALICE, R)).toEqual({
      kind: 'error',
      error: T.notSaved('disk gone'),
    });
  });

  it('a lock change whose storage step throws answers notSaved', async () => {
    const { v, env } = await deviceOpen(false);
    (env as { updateBundle: VaultEnvironment['updateBundle'] }).updateBundle = async () => {
      throw new Error('disk gone');
    };
    expect(await v.setLock(PW, undefined, R)).toBe(T.notSaved('disk gone'));
  });

  it('setupFirstUser: the entry that was just made does not open: keyMismatch', async () => {
    const v = createVault(usr, memoryEnvironment());
    await v.startVault();
    vi.spyOn(crypto.subtle, 'unwrapKey').mockRejectedValue(new Error('no'));
    expect(await v.setupFirstUser('alice', ALICE, R)).toEqual({
      kind: 'error',
      error: T.keyMismatch,
    });
  });

  it('setupFirstUser: a crypto failure while making the entry is storageUnreachable (nothing stored)', async () => {
    const base = memoryEnvironment();
    const v = createVault(usr, base);
    await v.startVault();
    vi.spyOn(crypto.subtle, 'generateKey').mockRejectedValueOnce(new Error('no entropy'));
    expect(await v.setupFirstUser('alice', ALICE, R)).toEqual({
      kind: 'error',
      error: T.storageUnreachable('no entropy'),
    });
    expect(await base.readBundle()).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------ users: calls
describe('W30 users mode calls: answers by their priority and for odd input', () => {
  it('loginUser: an unknown user or a non-string passphrase is false, never an error', async () => {
    const { v } = await usersAlice();
    await v.close();
    await v.startVault();
    expect(await v.loginUser('nobody', ALICE)).toBe(false);
    expect(await v.loginUser('alice', 5 as unknown as string)).toBe(false);
    expect(await v.loginUser('alice', ALICE)).toMatchObject({ kind: 'open' });
  });

  it('addUser: an existing name is refused before the password of the new one is looked at', async () => {
    const { v } = await usersAlice(true);
    expect(await v.addUser('alice', 'abc', { user: 'alice', passphrase: ALICE }, R)).toBe(
      T.userExists,
    );
    expect(await v.addUser('bob', 'abc', { user: 'alice', passphrase: ALICE }, R)).toBe(
      T.userExists,
    );
  });

  it('addUser: a non-string voucher passphrase is the wrong-password text', async () => {
    const { v } = await usersAlice();
    const by = { user: 'alice', passphrase: 5 as unknown as string };
    expect(await v.addUser('carol', 'carol-secret1', by, R)).toBe(T.wrongCurrentPassword);
    expect(await v.addUser('carol', 'carol-secret1', undefined as unknown as typeof by, R)).toBe(
      T.wrongCurrentPassword,
    );
  });

  it('addUser: any user may vouch, not only the first of the ring', async () => {
    const { v } = await usersAlice(true);
    expect(await v.addUser('carol', 'carol-secret1', { user: 'bob', passphrase: BOB }, R)).toBe(
      undefined,
    );
    expect(v.users()).toEqual(['alice', 'bob', 'carol']);
  });

  it('changeUserPassphrase: another user than the logged-in one is unknownUser, before any password is tried', async () => {
    const { v } = await usersAlice(true);
    expect(await v.changeUserPassphrase('bob', 'wrong-pass-1', 'new-secret-1', R)).toBe(
      T.unknownUser,
    );
  });

  it('changeUserPassphrase: a non-string current passphrase is the wrong-password text', async () => {
    const { v } = await usersAlice();
    expect(await v.changeUserPassphrase('alice', 5 as unknown as string, 'new-secret-1', R)).toBe(
      T.wrongCurrentPassword,
    );
  });

  it('userEntry and joinWithEntry in device mode: the not-users-mode error', async () => {
    const v = createVault(dev, memoryEnvironment());
    expect(() => v.userEntry('alice')).toThrow(T.notUsersMode);
    await expect(v.joinWithEntry('{}', 'x')).rejects.toThrow(T.notUsersMode);
  });

  it('the entry of the voucher (or of the user) replaced meanwhile in `iv` only or `ct` only: ringChanged', async () => {
    const flip = (s: string) => s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');
    for (const field of ['iv', 'ct'] as const) {
      const { base, h, v } = await usersAlice();
      const hold = deferred();
      const entered = deferred();
      h.beforeUpdate = async () => {
        entered.resolve();
        await hold.promise;
      };
      const changed = v.changeUserPassphrase('alice', ALICE, 'alice-new-secret', R);
      await entered.promise;
      const ring = (await base.readBundle()) as { entries: Record<string, string>[] };
      const e = ring.entries[0]!;
      await base.writeBundle({ ...ring, entries: [{ ...e, [field]: flip(e[field]!) }] } as never);
      hold.resolve();
      expect(await changed).toBe(T.ringChanged);
    }
  });
});

// ----------------------------------------------------------------------------------- blob details
describe('W30 blob details', () => {
  it('putBytes takes a Uint8Array of another realm, refuses everything else with its text', async () => {
    const v = createVault(dev, memoryEnvironment());
    await v.startVault();
    const foreign = vm.runInNewContext('new Uint8Array([1, 2, 3])') as Uint8Array;
    expect(foreign instanceof Uint8Array).toBe(false);
    await v.putBytes('f', foreign);
    expect([...(await v.getBytes('f'))!]).toEqual([1, 2, 3]);
    for (const bad of ['text', new ArrayBuffer(3), [1, 2], new Uint16Array(2), null]) {
      await expect(v.putBytes('g', bad as never)).rejects.toThrow(
        T.notSaved('putBytes needs a Uint8Array.'),
      );
    }
  });

  it('a head that announces more than memory can hold is unreadable, not a RangeError', async () => {
    const base = memoryEnvironment();
    const v = createVault(dev, base);
    await v.startVault();
    const key = await dataKeyOf(base, dev.prefix);
    const head: BlobHead = { gen: '0123456789abcdef', count: 8192, size: 2 ** 39, chunk: 2 ** 26 };
    const sealed = await sealPiece(dev.prefix, key, 'blobhead:huge', headToBytes(head));
    await base.writeBlob('huge', { v: HEAD_VERSION, iv: sealed.iv, ct: sealed.ct });
    await expect(v.getBytes('huge')).rejects.toThrow(T.slotUnreadable);
  });

  it('a block that fails and a head that cannot be read again: the original error, the head read once more only', async () => {
    const base = memoryEnvironment();
    const reads: string[] = [];
    let after = false;
    const env: VaultEnvironment = {
      ...base,
      readBlob: async (k) => {
        reads.push(k);
        if (after && k === 'f')
          return { v: HEAD_VERSION, iv: new Uint8Array(12), ct: new Uint8Array(40) };
        return base.readBlob(k);
      },
    };
    const v = createVault({ ...dev, blobChunkSize: 16 }, env);
    await v.startVault();
    await v.putBytes('f', bytes(20));
    const block = [...base.blobs.keys()].find((k) => k.startsWith('~f#'))!;
    base.blobs.get(block)!.ct[0]! ^= 1; // a damaged block
    // the head is fine at the first read; at the re-read (after the block failed) it is gone bad
    const real = env.readBlob;
    env.readBlob = async (k) => {
      if (k === 'f' && reads.includes(block)) after = true;
      return real(k);
    };
    await expect(v.getBytes('f')).rejects.toThrow(T.slotUnreadable);
    expect(reads.filter((k) => k === 'f')).toHaveLength(2);
  });

  it('sweepBlobs reads the head of a name once, however many orphan blocks it has', async () => {
    const base = memoryEnvironment();
    const reads: string[] = [];
    const env: VaultEnvironment = {
      ...base,
      readBlob: async (k) => {
        reads.push(k);
        return base.readBlob(k);
      },
    };
    const v = createVault({ ...dev, blobChunkSize: 16 }, env);
    await v.startVault();
    await v.putBytes('f', bytes(20));
    for (const i of [1, 2, 3]) {
      base.blobs.set(`~f#${String(i).padStart(16, 'a')}#0`, {
        iv: new Uint8Array(12),
        ct: new Uint8Array(20),
      });
    }
    reads.length = 0;
    expect(await v.sweepBlobs()).toEqual({ removed: 3 });
    expect(reads.filter((k) => k === 'f')).toHaveLength(1);
  });
});

// ------------------------------------------------------------- close at every step of a blob read
// A close() that completes while a read waits on the storage or on a decryption: the read must stop
// with the not-open error at its next step, whichever await it was on. (Every await point of each
// scenario is tried in turn.)
describe('W30 reads stop at their next step once the vault was closed, at every step', () => {
  type Scenario = {
    name: string;
    chunk?: number;
    prepare: (base: Mem, key: CryptoKey) => Promise<void>;
    run: (v: Vault) => Promise<unknown>;
  };
  const twoBlocks = async (base: Mem, key: CryptoKey) => {
    void key;
    const v = createVault({ ...dev, blobChunkSize: 16 }, base);
    await v.startVault();
    await v.putBytes('f', bytes(20));
    await v.close();
  };
  const legacy = async (base: Mem, key: CryptoKey, name = 'f') => {
    const piece = await sealPiece(dev.prefix, key, `blob:${name}`, bytes(10));
    await base.writeBlob(name, { iv: piece.iv, ct: piece.ct });
  };
  const damagedBlock = async (base: Mem, key: CryptoKey) => {
    await twoBlocks(base, key);
    const block = [...base.blobs.keys()].find((k) => k.endsWith('#0'))!;
    base.blobs.get(block)!.ct[0]! ^= 1;
  };
  const drain = async (v: Vault) => {
    for await (const part of v.getBytesChunks('f')) void part;
  };
  const scenarios: Scenario[] = [
    {
      name: 'getBytes of a blob in two blocks',
      chunk: 16,
      prepare: twoBlocks,
      run: (v) => v.getBytes('f'),
    },
    {
      name: 'getBytes of a one-piece blob',
      prepare: (b, k) => legacy(b, k),
      run: (v) => v.getBytes('f'),
    },
    {
      name: 'getBytes of a blob with a damaged block',
      chunk: 16,
      prepare: damagedBlock,
      run: (v) => v.getBytes('f'),
    },
    { name: 'getBytesChunks of a blob in two blocks', chunk: 16, prepare: twoBlocks, run: drain },
    { name: 'getBytesChunks of a one-piece blob', prepare: (b, k) => legacy(b, k), run: drain },
    {
      name: 'getBytesChunks of a blob with a damaged block',
      chunk: 16,
      prepare: damagedBlock,
      run: drain,
    },
    { name: 'listBytes', chunk: 16, prepare: twoBlocks, run: (v) => v.listBytes() },
    {
      name: 'listBytesInfo (a head and a one-piece blob)',
      chunk: 16,
      prepare: async (b, k) => {
        await twoBlocks(b, k);
        await legacy(b, k, 'g');
      },
      run: (v) => v.listBytesInfo(),
    },
  ];

  for (const sc of scenarios) {
    it(sc.name, async () => {
      let fired = 0;
      const outcomes: (string | undefined)[] = [];
      for (let target = 1; target < 40; target++) {
        const base = memoryEnvironment();
        // the data key exists only after a first start: make it, then the blobs
        const boot = createVault(dev, base);
        await boot.startVault();
        await boot.close();
        await sc.prepare(base, await dataKeyOf(base, dev.prefix));
        let n = 0;
        let did = false;
        let blockStep = false; // a block is read and decrypted as one step: its check comes after both
        let holder: Vault | undefined;
        const hit = async <T>(work: () => Promise<T>, block = false) => {
          try {
            return await work();
          } finally {
            if (++n === target) {
              did = true;
              blockStep = block;
              await holder!.close();
            }
          }
        };
        const env: VaultEnvironment = {
          ...base,
          readBlob: (k) => hit(() => base.readBlob(k), k.startsWith('~')),
          listBlobKeys: (p) => hit(() => base.listBlobKeys(p)),
          listBlobHeads: () => hit(() => base.listBlobHeads()),
        };
        const v = createVault({ ...dev, blobChunkSize: sc.chunk ?? 2 ** 21 }, env);
        holder = v;
        await v.startVault();
        const real = crypto.subtle.decrypt.bind(crypto.subtle);
        n = 0;
        const spy = vi
          .spyOn(crypto.subtle, 'decrypt')
          .mockImplementation(((...a: Parameters<typeof real>) => hit(() => real(...a))) as never);
        try {
          expect(did, 'fired during the start').toBe(false);
          const outcome = await sc.run(v).then(
            () => undefined,
            (error: unknown) => (error as Error).message,
          );
          if (did) {
            outcomes.push(outcome);
            // nothing is touched after the close: no storage call, no decryption
            expect(n, `${sc.name}, step ${target}: calls after the close`).toBe(
              target + (blockStep ? 1 : 0),
            );
          }
        } finally {
          spy.mockRestore();
        }
        if (!did) break;
        fired++;
      }
      expect(fired).toBeGreaterThan(0);
      // every step answers notOpen; only the very last await of a read that had already failed on a
      // damaged block may still report that damage (nothing is left to stop)
      const last = outcomes.pop();
      expect(
        outcomes.every((o) => o === T.notOpen),
        JSON.stringify(outcomes),
      ).toBe(true);
      expect(sc.name.includes('damaged') ? [T.notOpen, T.slotUnreadable] : [T.notOpen]).toContain(
        last,
      );
    });
  }

  it('getBytesChunks: closed between two blocks, the next one is neither read nor given', async () => {
    const base = memoryEnvironment();
    const reads: string[] = [];
    const env: VaultEnvironment = {
      ...base,
      readBlob: async (k) => {
        reads.push(k);
        return base.readBlob(k);
      },
    };
    const v = createVault({ ...dev, blobChunkSize: 16 }, env);
    await v.startVault();
    await v.putBytes('f', bytes(40));
    const it2 = v.getBytesChunks('f')[Symbol.asyncIterator]();
    expect((await it2.next()).done).toBe(false);
    await v.close();
    const before = reads.length;
    await expect(it2.next()).rejects.toThrow(T.notOpen);
    expect(reads).toHaveLength(before);
  });
});

describe('W30 more refusals', () => {
  it('startVault in users mode: a read that fails once does not fall through to the device-mode start', async () => {
    const base = memoryEnvironment();
    let first = true;
    const v = createVault(usr, {
      ...base,
      readBundle: async () => {
        if (first) {
          first = false;
          throw new Error('disk gone');
        }
        return base.readBundle();
      },
    });
    expect(await v.startVault()).toEqual({
      kind: 'error',
      error: T.storageUnreachable('disk gone'),
    });
    expect(await base.readBundle()).toBeUndefined(); // no device bundle was made in users mode
  });

  it('unlock of an instance that never started does not read the stored bundle on its own', async () => {
    const base = memoryEnvironment();
    const other = createVault(dev, base);
    await other.startVault();
    await other.setLock(PW, undefined, R);
    const reads: number[] = [];
    const v = createVault(dev, {
      ...base,
      readBundle: async () => {
        reads.push(1);
        return base.readBundle();
      },
    });
    expect(await v.unlock(PW)).toEqual({ kind: 'error', error: T.notStarted });
    expect(reads).toEqual([]);
  });

  it('a head that announces more than memory can hold: unreadable at once, no block is read', async () => {
    const base = memoryEnvironment();
    const reads: string[] = [];
    const v = createVault(dev, {
      ...base,
      readBlob: async (k) => {
        reads.push(k);
        return base.readBlob(k);
      },
    });
    await v.startVault();
    const key = await dataKeyOf(base, dev.prefix);
    const head: BlobHead = { gen: '0123456789abcdef', count: 8192, size: 2 ** 39, chunk: 2 ** 26 };
    const sealed = await sealPiece(dev.prefix, key, 'blobhead:huge', headToBytes(head));
    await base.writeBlob('huge', { v: HEAD_VERSION, iv: sealed.iv, ct: sealed.ct });
    await expect(v.getBytes('huge')).rejects.toThrow(T.slotUnreadable);
    expect(reads).toEqual(['huge']);
  });

  it('userEntry and users on a users instance that has no ring yet', async () => {
    const v = createVault(usr, memoryEnvironment());
    expect(v.userEntry('alice')).toBeUndefined();
    expect(v.users()).toEqual([]);
    await v.startVault();
    expect(v.userEntry('alice')).toBeUndefined();
  });
});

describe('W30 sweepBlobs knows block keys of any index', () => {
  it('an orphan block with a two-digit index is swept, a block of the valid head is kept', async () => {
    const base = memoryEnvironment();
    const v = createVault({ ...dev, blobChunkSize: 16 }, base);
    await v.startVault();
    await v.putBytes('f', bytes(20));
    const kept = [...base.blobs.keys()].filter((k) => k.startsWith('~f#'));
    base.blobs.set('~f#aaaaaaaaaaaaaaaa#12', { iv: new Uint8Array(12), ct: new Uint8Array(20) });
    base.blobs.set('~f#bbbbbbbbbbbbbbbb#105', { iv: new Uint8Array(12), ct: new Uint8Array(20) });
    expect(await v.sweepBlobs()).toEqual({ removed: 2 });
    expect([...base.blobs.keys()].filter((k) => k.startsWith('~f#')).sort()).toEqual(kept.sort());
    expect(await v.getBytes('f')).toEqual(bytes(20));
  });
});
