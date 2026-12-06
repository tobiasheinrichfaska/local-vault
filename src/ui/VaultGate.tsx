// Before the app: the vault opens. With the app lock on, the password first; after some minutes
// in the background the page locks again — by reloading, so nothing opened stays in memory.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { mergeTexts, type VaultTexts } from '../logic/texts.ts';
import { checkPassword, shouldRelock } from '../logic/vault.ts';
import type { StartResult, Vault } from '../io/vault.ts';
import { Card, ErrorLine, PasswordField, TextField, errorText, ui } from './parts.tsx';

export interface VaultGateProps {
  /**
   * Create it once at module level (or keep it with `useMemo`/`useRef`), never in the render: a new
   * instance on every render would start the vault again and again.
   */
  readonly vault: Vault;
  /** Replaces texts of the vault's own (any language); the vault's texts are the default. */
  readonly texts?: Partial<VaultTexts>;
  readonly children: ReactNode;
}

/**
 * Drops the data of this device and starts empty. The confirmation is a second step on the page
 * itself (no `window.confirm`: it can be blocked, is not styled or translated by the app and cannot
 * be tested): the button asks the question, "Yes" does it, "No" goes back.
 */
function StartAnew({
  vault,
  texts,
  question,
  onError,
}: {
  vault: Vault;
  texts: VaultTexts;
  question: string;
  onError: (e: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const questionId = useId();
  const startRef = useRef<HTMLButtonElement>(null);
  const noRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const wasAsking = useRef(false);
  // Focus follows the step: to the safe answer ("No") when the question appears, back to the start
  // button when it is withdrawn (not on the first render).
  useEffect(() => {
    if (asking) noRef.current?.focus();
    else if (wasAsking.current) startRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  // While it runs, "Yes" and "No" are disabled: keep the focus (and Escape handling) in the question.
  useEffect(() => {
    if (busy) dialogRef.current?.focus();
  }, [busy]);
  if (!asking)
    return (
      <button ref={startRef} type="button" style={ui.button} onClick={() => setAsking(true)}>
        {texts.startAnewButton}
      </button>
    );
  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="alertdialog"
      aria-label={texts.startAnewButton}
      aria-describedby={questionId}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) setAsking(false);
      }}
    >
      <p id={questionId} style={ui.error}>
        {question}
      </p>
      <button
        type="button"
        style={ui.button}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          vault
            .startAnew()
            .then(() => location.reload())
            .catch((error: unknown) => {
              setBusy(false);
              setAsking(false);
              onError(errorText(error));
            });
        }}
      >
        {texts.startAnewYes}
      </button>
      <button
        ref={noRef}
        type="button"
        style={ui.button}
        disabled={busy}
        onClick={() => setAsking(false)}
      >
        {texts.startAnewNo}
      </button>
    </div>
  );
}

function Unlock({
  vault,
  texts,
  onResult,
}: {
  vault: Vault;
  texts: VaultTexts;
  onResult: (r: StartResult) => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(false);
  const errorId = useId();
  return (
    <Card title={texts.lockedTitle}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setWrong(false);
          vault
            .unlock(password)
            .then((result) => {
              if (result) onResult(result);
              else {
                setWrong(true);
                setPassword('');
              }
            })
            .catch((error: unknown) => onResult({ kind: 'error', error: errorText(error) }))
            .finally(() => setBusy(false));
        }}
      >
        <PasswordField
          label={texts.passwordLabel}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          autoFocus
          invalid={wrong}
          describedBy={errorId}
        />
        <button type="submit" style={ui.button} disabled={busy || password === ''}>
          {busy ? texts.unlocking : texts.unlockButton}
        </button>
      </form>
      {wrong && <ErrorLine id={errorId}>{texts.wrongPassword}</ErrorLine>}
      <p style={ui.small}>{texts.forgottenHint}</p>
      <StartAnew
        vault={vault}
        texts={texts}
        question={texts.startAnewConfirmLocked}
        onError={(error) => onResult({ kind: 'error', error })}
      />
    </Card>
  );
}

