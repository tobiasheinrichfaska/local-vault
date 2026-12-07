// Audit wave 36 (mutation audit round G2): the order of listBytes / listBytesInfo.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  browserEnvironment,
  memoryEnvironment,
  type VaultEnvironment,
} from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';

const ls = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
  },
});

// Names are put in an order that is neither ascending nor descending. Code-unit order (not locale,
// not numeric): '-' < '.' < digits < ':' < '_' < letters.
const PUT_ORDER = ['b', 'a', 'a.b', 'a-b', '10', '9', 'a_b', 'a:b', 'ab', 'c'];
const SORTED = ['10', '9', 'a', 'a-b', 'a.b', 'a:b', 'a_b', 'ab', 'b', 'c'];
const expected = [...PUT_ORDER].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

async function check(env: VaultEnvironment, prefix: string) {
  const v = createVault({ prefix, slots: ['s'], minRounds: 1000 }, env);
  expect((await v.startVault()).kind).toBe('open');
  for (const n of PUT_ORDER) await v.putBytes(n, new Uint8Array([1, 2, 3]));
  expect(expected).toEqual(SORTED);
  expect(await v.listBytes()).toEqual(SORTED);
  expect((await v.listBytesInfo()).map((i) => i.name)).toEqual(SORTED);
  expect((await v.listBytesInfo()).every((i) => i.size === 3)).toBe(true);
  // a prefix filter keeps the order
  expect(await v.listBytes('a')).toEqual(['a', 'a-b', 'a.b', 'a:b', 'a_b', 'ab']);
  expect((await v.listBytesInfo('a')).map((i) => i.name)).toEqual([
    'a',
    'a-b',
    'a.b',
    'a:b',
    'a_b',
    'ab',
  ]);
  // the environment itself hands out heads and keys sorted
  const heads = (await env.listBlobHeads()).map((h) => h.name);
  expect(heads).toEqual(SORTED);
  expect((await env.listBlobKeys('')).filter((k) => !k.startsWith('~'))).toEqual(SORTED);
}

describe('wave 36: blob listing order', () => {
  it('memoryEnvironment lists in code-unit order whatever the write order', async () => {
    await check(memoryEnvironment(), 'w36m');
  });
  it('browserEnvironment (IndexedDB) lists in code-unit order whatever the write order', async () => {
    await check(browserEnvironment('w36b'), 'w36b');
  });
});
