// Every text the package shows or returns. The app passes its own (any language); the English
// defaults fill whatever it leaves out.

export interface VaultTexts {
  /** Heading above the gate (empty: no heading). */
  title: string;

  // Gate
  opening: string;
  lockedTitle: string;
  passwordLabel: string;
  unlockButton: string;
  unlocking: string;
  wrongPassword: string;
  forgottenHint: string;
  startAnewButton: string;
  startAnewConfirmLocked: string;
  startAnewYes: string;
  startAnewNo: string;
  errorTitle: string;
  errorHint: string;
  startAnewConfirmError: string;
  retry: string;
  dismissErrors: string;

  // Users mode (key ring): the gate
  userLabel: string;
  setupTitle: string;
  setupInfo: string;
  setupButton: string;
  loginButton: string;
  wrongLogin: string;

  // Lock settings
  lockTitle: string;
  lockOnInfo: (minutes: number) => string;
  lockOffInfo: string;
  currentPassword: string;
  newPassword: string;
  repeatPassword: string;
  turnOnButton: string;
  changePasswordButton: string;
  turnOffButton: string;
  lockNowButton: string;
  busy: string;
  lockTurnedOn: string;
  passwordChanged: string;
  lockTurnedOff: string;

  // Messages returned by the vault
  notStarted: string;
  notOpen: string;
  slotUnreadable: string;
  notSavedUnreadable: string;
  slotNotWellFormed: string;
  notSaved: (reason: string) => string;
  dataUnreadable: string;
  keyDamaged: string;
  keyMismatch: string;
  modeMismatch: string;
  newerVersion: string;
  storageUnreachable: (reason: string) => string;
  wrongCurrentPassword: string;
  passwordTooShort: (min: number) => string;
  passwordsDiffer: string;
  passwordNotWellFormed: string;
  indexedDbUnavailable: string;
  cryptoUnavailable: string;
  vaultUnreachable: string;
  vaultNotStored: string;
  vaultBlocked: string;
  invalidRounds: (min: number, max: number) => string;
  ringChanged: string;
  lockChangedElsewhere: string;
  notUsersMode: string;
  notDeviceMode: string;
  alreadySetUp: string;
  invalidUser: string;
  userExists: string;
  unknownUser: string;
  cannotRemoveSelf: string;
  lastUser: string;
  entryUnreadable: string;
}

