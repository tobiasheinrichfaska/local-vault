// Audit wave 20: guards that no test pinned yet. A close()/start anew that runs while unlock/loginUser
// wait for the key changes keeps the instance's view as it was; createRing reports a start anew after
// its write as transient; after alreadySetUp the view is the other tab's ring; a damaged stored ring
// stays damaged for this instance (until start anew); start anew also clears a `configuration` state.
import { describe, expect, it } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';

const base = { prefix: 'w20', slots: ['a'], minRounds: 1 } as const;
const users = { ...base, mode: 'users' } as const;

type Update = VaultEnvironment['updateBundle'];

/** Holds the next `readBundle` (after taking its value) and/or the next `updateBundle` until released. */
function gated(env: VaultEnvironment) {
  let holdRead = false;
  let holdUpdate: 'before' | 'after' | undefined;
  let freeRead: (() => void) | undefined;
  let freeUpdate: (() => void) | undefined;
  let readReached: (() => void) | undefined;
  let updateReached: (() => void) | undefined;
  const wait = (set: (r: () => void) => void, reached: (() => void) | undefined) =>
    new Promise<void>((r) => {
      set(r);
      reached?.();
    });
  const wrapped: VaultEnvironment = {
    ...env,
    readBundle: async () => {
      const value = await env.readBundle();
      if (holdRead) {
        holdRead = false;
        await wait((r) => (freeRead = r), readReached);
      }
      return value;
    },
    updateBundle: (async (update) => {
      const mode = holdUpdate;
      holdUpdate = undefined;
      if (mode === 'before') await wait((r) => (freeUpdate = r), updateReached);
      const result = await env.updateBundle(update);
      if (mode === 'after') await wait((r) => (freeUpdate = r), updateReached);
      return result;
    }) as Update,
  };
  return {
    env: wrapped,
    holdNextRead: () => {
      holdRead = true;
      return new Promise<void>((r) => (readReached = r));
    },
    holdNextUpdate: (mode: 'before' | 'after') => {
      holdUpdate = mode;
      return new Promise<void>((r) => (updateReached = r));
    },
    releaseRead: () => freeRead?.(),
    releaseUpdate: () => freeUpdate?.(),
  };
}

const ticks = () => new Promise<void>((r) => setTimeout(r, 5));
const transient = { kind: 'error', error: DEFAULT_TEXTS.notOpen, reason: 'transient' };

describe('close() while an opening waits for the key changes: the view stays', () => {
  it('unlock: the freshly read bundle is not taken over after close()', async () => {
    const raw = memoryEnvironment();
    const g = gated(raw);
    const v = createVault(base, g.env);
    const other = createVault(base, raw);
    expect((await v.startVault()).kind).toBe('open');
    expect((await other.startVault()).kind).toBe('open');
    expect(await other.setLock('abcdefg', undefined, 1)).toBeUndefined(); // stored: lock; v's view: none
    expect(v.isLockOn()).toBe(false);

    const readReached = g.holdNextRead();
    const unlocking = v.unlock('abcdefg');
    await readReached; // read the locked bundle, waiting
    const updateReached = g.holdNextUpdate('before');
    // a change of this instance under way (it will only be refused: the stored lock is not its own)
    const changing = v.setLock('hijklmn', undefined, 1);
    await updateReached;
    g.releaseRead(); // unlock now waits for the change in keysIdle
    await ticks();
    const closing = v.close(); // counts at once; ends when the change is done
    await ticks();
    g.releaseUpdate();
    expect(await changing).toBe(DEFAULT_TEXTS.lockChangedElsewhere);
    await closing;
    expect(await unlocking).toEqual(transient);
    expect(v.isLockOn()).toBe(false); // the view of before, not the bundle read meanwhile
  });

  it('loginUser: the freshly read ring is not taken over after close()', async () => {
    const raw = memoryEnvironment();
    const g = gated(raw);
    const v = createVault(users, g.env);
    const other = createVault(users, raw);
    expect((await v.startVault()).kind).toBe('setup');
    expect((await v.setupFirstUser('anna', 'anna passphrase', 1)).kind).toBe('open');
    expect((await other.startVault()).kind).toBe('locked');
    expect((await other.loginUser('anna', 'anna passphrase')) as { kind: string }).toEqual({
      kind: 'open',
    });
    expect(
      await other.addUser(
        'carl',
        'carl passphrase',
        { user: 'anna', passphrase: 'anna passphrase' },
        1,
      ),
    ).toBeUndefined();
    expect(v.users()).toEqual(['anna']);

    const readReached = g.holdNextRead();
    const login = v.loginUser('anna', 'anna passphrase'); // (reads the ring with carl, waiting)
    await readReached;
    const updateReached = g.holdNextUpdate('before');
    // a change under way that is only refused: carl exists in the storage
    const changing = v.addUser(
      'carl',
      'carl passphrase',
      { user: 'anna', passphrase: 'anna passphrase' },
      1,
    );
    await updateReached;
    // the other tab adds one more after the login read its ring: the refused change sees the newest
    expect(
      await other.addUser(
        'dora',
        'dora passphrase',
        { user: 'anna', passphrase: 'anna passphrase' },
        1,
      ),
    ).toBeUndefined();
    g.releaseRead();
    await ticks();
    const closing = v.close();
    await ticks();
    g.releaseUpdate();
    expect(await changing).toBe(DEFAULT_TEXTS.userExists);
    await closing;
    expect(await login).toEqual(transient);
    expect(v.users()).toEqual(['anna', 'carl', 'dora']); // not the older ring the login had read
  });
});

