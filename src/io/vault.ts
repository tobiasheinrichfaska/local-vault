// A vault (instance): opens once before the app shows anything, holds the data key in memory and
// the opened slots, and writes every change encrypted. A slot that cannot be opened (other key,
// damaged — or plain: no way back to unencrypted) is never overwritten: writing to it is refused
// and the reason shown. Each `createVault` call has its own state.
import {
  DEFAULT_BLOB_CHUNK,
  HEAD_VERSION,
  blocksFor,
  chunkKey,
  chunkLength,
  chunkPrefix,
  chunkSlot,
  headFromBytes,
  headSlot,
  headToBytes,
  legacySlot,
  isChunkKey,
  newGeneration,
  type BlobHead,
} from '../logic/blobs.ts';
import { isBlobName, storageName, validateConfig, type VaultConfig } from '../logic/config.ts';
import { RwLock, type LockMode } from '../logic/lock.ts';
import { resolveTexts, type VaultTexts } from '../logic/texts.ts';
import {
  DEFAULT_MIN_ROUNDS,
  MAX_ROUNDS,
  ROUNDS,
  bundleWithLock,
  bundleWithoutLock,
  checkPassword,
  checkRounds,
  createDataKey,
  createUserEntry,
  isSealed,
  isNewUserName,
  isWellFormed,
  sameUser,
  storedMode,
  storedNewer,
  type UserEntry,
  openUserEntry,
  parseUsersBundle,
  userEntryFromText,
  userEntryToText,
  usersBundle,
  type UsersBundle,
  open as openPiece,
  openBundle,
  openText,
  parseBundle,
  seal as sealPiece,
  sealText,
  type Bundle,
} from '../logic/vault.ts';
import {
  browserEnvironment,
  guardEnvironment,
  StorageUnavailableError,
  type StoredBlob,
  type VaultEnvironment,
} from './environment.ts';

/**
 * The outcome of an opening: `open`, `locked` (needs `unlock` / `loginUser`), `setup` (users mode, no ring
 * yet) or an `error` with its text (and a `reason` where the app may try again).
 */
export type StartResult =
  | { readonly kind: 'open' }
  | { readonly kind: 'locked' }
  /** Users mode, nothing stored yet: `setupFirstUser` (or `joinWithEntry`) comes next. */
  | { readonly kind: 'setup' }
  | { readonly kind: 'error'; readonly error: string; readonly reason?: StartErrorReason };

/**
 * Why a start failed, where it is known (the `error` text is the app's and can be anything):
 * `cryptoUnavailable` (no Web Crypto: an insecure page) and `storageUnavailable` (no IndexedDB) are
 * problems of the page, nothing is wrong with the data; `transient` (`notOpen`, `ringChanged`) means a
 * `close()`, a start anew or a key change got in the way, so trying again is right. No `reason`: the data
 * or the keys are the problem (`dataUnreadable`, `keyDamaged` ...). `configuration`: the stored keys are
 * fine but belong to the other mode (device / users): the app's `mode` is wrong, nothing to give up.
 */
export type StartErrorReason =
  'cryptoUnavailable' | 'storageUnavailable' | 'transient' | 'configuration';

/**
 * What another instance on the same page (another tab) did: `startAnew` = it gave up the device's data
 * (the data key this instance holds belongs to the old data now); `keys` = it changed the key ring or
 * bundle (user added or removed, passphrase changed, app lock turned on/off or a new password).
 */
export interface ExternalChange {
  readonly kind: 'startAnew' | 'keys';
}

