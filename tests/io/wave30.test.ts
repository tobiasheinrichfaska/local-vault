// Audit wave 30 (mutation audit round Y): the opening and change paths of the vault instance whose
// refusals or announcements no test pinned down. Races are made by hooks on the environment.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS, DEFAULT_TEXTS as T } from '../../src/logic/texts.ts';
import { MAX_ROUNDS } from '../../src/logic/vault.ts';

const R = 1000;
const ALICE = 'alice-secret';
const BOB = 'bob-secret1';
const PW = 'lock-secret1';
const dev = { prefix: 'w30', slots: ['s'], minRounds: R } as const;
const usr = { ...dev, mode: 'users' } as const;

afterEach(() => vi.restoreAllMocks());

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** The environment with hooks around the key update and the blob writes. */
function hooked(base: ReturnType<typeof memoryEnvironment>) {
  const h = {
    beforeUpdate: undefined as undefined | (() => Promise<void>),
    afterUpdate: undefined as undefined | (() => Promise<void>),
    beforeWriteBlob: undefined as undefined | (() => Promise<void>),
    cleared: 0,
  };
  const env: VaultEnvironment = {
    ...base,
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
    writeBlob: async (k, r) => {
      const before = h.beforeWriteBlob;
      h.beforeWriteBlob = undefined;
      if (before) await before();
      return base.writeBlob(k, r);
    },
    clearBlobs: async () => {
      h.cleared++;
      return base.clearBlobs();
    },
  };
  return { env, h, base };
}

async function usersAlice() {
  const base = memoryEnvironment();
  const hk = hooked(base);
  const v = createVault(usr, hk.env);
  await v.startVault();
  expect((await v.setupFirstUser('alice', ALICE, R)).kind).toBe('open');
  return { ...hk, v };
}

describe('W30 addUser: the voucher must still be the one whose entry was used', () => {
  it('a ring whose voucher entry changed only in `iv`, or only in `ct`, answers ringChanged', async () => {
    for (const field of ['iv', 'ct'] as const) {
      const { base, h, v } = await usersAlice();
      const hold = deferred();
      const entered = deferred();
      h.beforeUpdate = async () => {
        entered.resolve();
        await hold.promise;
      };
      const added = v.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R);
      await entered.promise;
      const ring = (await base.readBundle()) as { entries: Record<string, string>[] };
      const e = ring.entries[0]!;
      // the same length, another value (the entry stays well formed, so only the comparison can tell)
      const other = e[field]!.slice(0, -1) + (e[field]!.endsWith('A') ? 'B' : 'A');
      await base.writeBundle({ ...ring, entries: [{ ...e, [field]: other }] } as never);
      hold.resolve();
      expect(await added).toBe(T.ringChanged);
      const after = (await base.readBundle()) as { entries: unknown[] };
      expect(after.entries).toHaveLength(1); // nobody was added
    }
  });

  it('an unchanged voucher entry adds the user', async () => {
    const { v } = await usersAlice();
    expect(await v.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R)).toBeUndefined();
  });
});

describe('W30 onError: unsubscribe', () => {
  it('an unsubscribed listener hears no more errors, the others still do', async () => {
    const v = createVault(dev, memoryEnvironment());
    await v.startVault();
    const gone: string[] = [];
    const kept: string[] = [];
    const stop = v.onError((e) => gone.push(e));
    v.onError((e) => kept.push(e));
    v.writeSlot('s', 'lone \ud800 surrogate');
    await v.saved();
    expect(gone).toHaveLength(1);
    stop();
    v.writeSlot('s', 'lone \ud800 again');
    await v.saved();
    expect(gone).toHaveLength(1);
    expect(kept).toHaveLength(2);
  });
});

describe('W30 startAnew waits for blob writes in flight', () => {
  it('even where the environment lock does not exclude (no mutual exclusion of its own)', async () => {
    const base = memoryEnvironment();
    const { env, h } = hooked(base);
    // an environment lock that holds nothing: only the instance's own bookkeeping can order the two
    env.blobLock = (_mode, work) => work();
    const v = createVault(dev, env);
    await v.startVault();
    const hold = deferred();
    const entered = deferred();
    h.beforeWriteBlob = async () => {
      entered.resolve();
      await hold.promise;
    };
    const put = v.putBytes('b', new Uint8Array([1, 2, 3]));
    await entered.promise;
    const anew = v.startAnew();
    await tick();
    await tick();
    expect(h.cleared).toBe(0); // the write is still on its way: nothing is cleared under it
    hold.resolve();
    await put.catch(() => undefined);
    await anew;
    expect(h.cleared).toBe(1);
    expect(base.blobs.size).toBe(0);
  });
});

