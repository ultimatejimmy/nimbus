/**
 * Named cloud accounts. An account is a sign-in plus a Nimbus folder, with its own local data.
 *
 * A tab works with one account for as long as it is open: the one that was selected when it
 * loaded. Switching saves the choice and reloads, so nothing from one library stays in memory.
 */
import type { NimbusWebConfig } from './index';
import type { CloudProviderId, OAuthTokens, WebDAVCreds } from './types';

export type SignedInProvider = Exclude<CloudProviderId, 'none'>;

export interface Login {
  id: string;
  provider: SignedInProvider;
  tokens?: OAuthTokens;
  webdav?: WebDAVCreds;
  /** The provider's own id for who is signed in, to spot the same account added twice. */
  identityKey?: string;
  identityLabel?: string;
}

export interface Account {
  id: string;
  name: string;
  loginId: string;
  remoteRoot: string;
  /** Appended to storage names. Empty for the first account, which keeps the original ones. */
  suffix: string;
}

export interface AccountStore {
  accounts: Account[];
  logins: Login[];
  activeId: string;
}

const STORE_KEY = 'nimbus_web_accounts_v1';
/** The single-provider settings from before accounts. Still written, mirroring the selection. */
const CONFIG_KEY = 'nimbus_web_config_v1';

export const PROVIDER_NAMES: Record<SignedInProvider, string> = {
  gdrive: 'Google Drive',
  onedrive: 'OneDrive',
  dropbox: 'Dropbox',
  webdav: 'WebDAV',
};

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is full or blocked; the change lasts until the page closes.
  }
}

