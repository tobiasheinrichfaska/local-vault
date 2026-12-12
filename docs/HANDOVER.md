# Handover — local-vault

State of the project on 2026-12-09 (`main` at the merge of PR #9, `709494b`). Read this first; the
details are in [`CLAUDE.md`](../CLAUDE.md) (rules, data model, limitations, per-wave behaviour
changes) and [`README.md`](../README.md) (usage).

## What it is

Shared encrypted local storage for web apps (AES-GCM under a random data key; device key and
optional PBKDF2 password wrap the key; users mode with a key ring; blobs in authenticated blocks;
React gate and lock settings card). The package holds no app data and no app words: the app passes
the name prefix, the slots and any texts. Not published to npm (`"private": true`), consumed by no
app from a Git tag yet.

## State in one table

| Item               | State                                                                                                                                                                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests              | 695 in 55 files, all green; typecheck, `format:check`, `build` and the declaration check of `.github/workflows/tests.yml` pass on `main`                                                                                                                                                            |
| Audit              | 36 waves; the last two complete rounds (I2, J2) found nothing (Stryker over all of `src/`, diff review, docs against code)                                                                                                                                                                          |
| Open code defects  | none known                                                                                                                                                                                                                                                                                          |
| Code since wave 29 | only tests and docs changed (waves 30–36); the last `src/` change is wave 29 (empty app text keeps the default)                                                                                                                                                                                     |
| Tag                | `package.json` says 0.2.0 (PR #10, merged as `d17ba87`); `CLAUDE.md` and `README.md` name `v0.2.0` as the usable tag. **The tag `v0.2.0` is not on `origin` yet** (only `v0.1.0`, the first commit `42066f7`, not usable): it has to be set on the merge commit of PR #10 or later, with Tobias' OK |
| Device tests       | not done: `manual_tests/README.md` (T1–T15) must be run on real devices (iOS Safari, home-screen app, phone PBKDF2 time, real reload)                                                                                                                                                               |

## Verify in two minutes

```bash
npm ci
npm run typecheck
npm run format:check
npm test
npm run build
```

## Where things are

- `src/logic/` pure pieces (crypto, config, texts, blobs, lock), `src/io/vault.ts` the vault instance
  (`createVault`), `src/io/environment.ts` browser and memory environments, `src/ui/` gate and lock card.
  The file table is in `CLAUDE.md` ("Project Directory").
- `tests/`: `logic/`, `io/` (with `fake-indexeddb`), `ui/` (happy-dom). Files named `waveNN` pin what
  audit wave NN found; they are regression tests, keep them.
- `docs/api-mapping.md`: every exported name (old name → new name → file), for migrating apps.
- `FEATURES_REQUIRED.md`: critical user paths with their tests. `manual_tests/`: device cases.

## Decisions waiting for the maintainer

1. **Push the tag `v0.2.0`.** The version and the docs already say 0.2.0 and apps are told to install by tag, so until the tag exists on `origin` that is not true. Set it on the merge commit of PR #10 (`d17ba87`) or on a later `main` commit; the old `v0.1.0` stays as it is. Nothing is tagged without Tobias' OK.
2. **Device tests** (`manual_tests/`) before the first app takes the package.
3. **Merged branches on `origin`** (`claude/benutzer-schluesselbund`, `claude/blob-chunking`,
   `claude/close-sweep`, `claude/indexeddb-blobs`, `claude/review-fixes`) hold nothing that `main`
   lacks; they can be deleted.
4. **Known limitations that need a format change** (key rotation, rollback of slots, removed user's
   copy of his entry) are listed in `CLAUDE.md` "Known Limitations"; each is a feature of its own.

## If you continue the audit

- Mutation testing: Stryker 9 with the vitest runner, in a scratch clone (the package is not a
  dependency of this repo). Run it over `src/io/vault.ts` and over the rest of `src/` separately.
- The "Equivalent mutants (wave 30)" list in `CLAUDE.md` names every survivor that cannot change an
  observable result, by line number and reason (line numbers refer to `io/vault.ts` at the time of the
  wave; check them against the source before trusting them).
- Known false alarms of the tool: `ui/VaultGate.tsx` 255 (reported as uncovered; four UI tests kill
  the mutant when applied by hand) and `io/vault.ts` 1032 (killed deterministically by
  `tests/io/wave35.test.ts`; `wave13` catches it only depending on timing). Always apply a claimed
  survivor by hand against the full suite before treating it as a finding.
- A survivor that changes behaviour or breaks a rule in `CLAUDE.md` "Key rules" without a failing
  test is a finding: write the test, show that the hand-applied mutant fails it, then update the
  count references (status line, "Tests" section, footer, `docs/api-mapping.md` line 5).

## Rules to keep

- Public repo: no app data, no private names or paths in files or history.
- Every browser store name starts with `<prefix>-`; never change a released app's prefix.
- Nothing is published to npm or tagged without Tobias' OK; other apps' code is not changed from here.
