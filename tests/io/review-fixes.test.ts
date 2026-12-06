// Review round 2026-12 (src/io/vault.ts): blob writes of two instances, the app lock against a stale
// bundle, listener errors, start anew under the blob lock, close racing opening and reading.
import { describe, expect, it } from 'vitest';
import { blocksFor, headSlot, headToBytes, HEAD_VERSION } from '../../src/logic/blobs.ts';
import { openBundle, seal, type Bundle } from '../../src/logic/vault.ts';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const R = 1000;
const ANNA = 'Annas Passphrase';
const BERND = 'Bernds Passphrase';
const small = { prefix: 'app', slots: ['data'], minRounds: R, blobChunkSize: 4 } as const;
const device = (env: VaultEnvironment, extra: object = {}) =>
  createVault({ ...small, ...extra }, env);
const users = (env: VaultEnvironment) =>
  createVault({ prefix: 'app', slots: ['data'], mode: 'users', minRounds: R }, env);
const fill = (n: number, v: number) => new Uint8Array(n).fill(v);

async function two(env = memoryEnvironment()) {
  const a = device(env);
  const b = device(env);
  await a.startVault();
  await b.startVault();
  return { env, a, b };
}

describe('I1: two instances write or remove the same blob name', () => {
  it('parallel puts leave one complete blob and no stray blocks', async () => {
    for (let round = 0; round < 15; round++) {
      const { env, a, b } = await two();
      const one = fill(40, 1);
      const other = fill(36, 2);
      await Promise.all([a.putBytes('doc', one), b.putBytes('doc', other)]);
      const got = await a.getBytes('doc');
      expect([one, other].some((x) => Buffer.from(x).equals(Buffer.from(got!)))).toBe(true);
      const keys = await env.listBlobKeys();
      expect(keys.length).toBe(1 + (got!.length === 40 ? 10 : 9));
    }
  });

  it('a remove during a put in the other instance leaves nothing half-way', async () => {
    for (let round = 0; round < 24; round++) {
      const { env, a, b } = await two();
      const bytes = fill(40, 3);
      const put = a.putBytes('doc', bytes);
      for (let tick = 0; tick < round % 8; tick++) await new Promise((r) => setImmediate(r));
      const remove = b.removeBytes('doc');
      await Promise.all([put, remove]);
      const got = await a.getBytes('doc'); // never throws: either whole or gone
      if (got === undefined) expect(await env.listBlobKeys()).toEqual([]);
      else expect(Buffer.from(got).equals(Buffer.from(bytes))).toBe(true);
    }
  });

  it('the sweep still runs exclusively against writes of both instances', async () => {
    const { env, a, b } = await two();
    const writes = [a.putBytes('x', fill(40, 1)), b.putBytes('y', fill(40, 2))];
    const sweep = a.sweepBlobs();
    await Promise.all([...writes, sweep]);
    expect(await a.getBytes('x')).toEqual(fill(40, 1));
    expect(await b.getBytes('y')).toEqual(fill(40, 2));
    expect((await env.listBlobKeys()).length).toBe(22);
  });
});

describe('I2/L2: the app lock', () => {
  it('a stale instance does not overwrite the bundle another one changed', async () => {
    const { env, a, b } = await two();
    expect(await a.setLock('first password', undefined, R)).toBeUndefined();
    const stored = await env.readBundle();
    const refusal = await b.setLock('second password', undefined, R);
    expect(refusal).toMatch(/elsewhere|reload/i);
    expect(refusal).toMatch(/app lock/i);
    expect(refusal).not.toMatch(/users/i); // neutral text, not the users-mode one
    expect(await env.readBundle()).toEqual(stored);
    const late = device(env);
    expect((await late.startVault()).kind).toBe('locked');
    expect(await late.unlock('first password')).toEqual({ kind: 'open' });
  });

  it('two changes of one instance at once run one after the other', async () => {
    const { a } = await two();
    const [x, y] = await Promise.all([
      a.setLock('first password', undefined, R),
      a.setLock('second password', 'first password', R),
    ]);
    expect(x).toBeUndefined();
    expect(y).toBeUndefined();
  });

  it('a too short password is refused before anything is touched', async () => {
    const { env, a } = await two();
    const before = await env.readBundle();
    expect(await a.setLock('abc', undefined, R)).toMatch(/at least|short/i);
    expect(await env.readBundle()).toEqual(before);
  });
});

describe('I3: a failing listener', () => {
  it('does not make close() or writeSlot throw', async () => {
    const env = memoryEnvironment();
    const v = device(env);
    await v.startVault();
    v.onError(() => {
      throw new Error('listener bug');
    });
    const second = vi_fn();
    v.onError(second.fn);
    env.write = () => {
      throw new Error('storage full');
    };
    v.writeSlot('data', 'x');
    await expect(v.close()).resolves.toBeUndefined();
    expect(second.calls).toBe(1); // the next listener still heard it
  });
});

function vi_fn() {
  const state = { calls: 0, fn: () => void state.calls++ };
  return state;
}

