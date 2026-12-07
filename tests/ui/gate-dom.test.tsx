// @vitest-environment happy-dom
// Behaviour of the gate and the lock settings in a DOM (happy-dom): clicks, typing, errors, timers.
// The vault is a real one over `memoryEnvironment()`.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  browserEnvironment,
  memoryEnvironment,
  type VaultEnvironment,
} from '../../src/io/environment.ts';
import { createVault, type Vault } from '../../src/io/vault.ts';
import { LockSettings } from '../../src/ui/LockSettings.tsx';
import { VaultGate } from '../../src/ui/VaultGate.tsx';
import type { VaultConfig } from '../../src/logic/config.ts';
import type { VaultTexts } from '../../src/logic/texts.ts';

const CONFIG: VaultConfig = { prefix: 'app', slots: ['data'] };
const USERS: VaultConfig = { prefix: 'app', slots: ['data'], mode: 'users' };
const ROUNDS = 100_000; // the lowest the vault accepts: keeps the tests quick
const PASSWORD = 'correct horse';

const gate = (vault: Vault, texts?: Partial<VaultTexts>) =>
  render(
    <VaultGate vault={vault} {...(texts ? { texts } : {})}>
      <p>APP-CONTENT</p>
    </VaultGate>,
  );

/** A vault on `env` whose app lock is on, opened by a first instance and closed again. */
async function lockedEnv(): Promise<VaultEnvironment> {
  const env = memoryEnvironment();
  const first = createVault(CONFIG, env);
  await first.startVault();
  expect(await first.setLock(PASSWORD, undefined, ROUNDS)).toBeUndefined();
  await first.saved();
  return env;
}

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const reload = vi.fn();

