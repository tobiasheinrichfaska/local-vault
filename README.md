# local-vault

Encrypted local storage for web apps: everything the device stores is AES-GCM encrypted under a
random data key; the data key is wrapped by a non-extractable device key (kept in IndexedDB) and,
if the user turns the app lock on, also by a key from a password (PBKDF2). A React gate opens the
vault before the app shows anything and, with the app lock on (or in users mode), locks again after 5 minutes in the background. The
package holds no app data and no app texts: the app passes a name prefix, its slots and, if it
wants another language, its texts.

**Status:** early (0.1.0), not published to npm. Web only (IndexedDB, localStorage, Web Crypto).

## Install and test

```bash
npm install
npm test
npm run typecheck
```

## Use in an app

The package is **not on npm** (`"private": true`). The Git tag `v0.1.0` exists, but it points to the very first
commit (`42066f7`, "Initial commit"), the state before all work since, and is **not** the current state: do not
use it. A new tag or release (version number, what to do with the old tag) is Tobias' decision and has not
been made. Until Tobias sets a new tag, install by commit hash; once a usable tag exists, by tag, and each app
switches to a new tag on its own:

```bash
# until a new tag exists: a commit
npm install git+https://github.com/tobiasheinrichfaska/local-vault.git#<commit-hash>
# later: a tag
npm install git+https://github.com/tobiasheinrichfaska/local-vault.git#<tag>
```

The `prepare` script builds `dist/` when installing from Git, so no build step is needed in the app.
React (`react`, `react-dom`) is a **peer dependency**: the app brings its own. The package is for web
apps only (IndexedDB, localStorage, Web Crypto), not for React Native native builds.

**Browsers:** the code is compiled to ES2022 (`target` in `tsconfig.json`). The emitted code has ES2022 class fields
(`dist/logic/lock.js`, class `RwLock`; Safari 14.0 has none, so a parser error there) besides ES2021 syntax
(`??=`) and the `cause` option of `Error`, which an older browser ignores. So a browser that parses ES2022 class
fields and has the required APIs works: Web Crypto (`crypto.subtle`, AES-GCM, PBKDF2), IndexedDB (a `CryptoKey`
must be storable in it) and `localStorage`. `BroadcastChannel` and Web Locks are optional (without them there
is no cross-tab notice and no cross-tab serialisation, see Known Limitations in `CLAUDE.md`);
`String.prototype.isWellFormed` is optional (a fallback checks lone surrogates). No minimum browser versions
are promised; they are not tested here (the tests run on Node, see Known Limitations in `CLAUDE.md`).

## Usage

```tsx
import { createVault, VaultGate, LockSettings } from 'local-vault';

// One vault per app. Every store name starts with the prefix: `app-vault` (IndexedDB),
// `app-data` (localStorage, encrypted).
export const vault = createVault({ prefix: 'app', slots: ['data'] });

// Before the app shows anything:
<VaultGate vault={vault}>
  <App />
</VaultGate>;

// Inside the open vault:
const refused = vault.writeSlot('data', JSON.stringify(state)); // in memory at once, encrypted write follows
if (refused) showToast(refused); // string = refused (slot unreadable, or a string with a lone surrogate: slotNotWellFormed), undefined = taken
const raw = vault.readSlot('data'); // string | null; throws while closed or unreadable
vault.onError((message) => showToast(message)); // storage errors after the fact

// An optional settings card for the app lock:
<LockSettings vault={vault} />;
```

The gate calls `startVault()` itself; the app does not need to. Make the instance once, outside the
render (module level or `useMemo`): `createVault` in a render makes a new instance, never closed, per render,
and the gate restarts in a loop. `LockSettings` renders a `<section>` with an `<h2>`: do not put it inside a `<p>`.
Only the slots in `config.slots` are used: a stored slot that is not listed is never loaded, and `readSlot` /
`writeSlot` with an unlisted name throw.

### Return conventions

