// Small review fixes: headMoved keeps the original error, slots are copied, texts ignore undefined,
// config.slots must be an array.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { validateConfig } from '../../src/logic/config.ts';
import { DEFAULT_TEXTS, resolveTexts } from '../../src/logic/texts.ts';
import { VaultGate } from '../../src/ui/VaultGate.tsx';
import { chunkPrefix } from '../../src/logic/blobs.ts';

describe('headMoved', () => {
  it('a readBlob that throws on the re-read leaves the original error', async () => {
    const env = memoryEnvironment();
    const v = createVault(
      { prefix: 'app', slots: ['data'], minRounds: 1000, blobChunkSize: 16 },
      env,
    );
    await v.startVault();
    await v.putBytes(
      'x',
      new Uint8Array(64).map((_, i) => i),
    );
    const [k] = await env.listBlobKeys(chunkPrefix('x'));
    await env.removeBlob(k!);
    let failing = false;
    const real = env.readBlob.bind(env);
    env.readBlob = async (key: string) => {
      if (failing) throw new Error('storage gone');
      return real(key);
    };
    const origReadBlobs = env.readBlob;
    // the head and blocks are read normally; once a block is found missing, the re-read of the head fails
    let heads = 0;
    env.readBlob = async (key: string) => {
      if (key === 'x' && ++heads === 2) failing = true;
      return origReadBlobs(key);
    };
    const error = await v.getBytes('x').then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).not.toMatch(/storage gone/);
  });
});

describe('config', () => {
  it('slots must be an array', () => {
    expect(() => validateConfig({ prefix: 'app', slots: 'data' as unknown as string[] })).toThrow(
      /slots/,
    );
  });
  it('a later change of config.slots does not change the allowed slots', async () => {
    const slots = ['data'];
    const v = createVault({ prefix: 'app', slots, minRounds: 1000 }, memoryEnvironment());
    await v.startVault();
    slots.push('other');
    expect(() => v.writeSlot('other', 'x')).toThrow(/Unknown slot/);
  });
});

describe('texts', () => {
  it('an undefined entry keeps the default', () => {
    expect(resolveTexts({ title: undefined } as never).title).toBe(DEFAULT_TEXTS.title);
    expect(resolveTexts({ title: 'T' }).title).toBe('T');
  });
  it('the gate keeps the vault text for an undefined override', () => {
    const v = createVault({ prefix: 'app', slots: ['data'] }, memoryEnvironment());
    const html = renderToString(
      createElement(VaultGate, {
        vault: v,
        texts: { opening: undefined } as never,
        children: null,
      }),
    );
    expect(html).toContain(DEFAULT_TEXTS.opening);
  });
});
