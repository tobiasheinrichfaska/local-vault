# CLAUDE.md — local-vault

> Workspace-wide conventions (language, git, build, architecture, testing, collaboration):
> [`c:\skripte\private\general stuff\CLAUDE.md`](../../private/general%20stuff/CLAUDE.md)

---

## Project overview

Shared encrypted local storage for Tobias' React web apps: AES-GCM under a random data key, the
data key wrapped by a non-extractable device key and optionally by a password (PBKDF2), a React gate
that opens the vault before the app and locks again after 5 minutes in the background (only with the app lock on or in users mode with a ring: `vault.isLockOn()`), a settings
card for the app lock. Extracted 2026-11-21 from the web app where it originated, so that several
apps can share one implementation. **Status (2026-11-21): ported with an English API and an instance
API (`createVault`), users mode (key ring) and blobs on `main`, review fixes 2026-11-22 (concurrent
tabs, PBKDF2 round limits, quota errors), `close()`, `sweepBlobs()`, `onExternalChange`, empty `slots` (2026-11-22), 443 tests, blobs in blocks (W4), audit waves 2026-12-02 … 23; consumed by no app from a Git tag yet (the tag `v0.1.0` exists but points to the initial commit, not to this state), not published to npm.** Old →
new names: [`docs/api-mapping.md`](docs/api-mapping.md).

**Platform:** web (IndexedDB, localStorage, Web Crypto; not for React Native native builds)
**Language:** TypeScript + React (React as peer dependency)
**Architecture:** UI-free logic (`src/logic/`: crypto pieces, config, texts), the vault instance and
its environments (`src/io/`) and React components (`src/ui/`). The **app passes in** the name prefix,
the slots and any texts (`VaultConfig`, `VaultTexts`, English defaults); the package holds no app
data and no app words. Public entry: `src/index.ts`.

## Key rules

- **Public repo (AGPLv3 + commercial)**: no app data, no real names, no private project names, in
  files and in git history.
- **Nothing is published to npm or tagged without Tobias' OK.**
- Apps take it by Git commit hash until Tobias sets a new, usable tag, then by tag (`v0.1.0` is the initial commit, not usable); a change here is a change in several apps, so semantic
  versioning, and each app switches over on its own. Do not change other apps' code from here.
- **Every browser store name starts with `<prefix>-`** (checked at runtime by `guardEnvironment`
  and in `tests/io/config.test.ts`). The stored markers and the authenticated data carry the
  prefix, so a changed prefix makes existing data unreadable: never change it in a released app.
- Every rule keeps its test: a plain value in a slot is not read; an unreadable slot is never
  overwritten; a closed vault throws on read/write; write errors reach `onError`; lock on/off/new
  password leave the data untouched; wrong password refused; the 5-minute re-lock rule (only where `isLockOn()`: app lock on, or users mode with a ring); the device
  key is non-extractable; "start anew" leaves empty data under a new key (blobs removed); a blob is bound to its name and to the data key; a failed blob write rejects, never silently. A blob is cut into blocks, each bound to name, write, index and block count; a failed or interrupted write leaves the old content (blocks first, then one head write, then the old blocks go); an old one-piece blob stays readable. `close()` refuses new reads/writes from the call on, stores the writes still pending afterwards, and the vault opens again only through `startVault`/unlock/login; the sweep never removes the blocks of a valid head or of a write in progress and keeps those of a head it cannot judge; a change announced to other tabs is never delivered to its sender.

---

## Project Directory