- `writeSlot`, `setLock`, `removeLock`, `addUser`, `removeUser`, `changeUserPassphrase` return
  `string | undefined`: `undefined` is success, a text is a refusal. **Check the return value.** (A storage
  error of a slot write comes later through `onError`.)
- The openings (`startVault`, `setupFirstUser`) return a `StartResult`; `unlock`, `loginUser` and
  `joinWithEntry` return `StartResult | false` (`false`: wrong password or unknown user, no text). A storage
  error while they read the stored keys does not reject: it comes as `{ kind: 'error', error: <storageUnreachable text> }`
  (with `reason: 'storageUnavailable'` when IndexedDB is missing).
- Synchronous methods (`readSlot`, `writeSlot`, `isVaultOpen`, `userEntry` ...) throw for programming
  errors; every method that returns a Promise rejects instead and never throws synchronously (so
  `vault.addUser(...).catch(...)` always catches). A refusal that is not a programming error is a text
  or a `StartResult`, not an exception. The text of a rejected `putBytes` with a non-`Uint8Array` is
  fixed English (`putBytes needs a Uint8Array.`, inside `texts.notSaved(...)`): it names a programming
  error, not something to show a user.
- `writeSlot` refuses a string with a lone surrogate (`slotNotWellFormed`), and a new password or
  passphrase with one is refused (`passwordNotWellFormed`): it would be stored as U+FFFD. `unlock` and
  `loginUser` do not check, so a password set earlier still opens.
- Programming errors throw (reject, for Promise methods): an unknown slot, an invalid blob name, a read or write while the vault is
  closed, and a users call in device mode (`setupFirstUser`, `loginUser`, `joinWithEntry`, `addUser` ...:
  "This vault has no users"). The other way round nothing throws for the mode: in users mode `unlock`
  answers `{ kind: 'error' }`, and `setLock` / `removeLock` return the text `notDeviceMode` (they throw
  `notOpen` only when the vault is not open).
- `unlock` and `loginUser` before `startVault()`, or in the state `setup` (no user yet), answer with the
  error text `notStarted` ("The vault was not started."): call `startVault()` first and, for `setup`,
  `setupFirstUser` (or `joinWithEntry`) before any login. Both read the stored keys anew, so a lock or a
  passphrase changed in another tab counts at once.

Big or many pieces (documents, the blocks of a large state) do not belong in slots: a slot is one
text in localStorage, held in memory. **Blobs** are encrypted bytes under free names in IndexedDB, bound
to their name, each call going to the storage:

```ts
// do not change `bytes` until this resolves: the array is not copied (a copy would double the memory)
await vault.putBytes('file:ab12', bytes); // resolves when stored, rejects with the reason
const back = await vault.getBytes('file:ab12'); // Uint8Array | undefined; throws if it cannot be opened
await vault.listBytes('file:'); // sorted names, optionally those starting so
await vault.listBytesInfo('file:'); // [{ name, size }] — size in plain bytes; 0 for a blob that cannot be opened (also a damaged one-piece blob); one-piece blobs are decrypted once per listing
await vault.removeBytes('file:ab12');
for await (const block of vault.getBytesChunks('file:ab12')) write(block); // block by block, not whole in memory
```

A blob is cut into blocks (`blobChunkSize` in the configuration, default 2 MiB), each encrypted with its
own IV and bound to the blob name, the write, its index and the number of blocks; a small sealed head says
which blocks belong. A write is atomic — an error (full storage) or an interrupted write leaves the old
content — and a block that is missing, moved, changed or from another write makes `getBytes` throw.
Peak memory is the bytes plus about three blocks. Blobs of the earlier one-piece format stay readable.

An interrupted write (tab closed) can leave blocks that belong to no blob: `await vault.sweepBlobs()`
(call it at the start, once the vault is open) removes them and returns `{ removed }`. It never touches a
complete blob or a write on its way: blob writes hold a lock shared, the sweep holds it exclusive — a Web
Lock named `<prefix>-vault-blobs`, so other tabs are covered; in a browser without Web Locks only the writes within this
page are, so sweep there while no other tab is open. An app that uses only blobs
configures `slots: []`.