function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(16).slice(2, 8)}`;
}

export function cleanRoot(root: string): string {
  return root.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || 'Nimbus';
}

function loadLegacy(): NimbusWebConfig {
  const saved = read<NimbusWebConfig>(CONFIG_KEY);
  if (saved?.deviceId) return saved;
  const initial: NimbusWebConfig = {
    provider: 'none',
    remoteRoot: 'Nimbus',
    deviceId: `Web-Browser_${Math.random().toString(16).slice(2, 6)}`,
    oauthTokens: {},
  };
  write(CONFIG_KEY, initial);
  return initial;
}

/** Turns the provider set up before accounts into the first account, and other sign-ins into more. */
function migrate(): AccountStore {
  const legacy = loadLegacy();
  const store: AccountStore = { accounts: [], logins: [], activeId: '' };
  const signedIn = (p: SignedInProvider) =>
    p === 'webdav' ? !!legacy.webdav?.url : !!legacy.oauthTokens?.[p]?.access_token;
  if (legacy.provider === 'none' || !signedIn(legacy.provider)) return store;

  const providers: SignedInProvider[] = [legacy.provider];
  for (const p of ['gdrive', 'onedrive', 'dropbox', 'webdav'] as const) {
    if (p !== legacy.provider && signedIn(p)) providers.push(p);
  }
  providers.forEach((provider, i) => {
    const login: Login = {
      id: newId('login'),
      provider,
      ...(provider === 'webdav' ? { webdav: legacy.webdav } : { tokens: legacy.oauthTokens![provider] }),
    };
    const id = newId('acc');
    store.logins.push(login);
    store.accounts.push({
      id,
      name: PROVIDER_NAMES[provider],
      loginId: login.id,
      remoteRoot: cleanRoot(legacy.remoteRoot || 'Nimbus'),
      suffix: i === 0 ? '' : id,
    });
  });
  store.activeId = store.accounts[0].id;
  return store;
}

export function loadStore(): AccountStore {
  const saved = read<AccountStore>(STORE_KEY);
  if (saved?.accounts) return saved;
  const store = migrate();
  if (store.accounts.length > 0) write(STORE_KEY, store);
  return store;
}

function mirrorLegacy(store: AccountStore): void {
  const legacy = loadLegacy();
  const account = store.accounts.find((a) => a.id === store.activeId);
  const login = store.logins.find((l) => l.id === account?.loginId);
  write(CONFIG_KEY, {
    deviceId: legacy.deviceId,
    provider: login?.provider ?? 'none',
    remoteRoot: account?.remoteRoot ?? 'Nimbus',
    webdav: login?.webdav,
    oauthTokens: login?.tokens ? { [login.provider]: login.tokens } : {},
  });
}

/** Reads, changes and writes in one go, so another tab's changes are kept. */
function change(fn: (store: AccountStore) => void): AccountStore {
  const store = loadStore();
  fn(store);
  write(STORE_KEY, store);
  mirrorLegacy(store);
  return store;
}

/** Remembered with its suffix, so a tab never starts writing into another account's storage. */
let tab: { id: string; suffix: string } | null = null;

function tabAccount(store = loadStore()): { id: string; suffix: string } {
  if (!tab) {
    const active = store.accounts.find((a) => a.id === store.activeId);
    tab = { id: active?.id ?? '', suffix: active?.suffix ?? '' };
  }
  return tab;
}

/** The account this tab works with. */
export function currentAccount(): Account | undefined {
  const store = loadStore();
  const { id } = tabAccount(store);
  return store.accounts.find((a) => a.id === id);
}

/** Makes a storage name belong to the tab's account. */
export function scopedName(base: string): string {
  const { suffix } = tabAccount();
  return suffix ? `${base}_${suffix}` : base;
}

export function loginFor(account: Account, store = loadStore()): Login | undefined {
  return store.logins.find((l) => l.id === account.loginId);
}

export function configFor(account: Account | undefined): NimbusWebConfig {
  const { deviceId } = loadLegacy();
  const login = account && loginFor(account);
  if (!account || !login) return { provider: 'none', remoteRoot: 'Nimbus', deviceId };
  return {
    provider: login.provider,
    remoteRoot: account.remoteRoot,
    deviceId,
    webdav: login.webdav,
    oauthTokens: login.tokens ? { [login.provider]: login.tokens } : {},
  };
}

export function saveTokens(loginId: string, tokens: OAuthTokens): void {
  change((s) => {
    const login = s.logins.find((l) => l.id === loginId);
    if (login) login.tokens = tokens;
  });
}

/** The account already using this identity and folder, if any. */
export function findAccount(identityKey: string | undefined, remoteRoot: string): Account | undefined {
  if (!identityKey) return undefined;
  const store = loadStore();
  const root = cleanRoot(remoteRoot).toLowerCase();
  return store.accounts.find(
    (a) => a.remoteRoot.toLowerCase() === root && loginFor(a, store)?.identityKey === identityKey,
  );
}

/** Adds an account for a new sign-in, or for an existing one when `login.id` is already known. */
export function addAccount(name: string, remoteRoot: string, login: Omit<Login, 'id'> & { id?: string }): Account {
  const id = newId('acc');
  const loginId = login.id ?? newId('login');
  let account!: Account;
  change((s) => {
    if (!s.logins.some((l) => l.id === loginId)) s.logins.push({ ...login, id: loginId });
    account = {
      id,
      name: name.trim() || PROVIDER_NAMES[login.provider],
      loginId,
      remoteRoot: cleanRoot(remoteRoot),
      suffix: s.accounts.length === 0 ? '' : id,
    };
    s.accounts.push(account);
    if (!s.accounts.some((a) => a.id === s.activeId)) s.activeId = id;
  });
  return account;
}

export function selectAccount(id: string): void {
  change((s) => {
    if (s.accounts.some((a) => a.id === id)) s.activeId = id;
  });
}

export function renameAccount(id: string, name: string): void {
  change((s) => {
    const account = s.accounts.find((a) => a.id === id);
    if (account && name.trim()) account.name = name.trim();
  });
}

export function setAccountRoot(id: string, remoteRoot: string): void {
  change((s) => {
    const account = s.accounts.find((a) => a.id === id);
    if (account) account.remoteRoot = cleanRoot(remoteRoot);
  });
}

export function updateLogin(loginId: string, fields: Partial<Omit<Login, 'id' | 'provider'>>): void {
  change((s) => {
    const login = s.logins.find((l) => l.id === loginId);
    if (login) Object.assign(login, fields);
  });
}

/** Forgets an account, and its sign-in if nothing else uses it. Returns what was removed. */
export function removeAccount(id: string): Account | undefined {
  let removed: Account | undefined;
  change((s) => {
    removed = s.accounts.find((a) => a.id === id);
    s.accounts = s.accounts.filter((a) => a.id !== id);
    s.logins = s.logins.filter((l) => s.accounts.some((a) => a.loginId === l.id));
    if (s.activeId === id) s.activeId = s.accounts[0]?.id ?? '';
  });
  return removed;
}

/** For tests: forget which account this tab started with. */
export function resetTabAccount(): void {
  tab = null;
}