| File/Folder | Purpose |
|---|---|
| `CLAUDE.md` | Project documentation and conventions |
| `README.md` | Short description, install, usage, license section |
| `FEATURES_REQUIRED.md` | Critical user paths |
| `docs/AUFTRAG_2026-11-27.md` | The audit brief of 2026-11-27 (German, from Tobias) |
| `docs/api-mapping.md` | Every exported name: old name → new name → file (for migrating apps) |
| `manual_tests/` | Human-tester instructions (README only so far) |
| `src/index.ts` | Public entry: `createVault`, environments, components, config, texts, crypto pieces |
| `src/logic/vault.ts`, `base64url.ts` | Crypto pieces: keys, sealed text, bundles, password check, re-lock rule (prefix is the first argument); rounds limits `DEFAULT_MIN_ROUNDS` (100 000) / `MAX_ROUNDS` (3 000 000) / `checkRounds` (written and read alike); users mode: `createUserEntry`, `openUserEntry`, `parseUsersBundle`, `isNewUserName`, `userEntryToText`/`FromText`, `sameUser` (NFC); types `UserEntry` (one user's wrapped entry), `UsersBundle` (the stored key ring) |
| `src/logic/config.ts`, `texts.ts` | `VaultConfig` + validation + store names; `VaultTexts` + English `DEFAULT_TEXTS` |
| `src/io/vault.ts` | `createVault(config, env?)`: the vault instance (`Vault`): slots (text, in memory) and blobs (`putBytes`/`getBytes`/`getBytesChunks`/`removeBytes`/`listBytes`/`listBytesInfo`, bytes in IndexedDB, in blocks of `config.blobChunkSize`); `mode: 'users'` = key ring per user (`setupFirstUser`, `loginUser`, `addUser`, `removeUser`, `changeUserPassphrase`, `userEntry`, `joinWithEntry`); `close()` (locks without a reload), `sweepBlobs()` (orphaned blocks), `onExternalChange(listener)` (another tab started anew / changed the keys); types `StartResult`, `StartErrorReason` (`cryptoUnavailable`/`storageUnavailable`/`transient`, the gate decides by it) |
| `src/logic/lock.ts` | `RwLock`: shared/exclusive lock for async work (blob writes shared, sweep exclusive) where the environment has no `blobLock` |
| `src/logic/blobs.ts` | Blobs in blocks, pure: `DEFAULT_BLOB_CHUNK` (2 MiB), `MAX_BLOB_CHUNK`, `checkChunkSize`, block keys (`~<name>#<gen>#<i>`, `CHUNK_MARK`), the authenticated data (`chunkSlot`, `headSlot`, `legacySlot`), the head (`BlobHead`, `headToBytes`/`headFromBytes`) |
| `src/io/storage.ts` | `storageEstimate`, `requestPersistence`, `isQuotaError` (+ types `StorageEstimate`, `StorageNavigator`); work without `navigator.storage` |
| `src/io/environment.ts` | `VaultEnvironment` (slots in localStorage; keys and blobs in IndexedDB `<prefix>-vault`, version 2; blob records `readBlob`/`writeBlob`/`removeBlob(s)`/`listBlobKeys`/`listBlobHeads`/`clearBlobs`; optional `blobLock` = Web Lock `<prefix>-vault-blobs` / `RwLock`, optional `nameLock` = Web Lock `<prefix>-vault-blob:<name>` (one blob name at a time, across tabs), optional `signal` = `BroadcastChannel` `<prefix>-vault` / in memory), `browserEnvironment(prefix)`, `memoryEnvironment()`, `guardEnvironment`, `StorageUnavailableError` (IndexedDB missing → `reason: 'storageUnavailable'`) |
| `src/ui/VaultGate.tsx`, `LockSettings.tsx`, `parts.tsx` | The gate, the lock settings card, shared pieces |
| `tests/logic/`, `tests/io/`, `tests/ui/` | Unit tests (crypto, vault rules, config/prefix, two instances), `renderToString` smoke tests, DOM behaviour tests (happy-dom), coupling guard (no app words, no foreign imports) |
| `scripts/fix-declarations.mjs` | Rewrites `.ts`/`.tsx` imports in the emitted `.d.ts` files |
| `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `.prettierrc.json`, `.prettierignore` | Toolchain (`"private": true` against an accidental npm publish; `prepare` builds `dist/` for Git installs) |
| `.github/workflows/tests.yml` | Check "Tests": typecheck, format, tests, build, declaration check |
| `.gitattributes`, `.gitignore` | LF line endings; ignore rules |
| `LICENSE`, `LICENSE_COMMERCIAL.md`, `CONTRIBUTING.md` | AGPLv3 + commercial |

---

## Data Model

No persisted data of its own beyond what the app puts into its slots; the stored shapes are the
sealed text `{"m":"<prefix>-vault:1","iv":…,"ct":…}`, the key ring of users mode (`{"m":"<prefix>-vault-users:1","kind":"users","entries":[{user,rounds,salt,iv,ct}]}`, the user name is authenticated data of his entry) and the key bundle (`Bundle` in
`src/logic/vault.ts`, in IndexedDB store `vault`). Blobs (since W4, 2026-11-22): in the IndexedDB store `blobs`, records `{iv, ct}` (Uint8Array, structured
clone). A blob is a **head** under its name — `{v: 2, iv, ct}`, sealed JSON `{gen, count, size, chunk}` with
additional data `blobhead:<name>` — and `count` **blocks** under the keys `~<name>#<gen>#<index>` (`gen` = 16 hex
digits, new per write; the key starts with `~`, which no blob name may (a name must start with a lower-case letter or digit; then lower case, digits and `. _ : / -`, up to 200 characters), so a block key is never a name and
sorts after all names). Each block has its own IV and the additional data
`blobchunk:<name>|<gen>|<index>|<count>`. Earlier one-piece blobs: `{iv, ct}` under the name, no `v`, additional
data `blob:<name>` — still read, replaced by the new format on the next `putBytes`. (A slot name has no colon,
so none collides.) IndexedDB version 2 added `blobs`; version 1 databases are upgraded in place. No factory
defaults.