export interface Vault {
  readonly config: VaultConfig;
  /** The English defaults with the app's texts on top. */
  readonly texts: VaultTexts;
  /** The browser store name of a slot (`<prefix>-<slot>`). */
  storageName(slot: string): string;
  /**
   * Before the app shows anything: the device key, the data key (made on the very first start) and,
   * without the app lock, the data. With the lock on: `locked` until `unlock`. In users mode the
   * result is `setup` (no ring yet: `setupFirstUser` / `joinWithEntry`) or `locked` (`loginUser`).
   * Call it again after `close()` or `onExternalChange`. The `StartResult` is what counts: with an
   * error result such as `dataUnreadable`, `isVaultOpen()` is still true (for the readable slots), so
   * never act on `isVaultOpen()` alone. On a vault that is open it closes it first: `readSlot` and
   * `writeSlot` throw "not open" until the result is there (what waits is stored before), and with the
   * app lock on (or users mode) the result is `locked`. Openings (`startVault`, `unlock`, `loginUser`,
   * `setupFirstUser`, `joinWithEntry`) run one after the other.
   */
  startVault(): Promise<StartResult>;
  /**
   * With the app lock on; `false` for a wrong password (no error text). (Device mode.) Reads the stored
   * bundle anew, so a lock another tab turned on counts at once; needs `startVault()` before (else the
   * `notStarted` error).
   */
  unlock(password: string): Promise<StartResult | false>;
  // ---- users mode (`config.mode === 'users'`): a key ring, the data key wrapped per user by his passphrase
  /** The first user: makes the data key, wraps it for him and opens. */
  setupFirstUser(user: string, passphrase: string, rounds?: number): Promise<StartResult>;
  /**
   * Opens with a user's passphrase; `false` for a wrong one (or an unknown user). Reads the stored ring
   * anew (a passphrase changed in another tab counts at once). In the state `setup` there is no ring: the
   * `notStarted` error, call `setupFirstUser` (or `joinWithEntry`) first.
   */
  loginUser(user: string, passphrase: string): Promise<StartResult | false>;
  /** The logged-in user (users mode, open vault). */
  currentUser(): string | undefined;
  /** Every user of the ring (known also while locked). */
  users(): readonly string[];
  /**
   * Adds a user: `by` (the logged-in user's passphrase) unwraps the data key once more to wrap it for him.
   * Returns the reason when refused, otherwise undefined.
   */
  addUser(
    user: string,
    passphrase: string,
    by: { readonly user: string; readonly passphrase: string },
    rounds?: number,
  ): Promise<string | undefined>;
  /** Removes another user (never yourself, never the last). Returns the reason when refused. */
  removeUser(user: string): Promise<string | undefined>;
  /** The logged-in user's new passphrase (the old one proves it). Returns the reason when refused. */
  changeUserPassphrase(
    user: string,
    current: string,
    next: string,
    rounds?: number,
  ): Promise<string | undefined>;
  /** A user's entry as text (what an app may keep for him on a server); undefined for an unknown user. */
  userEntry(user: string): string | undefined;
  /**
   * A fresh device (nothing stored): takes a user's entry from text (for example from a server after a
   * login there), opens it with his passphrase and keeps it as the ring. `false` for a wrong passphrase.
   */
  joinWithEntry(text: string, passphrase: string): Promise<StartResult | false>;
  isVaultOpen(): boolean;
  isLockOn(): boolean;
  /**
   * A slot as it was stored (opened), null when there is none. Throws while the vault is closed and
   * for a slot that could not be opened (never an empty value a save would write over real data).
   */
  readSlot(slot: string): string | null;
  /**
   * Takes the new state at once (readers see it) and writes it encrypted right after; the storage
   * error, if any, comes through `onError`. Returns the reason when refused (a slot that could not
   * be opened), otherwise undefined.
   */
  writeSlot(slot: string, value: string): string | undefined;
  // Blobs: encrypted bytes under free names (lower case, digits and `. _ : / -`, up to 200
  // characters) in IndexedDB, for what is too large or too many for slots (documents, blocks of a
  // big state). A blob is cut into blocks (`config.blobChunkSize`), each sealed on its own with its own
  // IV and bound to the blob name, the write, its index and the number of blocks; a small sealed head
  // under the name says which blocks belong. A write is atomic: blocks first, then the head is
  // switched in one step, then the old blocks go — a failed or interrupted write leaves the old
  // content. Blobs of the earlier format (one piece) stay readable and are replaced on the next put.
  // Unlike slots they are not held in memory: every call goes to the storage. They stay apart from
  // the slots (a slot name has no `:`), and "start anew" removes them with the slots. All of them
  // throw while the vault is closed. `putBytes` and `removeBytes` of one name run
  // one after another (per instance, and across tabs where Web Locks exist). `getBytes` is queued
  // behind them in this instance only (no Web Lock; another tab's write can change the blob meanwhile:
  // it then re-reads the head up to twice before it reports the blob unreadable). `getBytesChunks` is
  // not serialised at all.
  /**
   * Stores the bytes encrypted; resolves when stored, rejects when the browser does not store them
   * (the old content is then still there). The browser's own error stays as `error.cause`
   * (`isQuotaError(error)` tells a full storage). While writing, the storage holds old and new
   * content; in memory, besides the given bytes, about three blocks. The array is not copied (that
   * would double the memory): do not change it until the promise has resolved, or the changed bytes
   * are stored.
   */
  putBytes(name: string, bytes: Uint8Array): Promise<void>;
  /**
   * The bytes, undefined when there is no such blob; throws for one that cannot be opened (a block
   * missing, changed, moved or from another write). Peak memory: the result plus about three blocks.
   */
  getBytes(name: string): Promise<Uint8Array | undefined>;
  /**
   * Never throws at the call: an invalid name, a vault not open at the call, or one closed (or
   * started anew) before the first step, and later errors (a bad or missing block), come while
   * iterating. The open session is taken at the call.
   *
   * The same blob block by block (an old one-piece blob comes as one piece), for a large file that
   * should not be held whole in memory. Every block is checked before it is given, but whether the
   * blob is complete is only known at the end: the iteration throws at a missing or changed block —
   * discard what was taken before then. Nothing is given for a missing blob. Not serialised with
   * writes to the same name: an overwrite meanwhile makes it throw, never give a mixture.
   */
  getBytesChunks(name: string): AsyncIterable<Uint8Array>;
  /** Removes the blob (head and blocks, also blocks left over by an interrupted write). */
  removeBytes(name: string): Promise<void>;
  /** Names of all blobs, sorted; with `startsWith` only those beginning so. */
  listBytes(startsWith?: string): Promise<string[]>;
  /**
   * Names of all blobs with their size in bytes (the plain bytes, not the encrypted ones), sorted;
   * with `startsWith` only those beginning so. For showing what takes the room. A blob whose head
   * cannot be opened (also an earlier one-piece blob that cannot be opened) is listed with size 0.
   */
  listBytesInfo(startsWith?: string): Promise<{ name: string; size: number }[]>;
  /**
   * Removes the blocks that belong to no blob: what an interrupted `putBytes` (tab closed, failed
   * clean-up) left behind. A block is removed when there is no head under its name, the head is of the
   * earlier one-piece format, or the head names another write (generation). A head that cannot be
   * opened (or is of an unknown version) keeps its blocks — nothing is guessed against what might be
   * data. Never touches a blob that is complete or a write on its way: the sweep runs under an exclusive
   * lock that every blob write holds shared (in this instance always; in other tabs where the browser has
   * Web Locks — without them a sweep in one tab could remove blocks of a write another tab has not yet
   * given a head, so then sweep only while no other tab is open). Call it at the start, once the vault is
   * open. Throws while the vault is closed. Returns how many blocks it removed.
   */
  sweepBlobs(): Promise<{ removed: number }>;
  /** Resolves when everything written so far (slots and blobs) is stored. */
  saved(): Promise<void>;
  /** Every storage error after the fact (writing is asynchronous); returns the unsubscribe function. */
  onError(listener: (error: string) => void): () => void;
  /**
   * Locks without reloading the page. The vault counts as closed at once: from the call on every new read
   * and write throws as for a closed vault. What is already on its way (slot values waiting to be sealed,
   * blobs being written, a sweep) is still stored afterwards — a write is never cut off or left
   * half-way — and only then the data key, the logged-in user and the opened
   * slots are dropped from this instance. Reads that already started (`getBytes`, `getBytesChunks`)
   * stop at their next step with the not-open error. The stored keys stay: afterwards `unlock` (app lock on) or `loginUser` (users
   * mode) opens again (both read the stored bundle/ring anew, so a change of another tab counts), and
   * `startVault()` opens again without a lock (or, in users mode, reads the stored ring anew).
   * `close()` does not act on `VaultGate`: the gate keeps showing the app and `readSlot` throws, so the app
   * must react itself (reload the page or show its own login).
   * Device mode without the app lock has nothing to ask: only `startVault()` opens it again. Calling it
   * twice, or before a start, is fine. The listeners (`onError`, `onExternalChange`) stay.
   */
  close(): Promise<void>;
  /**
   * Called when another instance on the same page (another tab, same prefix) started anew or changed
   * the keys (see `ExternalChange`). This instance does not close itself: the app decides — usually
   * `close()` and, after a `startAnew`, a reload (its data key and slots are of the old data, a write
   * would put a value under the dead key into the fresh storage). Transport: a `BroadcastChannel` named
   * `<prefix>-vault`; where the browser has none, nothing is announced and nothing heard. Only
   * instances on the same origin and prefix hear each other; there is no message for a change of slot
   * or blob data. Returns the unsubscribe function.
   */
  onExternalChange(listener: (change: ExternalChange) => void): () => void;
  /** Locks now: closes (see `close`), then reloads the page. */
  lockNow(): void;
  /**
   * Gives up this device's data (unreadable, or the password forgotten): empty, under a new data key;
   * the blobs are removed too. In users mode it goes back to the setup (no ring, the first user is
   * made anew). Other tabs hear it through `onExternalChange` (`startAnew`). The vault is closed
   * afterwards: only `startVault()` opens it again.
   */
  startAnew(): Promise<void>;
  /**
   * The app lock on (or a new password; `current` is the old one when the lock is already on);
   * returns the reason when it failed (a password under 6 characters, a wrong `current`), otherwise
   * undefined. Never changes the data key.
   */
  setLock(password: string, current?: string, rounds?: number): Promise<string | undefined>;
  /** The app lock off; returns the reason when refused (a wrong `current` password), otherwise undefined. */
  removeLock(current: string): Promise<string | undefined>;
}