/** The English default of every text; an app passes only the ones it changes. */
export const DEFAULT_TEXTS: VaultTexts = {
  title: '',

  opening: 'Opening the data …',
  lockedTitle: 'Locked',
  passwordLabel: 'Password',
  unlockButton: 'Unlock',
  unlocking: 'Opening …',
  wrongPassword: 'Wrong password.',
  forgottenHint:
    'Forgotten the password? Without it the data on this device cannot be opened. "Start anew" ' +
    'discards it and sets the device up again. Whatever was only on this device is lost.',
  startAnewButton: 'Start anew',
  startAnewConfirmLocked: 'Discard all data on this device and set it up again?',
  startAnewYes: 'Yes, discard it',
  startAnewNo: 'No, keep it',
  errorTitle: 'Data not opened',
  errorHint:
    'The data stays as it is. Only once it is given up: "Start anew" discards it and sets the ' +
    'device up again.',
  startAnewConfirmError: 'Discard the data on this device for good and set it up again?',
  retry: 'Try again',
  dismissErrors: 'Read',

  userLabel: 'User',
  setupTitle: 'Set up',
  setupInfo:
    'The data on this device is encrypted. Choose the first user and a passphrase; without a passphrase ' +
    'it cannot be opened.',
  setupButton: 'Set up',
  loginButton: 'Log in',
  wrongLogin: 'Wrong user or passphrase.',

  lockTitle: 'App lock',
  lockOnInfo: (minutes) =>
    `The lock is on: the app asks for the password at start and after ${minutes} minutes in the background.`,
  lockOffInfo:
    'The lock is off: the data is encrypted on this device, but the app opens without a password.',
  currentPassword: 'Current password',
  newPassword: 'New password',
  repeatPassword: 'Repeat password',
  turnOnButton: 'Turn lock on',
  changePasswordButton: 'Change password',
  turnOffButton: 'Turn lock off',
  lockNowButton: 'Lock now',
  busy: 'One moment …',
  lockTurnedOn: 'The lock is on.',
  passwordChanged: 'The password was changed.',
  lockTurnedOff: 'The lock is off.',

  notStarted: 'The vault was not started.',
  notOpen: 'The data is not open yet.',
  slotUnreadable: 'The stored data could not be opened.',
  notSavedUnreadable: 'Not saved: the existing data could not be opened.',
  slotNotWellFormed: 'Not saved: the text contains a lone surrogate (not well-formed Unicode).',
  notSaved: (reason) => `Not saved: ${reason}`,
  dataUnreadable:
    'The stored data cannot be opened with the key of this device (key missing or data damaged). ' +
    'Nothing was overwritten.',
  keyDamaged: 'The key of the data is damaged.',
  keyMismatch: 'The key of the data does not match this device.',
  modeMismatch: 'The data was saved in the other mode (device / users).',
  newerVersion: 'The data was saved by a newer version of this package.',
  storageUnreachable: (reason) => `Storage not reachable: ${reason}`,
  wrongCurrentPassword: 'The current password is wrong.',
  passwordTooShort: (min) =>
    `At least ${min} characters - a longer password protects better than a short PIN.`,
  passwordsDiffer: 'The two entries differ.',
  passwordNotWellFormed:
    'The password contains a character that cannot be stored (a lone surrogate).',
  indexedDbUnavailable: 'IndexedDB is not available',
  cryptoUnavailable: 'Encryption is not available (a secure https page is needed)',
  vaultUnreachable: 'Vault not reachable',
  vaultNotStored: 'Vault: not stored',
  vaultBlocked:
    'The storage is in use by another tab or an older version of the app: close it and try again.',
  invalidRounds: (min, max) => `The number of rounds must be a whole number from ${min} to ${max}.`,
  ringChanged: 'The users were changed elsewhere meanwhile: reload and try again.',
  lockChangedElsewhere: 'The app lock was changed elsewhere meanwhile: reload and try again.',
  notUsersMode: 'This vault has no users (it is not in users mode).',
  notDeviceMode: 'This vault is in users mode: there is no device lock to change.',
  alreadySetUp: 'The key ring is already set up.',
  invalidUser:
    'The user name is not valid (1 to 64 characters, no control characters, no leading or trailing spaces).',
  userExists: 'There is a user with this name already.',
  unknownUser: 'There is no such user.',
  cannotRemoveSelf: 'You cannot remove yourself.',
  lastUser: 'The last user cannot be removed.',
  entryUnreadable: 'The key entry cannot be read.',
};

/**
 * `base` with the entries of `override` on top. An entry whose value is `undefined` keeps the base text,
 * and so does an empty one (`''`, or a function that answers `''`): the vault answers a refusal with its
 * text, and an empty text would read as "no problem" (`if (problem)`). Only `title` may be empty (no heading).
 */
export function mergeTexts(base: VaultTexts, override?: Partial<VaultTexts>): VaultTexts {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override ?? {})) {
    if (value === undefined) continue;
    if (typeof value === 'string') {
      if (value !== '' || key === 'title') merged[key] = value;
    } else if (typeof value === 'function') {
      const fallback = (base as unknown as Record<string, (...a: unknown[]) => string>)[key];
      merged[key] =
        typeof fallback === 'function'
          ? (...args: unknown[]) => {
              const text = (value as (...a: unknown[]) => unknown)(...args);
              return text === '' ? fallback(...args) : text;
            }
          : value;
    } else merged[key] = value;
  }
  return merged as unknown as VaultTexts;
}

/** The default texts with the given ones laid over them. */
export function resolveTexts(texts?: Partial<VaultTexts>): VaultTexts {
  return mergeTexts(DEFAULT_TEXTS, texts);
}
