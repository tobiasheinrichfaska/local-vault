// Audit wave 4: reads that meet a write of another tab, lock fallbacks, subscribe failures,
// reads that outlive a close, and an unlock/login over unsaved slot values.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  browserEnvironment,
  memoryEnvironment,
  type VaultEnvironment,
} from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

const ls = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
  },
});

const R = 1000;
const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const cfg = { prefix: 'w4', slots: ['data'], minRounds: R, blobChunkSize: 4 } as const;

afterEach(() => vi.unstubAllGlobals());

/** The environment as another tab sees it: `hook` runs once before the next block read. */
function spied(env: VaultEnvironment) {
  const state: {
    hook?: (() => Promise<void>) | undefined;
    keys?: (() => Promise<void>) | undefined;
  } = {};
  const wrapped: VaultEnvironment = {
    ...env,
    readBlob: async (k) => {
      if (state.hook && k.startsWith('~')) {
        const h = state.hook;
        state.hook = undefined;
        await h();
      }
      return env.readBlob(k);
    },
    listBlobKeys: async (p) => {
      const result = await env.listBlobKeys(p);
      if (state.keys) {
        const h = state.keys;
        state.keys = undefined;
        await h();
      }
      return result;
    },
    listBlobHeads: async () => {
      const result = await env.listBlobHeads();
      if (state.keys) {
        const h = state.keys;
        state.keys = undefined;
        await h();
      }
      return result;
    },
  };
  return { wrapped, state };
}

async function twoTabs() {
  const env = memoryEnvironment();
  const writer = createVault(cfg, env);
  await writer.startVault();
  const spy = spied(env);
  const reader = createVault(cfg, spy.wrapped);
  await reader.startVault();
  return { env, writer, reader, spy };
}

describe('E1: a read that meets a write of another tab', () => {
  it('getBytes returns the new content instead of "unreadable"', async () => {
    const { writer, reader, spy } = await twoTabs();
    await writer.putBytes('f', bytes(8, 1));
    spy.state.hook = () => writer.putBytes('f', bytes(8, 2));
    expect(await reader.getBytes('f')).toEqual(bytes(8, 2));
  });

  it('getBytesChunks starting its read meets the write: gives the new content', async () => {
    const { writer, reader, spy } = await twoTabs();
    await writer.putBytes('f', bytes(8, 1));
    spy.state.hook = () => writer.putBytes('f', bytes(8, 2));
    const parts: number[] = [];
    for await (const p of reader.getBytesChunks('f')) parts.push(...p);
    expect(parts).toEqual(Array.from(bytes(8, 2)));
  });

  it('a block that is really gone still throws unreadable', async () => {
    const { env, reader } = await twoTabs();
    await reader.putBytes('f', bytes(8, 1));
    const key = [...env.blobs.keys()].find((k) => k.startsWith('~'))!;
    env.blobs.delete(key);
    await expect(reader.getBytes('f')).rejects.toThrow(DEFAULT_TEXTS.slotUnreadable);
  });
});

describe('E8: listing outlives a close', () => {
  it('listBytes rejects with the not-open error', async () => {
    const { reader, spy } = await twoTabs();
    await reader.putBytes('f', bytes(2, 1));
    spy.state.keys = () => reader.close();
    await expect(reader.listBytes()).rejects.toThrow(DEFAULT_TEXTS.notOpen);
  });

  it('listBytesInfo rejects with the not-open error', async () => {
    const { reader, spy } = await twoTabs();
    await reader.putBytes('f', bytes(2, 1));
    spy.state.keys = () => reader.close();
    await expect(reader.listBytesInfo()).rejects.toThrow(DEFAULT_TEXTS.notOpen);
  });
});