describe('W30 unlock and loginUser: the stored keys are gone', () => {
  it('unlock answers notStarted (no "damaged" key text)', async () => {
    const base = memoryEnvironment();
    const v = createVault(dev, base);
    await v.startVault();
    expect(await v.setLock(PW, undefined, R)).toBeUndefined();
    await v.close();
    expect((await v.startVault()).kind).toBe('locked');
    await base.clearBundle();
    expect(await v.unlock(PW)).toEqual({ kind: 'error', error: T.notStarted });
  });

  it('loginUser answers notStarted', async () => {
    const { base, v } = await usersAlice();
    await v.close();
    expect((await v.startVault()).kind).toBe('locked');
    await base.clearBundle();
    expect(await v.loginUser('alice', ALICE)).toEqual({ kind: 'error', error: T.notStarted });
  });

  it('loginUser before startVault answers notStarted although a ring is stored (wave 32)', async () => {
    const { base } = await usersAlice();
    const other = createVault(usr, base);
    expect(await other.loginUser('alice', ALICE)).toEqual({ kind: 'error', error: T.notStarted });
    expect(other.isVaultOpen()).toBe(false);
  });
});

describe('W30 rounds are refused with their own text', () => {
  it('setupFirstUser: a round count out of range, nothing is stored', async () => {
    for (const rounds of [R - 1, MAX_ROUNDS + 1, 1.5, Number.NaN]) {
      const base = memoryEnvironment();
      const v = createVault(usr, base);
      await v.startVault();
      expect(await v.setupFirstUser('alice', ALICE, rounds)).toEqual({
        kind: 'error',
        error: DEFAULT_TEXTS.invalidRounds(R, MAX_ROUNDS),
      });
      expect(await base.readBundle()).toBeUndefined();
    }
  });

  it('addUser: a round count out of range answers its text and adds nobody', async () => {
    const { v } = await usersAlice();
    expect(await v.addUser('bob', BOB, { user: 'alice', passphrase: ALICE }, R - 1)).toBe(
      DEFAULT_TEXTS.invalidRounds(R, MAX_ROUNDS),
    );
    expect(v.currentUser()).toBe('alice');
  });
});

describe('W30 onExternalChange: the channel is released with the last listener', () => {
  it('subscribes once, releases when the last listener leaves, subscribes again for a new one', async () => {
    const base = memoryEnvironment();
    let subscribed = 0;
    let released = 0;
    const env: VaultEnvironment = {
      ...base,
      signal: {
        post: (m) => base.signal.post(m),
        subscribe: (l) => {
          subscribed++;
          const stop = base.signal.subscribe(l);
          return () => {
            released++;
            stop();
          };
        },
      },
    };
    const v = createVault(dev, env);
    const a = v.onExternalChange(() => undefined);
    const b = v.onExternalChange(() => undefined);
    expect(subscribed).toBe(1);
    a();
    expect(released).toBe(0); // one listener is still there
    b();
    expect(released).toBe(1);
    const c = v.onExternalChange(() => undefined);
    expect(subscribed).toBe(2);
    c();
    expect(released).toBe(2);
  });
});

describe('W30 createRing: a ring written while a start anew ran is announced', () => {
  const messages = (base: ReturnType<typeof memoryEnvironment>) => {
    const kinds: string[] = [];
    base.signal.subscribe((m) => kinds.push((JSON.parse(m) as { kind: string }).kind));
    return kinds;
  };

  it('written: announced as `keys` although the opening answers notOpen', async () => {
    const base = memoryEnvironment();
    const { env, h } = hooked(base);
    const v = createVault(usr, env);
    expect((await v.startVault()).kind).toBe('setup');
    const kinds = messages(base);
    h.afterUpdate = async () => {
      void v.startAnew(); // the start anew begins right after the ring went to the storage
    };
    const r = await v.setupFirstUser('alice', ALICE, R);
    expect(r).toEqual({ kind: 'error', error: T.notOpen, reason: 'transient' });
    await tick();
    await tick();
    expect(kinds).toContain('keys');
  });

  it('not written (a ring was stored first): nothing is announced as `keys` by this call', async () => {
    const base = memoryEnvironment();
    const { env, h } = hooked(base);
    const v = createVault(usr, env);
    expect((await v.startVault()).kind).toBe('setup');
    const other = createVault(usr, base);
    await other.startVault();
    expect((await other.setupFirstUser('carol', 'carol-secret1', R)).kind).toBe('open');
    await tick();
    const kinds = messages(base);
    h.afterUpdate = async () => {
      void v.startAnew();
    };
    const r = await v.setupFirstUser('alice', ALICE, R);
    expect(r).toEqual({ kind: 'error', error: T.notOpen, reason: 'transient' });
    await tick();
    await tick();
    expect(kinds).not.toContain('keys');
  });
});
