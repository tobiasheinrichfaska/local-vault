// Audit wave 9: two overlapping startAnew() calls are run one after the other. Before, the second
// run wrote its bundle while the first (held before it writes its bundle) wrote its own bundle later over it, so
// the open key did not match the stored bundle and data written afterwards was unreadable.
import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const cfg = { prefix: 'w9', slots: ['data'] } as const;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('overlapping startAnew', () => {
  it('leaves the stored bundle matching the opened key', async () => {
    const base = memoryEnvironment();
    let calls = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const env = {
      ...base,
      writeBundle: async (...args: Parameters<typeof base.writeBundle>) => {
        if (++calls === 1) await held; // the first run hangs here, after the blobs went
        return base.writeBundle(...args);
      },
    };
    const v = createVault(cfg, env);
    await v.startVault();

    const a = v.startAnew();
    await pause(5);
    const b = v.startAnew();
    const start = v.startVault();
    await pause(5);
    release();
    await Promise.all([a, b, start]);

    v.writeSlot('data', 'after');
    await v.saved();
    await v.close();

    const again = createVault(cfg, env);
    const result = await again.startVault();
    expect(result.kind).toBe('open');
    expect(again.readSlot('data')).toBe('after');
  });
});

describe('writeSlot while startVault() re-opens an open vault', () => {
  // A write is either refused loudly or stored; it is never accepted and then dropped.
  it('never accepts a value and then loses it', async () => {
    const env = memoryEnvironment();
    const v = createVault(cfg, env);
    await v.startVault();
    v.writeSlot('data', 'old');
    await v.saved();
    const s = v.startVault();
    let accepted = true;
    try {
      v.writeSlot('data', 'new');
    } catch {
      accepted = false;
    }
    await s;
    await v.saved();
    const other = createVault(cfg, env);
    await other.startVault();
    expect(other.readSlot('data')).toBe(accepted ? 'new' : 'old');
    expect(v.readSlot('data')).toBe(accepted ? 'new' : 'old');
  });
});