describe('E2: Web Locks that refuse before the work ran', () => {
  it('falls back to the in-page lock; a failing work is not swallowed or run twice', async () => {
    vi.stubGlobal('navigator', {
      locks: { request: () => Promise.reject(new Error('SecurityError')) },
    });
    const env = browserEnvironment('lockfail');
    let ran = 0;
    expect(
      await env.blobLock!('shared', async () => {
        ran++;
        return 'ok';
      }),
    ).toBe('ok');
    expect(await env.nameLock!('n', async () => 'named')).toBe('named');
    expect(ran).toBe(1);
  });

  it('an error of the work itself comes through, once', async () => {
    let ran = 0;
    vi.stubGlobal('navigator', {
      locks: {
        request: (_n: string, _o: unknown, work: () => Promise<unknown>) => work(),
      },
    });
    const env = browserEnvironment('lockwork');
    await expect(
      env.nameLock!('n', async () => {
        ran++;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(ran).toBe(1);
  });
});

describe('E3: a BroadcastChannel that cannot be made', () => {
  it('subscribe gives a no-op unsubscribe instead of throwing', () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new Error('SecurityError');
        }
      },
    );
    const env = browserEnvironment('bcfail');
    let off: () => void = () => undefined;
    expect(() => (off = env.signal!.subscribe(() => undefined))).not.toThrow();
    expect(() => off()).not.toThrow();
  });

  it('onExternalChange does not keep a listener when subscribing throws', async () => {
    const env = memoryEnvironment();
    let tries = 0;
    const failing: VaultEnvironment = {
      ...env,
      signal: {
        post: env.signal.post,
        subscribe: (l) => {
          if (tries++ === 0) throw new Error('no channel');
          return env.signal.subscribe(l);
        },
      },
    };
    const vault = createVault(cfg, failing);
    await vault.startVault();
    try {
      vault.onExternalChange(() => undefined);
    } catch {
      // either way, nothing may stay registered
    }
    const heard: unknown[] = [];
    vault.onExternalChange((c) => heard.push(c));
    const other = createVault(cfg, env);
    await other.startVault();
    await other.startAnew();
    await new Promise((r) => setTimeout(r, 30));
    expect(heard).toEqual([{ kind: 'startAnew' }]);
  });
});

describe('E5: fallback locks are shared per prefix', () => {
  it('two environments of one prefix exclude each other without Web Locks', async () => {
    vi.stubGlobal('navigator', {});
    const a = browserEnvironment('shared');
    const b = browserEnvironment('shared');
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = a.blobLock!('exclusive', async () => {
      order.push('a-start');
      await gate;
      order.push('a-end');
    });
    await new Promise((r) => setTimeout(r, 5));
    const second = b.blobLock!('shared', async () => void order.push('b'));
    await new Promise((r) => setTimeout(r, 5));
    expect(order).toEqual(['a-start']);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['a-start', 'a-end', 'b']);
  });
});

describe('K3: opening again over an open vault keeps unsaved slot values', () => {
  it('loginUser (users mode)', async () => {
    const env = memoryEnvironment();
    const v = createVault({ ...cfg, mode: 'users' }, env);
    await v.startVault();
    await v.setupFirstUser('anna', 'Annas Passphrase', R);
    expect(v.writeSlot('data', 'kept')).toBeUndefined();
    const result = await v.loginUser('anna', 'Annas Passphrase');
    expect(result).toMatchObject({ kind: 'open' });
    expect(v.readSlot('data')).toBe('kept');
  });

  it('unlock (device mode with app lock)', async () => {
    const env = memoryEnvironment();
    const v = createVault(cfg, env);
    await v.startVault();
    await v.setLock('abcdef');
    await v.unlock('abcdef');
    v.writeSlot('data', 'kept');
    const result = await v.unlock('abcdef');
    expect(result).toMatchObject({ kind: 'open' });
    expect(v.readSlot('data')).toBe('kept');
  });

  it('a storage that fails while opening gives storageUnreachable, not a throw', async () => {
    const env = memoryEnvironment();
    const v = createVault({ ...cfg, mode: 'users' }, env);
    await v.startVault();
    await v.setupFirstUser('anna', 'Annas Passphrase', R);
    await v.close();
    await v.startVault();
    const broken: VaultEnvironment = {
      ...env,
      read: () => {
        throw new Error('disk gone');
      },
    };
    const w = createVault({ ...cfg, mode: 'users' }, broken);
    await w.startVault();
    const result = await w.loginUser('anna', 'Annas Passphrase');
    expect(result).toMatchObject({ kind: 'error' });
  });
});
