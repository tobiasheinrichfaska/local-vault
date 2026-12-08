// Audit wave 26: a close() during the first ring's storage step stops it (nothing written), so the
// `notOpen`/transient answer is true and a retry (`startVault`) finds `setup`, not a ring.
import { describe, expect, it, vi } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { chunkKey } from '../../src/logic/blobs.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

const users = { prefix: 'w26', slots: ['s'], minRounds: 1000, mode: 'users' } as const;
const R = 1000;

function closingEnv(onUpdate: () => void) {
  const env = memoryEnvironment();
  const update = env.updateBundle.bind(env);
  env.updateBundle = (fn) => {
    onUpdate();
    return update(fn);
  };
  return env;
}

describe('close() while the first ring is created', () => {
  it('setupFirstUser: nothing is written, retry gives setup', async () => {
    let v!: ReturnType<typeof createVault>;
    const env = closingEnv(() => void v.close());
    v = createVault(users, env);
    await v.startVault();
    const r = await v.setupFirstUser('alice', 'secret1', R);
    expect(r).toEqual({ kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' });
    expect(await env.readBundle()).toBeUndefined();
    expect((await v.startVault()).kind).toBe('setup');
  });

  it('joinWithEntry: nothing is written either', async () => {
    const src = createVault(users, memoryEnvironment());
    await src.startVault();
    await src.setupFirstUser('alice', 'secret1', R);
    const text = src.userEntry('alice')!;
    let v!: ReturnType<typeof createVault>;
    const env = closingEnv(() => void v.close());
    v = createVault(users, env);
    await v.startVault();
    const r = await v.joinWithEntry(text, 'secret1');
    expect(r).toEqual({ kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' });
    expect(await env.readBundle()).toBeUndefined();
  });
});

// The check BEFORE the storage step: a close() that comes in while the entry is derived (PBKDF2, before
// `updateBundle` is called at all) must stop the write, not only the check inside the step.
describe('close() before the storage step of the first ring', () => {
  const counting = () => {
    const env = memoryEnvironment();
    const calls: string[] = [];
    const update = env.updateBundle.bind(env);
    env.updateBundle = (fn) => {
      calls.push('updateBundle');
      return update(fn);
    };
    return { env, calls };
  };
  /** Runs `close()` the moment the key derivation of the entry starts. */
  const closeDuringDerivation = (close: () => Promise<void>) => {
    const derive = crypto.subtle.deriveKey.bind(crypto.subtle);
    let closed: Promise<void> | undefined;
    const spy = vi.spyOn(crypto.subtle, 'deriveKey').mockImplementation(((...a: unknown[]) => {
      closed ??= close();
      return (derive as (...x: unknown[]) => Promise<CryptoKey>)(...a);
    }) as never);
    return { spy, done: () => closed };
  };

  it('setupFirstUser: updateBundle is never called, nothing stored, retry gives setup', async () => {
    const { env, calls } = counting();
    const v = createVault(users, env);
    await v.startVault();
    const hook = closeDuringDerivation(() => v.close());
    try {
      const r = await v.setupFirstUser('alice', 'secret1', R);
      expect(r).toEqual({ kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' });
    } finally {
      hook.spy.mockRestore();
    }
    expect(hook.done()).toBeDefined();
    await hook.done();
    expect(calls).toEqual([]);
    expect(await env.readBundle()).toBeUndefined();
    expect((await v.startVault()).kind).toBe('setup');
  });

  it('joinWithEntry: updateBundle is never called, nothing stored', async () => {
    const src = createVault(users, memoryEnvironment());
    await src.startVault();
    await src.setupFirstUser('alice', 'secret1', R);
    const text = src.userEntry('alice')!;
    const { env, calls } = counting();
    const v = createVault(users, env);
    await v.startVault();
    const hook = closeDuringDerivation(() => v.close());
    try {
      const r = await v.joinWithEntry(text, 'secret1');
      expect(r).toEqual({ kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' });
    } finally {
      hook.spy.mockRestore();
    }
    expect(hook.done()).toBeDefined();
    await hook.done();
    expect(calls).toEqual([]);
    expect(await env.readBundle()).toBeUndefined();
    expect((await v.startVault()).kind).toBe('setup');
  });
});

describe('sweepBlobs keeps the blocks of a head it cannot read at all', () => {
  it('a name is listed but readBlob finds no record: its blocks stay', async () => {
    const mem = memoryEnvironment();
    const env = Object.create(mem) as typeof mem;
    const v = createVault({ prefix: 'w26', slots: [], minRounds: R }, env);
    await v.startVault();
    const junk = { iv: new Uint8Array(12), ct: new Uint8Array(20) };
    const gen = '0123456789abcdef';
    await mem.writeBlob('ghost', junk);
    await mem.writeBlob(chunkKey('ghost', gen, 0), junk);
    await mem.writeBlob(chunkKey('lost', gen, 0), junk); // no name at all: a real leftover
    const read = mem.readBlob.bind(mem);
    env.readBlob = async (k) => (k === 'ghost' ? undefined : read(k));
    expect(await v.sweepBlobs()).toEqual({ removed: 1 });
    expect(await mem.listBlobKeys('~')).toEqual([chunkKey('ghost', gen, 0)]);
  });
});