describe('createRing', () => {
  it('a start anew after the write: transient, nothing in the view', async () => {
    const g = gated(memoryEnvironment());
    const v = createVault(users, g.env);
    expect((await v.startVault()).kind).toBe('setup');
    const reached = g.holdNextUpdate('after');
    const setup = v.setupFirstUser('anna', 'anna passphrase', 1);
    await reached; // the ring is written
    const anew = v.startAnew();
    g.releaseUpdate();
    expect(await setup).toEqual(transient);
    await anew;
    expect(v.users()).toEqual([]);
  });

  it('alreadySetUp: the view becomes the ring of the other tab', async () => {
    const raw = memoryEnvironment();
    const v = createVault(users, raw);
    const other = createVault(users, raw);
    expect((await v.startVault()).kind).toBe('setup');
    expect((await other.startVault()).kind).toBe('setup');
    expect((await other.setupFirstUser('anna', 'anna passphrase', 1)).kind).toBe('open');
    expect(v.users()).toEqual([]);
    expect(await v.setupFirstUser('carl', 'carl passphrase', 1)).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.alreadySetUp,
    });
    expect(v.users()).toEqual(['anna']);
  });

  it('a stored ring that cannot be read stays damaged for this instance, also if the storage empties', async () => {
    const raw = memoryEnvironment();
    const v = createVault(users, raw);
    expect((await v.startVault()).kind).toBe('setup');
    await raw.writeBundle({ m: 'w20-vault-users:1', kind: 'users', entries: 'x' } as never); // another tab, damaged
    expect(await v.setupFirstUser('anna', 'anna passphrase', 1)).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.keyDamaged,
    });
    await raw.clearBundle();
    expect(await v.setupFirstUser('anna', 'anna passphrase', 1)).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.keyDamaged,
    });
  });
});

describe('startAnew in the state `configuration` (newer version / wrong mode)', () => {
  it('device mode: a newer marker blocks start; startAnew clears it and the next start opens', async () => {
    const env = memoryEnvironment();
    env.write('w20-a', 'old');
    await env.writeBundle({ m: 'w20-vault-bundle:2', kind: 'device', iv: 'x', ct: 'y' });
    const v = createVault(base, env);
    expect(await v.startVault()).toMatchObject({ reason: 'configuration' });
    await v.startAnew();
    expect(env.read('w20-a')).toBeNull();
    expect((await v.startVault()).kind).toBe('open');
    v.writeSlot('a', 'new');
    await v.close();
    expect((await v.startVault()).kind).toBe('open');
    expect(v.readSlot('a')).toBe('new');
  });

  it('users mode: a newer ring blocks setup; startAnew clears it and setup works', async () => {
    const env = memoryEnvironment();
    await env.writeBundle({ m: 'w20-vault-users:2', kind: 'users', entries: [] });
    const v = createVault(users, env);
    expect(await v.startVault()).toMatchObject({ reason: 'configuration' });
    await v.startAnew();
    expect((await v.startVault()).kind).toBe('setup');
    expect((await v.setupFirstUser('anna', 'anna passphrase', 1)).kind).toBe('open');
  });

  it('the wrong mode: startAnew of the other mode clears the foreign bundle', async () => {
    const env = memoryEnvironment();
    await createVault(base, env).startVault();
    const u = createVault(users, env);
    expect(await u.startVault()).toMatchObject({ reason: 'configuration' });
    await u.startAnew();
    expect((await u.startVault()).kind).toBe('setup');
  });
});
