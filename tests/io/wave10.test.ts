// Audit wave 10: (1) openings run one after the other, a slot value is never accepted and then lost;
// (2) the same for unlock/loginUser on an open vault; (3) addUser does not hand a dead data key on
// after a start anew; (4) putBytes refuses anything but bytes before it writes.
import { describe, expect, it } from 'vitest';
import { DEFAULT_TEXTS } from '../../src/logic/texts.ts';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cfg = { prefix: 'w10', slots: ['data'], minRounds: 1000 } as const;
const ucfg = { ...cfg, mode: 'users' } as const;

/** Tries a write: undefined = accepted, otherwise the refusal (a returned or thrown text). */
const tryWrite = (v: ReturnType<typeof createVault>, value: string) => {
  try {
    return v.writeSlot('data', value);
  } catch (error) {
    return (error as Error).message;
  }
};

describe('openings are serialised', () => {
  it('two startVault in flight: an accepted write is stored, never dropped', async () => {
    const env = memoryEnvironment();
    const v = createVault(cfg, env);
    const a = v.startVault();
    const b = v.startVault();
    await a;
    const refusal = tryWrite(v, 'accepted');
    await b;
    await v.saved();
    const again = createVault(cfg, env);
    await again.startVault();
    if (refusal === undefined) expect(again.readSlot('data')).toBe('accepted');
  });

  it('unlock on an open vault: a write during the reading is refused or kept, never lost', async () => {
    const base = memoryEnvironment();
    const v0 = createVault(cfg, base);
    await v0.startVault();
    await v0.setLock('secret1');
    await v0.close();
    let hook: (() => void) | undefined;
    const env = {
      ...base,
      read: (n: string) => {
        const r = base.read(n);
        hook?.();
        return r;
      },
    };
    const v = createVault(cfg, env);
    await v.startVault();
    await v.unlock('secret1');
    v.writeSlot('data', 'old');
    await v.saved();
    let refusal: string | undefined = 'unset';
    hook = () => {
      hook = undefined;
      queueMicrotask(() => (refusal = tryWrite(v, 'accepted')));
    };
    await v.unlock('secret1'); // a double submit
    await pause(20);
    await v.saved();
    expect(refusal).not.toBe('unset');
    const again = createVault(cfg, base);
    await again.startVault();
    await again.unlock('secret1');
    if (refusal === undefined) {
      expect(v.readSlot('data')).toBe('accepted');
      expect(again.readSlot('data')).toBe('accepted');
    } else expect(again.readSlot('data')).toBe('old');
  });

  it('loginUser on an open vault: a write during the reading is refused or kept, never lost', async () => {
    const base = memoryEnvironment();
    let hook: (() => void) | undefined;
    const env = {
      ...base,
      read: (n: string) => {
        const r = base.read(n);
        hook?.();
        return r;
      },
    };
    const v = createVault(ucfg, env);
    await v.startVault();
    await v.setupFirstUser('alice', 'passphrase1', 1000);
    v.writeSlot('data', 'old');
    await v.saved();
    let refusal: string | undefined = 'unset';
    hook = () => {
      hook = undefined;
      queueMicrotask(() => (refusal = tryWrite(v, 'accepted')));
    };
    await v.loginUser('alice', 'passphrase1');
    await pause(20);
    await v.saved();
    expect(refusal).not.toBe('unset');
    const again = createVault(ucfg, base);
    await again.startVault();
    await again.loginUser('alice', 'passphrase1');
    expect(again.readSlot('data')).toBe(refusal === undefined ? 'accepted' : 'old');
    if (refusal === undefined) expect(v.readSlot('data')).toBe('accepted');
  });
});

describe('addUser after start anew and a new setup', () => {
  it('refuses instead of wrapping the dead data key into the new ring', async () => {
    const base = memoryEnvironment();
    let calls = 0;
    let release!: () => void;
    const env = {
      ...base,
      updateBundle: async (...a: Parameters<typeof base.updateBundle>) => {
        if (++calls === 2) await new Promise<void>((r) => (release = r));
        return base.updateBundle(...a);
      },
    };
    const v = createVault(ucfg, env);
    await v.startVault();
    await v.setupFirstUser('alice', 'passphrase1', 1000);
    const add = v.addUser('bob', 'bobpass12', { user: 'alice', passphrase: 'passphrase1' }, 1000);
    await pause(50);
    await v.startAnew();
    // the openings wait for the change that is still on its way
    const again = (async () => {
      await v.startVault();
      await v.setupFirstUser('alice', 'newpass12', 1000);
    })();
    await pause(30);
    release();
    await again;
    // The openings wait for the change on its way (`keysIdle`), so the new setup writes its ring only
    // after the add has run. By then "start anew" has removed the stored bundle: the add finds nothing
    // stored and is refused with `notStarted` (never `ringChanged`, which needs a ring of another
    // setup to be there already). Either way the dead data key is never wrapped into the new ring.
    expect(await add).toBe(DEFAULT_TEXTS.notStarted);
    expect(v.users()).toEqual(['alice']);
    const w = createVault(ucfg, base);
    await w.startVault();
    expect(await w.loginUser('bob', 'bobpass12')).toBe(false);
  });
});

describe('putBytes input type', () => {
  for (const [label, bad] of [
    ['ArrayBuffer', new ArrayBuffer(40)],
    ['string', 'hello'],
    ['Uint16Array', new Uint16Array(40)],
  ] as const) {
    it(`${label} is refused and the old blob stays`, async () => {
      const v = createVault({ prefix: 'w10', slots: [], blobChunkSize: 16 }, memoryEnvironment());
      await v.startVault();
      await v.putBytes('x', new Uint8Array(40).fill(7));
      await expect(v.putBytes('x', bad as unknown as Uint8Array)).rejects.toThrow();
      expect(await v.getBytes('x')).toEqual(new Uint8Array(40).fill(7));
    });
  }

  it('a Node Buffer is still accepted', async () => {
    const v = createVault({ prefix: 'w10', slots: [] }, memoryEnvironment());
    await v.startVault();
    await v.putBytes('x', Buffer.from([1, 2, 3]));
    expect(Array.from((await v.getBytes('x')) ?? [])).toEqual([1, 2, 3]);
  });
});