Names: lower case, digits and `. _ : / -`, up to 200 characters, and a name must start with a lower-case letter or digit (`isBlobName`). `saved()` waits for
blobs on their way too; "start anew" removes them with the slots. An existing version 1 database is
upgraded in place (the key bundle and the device key stay).

A full storage reaches the app as a rejected `putBytes` whose `error.cause` is the browser's own error:
`isQuotaError(error)` tells it. `storageEstimate()` (`{ usage, quota }` of the whole site, or `undefined`)
and `requestPersistence()` (ask the browser not to clear the site's data; `false` if refused or
unavailable) wrap `navigator.storage`.

### Users mode (several people on one device)

`createVault({ prefix, slots, mode: 'users' })` swaps the device lock for a **key ring**: the data key is
stored only wrapped by a key from each user's passphrase (PBKDF2, 600 000 rounds by default; whole
numbers from 100 000 to 3 000 000 are taken, written or read — `minRounds` in the configuration lowers
the lower end, tests only), one entry per user. User names are stored NFC-normalised but are case-sensitive (`Bernd` and `bernd` are two users); a name is valid when its NFC form has 1 to 64 code points, no control characters and no leading or trailing whitespace (check it beforehand with `isNewUserName`); a new name with a lone surrogate is refused (stored ones stay readable).
Nothing opens without a login; the device key plays no part. The gate shows a set-up (first user) and a
login (user + passphrase); `LockSettings` renders nothing in this mode.

When the start fails, the gate looks at `StartResult.reason`: for a missing Web Crypto or IndexedDB (`cryptoUnavailable`, `storageUnavailable`) it shows only the message; for a transient failure (`transient`: a `close()`, a start anew or a key change got in the way) a "Try again" button (text `retry`); for a wrong `mode` or data of a newer package version (`configuration`, texts `modeMismatch` / `newerVersion`) only the message; (no way out is offered there on purpose: update the package to the newer version or fix the `mode`; if the marker is manipulated or stuck, delete the site data by hand, IndexedDB `<prefix>-vault` and the localStorage entries `<prefix>-…`; an app may also offer its own button that calls `vault.startAnew()`, which works in this state and removes all data of the device, so ask first) otherwise the hint and "Start anew".

```ts
await vault.startVault(); // { kind: 'setup' } | { kind: 'locked' } | { kind: 'open' } | { kind: 'error', … }
await vault.setupFirstUser('anna', 'a long passphrase'); // StartResult: open | error
await vault.loginUser('anna', 'a long passphrase'); // StartResult | false
// these three return string | undefined: a text means refused
const added = await vault.addUser('bernd', 'his passphrase', {
  user: 'anna',
  passphrase: 'a long passphrase',
});
const removed = await vault.removeUser('bernd'); // never yourself
const changed = await vault.changeUserPassphrase('anna', 'a long passphrase', 'a new passphrase');
vault.users(); // known also while locked
```