## Tests

```bash
npm install
npm run typecheck
npm test            # 443 tests on 2026-12-06; io includes fake-indexeddb; UI behaviour tests (tests/ui/gate-dom.test.tsx) use happy-dom + @testing-library/react per file comment
npm run format:check
npm run build
```

## Known Limitations

- **Browser-only checks are not covered by the tests** (they run on Node with an in-memory
  environment): that IndexedDB and the device key survive a reload, that a `CryptoKey` can be stored
  in IndexedDB on iOS Safari and as a home-screen app, that Safari clears the storage after 7 days
  without use (data and key are then gone together; "start anew" or a new install), the real PBKDF2
  time on a phone (about a second), the real page reload after "start anew" or `lockNow` (the `visibilitychange` re-lock and the on-page two-step "start anew" question are tested in the DOM with a stubbed reload). Each consuming app repeats the device tests.
- **Blobs (2026-11-21):** tested against `fake-indexeddb` and in memory, not in a real browser (quota
  errors on iOS Safari, the upgrade with a second tab still open on version 1, large writes on a phone).
  They are not held in memory and have no overwrite guard: a blob under an unopenable piece is replaced
  by a `putBytes` of the same name (the app owns its names). Slots still live in localStorage (about 5 MB
  and synchronous): large state belongs in blobs.
- **Blobs in blocks (W4, 2026-11-22):** default block 2 MiB (`blobChunkSize`, 1 byte … 64 MiB, new writes only;
  a stored blob keeps its own). Memory, besides the given bytes: `putBytes` about 3 blocks, `getBytes` the
  result plus about 3 blocks — but the result is assembled whole, so a 300 MB file still needs 300 MB (use
  `getBytesChunks` to take it block by block; it checks each block and throws at the first bad or missing
  one, so the consumer must drop what it took before; it is not serialised with a write to the same name; note that it stops with an error once the vault is closed).
  `putBytes` still needs the whole input as one `Uint8Array` (no streaming write: the block count is part of
  the authenticated data and the head is written last). While writing, old and new content are in the storage
  at once (up to 2× the blob). A write is atomic, an interrupted one (tab closed) leaves orphan blocks without
  a head: invisible, swept by the next `putBytes`/`removeBytes` of that name, by "start anew" or by
  `sweepBlobs()` (call it at the start; it takes an exclusive lock that blob writes hold shared — a Web
  Lock `<prefix>-vault-blobs`, so other tabs are covered; in a browser without Web Locks, or an
  environment without `blobLock`, only this instance's writes are, so sweep there only while no other tab
  is open); until then they take room. `putBytes` and `removeBytes` of one name are serialised per vault instance and, where Web Locks exist, across tabs (Web Lock `<prefix>-vault-blob:<name>`; otherwise per instance only; see "One tab per app"); `getBytes` is queued behind them in this instance only (no Web Lock), `getBytesChunks` is not serialised at all. Each block is its own IndexedDB transaction on a freshly opened connection (about 100 for
  200 MB): slower than one big put, not measured. Old one-piece blobs are listed by reading them whole
  (`listBytesInfo`) until they are replaced. A rollback to an older complete state (old head + its blocks
  put back) is not detected; the data key is the only authenticity anchor. Someone who can write the storage (without the key) can put an old, authentic head back; `sweepBlobs()` or the next `putBytes` of that name then takes the blocks of the newer generation for orphans and deletes them, so a reversible manipulation becomes final data loss. "The sweep never removes the blocks of a valid head" holds for the head stored at that moment. New-format heads read as unopenable
  in the code of before W4 (never silently wrong), and that code must not be mixed with this one on the same
  database. Not tried in a real browser (iOS Safari quotas, memory of a phone).
