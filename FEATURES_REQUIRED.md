# Critical User Paths — local-vault

**Purpose:** Core workflows that must not break. Audit validates these end-to-end.
Status 2026-12-06: the logic, the first render and the gate's behaviour in a DOM (happy-dom, `tests/ui/gate-dom.test.tsx`; users-mode gate: `tests/ui/vault-gate-users.test.tsx`) are covered by tests; what needs a real browser only on a device.

- [ ] **First start opens without a password** — keys are made, the app shows, no error
  Test: `tests/io/vault.test.ts` (starting the vault); gate render: `tests/ui/vault-gate.test.tsx` (opening message only); the gate after start: `tests/ui/gate-dom.test.tsx`
- [ ] **Data is stored only encrypted** — nothing readable in localStorage, a plain value is never read
  Test: `tests/io/vault.test.ts`, `tests/logic/vault.test.ts` (encrypted slots)
- [ ] **Data survives a restart** — written, reloaded, there again
  Test: `tests/io/vault.test.ts`, `tests/io/indexeddb.test.ts` (whole vault after a new page load); reload on a real device: `manual_tests/`
- [ ] **Turn the app lock on, change the password, turn it off** — the data stays untouched
  Test: `tests/io/vault.test.ts` (the app lock), `tests/logic/vault.test.ts` (lock on, new password, lock off); the settings card (field marking, ids): `tests/ui/gate-dom.test.tsx`
- [ ] **A wrong password is refused, the right one opens**
  Test: `tests/io/vault.test.ts` (opens only with the right password), `tests/logic/vault.test.ts`; the gate's wrong-password display (error, marked field, emptied field, user mode login): `tests/ui/gate-dom.test.tsx`
- [ ] **The app locks again after 5 minutes in the background** — by reloading; only with the app lock on or in users mode (`isLockOn()`), an app without a lock stays open
  Test: `tests/logic/vault.test.ts` (`shouldRelock`), `tests/io/vault.test.ts` (`lockNow`); the `visibilitychange` wiring (not before 5 minutes, at 5; fake clock): `tests/ui/gate-dom.test.tsx`; device: `manual_tests/`
- [ ] **An unreadable slot is never overwritten** — the gate shows the reason, "start anew" is the way out (exceptions: a `transient` start error offers "Try again" instead, a `cryptoUnavailable`/`storageUnavailable` error offers no way out in the gate: the data is not affected; a `configuration` error (other mode, newer package version) offers none either, nothing is damaged: see T15)
  Test: `tests/io/vault.test.ts` (when something is wrong); the gate's error screen and the two-step "Start anew": `tests/ui/gate-dom.test.tsx`
- [ ] **A start error carries its `reason`** — `cryptoUnavailable`, `storageUnavailable`, `transient`, `configuration`; a first ring or key change that a start anew overtakes ends as `transient` and writes nothing; the gate decides by the reason ("Try again" / no "Start anew" card), never by text
  Test: `tests/io/wave13.test.ts` (reason, retry), `tests/io/wave15.test.ts`, `tests/io/wave16.test.ts` (start anew during the first ring); the gate: `tests/ui/gate-dom.test.tsx`; device: `manual_tests/` (T13, T14, T15)
- [ ] **A storage error reaches the user** — through `onError`, never silent
  Test: `tests/io/vault.test.ts` (error after the fact, refused write); the banner in the gate: `tests/ui/gate-dom.test.tsx`
- [ ] **No app words and no app data inside the package** — guard test
  Test: `tests/ui/coupling.test.ts`

| Path | Impact | Audit Check |
|---|---|---|
| Closed vault throws on read/write | an empty value would be saved over real data | `tests/io/vault.test.ts`, `tests/io/close.test.ts` |
| `close()` stores what is on its way, then drops key and data; nothing opens without unlock/login | locking without a reload must not lose a write or leave the key in use | `tests/io/close.test.ts` |
| `sweepBlobs()` never removes a valid or in-progress blob | data loss in the blob store | `tests/io/sweep.test.ts` |
| Store names start with the prefix | collisions with other apps on the same origin | `tests/io/config.test.ts` |
| Config and texts passed in | the package is useless to a second app otherwise | `tests/ui/coupling.test.ts` |
| Key survives a reload on a phone | data lost without warning | device test (`manual_tests/`) |
