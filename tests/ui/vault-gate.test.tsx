import { renderToString } from 'react-dom/server';
import { memoryEnvironment } from '../../src/io/environment.ts';
import { createVault } from '../../src/io/vault.ts';
import { LockSettings } from '../../src/ui/LockSettings.tsx';
import { ErrorLine, PasswordField, TextField, ui } from '../../src/ui/parts.tsx';
import { VaultGate } from '../../src/ui/VaultGate.tsx';

const vault = () => createVault({ prefix: 'app', slots: ['data'] }, memoryEnvironment());

describe('VaultGate', () => {
  it('shows only the opening message until the vault is started, never the app', () => {
    const html = renderToString(
      <VaultGate vault={vault()}>
        <p>SECRET-CONTENT</p>
      </VaultGate>,
    );
    expect(html).toContain('Opening the data');
    expect(html).not.toContain('SECRET-CONTENT');
  });

  it('uses the texts of the app, in any language', () => {
    const html = renderToString(
      <VaultGate vault={vault()} texts={{ opening: 'Öffne die Daten …', title: 'Meine App' }}>
        <p>x</p>
      </VaultGate>,
    );
    expect(html).toContain('Öffne die Daten');
    expect(html).toContain('Meine App');
    expect(html).not.toContain('Opening the data');
  });

  it('texts given to the vault reach the gate too', () => {
    const v = createVault(
      { prefix: 'app', slots: ['data'], texts: { opening: 'Un instant …' } },
      memoryEnvironment(),
    );
    const html = renderToString(
      <VaultGate vault={v}>
        <p>x</p>
      </VaultGate>,
    );
    expect(html).toContain('Un instant');
  });

  it('shows no heading without a title', () => {
    const html = renderToString(
      <VaultGate vault={vault()}>
        <p>x</p>
      </VaultGate>,
    );
    expect(html).not.toContain('<h1');
  });
});

describe('LockSettings', () => {
  it('offers to turn the lock on while it is off', () => {
    const html = renderToString(<LockSettings vault={vault()} />);
    expect(html).toContain('Turn lock on');
    expect(html).not.toContain('Lock now');
  });

  it('uses the texts of the app', () => {
    const html = renderToString(
      <LockSettings vault={vault()} texts={{ turnOnButton: 'Sperre einschalten' }} />,
    );
    expect(html).toContain('Sperre einschalten');
  });
});

describe('accessibility pieces', () => {
  it('the opening message is a status', () => {
    const html = renderToString(
      <VaultGate vault={vault()}>
        <p>x</p>
      </VaultGate>,
    );
    expect(html).toMatch(/<p role="status"[^>]*>Opening the data/);
  });

  it('an error line carries its id; an invalid field points to it', () => {
    const html = renderToString(
      <>
        <PasswordField
          label="Password"
          value=""
          onChange={() => {}}
          autoComplete="current-password"
          invalid
          describedBy="e1"
        />
        <TextField label="User" value="" onChange={() => {}} autoComplete="username" />
        <ErrorLine id="e1">Wrong</ErrorLine>
      </>,
    );
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="e1"');
    expect(html).toContain('id="e1"');
    // the valid field carries neither attribute
    expect(html.match(/aria-invalid/g)).toHaveLength(1);
  });

  it('error and hint styles fix no text colour and no opacity (dark mode)', () => {
    expect(JSON.stringify(ui.error)).not.toMatch(/"color"|opacity/);
    expect(JSON.stringify(ui.small)).not.toMatch(/"color"|opacity/);
  });
});

// Not covered here (renderToString cannot click or wait): the error banner of the open gate holds no
// nested role="alert"; LockSettings clears the success text when a new password is refused. Both need
// a DOM test (see manual_tests/).
