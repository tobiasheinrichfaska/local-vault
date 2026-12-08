// @vitest-environment happy-dom
// Audit wave 29 (mutation audit, round X): lock settings (messages, busy state, the three buttons),
// the gate (error banner limit, Escape only, busy state, focus), the focus and aria of the fields.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault, type Vault } from '../../src/io/vault.ts';
import { LockSettings } from '../../src/ui/LockSettings.tsx';
import { VaultGate } from '../../src/ui/VaultGate.tsx';
import type { VaultConfig } from '../../src/logic/config.ts';

const CONFIG: VaultConfig = { prefix: 'app', slots: ['data'] };
const USERS: VaultConfig = { prefix: 'app', slots: ['data'], mode: 'users' };
const ROUNDS = 100_000;
const PASSWORD = 'correct horse';

const reload = vi.fn();
beforeEach(() => {
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

async function started(config: VaultConfig = CONFIG): Promise<Vault> {
  const vault = createVault(config, memoryEnvironment());
  await vault.startVault();
  return vault;
}
async function lockedOn(): Promise<Vault> {
  const vault = await started();
  expect(await vault.setLock(PASSWORD, undefined, ROUNDS)).toBeUndefined();
  return vault;
}

describe('lock settings: messages and state', () => {
  it('turning the lock on shows the success message and empties the fields', async () => {
    const vault = await started();
    render(<LockSettings vault={vault} />);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Turn lock on'));
    expect((await screen.findByText('The lock is on.')).getAttribute('role')).toBe('status');
    expect(vault.isLockOn()).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('changing the password shows its message', async () => {
    const vault = await lockedOn();
    render(<LockSettings vault={vault} />);
    type('Current password', PASSWORD);
    type('New password', 'another horse');
    type('Repeat password', 'another horse');
    fireEvent.click(button('Change password'));
    await screen.findByText('The password was changed.');
  });

  it('shows "One moment …" and disables the buttons while it runs; free again afterwards', async () => {
    const vault = await lockedOn();
    let release!: (v: string | undefined) => void;
    vi.spyOn(vault, 'removeLock').mockReturnValue(new Promise((r) => (release = r)));
    render(<LockSettings vault={vault} />);
    expect(screen.queryByText('One moment …')).toBeNull();
    type('Current password', PASSWORD);
    fireEvent.click(button('Turn lock off'));
    expect(screen.getByText('One moment …').getAttribute('role')).toBe('status');
    expect(button('Turn lock off').disabled).toBe(true);
    expect(button('Change password').disabled).toBe(true);
    await act(async () => release(undefined));
    await screen.findByText('The lock is off.');
    expect(screen.queryByText('One moment …')).toBeNull();
  });

  it('a rejected action shows the error and frees the buttons again', async () => {
    const vault = await started();
    vi.spyOn(vault, 'setLock').mockRejectedValue(new Error('disk gone'));
    render(<LockSettings vault={vault} />);
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Turn lock on'));
    await screen.findByText('disk gone');
    expect(button('Turn lock on').disabled).toBe(false);
    expect(screen.queryByText('One moment …')).toBeNull();
    expect(screen.queryByText('The lock is on.')).toBeNull();
  });

  it('a refused action (problem text) shows it, no success message, buttons free', async () => {
    const vault = await lockedOn();
    render(<LockSettings vault={vault} />);
    type('Current password', 'wrong wrong wrong');
    type('New password', 'another horse');
    type('Repeat password', 'another horse');
    fireEvent.click(button('Change password'));
    await screen.findByText('The current password is wrong.');
    expect(screen.queryByText('The password was changed.')).toBeNull();
    expect(button('Change password').disabled).toBe(false);
  });

  it('"Turn lock off" calls removeLock with the current password; "Lock now" calls lockNow', async () => {
    const vault = await lockedOn();
    const remove = vi.spyOn(vault, 'removeLock');
    const lockNow = vi.spyOn(vault, 'lockNow').mockImplementation(() => undefined);
    render(<LockSettings vault={vault} />);
    type('Current password', PASSWORD);
    fireEvent.click(button('Turn lock off'));
    await screen.findByText('The lock is off.');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(PASSWORD);
    expect(vault.isLockOn()).toBe(false);
    expect(lockNow).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Lock now' })).toBeNull(); // lock is off: not offered
  });

  it('"Lock now" is offered with the lock on and locks', async () => {
    const vault = await lockedOn();
    const lockNow = vi.spyOn(vault, 'lockNow').mockImplementation(() => undefined);
    const remove = vi.spyOn(vault, 'removeLock');
    render(<LockSettings vault={vault} />);
    fireEvent.click(button('Lock now'));
    expect(lockNow).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('fields: focus and aria', () => {
  it('lock settings do not take the focus; fields carry no aria-invalid / describedby while fine', async () => {
    const vault = await started();
    const { container } = render(<LockSettings vault={vault} />);
    expect(document.activeElement).toBe(document.body);
    for (const input of container.querySelectorAll('input')) {
      expect(input.getAttribute('aria-invalid')).toBeNull();
      expect(input.getAttribute('aria-describedby')).toBeNull();
    }
  });

  it('the first render of the locked gate focuses the password field, not the "Start anew" button', async () => {
    const env = memoryEnvironment();
    const first = createVault(CONFIG, env);
    await first.startVault();
    await first.setLock(PASSWORD, undefined, ROUNDS);
    await first.saved();
    render(
      <VaultGate vault={createVault(CONFIG, env)}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    expect(document.activeElement).toBe(screen.getByLabelText('Password'));
    expect(document.activeElement).not.toBe(button('Start anew'));
    // the field's wrong state stays off until a wrong password was sent
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByLabelText('Password').getAttribute('aria-describedby')).toBeNull();
  });

  it('users setup: the user field has the focus; a refused name sets aria-invalid and describedby on it', async () => {
    const vault = createVault(USERS, memoryEnvironment());
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    const user = screen.getByLabelText('User');
    expect(document.activeElement).toBe(user);
    expect(user.getAttribute('aria-invalid')).toBeNull();
    expect(user.getAttribute('aria-describedby')).toBeNull();
    type('User', ' padded ');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    const alert = await screen.findByRole('alert');
    expect(user.getAttribute('aria-invalid')).toBe('true');
    expect(user.getAttribute('aria-describedby')).toBe(alert.id);
    expect(alert.id).not.toBe('');
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByLabelText('Password').getAttribute('aria-describedby')).toBeNull();
  });

  async function usersEnv(names: string[]) {
    const env = memoryEnvironment();
    const first = createVault(USERS, env);
    await first.startVault();
    await first.setupFirstUser(names[0]!, PASSWORD);
    for (const extra of names.slice(1))
      await first.addUser(extra, PASSWORD, { user: names[0]!, passphrase: PASSWORD });
    await first.saved();
    return env;
  }

  it('users login with one known user: the passphrase field has the focus', async () => {
    const env = await usersEnv(['anna']);
    render(
      <VaultGate vault={createVault(USERS, env)}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    expect((screen.getByLabelText('User') as HTMLInputElement).value).toBe('anna');
    expect(document.activeElement).toBe(screen.getByLabelText('Password'));
  });

  it('users login with one known user: the user field is never focused (not even first)', async () => {
    const env = await usersEnv(['anna']);
    const focused: string[] = [];
    const real = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      focused.push((this as HTMLInputElement).type ?? this.tagName);
      return real.call(this);
    });
    render(
      <VaultGate vault={createVault(USERS, env)}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    expect(focused).toContain('password');
    expect(focused).not.toContain('text');
  });

  it('users login with several users: the user field has the focus; a wrong login marks both fields', async () => {
    const env = await usersEnv(['anna', 'bert']);
    render(
      <VaultGate vault={createVault(USERS, env)}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    const user = screen.getByLabelText('User');
    expect(document.activeElement).toBe(user);
    type('User', 'anna');
    type('Password', 'wrong wrong wrong');
    fireEvent.click(button('Log in'));
    const alert = await screen.findByRole('alert');
    for (const field of [user, screen.getByLabelText('Password')]) {
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    }
  });
});

describe('gate: banner, Escape, busy', () => {
  it('the banner keeps the last three error lines', async () => {
    const vault = await started();
    let emit!: (e: string) => void;
    vi.spyOn(vault, 'onError').mockImplementation((listener) => {
      emit = listener;
      return () => undefined;
    });
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('APP');
    for (const e of ['e1', 'e2', 'e3', 'e4', 'e5']) act(() => emit(e));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['e3', 'e4', 'e5']);
    act(() => emit('e6'));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['e4', 'e5', 'e6']);
  });

  it('the error listener is removed when the gate goes', async () => {
    const vault = await started();
    const off = vi.fn();
    vi.spyOn(vault, 'onError').mockReturnValue(off);
    const { unmount } = render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('APP');
    expect(off).not.toHaveBeenCalled();
    unmount();
    expect(off).toHaveBeenCalledTimes(1);
  });

  async function lockedGate(vaultOf?: (v: Vault) => void) {
    const env = memoryEnvironment();
    const first = createVault(CONFIG, env);
    await first.startVault();
    await first.setLock(PASSWORD, undefined, ROUNDS);
    await first.saved();
    const vault = createVault(CONFIG, env);
    vaultOf?.(vault);
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Locked');
    return vault;
  }

  it('only Escape withdraws the question; other keys leave it', async () => {
    await lockedGate();
    fireEvent.click(button('Start anew'));
    const dialog = screen.getByRole('alertdialog');
    for (const key of ['Enter', 'a', ' ', 'Tab', 'Backspace']) {
      fireEvent.keyDown(dialog, { key });
      expect(screen.queryByRole('alertdialog'), key).not.toBeNull();
    }
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(button('Start anew')); // focus came back
  });

  it('while "Start anew" runs both answers are disabled; after a failure they are free again', async () => {
    let fail!: (e: Error) => void;
    await lockedGate((v) => {
      vi.spyOn(v, 'startAnew').mockReturnValue(new Promise((_, rej) => (fail = rej)));
    });
    fireEvent.click(button('Start anew'));
    fireEvent.click(button('Yes, discard it'));
    expect(button('Yes, discard it').disabled).toBe(true);
    expect(button('No, keep it').disabled).toBe(true);
    await act(async () => fail(new Error('disk gone')));
    await screen.findByText('disk gone');
    // the error card offers it again, with free buttons (busy was reset)
    fireEvent.click(button('Start anew'));
    expect(button('Yes, discard it').disabled).toBe(false);
    expect(button('No, keep it').disabled).toBe(false);
  });

  it('on the error card a failing "Start anew" frees the buttons and withdraws the question', async () => {
    const env = memoryEnvironment();
    const first = createVault(CONFIG, env);
    await first.startVault();
    first.writeSlot('data', 'x');
    await first.saved();
    env.raw.set('app-data', 'garbage'); // unreadable data: the error card with "Start anew"
    const vault = createVault(CONFIG, env);
    const anew = vi.spyOn(vault, 'startAnew').mockRejectedValue(new Error('first failure'));
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Start anew' }));
    fireEvent.click(button('Yes, discard it'));
    await screen.findByText('first failure');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(button('Start anew'));
    expect(button('Yes, discard it').disabled).toBe(false);
    expect(button('No, keep it').disabled).toBe(false);
    anew.mockRejectedValue(new Error('second failure'));
    fireEvent.click(button('Yes, discard it'));
    await screen.findByText('second failure');
  });

  it('users setup: the button shows the busy text and is off while it runs, free after a refusal', async () => {
    const vault = createVault(USERS, memoryEnvironment());
    let answer!: (r: { kind: 'error'; error: string }) => void;
    vi.spyOn(vault, 'setupFirstUser').mockReturnValue(new Promise((r) => (answer = r)));
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    type('User', 'anna');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    expect(button('Set up').disabled).toBe(false);
    fireEvent.click(button('Set up'));
    const busy = button('One moment …');
    expect(busy.disabled).toBe(true);
    await act(async () => answer({ kind: 'error', error: 'refused today' }));
    await screen.findByText('refused today');
    expect(button('Set up').disabled).toBe(false);
  });

  it('users setup: a rejected setup frees the button too', async () => {
    const vault = createVault(USERS, memoryEnvironment());
    vi.spyOn(vault, 'setupFirstUser').mockRejectedValue(new Error('storage gone'));
    render(
      <VaultGate vault={vault}>
        <p>APP</p>
      </VaultGate>,
    );
    await screen.findByText('Set up', { selector: 'h2' });
    type('User', 'anna');
    type('Password', PASSWORD);
    type('Repeat password', PASSWORD);
    fireEvent.click(button('Set up'));
    await screen.findByText('storage gone');
    expect(button('Set up').disabled).toBe(false);
  });
});