interface Opened {
  /** Device mode only. */
  readonly device?: CryptoKey;
  bundle?: Bundle;
  data: CryptoKey;
  readonly content: Map<string, string | null>;
  /** Slots that could not be opened — never overwritten. */
  readonly unreadable: Set<string>;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `env` defaults to the browser (IndexedDB + localStorage); tests pass `memoryEnvironment()`. */
export function createVault(config: VaultConfig, env?: VaultEnvironment): Vault {
  validateConfig(config);
  const { prefix } = config;
  const texts = resolveTexts(config.texts);
  const slots: readonly string[] = [...config.slots]; // a later change of the app's array changes nothing
  const environment = guardEnvironment(prefix, env ?? browserEnvironment(prefix, texts));
  const name = (slot: string) => {
    if (!slots.includes(slot)) throw new Error(`Unknown slot: "${slot}"`);
    return storageName(prefix, slot);
  };

  let device: CryptoKey | undefined;
  let bundle: Bundle | undefined;
  let opened: Opened | undefined;
  const waiting = new Map<string, string>(); // by slot
  let running: Promise<void> | undefined;
  const writing = new Set<Promise<void>>(); // blobs on their way
  const listeners = new Set<(error: string) => void>();
  const usersMode = config.mode === 'users';
  const minRounds = config.minRounds ?? DEFAULT_MIN_ROUNDS;
  /** The reason a round count given by the app is refused (undefined: fine or not given). */
  const roundsProblem = (rounds: number | undefined) =>
    rounds === undefined || checkRounds(rounds, minRounds)
      ? undefined
      : texts.invalidRounds(minRounds, MAX_ROUNDS);
  /** Without an explicit count: the standard one, or the configured lowest if that is higher. */
  const roundsOf = (rounds: number | undefined) => rounds ?? Math.max(ROUNDS, minRounds);
  /** Set from the call of `close` until it is done: every read and write is refused. */
  let closing: Promise<void> | undefined;
  const instanceId = [...crypto.getRandomValues(new Uint8Array(8))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const external = new Set<(change: ExternalChange) => void>();
  let unsubscribeSignal: (() => void) | undefined;
  /** Best effort: the other tabs hear it, a failure here never fails the change itself. */
  const announce = (kind: ExternalChange['kind']) => {
    try {
      environment.signal?.post(JSON.stringify({ v: 1, from: instanceId, kind }));
    } catch {
      // see above
    }
  };
  const heard = (text: string) => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const { v, from, kind } = value as Record<string, unknown>;
    if (v !== 1 || typeof from !== 'string' || from === instanceId) return;
    if (kind !== 'startAnew' && kind !== 'keys') return;
    for (const listener of [...external]) {
      try {
        listener({ kind });
      } catch {
        // one listener's bug does not stop the others
      }
    }
  };
  let ring: UsersBundle | undefined;
  let loggedUser: string | undefined;
  /** Users mode: a stored bundle that could not be read — never replaced except by `startAnew`. */
  let damaged = false;

  const report = (error: string) => {
    for (const l of [...listeners]) {
      try {
        l(error);
      } catch {
        // one listener's bug neither stops the others nor makes a write or close fail
      }
    }
  };

  async function loadContent(data: CryptoKey) {
    const content = new Map<string, string | null>();
    const unreadable = new Set<string>();
    for (const slot of slots) {
      const raw = environment.read(name(slot));
      if (raw === null) content.set(slot, null);
      // plain: never read — that would be a way back to unencrypted
      else if (!isSealed(prefix, raw)) unreadable.add(slot);
      else {
        const plain = await openText(prefix, data, name(slot), raw);
        if (plain === undefined) unreadable.add(slot);
        else content.set(slot, plain);
      }
    }
    return { content, unreadable };
  }

  // Counts every close and start anew: an opening that began before one of them must not open the
  // vault afterwards (it would undo the close).
  let epoch = 0;
  const staleOpening = (since: number) => since !== epoch || closing !== undefined;
  // A start anew that is under way: openings that begin meanwhile wait for it (they would read the
  // old bundle/slots and open with the old key), and take the epoch only afterwards.
  let anew: Promise<void> | undefined;

  // Openings (startVault, unlock, loginUser, setupFirstUser, joinWithEntry) run one after the other:
  // two side by side would let the later one replace `opened` under a slot value the app was already
  // given as accepted, which would then be dropped.
  let openingChain: Promise<unknown> = Promise.resolve();
  const opening = <T>(task: () => Promise<T>): Promise<T> => {
    const run = openingChain.then(task, task);
    openingChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  // Counts the closes: an opening that was called before one of them and runs after it (it waited in
  // the queue) must not open the vault again.
  let closes = 0;
  // Ring/lock changes (`serial`): `keyGen` moves when a change has written (or may have written) the
  // stored keys, the chain (`keysIdle`) is the changes under way. A change that is only refused (user exists,
  // wrong passphrase ...) moves nothing. An opening takes `openGen` once the changes before it are
  // finished and refuses to take over a state read or checked while a write ran (`keysUnmoved`).
  let keyGen = 0;
  let anews = 0; // counts the start anews: a ring/bundle result from before one is dropped
  let openGen = 0;
  const keysIdle = async () => {
    for (;;) {
      const c = chain;
      await c;
      if (c === chain) return;
    }
  };
  /**
   * After a read or check: waits for the key changes under way and tells whether any of them wrote
   * since this opening took `openGen`. A change that only refused moves nothing (no new read needed).
   */
  const keysUnmoved = async () => {
    await keysIdle();
    return keyGen === openGen;
  };
  /** The stored keys are written by `write`: counts it, and moves `keyGen` unless nothing was written. */
  const keyWrite = async <T extends { written: boolean }>(write: () => Promise<T>): Promise<T> => {
    let result: T | undefined;
    try {
      result = await write();
      return result;
    } finally {
      if (!result || result.written) keyGen++; // (a throw: it may have been written)
    }
  };
  const opens = <T>(task: (closedMeanwhile: () => boolean) => Promise<T>) => {
    const calledAt = closes;
    return opening(async () => {
      // a start anew under way and the ring/lock changes on their way finish first (the opening
      // would read or check against a state they are just replacing); a close() meanwhile still counts
      for (;;) {
        while (anew) await anew;
        await keysIdle();
        if (!anew) break;
      }
      openGen = keyGen;
      const closedMeanwhile = () => closes !== calledAt;
      return closedMeanwhile()
        ? ({ kind: 'error', error: texts.notOpen, reason: 'transient' } as const)
        : task(closedMeanwhile);
    });
  };

  /**
   * Stores what is waiting and then closes the open state: a slot value offered from here on is
   * refused (throws) instead of being accepted and lost when the new content replaces the old.
   */
  async function settleAndClose(): Promise<void> {
    // (again and again: a write made while waiting must be stored too)
    while (opened && (running || waiting.size)) await saved();
    opened = undefined;
    loggedUser = undefined;
  }

  const RETRY = Symbol('retry');
  async function openWith(data: CryptoKey, since: number): Promise<StartResult | typeof RETRY> {
    if (!device || !bundle) return { kind: 'error', error: texts.notStarted };
    const { content, unreadable } = await loadContent(data);
    if (staleOpening(since)) return { kind: 'error', error: texts.notOpen, reason: 'transient' };
    // a lock change ran while the content was loaded: this bundle may be overtaken, never open on it
    if (!(await keysUnmoved())) return RETRY;
    if (staleOpening(since)) return { kind: 'error', error: texts.notOpen, reason: 'transient' };
    opened = { device, bundle, data, content, unreadable };
    if (unreadable.size > 0) return { kind: 'error', error: texts.dataUnreadable };
    return { kind: 'open' };
  }

  async function openUsers(data: CryptoKey, entry: UserEntry, since: number): Promise<StartResult> {
    const { content, unreadable } = await loadContent(data);
    if (staleOpening(since)) return { kind: 'error', error: texts.notOpen, reason: 'transient' };
    // the entry was removed or replaced (ring change of this instance) while logging in
    const unmoved = await keysUnmoved();
    if (staleOpening(since)) return { kind: 'error', error: texts.notOpen, reason: 'transient' };
    const now = ring?.entries.find((e) => e.user === entry.user);
    if (!now || now.iv !== entry.iv || now.ct !== entry.ct || !unmoved)
      return { kind: 'error', error: texts.ringChanged, reason: 'transient' };
    opened = { data, content, unreadable };
    loggedUser = entry.user;
    if (unreadable.size > 0) return { kind: 'error', error: texts.dataUnreadable };
    return { kind: 'open' };
  }

  const unreachable = (error: unknown): StartResult => ({
    kind: 'error',
    error: texts.storageUnreachable(message(error)),
    ...(error instanceof StorageUnavailableError ? { reason: 'storageUnavailable' as const } : {}),
  });

  const needUsers = () => {
    if (!usersMode) throw new Error(texts.notUsersMode);
  };

  // Ring changes of this instance run one after the other (each builds on the stored ring, not on
  // a copy taken before an await) ...
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = chain.then(task, task);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  // ... and against another tab or instance: the change is made on what is stored at that moment, in
  // one step of the storage (never on this instance's older view, which could bring a removed user back).
  async function changeRing(
    anewAt: number,
    change: (current: UsersBundle) => readonly UserEntry[] | string,
  ): Promise<string | undefined> {
    let refusal: string | undefined;
    let seen: UsersBundle | undefined;
    // `anewAt`: read by the caller before its first await. A start anew since then killed the key this
    // change was made for: it neither writes nor puts a result into memory.
    if (anewAt !== anews) return texts.notOpen;
    try {
      const result = await keyWrite(() =>
        environment.updateBundle((stored) => {
          if (stored === undefined) {
            refusal = texts.notStarted;
            return undefined;
          }
          const current = parseUsersBundle(prefix, stored, minRounds);
          if (!current) {
            refusal = texts.keyDamaged;
            return undefined;
          }
          seen = current;
          const entries = change(current);
          if (typeof entries === 'string') {
            refusal = entries;
            return undefined;
          }
          return usersBundle(prefix, entries);
        }),
      );
      if (seen && anewAt === anews)
        ring = parseUsersBundle(prefix, result.value, minRounds) ?? seen;
      if (result.written) announce('keys');
      if (!refusal && anewAt !== anews) return texts.notOpen;
    } catch (error) {
      return texts.notSaved(message(error));
    }
    return refusal;
  }

  /**
   * Stored keys that this instance cannot read, named by their marker: the other mode or a newer
   * version of the package (`configuration`: nothing is damaged, "start anew" would only lose data),
   * otherwise plainly damaged (no `reason`).
   */
  const keyProblem = (
    stored: unknown,
  ): { kind: 'error'; error: string; reason?: 'configuration' } => {
    const mode = storedMode(prefix, stored);
    if (mode !== undefined && mode !== (usersMode ? 'users' : 'device'))
      return { kind: 'error', error: texts.modeMismatch, reason: 'configuration' };
    if (storedNewer(prefix, stored))
      return { kind: 'error', error: texts.newerVersion, reason: 'configuration' };
    return { kind: 'error', error: texts.keyDamaged };
  };

  /** The very first ring: only where nothing is stored — a tab that was faster keeps its ring. */
  async function createRing(
    entry: UserEntry,
    anewAt: number,
    since: number,
  ): Promise<Extract<StartResult, { kind: 'error' }> | undefined> {
    // a start anew ran while the entry was derived: its key is dead, write nothing (checked again in
    // the storage step itself, which is the last moment this can still be stopped)
    // A close() (epoch) is stopped the same way: the opening would answer `notOpen` anyway, and a ring
    // written then would make that answer a lie (a retry would find a ring, `setupFirstUser` `alreadySetUp`).
    if (anewAt !== anews || since !== epoch)
      return { kind: 'error', error: texts.notOpen, reason: 'transient' };
    try {
      const result = await environment.updateBundle((stored) =>
        stored === undefined && anewAt === anews && since === epoch
          ? usersBundle(prefix, [entry])
          : undefined,
      );
      // a start anew since the call began (`anewAt`, read before its first await) emptied or will empty
      // the storage: a ring put into memory now would be a ghost (login with a dead key)
      if (anewAt !== anews) {
        if (result.written) announce('keys');
        return { kind: 'error', error: texts.notOpen, reason: 'transient' };
      }
      if (result.written) {
        ring = parseUsersBundle(prefix, result.value, minRounds);
        announce('keys');
        return undefined;
      }
      // closed while the storage step ran: nothing was written (the step refused), the opening ends
      if (since !== epoch) return { kind: 'error', error: texts.notOpen, reason: 'transient' };
      const other = parseUsersBundle(prefix, result.value, minRounds);
      if (other) {
        ring = other;
        return { kind: 'error', error: texts.alreadySetUp };
      }
      const problem = keyProblem(result.value);
      if (!problem.reason) damaged = true;
      return problem;
    } catch (error) {
      return { kind: 'error', error: texts.notSaved(message(error)) };
    }
  }

  function requireOpen(): Opened {
    if (!opened || closing) throw new Error(texts.notOpen);
    return opened;
  }

  async function work(): Promise<void> {
    try {
      for (;;) {
        const next = waiting.entries().next();
        if (next.done) return;
        const [slot, value] = next.value;
        waiting.delete(slot);
        const o = opened;
        if (!o) continue;
        try {
          const sealed = await sealText(prefix, o.data, name(slot), value);
          // started anew (or closed) while sealing: this value belongs to the old key, never write it
          if (opened !== o) continue;
          environment.write(name(slot), sealed);
        } catch (error) {
          report(texts.notSaved(message(error)));
        }
      }
    } finally {
      running = undefined;
    }
  }

  const sameBundle = (x: Bundle, y: Bundle) =>
    x.kind === y.kind &&
    x.iv === y.iv &&
    x.ct === y.ct &&
    (x.kind !== 'password' ||
      (y.kind === 'password' &&
        x.salt === y.salt &&
        x.ivPassword === y.ivPassword &&
        x.rounds === y.rounds));

  /**
   * Runs after the earlier ring/lock changes of this instance, and writes only if the stored bundle is
   * still the one this instance opened with (another tab may have changed the lock meanwhile).
   */
  function rewrap(
    check: () => string | undefined,
    make: (data: CryptoKey) => Promise<Bundle>,
    password?: string,
  ): Promise<string | undefined> {
    return serial(async () => {
      const o = requireOpen();
      if (usersMode || !o.device || !o.bundle) return texts.notDeviceMode;
      const refused = check();
      if (refused) return refused;
      const before = o.bundle;
      const anewAt = anews;
      const extractable = await openBundle(prefix, o.device, before, password, true);
      if (!extractable) return texts.wrongCurrentPassword;
      const next = await make(extractable);
      let changed = false;
      try {
        const result = await keyWrite(() =>
          environment.updateBundle((stored) => {
            const current = parseBundle(prefix, stored, minRounds);
            if (!current || !sameBundle(current, before)) {
              changed = true;
              return undefined;
            }
            return next;
          }),
        );
        if (!result.written)
          return changed ? texts.lockChangedElsewhere : texts.notSaved(texts.notStarted);
      } catch (error) {
        return texts.notSaved(message(error));
      }
      // (after a start anew the stored bundle is another one, this one is dead)
      if (anewAt === anews) {
        o.bundle = next;
        bundle = next;
      }
      announce('keys');
      return undefined;
    });
  }

  const blobName = (name: string) => {
    if (!isBlobName(name)) throw new Error(`Invalid blob name: "${name}"`);
    return name;
  };
  const chunkSize = config.blobChunkSize ?? DEFAULT_BLOB_CHUNK;

  // Calls on one blob name run one after another: a write that sweeps the old blocks must not meet a
  // second write of the same name (whose fresh blocks it would take for old ones) or a reader.
  const queues = new Map<string, Promise<unknown>>();
  function perName<T>(name: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(name) ?? Promise.resolve()).then(work, work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(name, tail);
    void tail.then(() => {
      if (queues.get(name) === tail) queues.delete(name);
    });
    return run;
  }

  // Blob writes hold this lock shared, the sweep exclusive (see `sweepBlobs`).
  const ownLock = new RwLock();
  const withBlobLock = <T>(mode: LockMode, work: () => Promise<T>): Promise<T> =>
    environment.blobLock ? environment.blobLock(mode, work) : ownLock.run(mode, work);

  const unreadable = () => new Error(texts.slotUnreadable);
  /** A read that is on its way stops at its next step once the instance is closed (or opened anew). */
  const stillOpen = (o: Opened) => {
    if (opened !== o || closing) throw new Error(texts.notOpen);
  };
  // A write or remove of one name: alone among all instances on this storage (where the environment can).
  const withNameLock = <T>(blob: string, work: () => Promise<T>): Promise<T> =>
    environment.nameLock ? environment.nameLock(blob, work) : work();
  const BLOCK_KEY = /^~([^#]+)#([0-9a-f]{16})#\d+$/;

  /**
   * The generation the head of `name` names; `null` when the blob has no head in blocks (none, or the
   * earlier one-piece format) so that every block of it is a leftover; `''` when the head is there but
   * cannot be judged (cannot be opened, other version) so that its blocks are kept.
   */
  async function headGeneration(
    data: CryptoKey,
    name: string,
    exists: boolean,
  ): Promise<string | null> {
    if (!exists) return null;
    const record = await environment.readBlob(name);
    if (!record) return ''; // there is a value under the name that is no piece: not ours to judge
    if (record.v === undefined) return null;
    if (record.v !== HEAD_VERSION) return '';
    try {
      return (await openHead(data, name, record)).gen;
    } catch {
      return '';
    }
  }

  /** The head of a blob in blocks, opened; throws for anything that is not a head of this name. */
  async function openHead(data: CryptoKey, name: string, record: StoredBlob): Promise<BlobHead> {
    if (record.v !== HEAD_VERSION) throw unreadable();
    const plain = await openPiece(prefix, data, headSlot(name), record);
    const head = plain && headFromBytes(plain);
    if (!head) throw unreadable();
    return head;
  }

  /** The blocks of a blob in order, each checked (name, write, index, count, length) before it is given. */
  async function* blocks(o: Opened, name: string, head: BlobHead): AsyncGenerator<Uint8Array> {
    for (let index = 0; index < head.count; index++) {
      stillOpen(o);
      const record = await environment.readBlob(chunkKey(name, head.gen, index));
      const plain =
        record &&
        (await openPiece(prefix, o.data, chunkSlot(name, head.gen, index, head.count), record));
      stillOpen(o);
      if (!plain || plain.length !== chunkLength(head, index)) throw unreadable();
      yield plain;
    }
  }

  /**
   * Whether the head of `name` is no longer the write `gen` (another tab wrote anew or removed it, and
   * took the old blocks with it). Then a read that failed on a block is repeated, not reported.
   */
  async function headMoved(o: Opened, name: string, gen: string): Promise<boolean> {
    stillOpen(o);
    let record: Awaited<ReturnType<typeof environment.readBlob>>;
    try {
      record = await environment.readBlob(name);
    } catch {
      // cannot re-read: the caller reports its original error
      return false;
    }
    stillOpen(o);
    if (!record || record.v !== HEAD_VERSION) return true;
    try {
      return (await openHead(o.data, name, record)).gen !== gen;
    } catch {
      return false;
    }
  }

  /** How often a read starts again after it met a write of another tab. */
  const READ_RETRIES = 2;

  async function* readChunks(o: Opened, name: string): AsyncGenerator<Uint8Array> {
    for (let attempt = 0; ; attempt++) {
      stillOpen(o);
      const record = await environment.readBlob(name);
      stillOpen(o);
      if (!record) return;
      if (record.v === undefined) {
        // the earlier format: one piece bound to `blob:<name>`
        const plain = await openPiece(prefix, o.data, legacySlot(name), record);
        stillOpen(o);
        if (!plain) throw unreadable();
        yield plain;
        return;
      }
      const head = await openHead(o.data, name, record);
      stillOpen(o);
      let given = 0;
      try {
        for await (const part of blocks(o, name, head)) {
          given++;
          yield part;
        }
        return;
      } catch (error) {
        // only before the first block went out can the read start over without repeating bytes
        if (given > 0 || attempt >= READ_RETRIES || !(await headMoved(o, name, head.gen)))
          throw error;
      }
    }
  }

  async function writeBlocks(data: CryptoKey, name: string, bytes: Uint8Array) {
    const gen = newGeneration();
    const count = blocksFor(bytes.length, chunkSize);
    const written: string[] = [];
    try {
      for (let index = 0; index < count; index++) {
        const part = bytes.subarray(index * chunkSize, (index + 1) * chunkSize);
        const { iv, ct } = await sealPiece(prefix, data, chunkSlot(name, gen, index, count), part);
        const key = chunkKey(name, gen, index);
        written.push(key); // before the write: a half-written block is cleaned up too
        await environment.writeBlob(key, { iv, ct });
      }
      const head: BlobHead = { gen, count, size: bytes.length, chunk: chunkSize };
      const sealed = await sealPiece(prefix, data, headSlot(name), headToBytes(head));
      // the one step that switches from the old content to the new
      await environment.writeBlob(name, { v: HEAD_VERSION, iv: sealed.iv, ct: sealed.ct });
    } catch (error) {
      try {
        await environment.removeBlobs(written);
      } catch {
        // left over blocks belong to no head; the next write or remove of this name sweeps them
      }
      throw error;
    }
    // the old content is gone from now on: sweep its blocks (and any leftovers); a failure here is
    // harmless — the blocks belong to no head
    try {
      const keep = `${chunkPrefix(name)}${gen}#`;
      const stale = (await environment.listBlobKeys(chunkPrefix(name))).filter(
        (k) => !k.startsWith(keep),
      );
      await environment.removeBlobs(stale);
    } catch {
      // see above
    }
  }

  async function track(write: Promise<void>): Promise<void> {
    const tracked = write.then(
      () => undefined,
      () => undefined,
    );
    writing.add(tracked);
    try {
      await write;
    } finally {
      writing.delete(tracked);
    }
  }

  const saved = async () => {
    await (running ?? Promise.resolve());
    await Promise.all([...writing]);
  };

  function close(): Promise<void> {
    // every call counts, also a second one while the first is still running: an opening started in
    // between must not open the vault after the close
    epoch++;
    closes++;
    closing ??= (async () => {
      try {
        await chain; // ring and lock changes on their way are finished, queued ones are refused
        await saved(); // new writes are refused from now on, so this settles
        const o = opened;
        opened = undefined;
        loggedUser = undefined;
        waiting.clear();
        if (o) {
          o.content.clear();
          o.unreadable.clear();
        }
      } finally {
        closing = undefined;
      }
    })();
    return closing;
  }

  async function anewRun(): Promise<void> {
    // First stop everything that could still write: the pending slot values go, the open state
    // goes (a write that is just being sealed sees it and drops its value), then wait for it.
    epoch++;
    anews++; // ring/lock changes on their way do not put their (now dead) result into memory
    waiting.clear();
    opened = undefined;
    loggedUser = undefined;
    await (running ?? Promise.resolve());
    await Promise.all([...writing]);
    for (const slot of slots) environment.remove(name(slot));
    // exclusive: no blob write of another tab is half-way while the records go
    await withBlobLock('exclusive', () => environment.clearBlobs());
    if (usersMode) {
      await environment.clearBundle();
      ring = undefined;
      damaged = false;
      announce('startAnew');
      return;
    }
    const d = device ?? (await environment.deviceKey());
    const fresh = await bundleWithoutLock(prefix, d, await createDataKey());
    await environment.writeBundle(fresh);
    device = d;
    bundle = fresh;
    announce('startAnew');
  }

  async function startOnce(): Promise<StartResult | typeof RETRY> {
    const since = epoch;
    // what is waiting to be written belongs to the open state: store it, never drop it
    if (closing) await closing;
    await settleAndClose();
    // (an insecure page has no `crypto.subtle`: say so instead of a raw TypeError)
    if (typeof globalThis.crypto?.subtle?.generateKey !== 'function')
      return { kind: 'error', error: texts.cryptoUnavailable, reason: 'cryptoUnavailable' };
    if (usersMode) {
      try {
        const stored = await environment.readBundle();
        // a start anew (or close) ran while reading: this is the old state, never take it over
        if (staleOpening(since))
          return { kind: 'error', error: texts.notOpen, reason: 'transient' };
        if (!(await keysUnmoved())) return RETRY;
        if (staleOpening(since))
          return { kind: 'error', error: texts.notOpen, reason: 'transient' };
        damaged = false;
        if (stored === undefined) {
          ring = undefined;
          return { kind: 'setup' };
        }
        const read = parseUsersBundle(prefix, stored, minRounds);
        if (!read) {
          const problem = keyProblem(stored);
          if (!problem.reason) damaged = true;
          return problem;
        }
        ring = read;
        return { kind: 'locked' };
      } catch (error) {
        return unreachable(error);
      }
    }
    try {
      const deviceKey = await environment.deviceKey();
      const storedBundle = await environment.readBundle();
      if (staleOpening(since)) return { kind: 'error', error: texts.notOpen, reason: 'transient' };
      if (!(await keysUnmoved())) return RETRY;
      if (staleOpening(since)) return { kind: 'error', error: texts.notOpen, reason: 'transient' };
      device = deviceKey;
      const read = parseBundle(prefix, storedBundle, minRounds);
      if (storedBundle !== undefined && !read) return keyProblem(storedBundle);
      if (!read) {
        // first start: put-if-absent in one step, so a second tab starting at the same moment
        // takes this key instead of making another one (two keys = one tab's data unreadable)
        const fresh = await bundleWithoutLock(prefix, deviceKey, await createDataKey());
        if (staleOpening(since))
          return { kind: 'error', error: texts.notOpen, reason: 'transient' };
        const result = await environment.updateBundle((stored) =>
          stored === undefined ? fresh : undefined,
        );
        if (staleOpening(since))
          return { kind: 'error', error: texts.notOpen, reason: 'transient' };
        const now = parseBundle(prefix, result.value, minRounds);
        if (!now) return { kind: 'error', error: texts.keyDamaged };
        bundle = now;
      } else bundle = read;
      if (bundle.kind === 'password') return { kind: 'locked' };
      const data = await openBundle(prefix, device, bundle);
      if (!data) return { kind: 'error', error: texts.keyMismatch };
      return await openWith(data, since);
    } catch (error) {
      return unreachable(error);
    }
  }

  return {
    config,
    texts,
    storageName: name,

    startVault: () =>
      opens(async (closedMeanwhile) => {
        // a ring/lock change that ran during the reading: read again (never take over a stale state)
        for (let attempt = 0; attempt < 5; attempt++) {
          const r = await startOnce();
          if (r !== RETRY) return r;
          await keysIdle();
          // a close() while waiting counts: never open after it
          if (closedMeanwhile())
            return { kind: 'error', error: texts.notOpen, reason: 'transient' } as const;
          openGen = keyGen;
        }
        return { kind: 'error', error: texts.ringChanged, reason: 'transient' } as const;
      }),

    unlock: (password) =>
      opens(async () => {
        if (usersMode) return { kind: 'error', error: texts.notDeviceMode };
        if (!device || !bundle) return { kind: 'error', error: texts.notStarted };
        const since = epoch;
        try {
          // the stored bundle decides, never this instance's older view (another tab may have turned
          // the app lock on: an instance that knows no lock must not open without the password)
          const stored = await environment.readBundle();
          if (staleOpening(since))
            return { kind: 'error', error: texts.notOpen, reason: 'transient' };
          const fresh = parseBundle(prefix, stored, minRounds);
          if (!fresh)
            return stored === undefined
              ? { kind: 'error', error: texts.notStarted }
              : keyProblem(stored);
          // a key change ran while reading: this is an older state, never take it over as the view
          if (!(await keysUnmoved()))
            return { kind: 'error', error: texts.ringChanged, reason: 'transient' };
          if (staleOpening(since))
            return { kind: 'error', error: texts.notOpen, reason: 'transient' };
          bundle = fresh;
          const data = await openBundle(prefix, device, fresh, password);
          if (!data) return false;
          // unsaved slot values must reach the storage before the content is read from it; from then
          // on a write is refused until the content is read (never accepted and then lost)
          await settleAndClose();
          const r = await openWith(data, since);
          return r === RETRY ? { kind: 'error', error: texts.ringChanged, reason: 'transient' } : r;
        } catch (error) {
          return unreachable(error);
        }
      }),

    isVaultOpen: () => opened !== undefined && !closing,
    isLockOn: () => (usersMode ? ring !== undefined : bundle?.kind === 'password'),

    readSlot(slot) {
      name(slot); // unknown slot throws
      const o = requireOpen();
      if (o.unreadable.has(slot)) throw new Error(texts.slotUnreadable);
      return o.content.get(slot) ?? null;
    },

    writeSlot(slot, value) {
      name(slot);
      const o = requireOpen();
      if (o.unreadable.has(slot)) {
        const error = texts.notSavedUnreadable;
        report(error);
        return error;
      }
      // a lone surrogate would be stored as U+FFFD: the memory would differ from the storage
      if (typeof value === 'string' && !isWellFormed(value)) {
        const error = texts.slotNotWellFormed;
        report(error);
        return error;
      }
      o.content.set(slot, value);
      waiting.set(slot, value);
      running ??= Promise.resolve().then(work);
      return undefined;
    },

    saved,

    async putBytes(name, bytes) {
      blobName(name);
      // an ArrayBuffer, a string or a wider typed array would be cut or counted wrongly and replace
      // the old blob by an unreadable one: refuse before anything is written
      const given: unknown = bytes;
      // (the tag check covers a Uint8Array made in another realm)
      if (
        !(given instanceof Uint8Array) &&
        Object.prototype.toString.call(given) !== '[object Uint8Array]'
      ) {
        throw new Error(texts.notSaved('putBytes needs a Uint8Array.'));
      }
      const o = requireOpen();
      await track(
        withBlobLock('shared', () =>
          perName(name, () =>
            withNameLock(name, async () => {
              try {
                await writeBlocks(o.data, name, bytes);
              } catch (error) {
                throw new Error(texts.notSaved(message(error)), { cause: error });
              }
            }),
          ),
        ),
      );
    },

    async getBytes(name) {
      blobName(name);
      const o = requireOpen();
      return perName(name, async () => {
        for (let attempt = 0; ; attempt++) {
          stillOpen(o);
          const record = await environment.readBlob(name);
          stillOpen(o);
          if (!record) return undefined;
          if (record.v === undefined) {
            const plain = await openPiece(prefix, o.data, legacySlot(name), record);
            stillOpen(o);
            if (!plain) throw unreadable();
            return plain;
          }
          const head = await openHead(o.data, name, record);
          stillOpen(o);
          let out: Uint8Array;
          try {
            out = new Uint8Array(head.size);
          } catch {
            throw unreadable(); // a head that announces more than memory can hold
          }
          try {
            let at = 0;
            for await (const part of blocks(o, name, head)) {
              out.set(part, at);
              at += part.length;
            }
            return out;
          } catch (error) {
            // another tab may have written anew meanwhile and swept the blocks this head names
            if (attempt >= READ_RETRIES || !(await headMoved(o, name, head.gen))) throw error;
          }
        }
      });
    },

    // (never throws at the call: an invalid name or a closed vault shows at the first step. The open
    // instance is taken at the call, so a close/start between the call and the first step does not
    // hand the new session's data to this iteration)
    getBytesChunks(name) {
      const at = opened && !closing ? opened : undefined;
      return (async function* () {
        blobName(name);
        if (!at) throw new Error(texts.notOpen);
        stillOpen(at);
        yield* readChunks(at, name);
      })();
    },

    async removeBytes(name) {
      blobName(name);
      requireOpen();
      await track(
        withBlobLock('shared', () =>
          perName(name, () =>
            withNameLock(name, async () => {
              await environment.removeBlob(name); // the head first: no half blob stays readable
              await environment.removeBlobs(await environment.listBlobKeys(chunkPrefix(name)));
            }),
          ),
        ),
      );
    },

    async sweepBlobs() {
      const o = requireOpen();
      let removed = 0;
      await track(
        withBlobLock('exclusive', async () => {
          const all = await environment.listBlobKeys();
          const names = new Set(all.filter((k) => !isChunkKey(k)));
          const orphans: string[] = [];
          const heads = new Map<string, string | null>(); // name -> generation, null: no head, '': keep all
          for (const key of all) {
            const m = BLOCK_KEY.exec(key);
            if (!m) continue; // not a block key of this format: left alone
            const [, blobOf, gen] = m as unknown as [string, string, string];
            let current = heads.get(blobOf);
            if (current === undefined) {
              current = await headGeneration(o.data, blobOf, names.has(blobOf));
              heads.set(blobOf, current);
            }
            if (current !== '' && gen !== current) orphans.push(key);
          }
          await environment.removeBlobs(orphans);
          removed = orphans.length;
        }),
      );
      return { removed };
    },

    async listBytes(startsWith = '') {
      const o = requireOpen();
      const keys = await environment.listBlobKeys(startsWith);
      stillOpen(o);
      return keys.filter(isBlobName);
    },

    async listBytesInfo(startsWith = '') {
      const o = requireOpen();
      const info: { name: string; size: number }[] = [];
      const heads = await environment.listBlobHeads();
      stillOpen(o);
      for (const { name, record } of heads) {
        if (!name.startsWith(startsWith) || !isBlobName(name)) continue;
        let size = 0;
        if (record.v === undefined) {
          // the earlier format: the piece is opened (as a head is), a damaged one is listed with size 0
          size = (await openPiece(prefix, o.data, legacySlot(name), record))?.length ?? 0;
          stillOpen(o);
        } else {
          try {
            size = (await openHead(o.data, name, record)).size;
          } catch {
            // an unopenable head: listed, size unknown
          }
          stillOpen(o);
        }
        info.push({ name, size });
      }
      return info;
    },

    onError(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close,

    onExternalChange(listener) {
      if (!unsubscribeSignal && environment.signal)
        unsubscribeSignal = environment.signal.subscribe(heard); // throws: nothing is registered
      external.add(listener);
      return () => {
        external.delete(listener);
        if (external.size === 0) {
          unsubscribeSignal?.();
          unsubscribeSignal = undefined;
        }
      };
    },

    lockNow() {
      void close().finally(() => location.reload());
    },

    async startAnew() {
      // an earlier start anew finishes first: two runs side by side could write their bundles in
      // either order and leave one that does not match the key that was opened meanwhile
      while (anew) await anew;
      const run = anewRun();
      const mark = run.then(
        () => undefined,
        () => undefined,
      );
      anew = mark;
      try {
        await run;
      } finally {
        if (anew === mark) anew = undefined;
      }
    },

    async setLock(password, current, rounds) {
      const o = requireOpen();
      if (usersMode || !o.device) return texts.notDeviceMode;
      const dk = o.device;
      const bad = roundsProblem(rounds);
      if (bad) return bad;
      const weak = checkPassword(password, password, texts);
      if (weak) return weak;
      return rewrap(
        () => undefined,
        (d) => bundleWithLock(prefix, dk, d, password, roundsOf(rounds), minRounds),
        current,
      );
    },

    async removeLock(current) {
      const o = requireOpen();
      if (usersMode || !o.device) return texts.notDeviceMode;
      const dk = o.device;
      return rewrap(
        () => undefined,
        (d) => bundleWithoutLock(prefix, dk, d),
        current,
      );
    },

    // ---- users mode

    setupFirstUser: (user, passphrase, rounds) =>
      opens(async () => {
        needUsers();
        if (ring) return { kind: 'error', error: texts.alreadySetUp };
        if (damaged) return { kind: 'error', error: texts.keyDamaged };
        if (!isNewUserName(user)) return { kind: 'error', error: texts.invalidUser };
        const weak = checkPassword(passphrase, passphrase, texts);
        if (weak) return { kind: 'error', error: weak };
        const bad = roundsProblem(rounds);
        if (bad) return { kind: 'error', error: bad };
        const since = epoch;
        const anewAt = anews;
        try {
          const entry = await createUserEntry(
            prefix,
            user,
            passphrase,
            await createDataKey(),
            roundsOf(rounds),
            minRounds,
          );
          const problem = await createRing(entry, anewAt, since);
          if (problem) return problem;
          const data = await openUserEntry(prefix, entry, passphrase);
          return data ? openUsers(data, entry, since) : { kind: 'error', error: texts.keyMismatch };
        } catch (error) {
          return unreachable(error);
        }
      }),

    loginUser: (user, passphrase) =>
      opens(async () => {
        needUsers();
        if (!ring) return { kind: 'error', error: texts.notStarted };
        const since = epoch;
        try {
          // the stored ring decides, never this instance's older view (a passphrase changed or a user
          // removed in another tab must count at once)
          const stored = await environment.readBundle();
          if (staleOpening(since))
            return { kind: 'error', error: texts.notOpen, reason: 'transient' };
          const fresh = parseUsersBundle(prefix, stored, minRounds);
          if (!fresh)
            return stored === undefined
              ? { kind: 'error', error: texts.notStarted }
              : keyProblem(stored);
          // a key change ran while reading: this is an older state, never take it over as the view
          if (!(await keysUnmoved()))
            return { kind: 'error', error: texts.ringChanged, reason: 'transient' };
          if (staleOpening(since))
            return { kind: 'error', error: texts.notOpen, reason: 'transient' };
          ring = fresh;
          const entry = ring.entries.find((e) => sameUser(e.user, user));
          if (!entry || typeof passphrase !== 'string') return false;
          const data = await openUserEntry(prefix, entry, passphrase);
          if (!data) return false;
          await settleAndClose(); // unsaved slot values first, then the content is read
          return await openUsers(data, entry, since);
        } catch (error) {
          return unreachable(error);
        }
      }),

    currentUser: () => (opened && !closing ? loggedUser : undefined),
    users: () => ring?.entries.map((e) => e.user) ?? [],

    async addUser(user, passphrase, by, rounds) {
      needUsers();
      requireOpen();
      const anewAt = anews; // before the queue and the key derivation: see changeRing
      return serial(async () => {
        requireOpen(); // closed while this change was queued
        if (!ring) return texts.notStarted;
        if (!isNewUserName(user)) return texts.invalidUser;
        if (ring.entries.some((e) => sameUser(e.user, user))) return texts.userExists;
        const weak = checkPassword(passphrase, passphrase, texts);
        if (weak) return weak;
        const bad = roundsProblem(rounds);
        if (bad) return bad;
        if (typeof by?.user !== 'string' || typeof by.passphrase !== 'string')
          return texts.wrongCurrentPassword;
        const own = ring.entries.find((e) => sameUser(e.user, by.user));
        const data = own && (await openUserEntry(prefix, own, by.passphrase, true));
        if (!own || !data) return texts.wrongCurrentPassword;
        const entry = await createUserEntry(
          prefix,
          user,
          passphrase,
          data,
          roundsOf(rounds),
          minRounds,
        );
        return changeRing(anewAt, (current) => {
          if (current.entries.some((e) => sameUser(e.user, user))) return texts.userExists;
          // the one who vouches must still be there (another tab may have removed him)
          const mine = current.entries.find((e) => e.user === own.user);
          if (!mine) return texts.ringChanged;
          // the ring was replaced meanwhile (start anew + new setup, or his passphrase changed): his
          // entry then wraps another data key, never hand that on to the new user
          if (mine.iv !== own.iv || mine.ct !== own.ct) return texts.ringChanged;
          return [...current.entries, entry];
        });
      });
    },

    async removeUser(user) {
      needUsers();
      requireOpen();
      const anewAt = anews; // before the queue and the key derivation: see changeRing
      return serial(async () => {
        requireOpen(); // closed while this change was queued
        if (!ring) return texts.notStarted;
        return changeRing(anewAt, (current) => {
          // (read here, after the awaits: a login may have finished meanwhile)
          if (loggedUser !== undefined && sameUser(user, loggedUser)) return texts.cannotRemoveSelf;
          if (!current.entries.some((e) => sameUser(e.user, user))) return texts.unknownUser;
          if (current.entries.length <= 1) return texts.lastUser;
          return current.entries.filter((e) => !sameUser(e.user, user));
        });
      });
    },

    async changeUserPassphrase(user, current, next, rounds) {
      needUsers();
      requireOpen();
      const anewAt = anews; // before the queue and the key derivation: see changeRing
      return serial(async () => {
        requireOpen(); // closed while this change was queued
        if (!ring) return texts.notStarted;
        if (loggedUser === undefined || !sameUser(user, loggedUser)) return texts.unknownUser;
        if (typeof current !== 'string') return texts.wrongCurrentPassword;
        const weak = checkPassword(next, next, texts);
        if (weak) return weak;
        const bad = roundsProblem(rounds);
        if (bad) return bad;
        const own = ring.entries.find((e) => sameUser(e.user, user));
        const data = own && (await openUserEntry(prefix, own, current, true));
        if (!own || !data) return texts.wrongCurrentPassword;
        const fresh = await createUserEntry(
          prefix,
          own.user,
          next,
          data,
          roundsOf(rounds),
          minRounds,
        );
        return changeRing(anewAt, (stored) => {
          // another user logged in meanwhile: his login, not this change, is what counts now
          if (loggedUser === undefined || !sameUser(user, loggedUser)) return texts.unknownUser;
          const mine = stored.entries.find((e) => e.user === own.user);
          if (!mine) return texts.unknownUser;
          // changed elsewhere meanwhile (another tab set a passphrase): never overwrite it blindly
          if (mine.iv !== own.iv || mine.ct !== own.ct) return texts.ringChanged;
          return stored.entries.map((e) => (e === mine ? fresh : e));
        });
      });
    },

    userEntry(user) {
      needUsers();
      const entry = ring?.entries.find((e) => sameUser(e.user, user));
      return entry ? userEntryToText(prefix, entry) : undefined;
    },

    joinWithEntry: (text, passphrase) =>
      opens(async () => {
        needUsers();
        if (ring) return { kind: 'error', error: texts.alreadySetUp };
        if (damaged) return { kind: 'error', error: texts.keyDamaged };
        const entry = userEntryFromText(prefix, text, minRounds);
        if (!entry) return { kind: 'error', error: texts.entryUnreadable };
        const since = epoch;
        const anewAt = anews;
        try {
          const data = await openUserEntry(prefix, entry, passphrase);
          if (!data) return false;
          const problem = await createRing(entry, anewAt, since);
          return problem ?? (await openUsers(data, entry, since));
        } catch (error) {
          return unreachable(error);
        }
      }),
  };
}
