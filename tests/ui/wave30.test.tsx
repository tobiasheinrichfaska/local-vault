// @vitest-environment happy-dom
// Audit wave 30 (mutation audit, round Y): the three gate forms (default prevented, busy state), the
// start effect (stale result, rejected start, vault change, "Try again"), which field is marked
// invalid in the gate and in the lock settings.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault, type StartResult, type Vault } from '../../src/io/vault.ts';
import type { VaultConfig } from '../../src/logic/config.ts';
import { LockSettings } from '../../src/ui/LockSettings.tsx';
import { VaultGate } from '../../src/ui/VaultGate.tsx';

const CONFIG: VaultConfig = { prefix: 'app', slots: ['data'] };
const USERS: VaultConfig = { prefix: 'app', slots: ['data'], mode: 'users' };
const ROUNDS = 100_000;
const PASSWORD = 'correct horse';

beforeEach(() => {
  vi.stubGlobal('location', { ...window.location, reload: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const invalid = (label: string | RegExp) =>
  screen.getByLabelText(label).getAttribute('aria-invalid') === 'true';
const flag = (labels: string[]) => labels.filter((l) => invalid(l));
const form = (container: HTMLElement) => container.querySelector('form')!;

function pending<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** A device-mode vault with the app lock on, and a fresh instance on the same storage (locked). */
async function lockedDevice(): Promise<Vault> {
  const env = memoryEnvironment();
  const first = createVault(CONFIG, env);
  await first.startVault();
  await first.setLock(PASSWORD, undefined, ROUNDS);
  await first.saved();
  return createVault(CONFIG, env);
}
async function loginUsers(): Promise<Vault> {
  const env = memoryEnvironment();
  const first = createVault({ ...USERS, minRounds: ROUNDS }, env);
  await first.startVault();
  await first.setupFirstUser('alice', PASSWORD, ROUNDS);
  await first.saved();
  return createVault({ ...USERS, minRounds: ROUNDS }, env);
}

describe('W30 gate forms: submit never navigates, and is busy while it runs', () => {
  it('the lock form: default prevented, busy while unlocking, no second call', async () => {
    const vault = await lockedDevice();
    const wait = pending<StartResult | false>();
    const unlock = vi.spyOn(vault, 'unlock').mockReturnValue(wait.promise);
    const { container } = render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    type('Password', PASSWORD);
    expect(fireEvent.submit(form(container))).toBe(false);
    expect(button('Opening …').disabled).toBe(true);
    expect(unlock).toHaveBeenCalledTimes(1);
    await act(async () => wait.resolve(false));
    await screen.findByText('Wrong password.');
    expect(button('Unlock').disabled).toBe(true); // the field was emptied
  });

  it('the login form: default prevented, busy while logging in', async () => {
    const vault = await loginUsers();
    const wait = pending<StartResult | false>();
    vi.spyOn(vault, 'loginUser').mockReturnValue(wait.promise);
    const { container } = render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    type('Password', PASSWORD);
    expect(fireEvent.submit(form(container))).toBe(false);
    expect(button('Opening …').disabled).toBe(true);
    await act(async () => wait.resolve(false));
    await screen.findByText('Wrong user or passphrase.');
  });

  it('the setup form: default prevented for a refused and for an accepted submit, busy while it runs', async () => {
    const vault = createVault(USERS, memoryEnvironment());
    const wait = pending<StartResult>();
    vi.spyOn(vault, 'setupFirstUser').mockReturnValue(wait.promise);
    const { container } = render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    type('User', 'alice');
    type('Password', 'abc');
    type('Repeat password', 'abc');
    expect(fireEvent.submit(form(container))).toBe(false); // too short: refused, still no navigation
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    expect(fireEvent.submit(form(container))).toBe(false);
    expect(button('One moment …').disabled).toBe(true);
    await act(async () => wait.resolve({ kind: 'open' }));
    await screen.findByText('APP');
  });
});

describe('W30 gate: the start effect', () => {
  it('a rejected startVault shows its message in the error card', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    vi.spyOn(vault, 'startVault').mockRejectedValue(new Error('storage exploded'));
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    expect(await screen.findByText('storage exploded')).toBeDefined();
    expect(screen.queryByText('APP')).toBeNull();
  });

  it('the result of a vault that was replaced meanwhile is ignored, and the new vault is started and listened to', async () => {
    const old = createVault(CONFIG, memoryEnvironment());
    const late = pending<StartResult>();
    vi.spyOn(old, 'startVault').mockReturnValue(late.promise);
    const next = createVault(CONFIG, memoryEnvironment());
    const started = vi.spyOn(next, 'startVault');
    const view = (v: Vault) => (
      <VaultGate vault={v}>
        <p>APP</p>
      </VaultGate>
    );
    const { rerender } = render(view(old));
    rerender(view(next));
    await screen.findByText('APP');
    expect(started).toHaveBeenCalledTimes(1);
    await act(async () => late.resolve({ kind: 'locked' }));
    expect(screen.queryByText('Locked')).toBeNull(); // the stale result changed nothing
    expect(screen.getByText('APP')).toBeDefined();
    // the error banner belongs to the vault shown now
    act(() => next.writeSlot('data', 'lone \ud800'));
    await screen.findByText(/lone surrogate/);
  });

  it('a rejected start of a vault that was replaced meanwhile shows no error either', async () => {
    const old = createVault(CONFIG, memoryEnvironment());
    const late = pending<StartResult>();
    vi.spyOn(old, 'startVault').mockReturnValue(late.promise);
    const next = createVault(CONFIG, memoryEnvironment());
    const view = (v: Vault) => (
      <VaultGate vault={v}>
        <p>APP</p>
      </VaultGate>
    );
    const { rerender } = render(view(old));
    rerender(view(next));
    await screen.findByText('APP');
    await act(async () => late.reject(new Error('stale failure')));
    expect(screen.queryByText('stale failure')).toBeNull();
    expect(screen.getByText('APP')).toBeDefined();
  });

  it('"Try again" leaves the error card at once and shows the opening state until the new start answers', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    const second = pending<StartResult>();
    const start = vi
      .spyOn(vault, 'startVault')
      .mockResolvedValueOnce({ kind: 'error', error: 'Hiccup', reason: 'transient' })
      .mockReturnValueOnce(second.promise);
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Hiccup');
    fireEvent.click(button('Try again'));
    expect(screen.queryByText('Hiccup')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Opening the data …');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    await act(async () => second.resolve({ kind: 'open' }));
    await screen.findByText('APP');
  });
});

describe('W30 gate: which field is marked invalid', () => {
  it('lock form: a wrong password marks the password field only after the answer', async () => {
    const vault = await lockedDevice();
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    expect(flag(['Password'])).toEqual([]);
    type('Password', 'not the password');
    fireEvent.click(button('Unlock'));
    await screen.findByText('Wrong password.');
    expect(flag(['Password'])).toEqual(['Password']);
  });

  it('login form: a wrong login marks both fields; nothing is marked before', async () => {
    const vault = await loginUsers();
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    expect(flag(['User', 'Password'])).toEqual([]);
    type('Password', 'not the passphrase');
    fireEvent.click(button('Log in'));
    await screen.findByText('Wrong user or passphrase.');
    expect(flag(['User', 'Password'])).toEqual(['User', 'Password']);
  });

  const setupView = async (override?: { invalidUser: string }) => {
    const vault = createVault(USERS, memoryEnvironment());
    const view = render(
      <VaultGate vault={vault} {...(override ? { texts: override } : {})}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    return { vault, ...view };
  };
  const labels = ['User', 'Password', 'Repeat password'];

  it('setup: nothing marked at first; a short password marks the password', async () => {
    await setupView();
    expect(flag(labels)).toEqual([]);
    type('User', 'alice');
    type('Password', 'abc');
    type('Repeat password', 'abc');
    fireEvent.click(button('Set up'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['Password']);
  });

  it('setup: a repeat that differs marks the repeat field', async () => {
    await setupView();
    type('User', 'alice');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD + 'x');
    fireEvent.click(button('Set up'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['Repeat password']);
  });

  it('setup: a refused user name marks the user field', async () => {
    await setupView();
    type('User', ' padded ');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['User']);
  });

  it('setup: the mark leaves with the message when the next try is under way', async () => {
    const { vault } = await setupView();
    type('User', ' padded ');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['User']);
    const wait = pending<StartResult>();
    vi.spyOn(vault, 'setupFirstUser').mockReturnValue(wait.promise);
    type('User', 'alice');
    fireEvent.click(button('Set up'));
    expect(button('One moment …').disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(flag(labels)).toEqual([]);
    await act(async () => wait.resolve({ kind: 'open' }));
  });

  it('setup: the app text for a refused user name is recognised too, from the gate and from the vault', async () => {
    const { vault } = await setupView({ invalidUser: 'Pick another name.' });
    cleanup();
    // the vault's own text (the app's text sits in the gate only): still the user field
    const own = createVault(USERS, memoryEnvironment());
    render(
      <VaultGate vault={own} texts={{ invalidUser: 'Pick another name.' }}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    type('User', ' padded ');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['User']);
    cleanup();
    // a text the gate's override names: a mocked answer with exactly that text
    vi.spyOn(vault, 'setupFirstUser').mockResolvedValue({
      kind: 'error',
      error: 'Pick another name.',
    });
    render(
      <VaultGate vault={vault} texts={{ invalidUser: 'Pick another name.' }}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    type('User', 'alice');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    await screen.findByText('Pick another name.');
    expect(flag(labels)).toEqual(['User']);
  });

  it('setup: any other failure marks no field', async () => {
    const { vault } = await setupView();
    vi.spyOn(vault, 'setupFirstUser').mockResolvedValue({ kind: 'error', error: 'Disk full' });
    type('User', 'alice');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    await screen.findByText('Disk full');
    expect(flag(labels)).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Disk full');
  });

  it('setup: a rejected call marks no field either', async () => {
    const { vault } = await setupView();
    vi.spyOn(vault, 'setupFirstUser').mockRejectedValue(new Error('gone'));
    type('User', 'alice');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    await screen.findByText('gone');
    expect(flag(labels)).toEqual([]);
  });
});

describe('W30 lock settings: which field is marked invalid', () => {
  const start = async (on: boolean) => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    if (on) expect(await vault.setLock(PASSWORD, undefined, ROUNDS)).toBeUndefined();
    return vault;
  };

  it('lock off: a short password marks the password field, a differing repeat the repeat field', async () => {
    const vault = await start(false);
    render(<LockSettings vault={vault} />);
    const labels = ['Password', 'Repeat password'];
    expect(flag(labels)).toEqual([]);
    type('Password', 'abc');
    type('Repeat password', 'abc');
    fireEvent.click(button('Turn lock on'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['Password']);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD + 'x');
    fireEvent.click(button('Turn lock on'));
    await waitFor(() => expect(flag(labels)).toEqual(['Repeat password']));
  });

  it('lock on: a wrong current password marks the current field, whichever action found it', async () => {
    const vault = await start(true);
    render(<LockSettings vault={vault} />);
    const labels = ['Current password', 'New password', 'Repeat password'];
    type('Current password', 'wrong one');
    type('New password', 'another horse');
    type('Repeat password', 'another horse');
    fireEvent.click(button('Change password'));
    await screen.findByText('The current password is wrong.');
    expect(flag(labels)).toEqual(['Current password']);
    fireEvent.click(button('Turn lock off'));
    await waitFor(() => expect(button('Turn lock off').disabled).toBe(false));
    expect(flag(labels)).toEqual(['Current password']);
  });

  it('the app text for the wrong current password counts, from the vault and from the component', async () => {
    const vault = await start(true);
    vi.spyOn(vault, 'removeLock').mockResolvedValue('Nope.');
    render(<LockSettings vault={vault} texts={{ wrongCurrentPassword: 'Nope.' }} />);
    type('Current password', 'x');
    fireEvent.click(button('Turn lock off'));
    await screen.findByText('Nope.');
    expect(flag(['Current password', 'New password', 'Repeat password'])).toEqual([
      'Current password',
    ]);
  });

  it('the mark follows the message: gone while the next try runs, and after a rejection', async () => {
    const vault = await start(true);
    render(<LockSettings vault={vault} />);
    const labels = ['Current password', 'New password', 'Repeat password'];
    type('Current password', 'wrong one');
    fireEvent.click(button('Turn lock off'));
    await screen.findByText('The current password is wrong.');
    expect(flag(labels)).toEqual(['Current password']);
    const wait = pending<string | undefined>();
    vi.spyOn(vault, 'removeLock').mockReturnValueOnce(wait.promise);
    fireEvent.click(button('Turn lock off'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(flag(labels)).toEqual([]); // the message is gone, so is the mark
    await act(async () => wait.resolve('The current password is wrong.'));
    expect(flag(labels)).toEqual(['Current password']);
    vi.spyOn(vault, 'removeLock').mockRejectedValueOnce(new Error('disk gone'));
    fireEvent.click(button('Turn lock off'));
    await screen.findByText('disk gone');
    expect(flag(labels)).toEqual([]);
  });

  it("the vault's own text counts although the component shows another one", async () => {
    const vault = await start(true);
    render(<LockSettings vault={vault} texts={{ wrongCurrentPassword: 'Nope.' }} />);
    type('Current password', 'wrong one');
    fireEvent.click(button('Turn lock off'));
    await screen.findByText('The current password is wrong.');
    expect(flag(['Current password', 'New password', 'Repeat password'])).toEqual([
      'Current password',
    ]);
  });

  it('another refusal or a rejection marks no field', async () => {
    const vault = await start(true);
    const remove = vi.spyOn(vault, 'removeLock').mockResolvedValueOnce('Some other refusal.');
    render(<LockSettings vault={vault} />);
    const labels = ['Current password', 'New password', 'Repeat password'];
    type('Current password', 'x');
    fireEvent.click(button('Turn lock off'));
    await screen.findByText('Some other refusal.');
    expect(flag(labels)).toEqual([]);
    remove.mockRejectedValueOnce(new Error('disk gone'));
    fireEvent.click(button('Turn lock off'));
    await screen.findByText('disk gone');
    expect(flag(labels)).toEqual([]);
  });
});

describe('W30 fields start empty and messages do not go stale', () => {
  const values = (container: HTMLElement) =>
    [...container.querySelectorAll('input')].map((i) => (i as HTMLInputElement).value);

  it('every field of the gate and of the lock settings starts empty', async () => {
    const lock = await lockedDevice();
    const a = render(
      <VaultGate vault={lock}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    expect(values(a.container)).toEqual(['']);
    cleanup();
    const setup = createVault(USERS, memoryEnvironment());
    const b = render(
      <VaultGate vault={setup}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    expect(values(b.container)).toEqual(['', '', '']);
    cleanup();
    const login = await loginUsers();
    const c = render(
      <VaultGate vault={login}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    expect(values(c.container)).toEqual(['alice', '']);
    cleanup();
    const settings = createVault(CONFIG, memoryEnvironment());
    await settings.startVault();
    await settings.setLock(PASSWORD, undefined, ROUNDS);
    const d = render(<LockSettings vault={settings} />);
    expect(values(d.container)).toEqual(['', '', '']);
  });

  it('lock settings: a success message is gone when the next action is refused or fails', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    render(<LockSettings vault={vault} />);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Turn lock on'));
    await screen.findByText('The lock is on.');
    // refused before anything is called (short new password)
    type('Current password', PASSWORD);
    type('New password', 'abc');
    type('Repeat password', 'abc');
    fireEvent.click(button('Change password'));
    await screen.findByRole('alert');
    expect(screen.queryByText('The lock is on.')).toBeNull();
    // and by the vault (wrong current password)
    cleanup();
    const other = createVault(CONFIG, memoryEnvironment());
    await other.startVault();
    render(<LockSettings vault={other} />);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Turn lock on'));
    await screen.findByText('The lock is on.');
    type('Current password', 'wrong one');
    fireEvent.click(button('Turn lock off'));
    await screen.findByText('The current password is wrong.');
    expect(screen.queryByText('The lock is on.')).toBeNull();
  });

  it('lock settings: no field stays marked while the next try runs', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    render(<LockSettings vault={vault} />);
    const labels = ['Password', 'Repeat password'];
    type('Password', 'abc');
    type('Repeat password', 'abc');
    fireEvent.click(button('Turn lock on'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['Password']);
    const wait = pending<string | undefined>();
    vi.spyOn(vault, 'setLock').mockReturnValue(wait.promise);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD + 'x');
    fireEvent.click(button('Turn lock on')); // refused by the page (differs): the repeat field is marked
    await waitFor(() => expect(flag(labels)).toEqual(['Repeat password']));
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Turn lock on')); // under way: nothing is marked
    expect(flag(labels)).toEqual([]);
    await act(async () => wait.resolve(undefined));
  });

  it('gate setup: the marks of the password and of the repeat field leave with their message', async () => {
    const vault = createVault(USERS, memoryEnvironment());
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    const labels = ['User', 'Password', 'Repeat password'];
    type('User', 'alice');
    type('Password', 'abc');
    type('Repeat password', 'abc');
    fireEvent.click(button('Set up'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['Password']);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD + 'x');
    fireEvent.click(button('Set up'));
    await waitFor(() => expect(flag(labels)).toEqual(['Repeat password']));
    const wait = pending<StartResult>();
    vi.spyOn(vault, 'setupFirstUser').mockReturnValue(wait.promise);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    expect(flag(labels)).toEqual([]);
    await act(async () => wait.resolve({ kind: 'open' }));
  });
});

describe('W30 gate: rejected calls, retry, error view, replaced vault', () => {
  it('a rejected unlock shows the error card; a rejected login likewise', async () => {
    const lock = await lockedDevice();
    vi.spyOn(lock, 'unlock').mockRejectedValue(new Error('storage gone'));
    render(
      <VaultGate vault={lock}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    type('Password', PASSWORD);
    fireEvent.click(button('Unlock'));
    expect(await screen.findByText('storage gone')).toBeDefined();
    cleanup();
    const login = await loginUsers();
    vi.spyOn(login, 'loginUser').mockRejectedValue(new Error('ring gone'));
    render(
      <VaultGate vault={login}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    type('Password', PASSWORD);
    fireEvent.click(button('Log in'));
    expect(await screen.findByText('ring gone')).toBeDefined();
  });

  it('a start anew that is rejected shows the error card, from the lock card and from the login card', async () => {
    for (const make of [lockedDevice, loginUsers]) {
      const vault = await make();
      vi.spyOn(vault, 'startAnew').mockRejectedValue(new Error('cannot clear'));
      render(
        <VaultGate vault={vault}>
          <p>APP</p>
        </VaultGate>,
      );
      await screen.findByText('Locked');
      fireEvent.click(button('Start anew'));
      fireEvent.click(button('Yes, discard it'));
      expect(await screen.findByText('cannot clear')).toBeDefined();
      cleanup();
    }
  });

  it('"Try again" works every time it is pressed', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    const start = vi
      .spyOn(vault, 'startVault')
      .mockResolvedValue({ kind: 'error', error: 'Hiccup', reason: 'transient' });
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Hiccup');
    for (const calls of [2, 3, 4]) {
      fireEvent.click(button('Try again'));
      await waitFor(() => expect(start).toHaveBeenCalledTimes(calls));
      await screen.findByText('Hiccup');
    }
  });

  it('the error card and the question are reachable by script, not by tab (tabindex -1)', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    vi.spyOn(vault, 'startVault').mockResolvedValue({ kind: 'error', error: 'Damaged' });
    const { container } = render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Damaged');
    expect(container.querySelector('main > div')!.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(button('Start anew'));
    expect(screen.getByRole('alertdialog').getAttribute('tabindex')).toBe('-1');
  });

  it('no "Read" button without errors; the error lines have their red bar', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('APP');
    expect(screen.queryByRole('button', { name: 'Read' })).toBeNull();
    act(() => vault.writeSlot('data', 'lone \ud800'));
    const line = await screen.findByRole('alert');
    expect(line.style.borderLeft).toContain('4px solid');
    expect(button('Read')).toBeDefined();
  });

  it('the re-lock listens for the vault that is shown now', async () => {
    const first = createVault(CONFIG, memoryEnvironment());
    const second = createVault(CONFIG, memoryEnvironment());
    for (const v of [first, second]) vi.spyOn(v, 'isLockOn').mockReturnValue(true);
    const lockFirst = vi.spyOn(first, 'lockNow').mockImplementation(() => undefined);
    const lockSecond = vi.spyOn(second, 'lockNow').mockImplementation(() => undefined);
    const view = (v: Vault) => (
      <VaultGate vault={v}>
        <p>APP</p>
      </VaultGate>
    );
    const { rerender } = render(view(first));
    await screen.findByText('APP');
    rerender(view(second));
    await screen.findByText('APP');
    const setVisibility = (state: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
      setVisibility('hidden');
      vi.setSystemTime(new Date('2026-12-02T10:06:00Z'));
      setVisibility('visible');
    } finally {
      vi.useRealTimers();
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
    expect(lockSecond).toHaveBeenCalledTimes(1);
    expect(lockFirst).not.toHaveBeenCalled();
  });
});

describe('W30 default texts say what their buttons and rules are called', () => {
  it('the hints name "Start anew", the setup text names the passphrase, the unreadable text says nothing was overwritten', async () => {
    const { DEFAULT_TEXTS: T } = await import('../../src/logic/texts.ts');
    expect(T.forgottenHint).toContain('"Start anew" discards it and sets the device up again.');
    expect(T.forgottenHint).toContain('Whatever was only on this device is lost.');
    expect(T.errorHint).toContain('The data stays as it is.');
    expect(T.errorHint).toContain('"Start anew" discards it and sets the device up again.');
    expect(T.setupInfo).toContain('without a passphrase it cannot be opened.');
    expect(T.dataUnreadable).toContain('Nothing was overwritten.');
  });
});

describe('W30 last details of the gate and the lock settings', () => {
  it('lock settings: the fields are emptied after a success', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    const { container } = render(<LockSettings vault={vault} />);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Turn lock on'));
    await screen.findByText('The lock is on.');
    type('Current password', PASSWORD);
    type('New password', 'another horse');
    type('Repeat password', 'another horse');
    fireEvent.click(button('Change password'));
    await screen.findByText('The password was changed.');
    expect([...container.querySelectorAll('input')].map((i) => i.value)).toEqual(['', '', '']);
  });

  it('lock settings: after a refused password the field is not marked while the next try runs', async () => {
    const vault = createVault(CONFIG, memoryEnvironment());
    await vault.startVault();
    render(<LockSettings vault={vault} />);
    const labels = ['Password', 'Repeat password'];
    type('Password', 'abc');
    type('Repeat password', 'abc');
    fireEvent.click(button('Turn lock on'));
    await screen.findByRole('alert');
    expect(flag(labels)).toEqual(['Password']);
    const wait = pending<string | undefined>();
    vi.spyOn(vault, 'setLock').mockReturnValue(wait.promise);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Turn lock on'));
    expect(flag(labels)).toEqual([]);
    await act(async () => wait.resolve(undefined));
  });

  it('the question of "Start anew" takes the focus on the safe answer, and keeps it in the question while it runs', async () => {
    const vault = await lockedDevice();
    const wait = pending<void>();
    vi.spyOn(vault, 'startAnew').mockReturnValue(wait.promise);
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    fireEvent.click(button('Start anew'));
    expect(document.activeElement).toBe(button('No, keep it'));
    fireEvent.click(button('Yes, discard it'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('alertdialog')));
    await act(async () => wait.resolve());
  });

  it('login with two known users starts with an empty user field', async () => {
    const env = memoryEnvironment();
    const first = createVault({ ...USERS, minRounds: ROUNDS }, env);
    await first.startVault();
    await first.setupFirstUser('alice', PASSWORD, ROUNDS);
    await first.addUser('bob', 'bob-secret1', { user: 'alice', passphrase: PASSWORD }, ROUNDS);
    await first.saved();
    const vault = createVault({ ...USERS, minRounds: ROUNDS }, env);
    const { container } = render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    expect([...container.querySelectorAll('input')].map((i) => i.value)).toEqual(['', '']);
  });
});