Adding a user needs the logged-in user's passphrase once more (the data key is unwrapped as
extractable for a moment while a user is added or a passphrase changed; in device mode `setLock`,
`removeLock` and a new app-lock password do the same; otherwise it stays non-extractable in use). For an app that keeps a user's entry on a **server** (so a wiped or new device can fill itself
again): `vault.userEntry('anna')` is the entry as text (the server cannot unwrap it without the
passphrase) and a fresh device takes it back with `vault.joinWithEntry(text, passphrase)`. The login
secret the server checks must be derived apart from this key (the app's part). A stored bundle that
cannot be read is never replaced except by "start anew". Data saved in the other mode (device / users) is recognised by its stored marker: `startVault()` answers with the text `modeMismatch` and `reason: 'configuration'` and offers no "start anew" (fix the `mode` instead); `setupFirstUser` and `joinWithEntry` answer the same. `unlock` and `loginUser` answer it only when the instance was started before and the stored data changed afterwards (another tab, or a changed mode); on a fresh start over such data `loginUser` (users mode) and `unlock` (device mode) answer `notStarted`, and `unlock` in users mode always answers `notDeviceMode`. A bundle or ring whose marker has another version number (`<prefix>-vault-bundle:2`, saved by a newer package) is named `newerVersion` with the same reason (a package downgrade must not lead to "start anew"); a slot of a newer version still reads as unreadable data.

### Locking without a reload, and other tabs

`await vault.close()` locks at once: new reads and writes throw as for a closed vault, what is on its way
(slot values, blobs, a sweep) is stored first, then the data key, the user and the opened slots are dropped
from the instance. The stored keys stay, so `unlock(password)` (app lock on) or `loginUser(user, passphrase)`
(users mode) opens again without a reload; `startVault()` also opens again (device mode without a lock) or
reads the stored ring anew (users mode). Called on an open vault, `startVault()` closes it first: `readSlot`/`writeSlot` throw "not open" until its result is there, and with the app lock on (or users mode) the result is `locked`. `startAnew()` leaves the vault closed; only `startVault()` opens it again. `lockNow()` closes and then reloads. JavaScript cannot wipe memory:
the references go, the garbage collector does the rest. `close()` does **not** act on `VaultGate`: the gate keeps showing the app and `readSlot` throws, so the app must react itself (reload the page, or show its own login screen that calls `unlock` / `loginUser`).

`vault.onExternalChange((change) => …)` tells you when another tab of the same app (same prefix) started
anew (`change.kind === 'startAnew'`) or changed the keys — user added or removed, passphrase changed, app
lock turned on or off (`'keys'`). The instance does not close itself. The recommended reaction: `close()`, then
`startVault()`, then by its result `unlock(password)` (`locked`), `loginUser(user, passphrase)` (`locked`, users
mode), `setupFirstUser` (`setup`) or carry on (`open`); after a start anew a reload does the same.

```ts
const off = vault.onExternalChange(async () => {
  await vault.close();
  const start = await vault.startVault();
  if (start.kind === 'locked')
    showLogin(); // your own screen: unlock(password) / loginUser(user, passphrase)
  else if (start.kind === 'setup')
    showSetup(); // users mode: setupFirstUser(...)
  else if (start.kind === 'error') showError(start.error);
});
```

It uses a `BroadcastChannel` (`<prefix>-vault`); a browser without one neither announces
nor hears. A custom `VaultEnvironment` may offer `blobLock`, `nameLock` and `signal` for the same jobs; `nameLock(name, work)` serialises writes and removals of one blob name across tabs (the browser environment uses a Web Lock `<prefix>-vault-blob:<name>`), and an environment without it loses that cross-tab serialisation per name.

Texts in another language: `createVault({ prefix, slots, texts: { opening: '…', ... } })` or the
`texts` prop of the components; every field of `VaultTexts` has an English default
(`DEFAULT_TEXTS`); an empty text (`''`, or a text function that answers `''`) is ignored and keeps the English default (only `title` may be `''`: no heading), so a hint cannot be hidden by an empty text. For tests use `createVault(config, memoryEnvironment())`.

Rules the vault keeps: a plain value in a slot is never read; an unreadable slot is never
overwritten; reading or writing while closed throws; turning the lock on/off or a new password
only wraps the data key anew. Names of the original API and their equivalents:
[docs/api-mapping.md](docs/api-mapping.md). What only a device can check: see `manual_tests/`.

Bug reports and ideas: [GitHub Issues](https://github.com/tobiasheinrichfaska/local-vault/issues).

## License

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)

This project is licensed under the **GNU Affero General Public License v3.0** (AGPLv3).
You are free to use, modify, and distribute this software under the terms of the AGPLv3.
If you use this software to provide a network service, you must make the full source code
of your modifications available to users of that service.

**Commercial License:** If you wish to use this software in a closed-source or proprietary
product, a commercial license is available. Contact: tobias.a.w.heinrich@gmail.com

See [LICENSE](LICENSE) for the full AGPLv3 text.
See [LICENSE_COMMERCIAL.md](LICENSE_COMMERCIAL.md) for commercial licensing terms.