beforeEach(() => {
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('gate: locked (device mode)', () => {
  it('a wrong password shows the error, marks the field and empties it; the right one opens', async () => {
    const env = await lockedEnv();
    gate(createVault(CONFIG, env));
    await screen.findByText('Locked');
    const field = screen.getByLabelText('Password') as HTMLInputElement;

    type('Password', 'not the password');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Wrong password.');
    expect(screen.queryByText('APP-CONTENT')).toBeNull();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    expect(field.value).toBe('');

    type('Password', PASSWORD);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByText('APP-CONTENT');
  });

  it('"Start anew" asks on the page first (no window.confirm), "No" goes back', async () => {
    const env = await lockedEnv();
    const vault = createVault(CONFIG, env);
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmSpy);
    const startAnew = vi.spyOn(vault, 'startAnew');
    gate(vault);
    await screen.findByText('Locked');

    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    expect(screen.getByText('Discard all data on this device and set it up again?')).toBeTruthy();
    expect(startAnew).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'No, keep it' }));
    expect(screen.queryByText(/Discard all data/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Start anew' })).toBeTruthy();
    expect(startAnew).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, discard it' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(startAnew).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    // the device is empty and open without a password afterwards
    const after = createVault(CONFIG, env);
    expect((await after.startVault()).kind).toBe('open');
  });

  it('"Start anew": focus goes to "No", Escape and "No" give it back to the start button; one alertdialog, no extra alert', async () => {
    const env = await lockedEnv();
    gate(createVault(CONFIG, env));
    await screen.findByText('Locked');
    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    const no = screen.getByRole('button', { name: 'No, keep it' });
    expect(document.activeElement).toBe(no);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.getAttribute('aria-label')).toBe('Start anew');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.keyDown(no, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start anew' }));

    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    fireEvent.click(screen.getByRole('button', { name: 'No, keep it' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start anew' }));
    expect(reload).not.toHaveBeenCalled();
  });

  it('the questions and buttons of the confirmation can be replaced by the app', async () => {
    const env = await lockedEnv();
    render(
      <VaultGate
        vault={createVault(CONFIG, env)}
        texts={{
          startAnewConfirmLocked: 'Wirklich alles löschen?',
          startAnewYes: 'Ja',
          startAnewNo: 'Nein',
        }}
      >
        <p>x</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    expect(screen.getByText('Wirklich alles löschen?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ja' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nein' })).toBeTruthy();
  });
});

describe('gate: unreadable data', () => {
  it('shows the error card, never the app, and leaves the data; "Start anew" is the way out', async () => {
    const env = memoryEnvironment();
    const vault = createVault(CONFIG, env);
    const OLD = 'plain value, not sealed';
    env.write(vault.storageName('data'), OLD);
    gate(vault);

    await screen.findByText('Data not opened');
    expect(screen.queryByText('APP-CONTENT')).toBeNull();
    expect(env.read(vault.storageName('data'))).toBe(OLD);
    expect(screen.getAllByRole('alert')[0]?.textContent).toMatch(/cannot be opened/);

    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    expect(
      screen.getByText('Discard the data on this device for good and set it up again?'),
    ).toBeTruthy();
    expect(env.read(vault.storageName('data'))).toBe(OLD); // not yet
    fireEvent.click(screen.getByRole('button', { name: 'Yes, discard it' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(env.read(vault.storageName('data'))).toBeNull();
  });

  it('a failing "Start anew" shows the reason on the error card', async () => {
    const env = memoryEnvironment();
    const vault = createVault(CONFIG, env);
    env.write(vault.storageName('data'), 'plain');
    vi.spyOn(vault, 'startAnew').mockRejectedValue(new Error('disk gone'));
    gate(vault);
    await screen.findByText('Data not opened');
    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, discard it' }));
    await screen.findByText('disk gone');
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('gate: no encryption / no IndexedDB', () => {
  for (const key of ['cryptoUnavailable', 'indexedDbUnavailable'] as const) {
    it(`${key}: shows the text, no "Start anew" card and no hint`, async () => {
      const vault = createVault(CONFIG, memoryEnvironment());
      const text = vault.texts[key];
      vi.spyOn(vault, 'startVault').mockResolvedValue({
        kind: 'error',
        error: text,
        reason: key === 'cryptoUnavailable' ? 'cryptoUnavailable' : 'storageUnavailable',
      });
      gate(vault);
      await screen.findByText(text);
      expect(screen.queryByText('APP-CONTENT')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Start anew' })).toBeNull();
      expect(screen.queryByText(vault.texts.errorHint)).toBeNull();
    });
  }

  it('wrong mode (reason configuration, real: users vault over device data): only the message, no hint, no "Start anew"', async () => {
    const env = memoryEnvironment();
    const device = createVault(CONFIG, env);
    expect((await device.startVault()).kind).toBe('open');
    const vault = createVault(USERS, env);
    gate(vault);
    await screen.findByText(vault.texts.modeMismatch);
    expect(screen.queryByText('APP-CONTENT')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start anew' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText(vault.texts.errorHint)).toBeNull();
  });

  it('reason configuration (mocked): only the message, never the "Start anew" card', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    vi.spyOn(vault, 'startVault').mockResolvedValue({
      kind: 'error',
      error: 'wrong mode here',
      reason: 'configuration',
    });
    gate(vault);
    await screen.findByText('wrong mode here');
    expect(screen.queryByRole('button', { name: 'Start anew' })).toBeNull();
    expect(screen.queryByText(vault.texts.errorHint)).toBeNull();
  });

  it('a real start without IndexedDB (browser environment): no "Start anew" either', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const vault = createVault(CONFIG, browserEnvironment('gate'));
    gate(vault);
    await screen.findByText(new RegExp(vault.texts.indexedDbUnavailable));
    expect(screen.queryByRole('button', { name: 'Start anew' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('empty text overrides do not hide the card of a real data problem', async () => {
    const env = memoryEnvironment();
    const vault = createVault(CONFIG, env);
    env.write(vault.storageName('data'), 'plain');
    gate(vault, { indexedDbUnavailable: '', cryptoUnavailable: '' });
    await screen.findByText('Data not opened');
    expect(screen.getByRole('button', { name: 'Start anew' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('a transient failure offers "Try again" (no "Start anew"), which starts the vault again', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    const start = vi
      .spyOn(vault, 'startVault')
      .mockResolvedValueOnce({ kind: 'error', error: vault.texts.ringChanged, reason: 'transient' })
      .mockResolvedValueOnce({ kind: 'open' });
    gate(vault);
    await screen.findByText(vault.texts.ringChanged);
    expect(screen.queryByRole('button', { name: 'Start anew' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('APP-CONTENT');
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('"Try again" uses the text override', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    vi.spyOn(vault, 'startVault').mockResolvedValue({
      kind: 'error',
      error: 'x',
      reason: 'transient',
    });
    gate(vault, { retry: 'Nochmal' });
    await screen.findByRole('button', { name: 'Nochmal' });
  });

  it('a real crypto-less start (no crypto.subtle) shows the text through the gate', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const vault = createVault(CONFIG, memoryEnvironment());
    gate(vault);
    await screen.findByText(vault.texts.cryptoUnavailable);
    expect(screen.queryByRole('button', { name: 'Start anew' })).toBeNull();
  });
});

describe('gate: errors of the open vault', () => {
  it('a write error reaches the banner, which can be dismissed', async () => {
    const env = memoryEnvironment();
    const vault = createVault(CONFIG, env);
    gate(vault);
    await screen.findByText('APP-CONTENT');

    vi.spyOn(env, 'write').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    vault.writeSlot('data', '{"a":1}');
    await vault.saved();
    const banner = await screen.findByText(/quota exceeded/);
    expect(banner.getAttribute('role')).toBe('alert');
    expect(screen.getByText('APP-CONTENT')).toBeTruthy(); // the app stays

    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    expect(screen.queryByText(/quota exceeded/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: vault.texts.dismissErrors })).toBeNull();
  });
});

describe('gate: users mode', () => {
  it('setup: a short passphrase marks only the passphrase field, differing ones only the repeat field', async () => {
    const vault = createVault(USERS, memoryEnvironment());
    gate(vault);
    await screen.findByText('Set up', { selector: 'h2' });
    const password = screen.getByLabelText('Password');
    const repeat = screen.getByLabelText('Repeat password');
    const user = screen.getByLabelText('User');

    type('User', 'anna');
    type('Password', 'abc');
    type('Repeat password', 'abc');
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/At least/);
    expect(password.getAttribute('aria-invalid')).toBe('true');
    expect(password.getAttribute('aria-describedby')).toBe(alert.id);
    expect(repeat.getAttribute('aria-invalid')).toBeNull();
    expect(user.getAttribute('aria-invalid')).toBeNull();

    type('Password', 'long enough');
    type('Repeat password', 'long enough, not');
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    await screen.findByText('The two entries differ.');
    expect(repeat.getAttribute('aria-invalid')).toBe('true');
    expect(password.getAttribute('aria-invalid')).toBeNull();
    expect(user.getAttribute('aria-invalid')).toBeNull();

    expect(screen.queryByText('APP-CONTENT')).toBeNull();
  });

  it('setup: a refused user name marks the user field', async () => {
    gate(createVault(USERS, memoryEnvironment()));
    await screen.findByText('Set up', { selector: 'h2' });
    type('User', ' '.repeat(0) + 'x'.repeat(65));
    type('Password', 'long enough');
    type('Repeat password', 'long enough');
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    await screen.findByText(/user name is not valid/);
    expect(screen.getByLabelText('User').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBeNull();
  });

  it('setup: a failure that is not about the user name (storage) marks no field', async () => {
    const vault = createVault(USERS, memoryEnvironment());
    vi.spyOn(vault, 'setupFirstUser').mockResolvedValue({ kind: 'error', error: 'disk gone' });
    gate(vault);
    await screen.findByText('Set up', { selector: 'h2' });
    type('User', 'anna');
    type('Password', 'long enough');
    type('Repeat password', 'long enough');
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    await screen.findByText('disk gone');
    for (const label of ['User', 'Password', 'Repeat password'])
      expect(screen.getByLabelText(label).getAttribute('aria-invalid')).toBeNull();
  });

  it('setup with valid entries opens the app; the next start asks for the login', async () => {
    const env = memoryEnvironment();
    gate(createVault(USERS, env));
    await screen.findByText('Set up', { selector: 'h2' });
    type('User', 'anna');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    await screen.findByText('APP-CONTENT');
    cleanup();

    gate(createVault(USERS, env));
    await screen.findByText('Locked');
    // one known user: pre-filled
    expect((screen.getByLabelText('User') as HTMLInputElement).value).toBe('anna');

    type('Password', 'wrong one');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Wrong user or passphrase.');
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBe('true');
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
    expect(screen.queryByText('APP-CONTENT')).toBeNull();

    type('Password', PASSWORD);
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await screen.findByText('APP-CONTENT');
  });
});

describe('gate: re-lock after the background', () => {
  const setVisibility = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  async function openWithLock() {
    const env = await lockedEnv();
    const vault = createVault(CONFIG, env);
    gate(vault);
    await screen.findByText('Locked');
    type('Password', PASSWORD);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByText('APP-CONTENT');
    expect(vault.isLockOn()).toBe(true);
    return vault;
  }

  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  it('locks after 5 minutes hidden, not before', async () => {
    const vault = await openWithLock();
    const lockNow = vi.spyOn(vault, 'lockNow').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));

    setVisibility('hidden');
    vi.setSystemTime(new Date('2026-12-02T10:04:59Z'));
    setVisibility('visible');
    expect(lockNow).not.toHaveBeenCalled();

    vi.setSystemTime(new Date('2026-12-02T10:10:00Z'));
    setVisibility('hidden');
    vi.setSystemTime(new Date('2026-12-02T10:15:00Z'));
    setVisibility('visible');
    expect(lockNow).toHaveBeenCalledTimes(1);
  });

  it('the real lockNow reloads the page', async () => {
    await openWithLock();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    setVisibility('hidden');
    vi.setSystemTime(new Date('2026-12-02T10:05:00Z'));
    setVisibility('visible');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('without the app lock nothing locks, however long it was hidden', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    gate(vault);
    await screen.findByText('APP-CONTENT');
    const lockNow = vi.spyOn(vault, 'lockNow').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    setVisibility('hidden');
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'));
    setVisibility('visible');
    expect(lockNow).not.toHaveBeenCalled();
  });
});

describe('lock settings', () => {
  it('a short password marks only the first password field; ids are unique per card', async () => {
    const a = createVault(CONFIG, memoryEnvironment());
    const b = createVault(CONFIG, memoryEnvironment());
    await a.startVault();
    await b.startVault();
    render(
      <>
        <section aria-label="a">
          <LockSettings vault={a} />
        </section>
        <section aria-label="b">
          <LockSettings vault={b} />
        </section>
      </>,
    );
    const alerts: HTMLElement[] = [];
    for (const name of ['a', 'b']) {
      const card = screen.getByRole('region', { name });
      const [password, repeat] = Array.from(
        card.querySelectorAll<HTMLInputElement>('input[type=password]'),
      );
      fireEvent.change(password!, { target: { value: 'abc' } });
      fireEvent.change(repeat!, { target: { value: 'abc' } });
      fireEvent.click(card.querySelector('button')!);
      const alert = await waitFor(() => {
        const found = card.querySelector<HTMLElement>('[role=alert]');
        expect(found).not.toBeNull();
        return found!;
      });
      expect(password!.getAttribute('aria-invalid')).toBe('true');
      expect(password!.getAttribute('aria-describedby')).toBe(alert.id);
      expect(repeat!.getAttribute('aria-invalid')).toBeNull();
      alerts.push(alert);
    }
    expect(alerts[0]!.id).not.toBe('');
    expect(alerts[0]!.id).not.toBe(alerts[1]!.id);
  });

  it('with the lock on, a wrong current password marks only that field', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    await vault.setLock(PASSWORD, undefined, ROUNDS);
    const { container } = render(<LockSettings vault={vault} />);
    const [current, password, repeat] = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type=password]'),
    );
    fireEvent.change(current!, { target: { value: 'not it' } });
    fireEvent.change(password!, { target: { value: 'another long one' } });
    fireEvent.change(repeat!, { target: { value: 'another long one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    await screen.findByText('The current password is wrong.');
    expect(current!.getAttribute('aria-invalid')).toBe('true');
    expect(password!.getAttribute('aria-invalid')).toBeNull();
    expect(repeat!.getAttribute('aria-invalid')).toBeNull();
  });

  it('an explicit undefined in the texts override keeps the default (no crash)', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    await vault.setLock(PASSWORD, undefined, ROUNDS);
    render(
      <LockSettings
        vault={vault}
        texts={{ lockOnInfo: undefined } as unknown as Partial<VaultTexts>}
      />,
    );
    expect(screen.getByRole('button', { name: 'Change password' })).toBeTruthy();
  });

  it('a wrong current password still marks its field when the app overrides that text', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    await vault.setLock(PASSWORD, undefined, ROUNDS);
    const { container } = render(
      <LockSettings vault={vault} texts={{ wrongCurrentPassword: 'Aktuelles Passwort falsch.' }} />,
    );
    const [current, password, repeat] = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type=password]'),
    );
    fireEvent.change(current!, { target: { value: 'not it' } });
    fireEvent.change(password!, { target: { value: 'another long one' } });
    fireEvent.change(repeat!, { target: { value: 'another long one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    await screen.findByRole('alert');
    expect(current!.getAttribute('aria-invalid')).toBe('true');
    expect(password!.getAttribute('aria-invalid')).toBeNull();
  });
});

describe('gate: overridden texts and focus', () => {
  it('setup: a refused user name marks the user field although the app overrides that text', async () => {
    render(
      <VaultGate
        vault={createVault(USERS, memoryEnvironment())}
        texts={{ invalidUser: 'Name ungültig.' }}
      >
        <p>x</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    const user = screen.getByLabelText('User');
    type('User', 'x'.repeat(65));
    type('Password', 'long enough');
    type('Repeat password', 'long enough');
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    await screen.findByRole('alert');
    expect(user.getAttribute('aria-invalid')).toBe('true');
  });

  it('"Start anew": while it runs, focus stays inside the question (Escape is ignored then)', async () => {
    const env = await lockedEnv();
    const vault = createVault(CONFIG, env);
    vi.spyOn(vault, 'startAnew').mockReturnValue(new Promise(() => {}));
    gate(vault);
    await screen.findByText('Locked');
    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    const yes = screen.getByRole('button', { name: 'Yes, discard it' });
    yes.focus();
    fireEvent.click(yes);
    const dialog = screen.getByRole('alertdialog');
    expect((yes as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
  });

  it('a failing "Start anew" moves focus to the error card instead of losing it', async () => {
    const env = await lockedEnv();
    const vault = createVault(CONFIG, env);
    vi.spyOn(vault, 'startAnew').mockRejectedValue(new Error('disk gone'));
    gate(vault);
    await screen.findByText('Locked');
    fireEvent.click(screen.getByRole('button', { name: 'Start anew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, discard it' }));
    await screen.findByText('disk gone');
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain('disk gone');
  });
});

// Audit wave 28 (mutation audit)
describe('wave 28: fields and buttons', () => {
  it('lock settings: differing repeat marks only the repeat field', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    const { container } = render(<LockSettings vault={vault} />);
    const [password, repeat] = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type=password]'),
    );
    expect(password!.getAttribute('aria-invalid')).toBeNull();
    expect(repeat!.getAttribute('aria-invalid')).toBeNull();
    fireEvent.change(password!, { target: { value: 'a long password' } });
    fireEvent.change(repeat!, { target: { value: 'another long one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn lock on' }));
    const alert = await screen.findByRole('alert');
    expect(repeat!.getAttribute('aria-invalid')).toBe('true');
    expect(repeat!.getAttribute('aria-describedby')).toBe(alert.id);
    expect(password!.getAttribute('aria-invalid')).toBeNull();
    expect(vault.isLockOn()).toBe(false);
  });

  it('gate: the unlock button is off while the password field is empty, on with text, off again when emptied', async () => {
    const env = await lockedEnv();
    gate(createVault(CONFIG, env));
    await screen.findByText('Locked');
    const button = screen.getByRole('button', { name: 'Unlock' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    type('Password', 'x');
    expect(button.disabled).toBe(false);
    type('Password', '');
    expect(button.disabled).toBe(true);
  });

  it('gate (users): the login button needs a user and a passphrase', async () => {
    const env = memoryEnvironment();
    const first = createVault(USERS, env);
    await first.startVault();
    await first.setupFirstUser('anna', PASSWORD, ROUNDS);
    await first.addUser('bob', PASSWORD, { user: 'anna', passphrase: PASSWORD }, ROUNDS);
    await first.close();
    gate(createVault(USERS, env));
    await screen.findByText('Locked');
    const button = screen.getByRole('button', { name: 'Log in' }) as HTMLButtonElement;
    expect((screen.getByLabelText('User') as HTMLInputElement).value).toBe(''); // two users: none pre-filled
    expect(button.disabled).toBe(true);
    type('Password', 'x');
    expect(button.disabled).toBe(true); // no user
    type('User', 'bob');
    expect(button.disabled).toBe(false);
    type('Password', '');
    expect(button.disabled).toBe(true);
  });

  it('gate (users): three known users start empty; after one is removed down to one, that one is filled in', async () => {
    const env = memoryEnvironment();
    const first = createVault(USERS, env);
    await first.startVault();
    await first.setupFirstUser('anna', PASSWORD, ROUNDS);
    await first.addUser('bob', PASSWORD, { user: 'anna', passphrase: PASSWORD }, ROUNDS);
    await first.addUser('cleo', PASSWORD, { user: 'anna', passphrase: PASSWORD }, ROUNDS);
    await first.close();
    gate(createVault(USERS, env));
    await screen.findByText('Locked');
    expect((screen.getByLabelText('User') as HTMLInputElement).value).toBe('');
    cleanup();

    const second = createVault(USERS, env);
    await second.startVault();
    await second.loginUser('anna', PASSWORD);
    expect(await second.removeUser('bob')).toBeUndefined();
    expect(await second.removeUser('cleo')).toBeUndefined();
    await second.close();
    gate(createVault(USERS, env));
    await screen.findByText('Locked');
    expect((screen.getByLabelText('User') as HTMLInputElement).value).toBe('anna');
  });

  it('gate (users): one known user is filled in, the setup button needs a user and a passphrase', async () => {
    const env = memoryEnvironment();
    const first = createVault(USERS, env);
    await first.startVault();
    await first.setupFirstUser('anna', PASSWORD, ROUNDS);
    await first.close();
    gate(createVault(USERS, env));
    await screen.findByText('Locked');
    expect((screen.getByLabelText('User') as HTMLInputElement).value).toBe('anna');
    cleanup();

    gate(createVault(USERS, memoryEnvironment()));
    await screen.findByText('Set up', { selector: 'h2' });
    const button = screen.getByRole('button', { name: 'Set up' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    type('User', 'anna');
    expect(button.disabled).toBe(true); // no passphrase
    type('Password', 'x');
    expect(button.disabled).toBe(false);
    type('User', '');
    expect(button.disabled).toBe(true); // no user
  });

  it('lock settings: "Turn lock off" needs the current password; a short password leaves the repeat field alone', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    await vault.setLock(PASSWORD, undefined, ROUNDS);
    const { container } = render(<LockSettings vault={vault} />);
    const [current, password, repeat] = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type=password]'),
    );
    const off = screen.getByRole('button', { name: 'Turn lock off' }) as HTMLButtonElement;
    expect(off.disabled).toBe(true);
    fireEvent.change(current!, { target: { value: 'x' } });
    expect(off.disabled).toBe(false);
    fireEvent.change(current!, { target: { value: PASSWORD } });
    fireEvent.change(password!, { target: { value: 'abc' } });
    fireEvent.change(repeat!, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    await screen.findByRole('alert');
    expect(password!.getAttribute('aria-invalid')).toBe('true');
    expect(repeat!.getAttribute('aria-invalid')).toBeNull();
    expect(current!.getAttribute('aria-invalid')).toBeNull();
  });
});
