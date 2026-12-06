// Audit wave 19: a view (bundle/ring) read before a key change is never taken over afterwards;
// every path names a wrong mode / a newer version (reason `configuration`), not "damaged".
import { describe, expect, it } from 'vitest';
import { memoryEnvironment, type VaultEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { DEFAULT_TEXTS, mergeTexts } from '../../src/logic/texts.ts';

const base = { prefix: 'w19', slots: ['a'], minRounds: 1 } as const;
const users = { ...base, mode: 'users' } as const;

/** An environment whose next `readBundle` takes its value at once but delivers it only on `release`. */
function gated(env: VaultEnvironment) {
  let holding = false;
  let release: (() => void) | undefined;
  let reached: (() => void) | undefined;
  const wrapped: VaultEnvironment = {
    ...env,
    readBundle: async () => {
      const value = await env.readBundle();
      if (holding) {
        holding = false;
        await new Promise<void>((r) => {
          release = r;
          reached?.();
        });
      }
      return value;
    },
  };
  return {
    env: wrapped,
    /** Resolves once the next read has taken its value and waits. */
    hold: () => {
      holding = true;
      return new Promise<void>((r) => (reached = r));
    },
    release: () => release?.(),
  };
}

describe('a stale read never becomes the view', () => {
  it('loginUser: an addUser finishing during the read keeps the new ring', async () => {
    const g = gated(memoryEnvironment());
    const v = createVault(users, g.env);
    await v.startVault();
    expect((await v.setupFirstUser('anna', 'anna passphrase', 1)).kind).toBe('open');
    const reached = g.hold();
    const login = v.loginUser('bernd', 'bernd passphrase');
    await reached;
    expect(
      await v.addUser(
        'bernd',
        'bernd passphrase',
        { user: 'anna', passphrase: 'anna passphrase' },
        1,
      ),
    ).toBeUndefined();
    g.release();
    expect(await login).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.ringChanged,
      reason: 'transient',
    });
    expect(v.users()).toEqual(['anna', 'bernd']);
  });

  it('unlock: a setLock finishing during the read keeps the lock in the view', async () => {
    const g = gated(memoryEnvironment());
    const v = createVault(base, g.env);
    expect((await v.startVault()).kind).toBe('open');
    const reached = g.hold();
    const unlocking = v.unlock('abcdefg');
    await reached;
    expect(await v.setLock('abcdefg', undefined, 1)).toBeUndefined();
    g.release();
    expect(await unlocking).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.ringChanged,
      reason: 'transient',
    });
    expect(v.isLockOn()).toBe(true);
  });
});

const configuration = (error: string) => ({ kind: 'error', error, reason: 'configuration' });

describe('wrong mode and newer version on every path', () => {
  it('setupFirstUser / joinWithEntry in users mode over device data: modeMismatch', async () => {
    const env = memoryEnvironment();
    await createVault(base, env).startVault();
    const u = createVault(users, env);
    expect(await u.startVault()).toEqual(configuration(DEFAULT_TEXTS.modeMismatch));
    expect(await u.setupFirstUser('anna', 'anna passphrase', 1)).toEqual(
      configuration(DEFAULT_TEXTS.modeMismatch),
    );
    expect(await u.joinWithEntry('{}', 'x')).toMatchObject({ kind: 'error' });
  });

  it('setupFirstUser after the data was changed to device mode by another tab: modeMismatch', async () => {
    const env = memoryEnvironment();
    const u = createVault(users, env);
    expect((await u.startVault()).kind).toBe('setup');
    await createVault(base, env).startVault(); // another tab wrote a device bundle meanwhile
    expect(await u.setupFirstUser('anna', 'anna passphrase', 1)).toEqual(
      configuration(DEFAULT_TEXTS.modeMismatch),
    );
  });

  it('unlock over a ring written meanwhile: modeMismatch, not keyDamaged', async () => {
    const env = memoryEnvironment();
    const d = createVault(base, env);
    await d.startVault();
    await d.setLock('abcdefg', undefined, 1);
    await d.close();
    expect((await d.startVault()).kind).toBe('locked');
    await env.clearBundle();
    const u = createVault(users, env);
    await u.startVault();
    await u.setupFirstUser('anna', 'anna passphrase', 1);
    expect(await d.unlock('abcdefg')).toEqual(configuration(DEFAULT_TEXTS.modeMismatch));
  });

  it('loginUser over a device bundle written meanwhile: modeMismatch, not keyDamaged', async () => {
    const env = memoryEnvironment();
    const u = createVault(users, env);
    await u.startVault();
    await u.setupFirstUser('anna', 'anna passphrase', 1);
    await u.close();
    await u.startVault();
    await env.clearBundle();
    await createVault(base, env).startVault();
    expect(await u.loginUser('anna', 'anna passphrase')).toEqual(
      configuration(DEFAULT_TEXTS.modeMismatch),
    );
  });

  it('a bundle or ring of a newer version: newerVersion (configuration), never keyDamaged', async () => {
    for (const [mode, marker] of [
      ['device', 'w19-vault-bundle:2'],
      ['users', 'w19-vault-users:2'],
      ['device', 'w19-vault-users:2'],
    ] as const) {
      const env = memoryEnvironment();
      await env.writeBundle({ m: marker, kind: 'device', iv: 'x', ct: 'y' });
      const v = createVault(mode === 'users' ? users : base, env);
      expect(await v.startVault()).toEqual(configuration(DEFAULT_TEXTS.newerVersion));
      if (mode === 'users')
        expect(await v.setupFirstUser('anna', 'anna passphrase', 1)).toEqual(
          configuration(DEFAULT_TEXTS.newerVersion),
        );
    }
  });

  it('a damaged bundle of the own version stays keyDamaged without reason', async () => {
    const env = memoryEnvironment();
    await env.writeBundle({ m: 'w19-vault-bundle:1', kind: 'device', iv: 'x', ct: 'y' });
    expect(await createVault(base, env).startVault()).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.keyDamaged,
    });
    await env.writeBundle({ m: 'w19-vault-bundle:02', kind: 'device', iv: 'x', ct: 'y' });
    expect(await createVault(base, env).startVault()).toEqual({
      kind: 'error',
      error: DEFAULT_TEXTS.keyDamaged,
    });
  });

  it('newerVersion is a text of its own that an override replaces', () => {
    expect(DEFAULT_TEXTS.newerVersion).toBe(
      'The data was saved by a newer version of this package.',
    );
    expect(mergeTexts(DEFAULT_TEXTS, { newerVersion: 'neu' }).newerVersion).toBe('neu');
    expect(mergeTexts(DEFAULT_TEXTS, { newerVersion: undefined as never }).newerVersion).toBe(
      DEFAULT_TEXTS.newerVersion,
    );
  });
});