/** Users mode, nothing stored yet: the first user and his passphrase. */
function UserSetup({
  vault,
  texts,
  onResult,
}: {
  vault: Vault;
  texts: VaultTexts;
  onResult: (r: StartResult) => void;
}) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  // which field the problem belongs to (only that one is marked invalid; none for storage errors etc.)
  const [problemField, setProblemField] = useState<'user' | 'password' | 'repeat' | undefined>(
    'password',
  );
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  return (
    <Card title={texts.setupTitle}>
      <p style={ui.small}>{texts.setupInfo}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const weak = checkPassword(password, repeated, texts);
          if (weak) {
            setProblemField(checkPassword(password, password, texts) ? 'password' : 'repeat');
            return setProblem(weak);
          }
          setBusy(true);
          setProblem(undefined);
          const fail = (text: string) => {
            // only a refused user name belongs to the user field; other failures belong to no field
            setProblemField(
              text === texts.invalidUser || text === vault.texts.invalidUser ? 'user' : undefined,
            );
            setProblem(text);
          };
          vault
            .setupFirstUser(user, password)
            .then((r) => (r.kind === 'error' ? fail(r.error) : onResult(r)))
            .catch((error: unknown) => fail(errorText(error)))
            .finally(() => setBusy(false));
        }}
      >
        <TextField
          label={texts.userLabel}
          value={user}
          onChange={setUser}
          autoComplete="username"
          autoFocus
          invalid={problem !== undefined && problemField === 'user'}
          describedBy={errorId}
        />
        <PasswordField
          label={texts.passwordLabel}
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          invalid={problem !== undefined && problemField === 'password'}
          describedBy={errorId}
        />
        <PasswordField
          label={texts.repeatPassword}
          value={repeated}
          onChange={setRepeated}
          autoComplete="new-password"
          invalid={problem !== undefined && problemField === 'repeat'}
          describedBy={errorId}
        />
        <button type="submit" style={ui.button} disabled={busy || user === '' || password === ''}>
          {busy ? texts.busy : texts.setupButton}
        </button>
      </form>
      {problem && <ErrorLine id={errorId}>{problem}</ErrorLine>}
    </Card>
  );
}

/** Users mode: user and passphrase. */
function UserLogin({
  vault,
  texts,
  onResult,
}: {
  vault: Vault;
  texts: VaultTexts;
  onResult: (r: StartResult) => void;
}) {
  const known = vault.users();
  const [user, setUser] = useState(known.length === 1 ? (known[0] ?? '') : '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(false);
  const errorId = useId();
  return (
    <Card title={texts.lockedTitle}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setWrong(false);
          vault
            .loginUser(user, password)
            .then((result) => {
              if (result) onResult(result);
              else {
                setWrong(true);
                setPassword('');
              }
            })
            .catch((error: unknown) => onResult({ kind: 'error', error: errorText(error) }))
            .finally(() => setBusy(false));
        }}
      >
        <TextField
          label={texts.userLabel}
          value={user}
          onChange={setUser}
          autoComplete="username"
          autoFocus={user === ''}
          invalid={wrong}
          describedBy={errorId}
        />
        <PasswordField
          label={texts.passwordLabel}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          autoFocus={user !== ''}
          invalid={wrong}
          describedBy={errorId}
        />
        <button type="submit" style={ui.button} disabled={busy || user === '' || password === ''}>
          {busy ? texts.unlocking : texts.loginButton}
        </button>
      </form>
      {wrong && <ErrorLine id={errorId}>{texts.wrongLogin}</ErrorLine>}
      <p style={ui.small}>{texts.forgottenHint}</p>
      <StartAnew
        vault={vault}
        texts={texts}
        question={texts.startAnewConfirmLocked}
        onError={(error) => onResult({ kind: 'error', error })}
      />
    </Card>
  );
}

