// S2: work() drops only the entry sealed for the old state. The interleaving that makes the old
// `waiting.clear()` lose a new-state value needs startVault to finish between two awaits of
// startAnew and cannot be forced through the public API; this guards the reachable path.
import { describe, expect, it } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

describe('work(): old state dropped, new state kept', () => {
  it('after start anew the old value is gone and a value of the new state is stored', async () => {
    const env = memoryEnvironment();
    const v = createVault({ prefix: 'app', slots: ['a', 'b'], minRounds: 1000 }, env);
    await v.startVault();
    v.writeSlot('a', 'old');
    await v.startAnew();
    await v.startVault();
    v.writeSlot('b', 'new');
    await v.saved();
    const w = createVault({ prefix: 'app', slots: ['a', 'b'], minRounds: 1000 }, env);
    await w.startVault();
    expect(w.readSlot('b')).toBe('new');
    expect(w.readSlot('a')).toBeNull();
  });
});
