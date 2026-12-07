// Audit wave 30 (mutation audit round Y): the browser environment's database connection (late
// connection, version change, error paths, close in finally) and the memory environment's listings.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  StorageUnavailableError,
  browserEnvironment,
  memoryEnvironment,
} from '../../src/io/environment.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type FakeRequest = {
  result?: unknown;
  error?: unknown;
  onblocked?: () => void;
  onupgradeneeded?: () => void;
  onsuccess?: () => void;
  onerror?: () => void;
};

/** An `indexedDB` whose open request the test drives by hand. */
function stubOpen(): FakeRequest {
  const request: FakeRequest = {};
  vi.stubGlobal('indexedDB', { open: () => request });
  return request;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('W30 environment: the open request', () => {
  it('a connection that arrives after "blocked" is closed at once, and the caller got the blocked error', async () => {
    const request = stubOpen();
    const env = browserEnvironment('w30a');
    const pending = env.readBundle();
    const failure = pending.then(
      () => undefined,
      (e: unknown) => e,
    );
    request.onblocked!();
    const db = { close: vi.fn(), onversionchange: null as null | (() => void) };
    request.result = db;
    request.onsuccess!();
    expect(((await failure) as Error).message).toBe(DEFAULT_TEXTS.vaultBlocked);
    expect(db.close).toHaveBeenCalledTimes(1);
    expect(db.onversionchange).toBeNull(); // a refused connection gets no handler
  });

  it('a connection that opens in time closes itself when a newer page asks for an upgrade', async () => {
    const request = stubOpen();
    const env = browserEnvironment('w30b');
    const pending = env.readBundle();
    const db = {
      close: vi.fn(),
      onversionchange: null as null | (() => void),
      transaction: () => {
        throw new Error('stop here');
      },
    };
    request.result = db;
    request.onsuccess!();
    await expect(pending).rejects.toThrow('stop here');
    expect(typeof db.onversionchange).toBe('function');
    db.close.mockClear();
    db.onversionchange!();
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it('an open error is passed on as it is, and settles the call', async () => {
    const request = stubOpen();
    const env = browserEnvironment('w30c');
    const failure = env.readBundle().then(
      () => undefined,
      (e: unknown) => e,
    );
    const boom = new Error('open failed');
    request.error = boom;
    request.onerror!();
    expect(await failure).toBe(boom);
  });

  it('an open error without a reason is the storage-unavailable error', async () => {
    const request = stubOpen();
    const env = browserEnvironment('w30d');
    const failure = env.readBundle().then(
      () => undefined,
      (e: unknown) => e,
    );
    request.error = null;
    request.onerror!();
    const error = await failure;
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect((error as Error).message).toBe(DEFAULT_TEXTS.indexedDbUnavailable);
  });
});

describe('W30 environment: no connection is left open', () => {
  it('every call closes its connection, after success and after a failing transaction', async () => {
    const close = vi.spyOn(IDBDatabase.prototype, 'close');
    const env = browserEnvironment('w30e');
    await env.readBundle();
    expect(close).toHaveBeenCalledTimes(1);
    close.mockClear();
    // a value the structured clone refuses: the transaction fails, the connection must still go
    await expect(env.writeBundle((() => 1) as never)).rejects.toBeDefined();
    expect(close).toHaveBeenCalledTimes(1);
    await tick();
  });
});

describe('W30 environment: memory listings and signal', () => {
  const rec = { iv: new Uint8Array([1]), ct: new Uint8Array([2]) };

  it('listBlobHeads is sorted by name and leaves out the block keys', async () => {
    const env = memoryEnvironment();
    for (const k of ['b', 'a', '~a#0000000000000001#0', 'c', '~z#x#1']) await env.writeBlob(k, rec);
    expect((await env.listBlobHeads()).map((h) => h.name)).toEqual(['a', 'b', 'c']);
  });

  it('listBlobKeys is sorted and filtered by prefix', async () => {
    const env = memoryEnvironment();
    for (const k of ['b1', 'a', 'b0', 'c']) await env.writeBlob(k, rec);
    expect(await env.listBlobKeys()).toEqual(['a', 'b0', 'b1', 'c']);
    expect(await env.listBlobKeys('b')).toEqual(['b0', 'b1']);
  });

  it('an unsubscribed listener hears nothing more', async () => {
    const env = memoryEnvironment();
    const heard: string[] = [];
    const stop = env.signal.subscribe((m) => heard.push(m));
    env.signal.post('one');
    await tick();
    stop();
    env.signal.post('two');
    await tick();
    expect(heard).toEqual(['one']);
  });
});

describe('W30 environment: more', () => {
  const rec = { iv: new Uint8Array([1]), ct: new Uint8Array([2]) };
  const shuffled = (n: number) =>
    Array.from({ length: n }, (_, i) => `n${String((i * 7) % n).padStart(3, '0')}`);

  it('memory listBlobHeads sorts many names, whatever order they were stored in', async () => {
    const env = memoryEnvironment();
    const names = shuffled(31);
    for (const k of names) await env.writeBlob(k, rec);
    expect((await env.listBlobHeads()).map((h) => h.name)).toEqual([...names].sort());
  });

  it('the name lock of the memory environment: a late caller waits for the one before it, also after an earlier one finished', async () => {
    const env = memoryEnvironment();
    let active = 0;
    let most = 0;
    const hold = deferred();
    const job = (wait?: Promise<void>) => async () => {
      active++;
      most = Math.max(most, active);
      await (wait ?? tick());
      active--;
    };
    const a = env.nameLock('n', job());
    const b = env.nameLock('n', job(hold.promise));
    await a; // the first one has finished while the second is still held
    await tick();
    const c = env.nameLock('n', job());
    await tick();
    await tick();
    hold.resolve();
    await Promise.all([b, c]);
    expect(most).toBe(1);
  });

  it('a message of the channel that is not a text is not passed on', async () => {
    const env = browserEnvironment('w30sig');
    const heard: unknown[] = [];
    const stop = env.signal!.subscribe((m) => heard.push(m));
    const other = new BroadcastChannel('w30sig-vault');
    other.postMessage({ not: 'a text' });
    other.postMessage(5);
    other.postMessage('a text');
    await new Promise((r) => setTimeout(r, 50));
    other.close();
    stop();
    expect(heard).toEqual(['a text']);
  });

  it('writeBlob keeps only iv and ct of an old-format record', async () => {
    const env = browserEnvironment('w30strip');
    await env.writeBlob('k', { ...rec, junk: 1 } as never);
    expect(await env.readBlob('k')).toEqual(rec);
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