- **Users mode (2026-11-21):** tested in memory only; adding or changing a user unwraps the data key as
  extractable for a moment (the logged-in user's passphrase is asked again); the passphrase rules are the
  app's (the package only refuses under 6 characters); no limit of failed logins (the app or a server
  does that); an entry swapped to another user name does not open (the name is authenticated data).
- **Removing a user does not rotate the data key (2026-11-22):** `removeUser` only drops his entry from the ring; the data key stays the same, so a copy of his entry (for example one kept on a server) still opens the data with his passphrase. Treat a removed user as having had access, or "start anew".
- **`close()` and the keys in memory (2026-11-22):** `close()` drops the vault's references to the data key, the opened slots and the user, but JavaScript gives no way to wipe memory or a `CryptoKey`: the garbage collector decides when it is gone, and strings the app read from `readSlot` stay with the app. Reads (`getBytes`, `getBytesChunks`) check the open instance before and after each step and throw once `close()`/start anew has happened. `unlock`/`loginUser` read the stored bundle/ring anew (wave 18), so a change by another tab counts without a new `startVault()`. The gate does not react to `close()` by itself (`lockNow` still reloads the page); an app that closes must show its own login or reload.
- **`onExternalChange` (2026-11-22):** only a `BroadcastChannel` (`<prefix>-vault`) carries it; a browser without one neither announces nor hears (no `storage`-event fallback). It reports a start anew and a change of the keys (user added/removed, passphrase, app lock) of another instance on the same origin and prefix, not slot or blob data, and nothing that happened while this tab was not listening (a tab opened later reads the new state when it starts). The instance does not close itself: after a start anew elsewhere its data key is dead and a slot write would put a value under it into the fresh storage, so the app should `close()` and reload.
- **One tab per app in device mode (2026-11-22):** the device mode keeps the data key's bundle and the slots in this tab's memory; a second tab of the same app can write the slots it opened earlier over the other's newer state (slots are whole values, last write wins). The key bundle itself is made safely (put-if-absent in one IndexedDB step), and in users mode every ring change is made on the stored ring (never on an older copy), but slot data is not merged between tabs: apps open one tab at a time (Web Locks in the app) or accept last-write-wins.
- **IndexedDB version 2 is not backwards compatible (2026-11-22):** the first start of this version upgrades the database `<prefix>-vault` in place; a page still running an older version of the package (version 1 code) is blocked by the upgrade (`vaultBlocked` text instead of waiting for ever) and cannot open version 2 afterwards. Roll all tabs forward together.
- **Prefixes must not overlap (2026-11-22):** a prefix must not be the word-start of another prefix of the same site (`app` and `app-admin`): the guard only checks `<prefix>-`, so `app-admin-data` also belongs to `app` as far as the guard can tell, and a slot `admin-data` of `app` collides with the slot `data` of `app-admin`.
- **PBKDF2 rounds (2026-11-22):** a stored entry or bundle with fewer than `minRounds` (default 100 000) or more than 3 000 000 rounds is refused as damaged. Entries made by an earlier version of this package with a custom lower count (tests) become unreadable unless the app sets `minRounds`; the standard 600 000 stays readable.
- **User names (2026-11-22):** new names are stored NFC-normalised and compared normalised; an entry already stored under a non-NFC spelling keeps it until its user changes the passphrase (the name is authenticated data of the entry, so it cannot be rewritten; `changeUserPassphrase` writes the entry anew through `createUserEntry`, so the name is NFC afterwards) and is found by either spelling. A new name is judged by its NFC form only (`isNewUserName`, exported; typed length capped at 4096 UTF-16 units and 1024 code points): one that grows past 64 code points under NFC is refused with `invalidUser`, one that is longer raw but fits is taken; a new name with a lone surrogate is refused too (`invalidUser`); stored names are still read with `isUserName` alone.
- **Quota (2026-11-22):** a full storage reaches the app as `error.cause` of a rejected `putBytes` (`isQuotaError`); slot writes still report through `onError` as a text only. Large blobs are cut into blocks (W4, closed 2026-11-22, see Blobs).
- **No key rotation (2026-12-06):** neither `changeUserPassphrase`, `setLock`/`removeLock` nor `removeUser` changes the data key; a copy of an old entry or bundle (for example `userEntry()` kept on a server) still opens the data with its old passphrase (in device mode it also needs the device key). Only "start anew" replaces the key. Rotating would mean re-encrypting all slots and blobs (own feature).
- **Users mode details (2026-12-06):** any logged-in user may remove another one (`removeUser` asks no passphrase, only `addUser`/`changeUserPassphrase` do); any ring entry may vouch in `addUser` with its own passphrase; `loginUser`/`unlock` read the stored ring/bundle anew at each call (wave 18: an instance that closed after another tab turned the lock on or changed a passphrase never opens with the old secret; they still need a `startVault()` before, else `notStarted`, and in the state `setup` a `setupFirstUser` first); with an error `StartResult` such as `dataUnreadable` the vault counts as open for the readable slots: the app must act on the `StartResult`, not on `isVaultOpen()` alone; "start anew" in device mode overwrites the bundle unconditionally (another tab's key dies, see `onExternalChange`).
- **Cross-tab writes after another tab's "start anew" (2026-12-06):** a blob write already queued in a second tab can still write blocks under the dead key into the fresh storage (unreadable leftovers, swept later); the app should answer `onExternalChange` with `close()` and a reload. Reads of a blob that another tab rewrites meanwhile re-read the head up to twice before they report it unreadable.
- **IndexedDB open while version 1 blocks (2026-12-06):** each operation opens the database anew; while an old version-1 tab blocks the upgrade, requests pile up and `vaultBlocked` can show although the upgrade would succeed a moment later. Roll all tabs forward together.
- **`close()` waits (2026-12-02):** `close()` waits for a running key-ring/lock change and for pending writes; if IndexedDB hangs, `close()` hangs too (no timeout: abandoning it could let a late change land after closing). Every `close()` call counts, also a second one while the first runs; an opening that was waiting (queue, change chain, the retry of `startVault`) answers `notOpen` after it and never opens the vault.
- **Behaviour changes of the first audit waves (2026-12-02 … 06, semver-relevant):** `shouldRelock` (public) returns true for a clock that went backwards or a time that is not a number; `isVaultOpen()` is false and `currentUser()` undefined from the call of `close()` on; `removeBytes` takes the blob lock shared and the name lock, `startAnew` the blob lock exclusive, so both can wait for blob writes of other tabs; `onError` listeners that throw are swallowed one by one (the others still hear it); `isQuotaError` also knows `NS_ERROR_DOM_QUOTA_REACHED` and the codes 22/1014; UI: the banner's wrapper `div` lost its `role="alert"` (the error lines inside keep it), fields carry `aria-invalid`/`aria-describedby`, the fixed text colour and opacity of the small/error styles were dropped (the error line keeps a red left border), the "Start anew" question is asked on the page (`alertdialog`) instead of `window.confirm`; `unlock`/`loginUser`/`joinWithEntry` answer a storage error as `{ kind: 'error', error: storageUnreachable(...) }` instead of rejecting; `listBytes`/`listBytesInfo` check the open state again after the IndexedDB access (`notOpen` when `close()` came in between); `createVault` copies `config.slots` (a later change of the app's array has no effect); `resolveTexts` and the `texts` props ignore `undefined` values (`mergeTexts`).
- **Behaviour changes of the audit waves 2026-12-02 … 23 (semver-relevant):** wave 20 has no entry of its own (covered by waves 18/19; only a note, see "Way out of the state `configuration`"); wave 17: `listBytesInfo` skips records with an invalid blob name; wave 13: new text `retry` (`VaultTexts`, default 'Try again', additive) and a structured start error `reason` (`StartErrorReason`); wave 12: the gate shows no "Start anew" card for crypto/IndexedDB errors; wave 5: `createVault`/config validation throws `Invalid vault slots: an array of slot names is required` when `config.slots` is not an array (`src/logic/config.ts`); wave 23: a new user name with a lone surrogate is refused (`invalidUser`, `isNewUserName` false; stored names stay readable); wave 22: `getBytesChunks` takes the open session at the call (a `close()` + `startVault()` before the first step makes the iteration throw `notOpen`, never read the new session); a user name is judged by its NFC form only (at most 64 code points after NFC, typed length capped at 1024 code points), so `isNewUserName` (new export, use it to check a name beforehand) accepts a name longer raw but short under NFC and `addUser` answers `userExists` for the NFD spelling of a long NFC name; wave 21: `addUser`/`removeUser`/`changeUserPassphrase` and `getBytesChunks` no longer throw synchronously (a Promise method rejects; `getBytesChunks` throws at its first step); `writeSlot` refuses a string with a lone surrogate (new text `slotNotWellFormed`, also to `onError`); `setLock`/`setupFirstUser`/`addUser`/`changeUserPassphrase` refuse a password with a lone surrogate (new text `passwordNotWellFormed`; `unlock`/`loginUser` never refuse); a user name is checked after NFC; `setLock` now refuses passwords under 6 characters; a users ring that holds the same name twice (NFC/NFD) is refused as damaged; `getBytes`/`getBytesChunks` fail once the vault is closed; `rewrap` in device mode refuses (text `lockChangedElsewhere`) if another tab changed the bundle; "start anew" asks on the page (texts `startAnewYes`/`startAnewNo`) instead of `window.confirm`. Openings (`startVault`/`unlock`/`loginUser`/`setupFirstUser`/`joinWithEntry`) run one after the other and after the ring/lock changes and a start anew under way (a change that began during an opening makes `startVault` read again, `loginUser` answer `ringChanged`); every `close()` call counts (also a second one while the first runs); a late result of a ring/lock change never puts a ring/bundle into memory after a start anew; `startVault` on an open vault closes it first (`readSlot`/`writeSlot` throw until the result is there); `putBytes` requires a `Uint8Array` (otherwise a `notSaved` text, the old blob stays); `MAX_BLOB_SIZE` is 2^40 (a larger head counts as damaged); `isB64` rejects a length mod 4 = 1; `loginUser` against a changed ring answers `ringChanged`; non-string input to the users API gives error texts; new text `cryptoUnavailable` (the gate offers no "Start anew" for it nor for the IndexedDB-unavailable error); the default text `invalidUser` changed. Wave 18 (2026-12-06): `unlock` and `loginUser` decide on the stored bundle/ring, not on the instance's view (an unlock after another tab's `setLock` now refuses a wrong password; a changed passphrase of another tab counts at once); stored data of the other mode (device bundle in users mode, ring in device mode) gives the new text `modeMismatch` with the new `StartErrorReason` `configuration` (no "Start anew" in the gate) instead of `keyDamaged`. Wave 19 (2026-12-06): the same naming on every path (`unlock`, `loginUser`, `setupFirstUser`, `joinWithEntry` too); a bundle/ring with another version number in its marker (`<prefix>-vault-bundle:2`, `<prefix>-vault-users:2`) gives the new text `newerVersion` (new field of `VaultTexts`) with reason `configuration` instead of `keyDamaged`; `unlock`/`loginUser` no longer take over a bundle/ring read before a key change of this instance (answer `ringChanged`, view untouched); `createRing` errors carry their `reason`.
- **`createVault` not in a render (2026-12-06):** do not call `createVault` in the app's render; make the instance outside the component or in `useMemo`, otherwise every render gets a new instance and the gate restarts in a loop.
- **Waiting without a time limit (2026-12-06):** every opening (`startVault`, `unlock`, `loginUser`, `setupFirstUser`, `joinWithEntry`) waits without a time limit for a start anew under way, for the ring/lock changes on their way (`opens` waits in `keysIdle` for the change chain) and for pending writes; if the storage hangs, or a ring/lock change hangs, every opening hangs behind it (no timeout: abandoning could let a stale state be opened). Likewise `removeBytes` (shared `blobLock`, `nameLock`) and `startAnew` (exclusive `blobLock`) wait without a time limit for blob writes of other tabs that hold those Web Locks. `startVault` reads again (up to 5 times) when a key write ran during its reading and then answers `ringChanged` with the vault still closed.
- **Web Lock fallback (2026-12-06):** if `navigator.locks.request` rejects, the fallback lock holds only within this page and only for that call; other tabs are then not covered.
- **`exactOptionalPropertyTypes` (2026-12-06):** this repo itself compiles with the option; avoid setting optional fields of the config to an explicit `undefined` (leave them out instead). For `texts` (the `createVault` config's texts and the `texts` props of `VaultGate`/`LockSettings`) an explicit `undefined` is harmless at runtime (`mergeTexts` keeps the default text), only the types of an app compiled with the option may complain.
- **Attacks without the key (2026-12-06, audit wave 17; no code, a fix needs a format change):** (a) old slot text can be put back (rollback) or a slot deleted (`readSlot` returns `null`, the app sees "empty"), unnoticed. (b) An OLD device bundle (from before the app lock) put back opens the vault without a password prompt (password layer bypassed; needs a copy of an old bundle; with access to the device key everything is outside the model). In users mode there is no device anchor: an attacker can replace ring and slots completely, the login then fails visibly. (c) User names allow zero-width, bidi and homoglyph characters (NFC only, no NFKC; spoofing in lists is the app's business); lone surrogates in a password are encoded as U+FFFD, so different passwords can collide. (d) IVs are 96 bit random with no cap per key; without key rotation the 2^32 bound is theoretical, not reachable in practice.
- **Gate heading level (2026-12-06, wave 21):** without `texts.title` the gate's card heading is an `<h2>` (no `<h1>` on the page); existing DOM tests pin that, so it stays. An app that wants a page heading sets `texts.title`.
- **Not consumed by any app from a Git tag yet**; not published to npm. The Git tag `v0.1.0` exists (local and on `origin`) but points to the first commit `42066f7` ("Initial commit", 2026-11-21), the state before all work, and is **not** the current state; `package.json` says 0.1.0. A new tag/release (version number, what to do with the old tag) is Tobias' decision; nothing is tagged, deleted or pushed as a tag without his OK.
- **Way out of the state `configuration` (2026-12-06, wave 20):** with `reason: 'configuration'` (`newerVersion`, e.g. a `:2` marker or after a package downgrade; `modeMismatch`) the gate shows only the message, no "Start anew", no "Try again"; nothing in the UI leads out, which is intended (nothing is damaged, "start anew" would only lose data). Ways out: update the package to the newer version (or set the right `mode`); if the marker is manipulated or stuck, delete the site data by hand (IndexedDB `<prefix>-vault` and the localStorage entries `<prefix>-…`). An app may offer its own button that calls `vault.startAnew()`: `tests/io/wave20.test.ts` shows that `startAnew()` works in this state (device mode with a `<prefix>-vault-bundle:2` marker, users mode with `<prefix>-vault-users:2`, and the other mode's bundle): it removes the slots, the blobs and the foreign bundle, and the next `startVault()` opens (device) or answers `setup` (users). It discards all data of the device, so the app should ask first. Manual case: T15.
- **Window between the fresh read and the opening (2026-12-06, wave 19):** `unlock`/`loginUser` read the stored keys anew, but between that read and the opening a small window remains across tabs: `keysUnmoved` sees only changes of this instance, so a `setLock` of another tab exactly there can still let `unlock` open with the old bundle without the password. Slots of a newer version (`<prefix>-vault:2`) are not recognised (they read as unreadable data with the "Start anew" card); only bundle/ring markers are (`newerVersion`).
- The prefix is part of the encrypted data: changing it makes old data unreadable.
- The re-lock after 5 minutes (`LOCK_AFTER_MINUTES`) is fixed, not configurable.
- Forgotten password: no recovery; "start anew" discards the device's data.
- The coupling guard forbids app words in `src/`.

- **Start errors and the gate (2026-12-06, wave 13):** `StartResult` of kind `error` has an optional `reason` (`StartErrorReason`: `cryptoUnavailable`, `storageUnavailable` (IndexedDB missing, marked by `StorageUnavailableError` from `browserEnvironment`), `transient` (`notOpen`, `ringChanged`), `configuration` (`modeMismatch`, `newerVersion`: the stored keys are fine but belong to the other mode or to a newer package version)); data/key problems carry none. The gate decides by `reason`, not by comparing texts: no hint and no "Start anew" for `cryptoUnavailable`, `storageUnavailable` and `configuration`, a "Try again" button (text `retry`, default "Try again") that starts the vault again for `transient`, hint and "Start anew" otherwise. `keyGen` moves only when a ring/lock change wrote (or may have written) the stored keys: a refused one (user exists, wrong passphrase) no longer makes a concurrent opening read again or answer `ringChanged`.

*Last updated: 2026-12-06 (release-review docs: tag `v0.1.0`, behaviour-change entries, browsers) — audit waves 1-23; before: `close()`, `sweepBlobs()`, `onExternalChange`, `slots: []`, review fixes (concurrent tabs, rounds limits, quota helpers), users mode (key ring)*