/** The error card takes the focus when it appears (the view it replaces held it), so it is not lost. */
function ErrorView({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div ref={ref} tabIndex={-1} style={{ outline: 'none' }}>
      {children}
    </div>
  );
}

/** Opens the vault before the app (children) is shown: the lock / login / setup page, the re-lock in the background. */
export function VaultGate({ vault, texts: override, children }: VaultGateProps) {
  const texts = override ? mergeTexts(vault.texts, override) : vault.texts;
  const [start, setStart] = useState<StartResult | undefined>();
  const [errors, setErrors] = useState<readonly string[]>([]);

  // (`attempt` counts the "Try again" presses: each one starts the vault anew)
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let gone = false;
    vault
      .startVault()
      .then((s) => !gone && setStart(s))
      .catch((error: unknown) => !gone && setStart({ kind: 'error', error: errorText(error) }));
    return () => {
      gone = true;
    };
  }, [vault, attempt]);
  useEffect(() => {
    const off = vault.onError((e) => setErrors((old) => [...old.slice(-2), e]));
    return off;
  }, [vault]);

  // With the lock on: back after some minutes in the background → locked again.
  useEffect(() => {
    let hiddenSince: number | undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hiddenSince = Date.now();
      else if (vault.isLockOn() && shouldRelock(hiddenSince, Date.now())) vault.lockNow();
      else hiddenSince = undefined;
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [vault]);

  const frame = (content: ReactNode) => (
    <main style={ui.page}>
      {texts.title !== '' && <h1 style={{ fontSize: 22 }}>{texts.title}</h1>}
      {content}
    </main>
  );

  if (!start)
    return frame(
      <p role="status" style={ui.small}>
        {texts.opening}
      </p>,
    );
  if (start.kind === 'setup') {
    return frame(<UserSetup vault={vault} texts={texts} onResult={setStart} />);
  }
  if (start.kind === 'locked') {
    return frame(
      vault.config.mode === 'users' ? (
        <UserLogin vault={vault} texts={texts} onResult={setStart} />
      ) : (
        <Unlock vault={vault} texts={texts} onResult={setStart} />
      ),
    );
  }
  if (start.kind === 'error') {
    // By the structured `reason`, never by comparing texts (an app's text can be anything, even empty).
    // Without encryption or IndexedDB nothing was read and nothing is wrong with the data: giving it
    // up would not help, so neither the hint nor the "Start anew" card is offered. A transient failure
    // (closed, started anew or keys changed meanwhile) is answered by trying again, not by discarding data.
    const reason = start.reason;
    const environmentProblem =
      reason === 'cryptoUnavailable' ||
      reason === 'storageUnavailable' ||
      reason === 'configuration';
    return frame(
      <ErrorView>
        <Card title={texts.errorTitle}>
          <ErrorLine>{start.error}</ErrorLine>
          {reason === 'transient' && (
            <button
              type="button"
              style={ui.button}
              onClick={() => {
                setStart(undefined);
                setAttempt((n) => n + 1);
              }}
            >
              {texts.retry}
            </button>
          )}
          {!environmentProblem && reason !== 'transient' && (
            <>
              <p style={ui.small}>{texts.errorHint}</p>
              <StartAnew
                vault={vault}
                texts={texts}
                question={texts.startAnewConfirmError}
                onError={(error) => setStart({ kind: 'error', error })}
              />
            </>
          )}
        </Card>
      </ErrorView>,
    );
  }
  return (
    <>
      {errors.length > 0 && (
        <div style={{ ...ui.page, paddingBottom: 0 }}>
          {errors.map((e, i) => (
            <ErrorLine key={i}>{e}</ErrorLine>
          ))}
          <button type="button" style={ui.button} onClick={() => setErrors([])}>
            {texts.dismissErrors}
          </button>
        </div>
      )}
      {children}
    </>
  );
}