describe('I4: start anew clears the blobs under the exclusive blob lock', () => {
  it('holds the lock exclusively while the blobs are cleared and waits for a running write', async () => {
    const env = memoryEnvironment();
    let shared = 0;
    let exclusive = 0;
    const seen: string[] = [];
    const wrapped: VaultEnvironment = {
      ...env,
      blobLock: (mode, work) =>
        env.blobLock(mode, async () => {
          if (mode === 'shared') shared++;
          else exclusive++;
          try {
            return await work();
          } finally {
            if (mode === 'shared') shared--;
            else exclusive--;
          }
        }),
      clearBlobs: async () => {
        seen.push(`clear exclusive=${exclusive} shared=${shared}`);
        return env.clearBlobs();
      },
    };
    const v = device(wrapped);
    await v.startVault();
    const put = v.putBytes('doc', fill(40, 1)).catch(() => undefined);
    await v.startAnew();
    await put;
    expect(seen).toEqual(['clear exclusive=1 shared=0']);
  });
});

describe('I5: start vault with pending writes', () => {
  it('stores the waiting slot value instead of dropping it', async () => {
    const env = memoryEnvironment();
    const v = device(env);
    await v.startVault();
    v.writeSlot('data', 'keep me');
    expect((await v.startVault()).kind).toBe('open');
    expect(v.readSlot('data')).toBe('keep me');
    expect(env.raw.has('app-data')).toBe(true);
  });
});

describe('I6: close against opening', () => {
  it('isVaultOpen is false from the call of close on', async () => {
    const v = device(memoryEnvironment());
    await v.startVault();
    v.writeSlot('data', 'x');
    const closed = v.close();
    expect(v.isVaultOpen()).toBe(false);
    await closed;
  });

  it('an unlock still running when close is called does not open the vault again', async () => {
    const env = memoryEnvironment();
    const first = device(env);
    await first.startVault();
    await first.setLock('first password', undefined, R);
    const v = device(env);
    expect((await v.startVault()).kind).toBe('locked');
    const unlocking = v.unlock('first password');
    const closed = v.close();
    const result = await unlocking;
    await closed;
    expect(result === false || (result as { kind: string }).kind === 'error').toBe(true);
    expect(v.isVaultOpen()).toBe(false);
    expect(() => v.readSlot('data')).toThrow(/not open/i);
  });

  it('the same for loginUser (users mode)', async () => {
    const env = memoryEnvironment();
    const first = users(env);
    await first.startVault();
    await first.setupFirstUser('anna', ANNA, R);
    const v = users(env);
    await v.startVault();
    const login = v.loginUser('anna', ANNA);
    const closed = v.close();
    const result = await login;
    await closed;
    expect(result !== false && (result as { kind: string }).kind).toBe('error');
    expect(v.isVaultOpen()).toBe(false);
    expect(v.currentUser()).toBeUndefined();
  });
});

describe('I7: ring changes against close', () => {
  it('a queued change does not run after close, and close waits for the running one', async () => {
    const env = memoryEnvironment();
    const v = users(env);
    await v.startVault();
    await v.setupFirstUser('anna', ANNA, R);
    const by = { user: 'anna', passphrase: ANNA };
    const adding = v.addUser('bernd', BERND, by, R);
    await new Promise((r) => setImmediate(r)); // the first one is under way (opening the key)
    const queued = v.addUser('carl', 'Carls Passphrase', by, R);
    queued.catch(() => undefined);
    await v.close();
    expect(await adding).toBeUndefined(); // finished before close resolved
    await expect(queued).rejects.toThrow(/not open/i);
    const late = users(env);
    await late.startVault();
    expect(late.users()).toEqual(['anna', 'bernd']);
  });
});

describe('I8: reading blobs against close', () => {
  it('getBytesChunks throws at the next step once the instance is closed', async () => {
    const env = memoryEnvironment();
    const v = device(env);
    await v.startVault();
    await v.putBytes('doc', fill(40, 1));
    const it = v.getBytesChunks('doc')[Symbol.asyncIterator]();
    expect((await it.next()).done).toBe(false);
    await v.close();
    await expect(it.next()).rejects.toThrow(/not open/i);
  });

  it('getBytes does not give bytes of a vault closed meanwhile', async () => {
    const env = memoryEnvironment();
    const v = device(env);
    await v.startVault();
    await v.putBytes('doc', fill(40, 1));
    const reading = v.getBytes('doc');
    reading.catch(() => undefined);
    await v.close();
    await expect(reading).rejects.toThrow(/not open/i);
  });
});

describe('L6b: a head that announces an impossible size', () => {
  it('is unreadable, not a RangeError', async () => {
    const env = memoryEnvironment();
    const v = device(env);
    await v.startVault();
    const data = await openBundle('app', await env.deviceKey(), (await env.readBundle()) as Bundle);
    const chunk = 64 * 2 ** 20;
    const size = 2 ** 40;
    const head = { gen: '0123456789abcdef', count: blocksFor(size, chunk), size, chunk };
    const sealed = await seal('app', data!, headSlot('big'), headToBytes(head));
    await env.writeBlob('big', { v: HEAD_VERSION, iv: sealed.iv, ct: sealed.ct });
    const error = await v.getBytes('big').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).not.toBe('RangeError');
    expect((error as Error).message).toBe(v.texts.slotUnreadable);
  });
});

describe('isQuotaError: other browsers', () => {
  it('knows the Firefox name and the legacy codes', async () => {
    const { isQuotaError } = await import('../../src/io/storage.ts');
    expect(isQuotaError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
    expect(isQuotaError({ name: 'Error', code: 22 })).toBe(true);
    expect(isQuotaError({ name: 'Error', code: 1014 })).toBe(true);
    expect(isQuotaError({ name: 'Error', code: 5 })).toBe(false);
  });
});
