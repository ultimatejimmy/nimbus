import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addAccount,
  configFor,
  currentAccount,
  findAccount,
  loadStore,
  removeAccount,
  resetTabAccount,
  saveTokens,
  scopedName,
  selectAccount,
} from '../src/cloud/accounts';

const saved = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
  removeItem: (k: string) => void saved.delete(k),
});

const tokens = (access_token: string) => ({ access_token, expires_at: 9999999999 });

/** A browser set up before accounts existed. */
function legacy(extra: Record<string, unknown> = {}) {
  saved.set(
    'nimbus_web_config_v1',
    JSON.stringify({
      provider: 'gdrive',
      remoteRoot: 'Nimbus',
      deviceId: 'Web-Browser_abcd',
      oauthTokens: { gdrive: tokens('one') },
      ...extra,
    }),
  );
}

beforeEach(() => {
  saved.clear();
  resetTabAccount();
});

describe('accounts', () => {
  it('turns the connected provider into the first account, keeping its storage names', () => {
    legacy();
    const store = loadStore();
    expect(store.accounts).toHaveLength(1);
    expect(scopedName('NimbusLibraryDB')).toBe('NimbusLibraryDB');
    const config = configFor(currentAccount());
    expect(config.provider).toBe('gdrive');
    expect(config.deviceId).toBe('Web-Browser_abcd');
    expect(config.oauthTokens?.gdrive?.access_token).toBe('one');
  });

  it('keeps other saved sign-ins as further accounts', () => {
    legacy({ oauthTokens: { gdrive: tokens('one'), dropbox: tokens('box') } });
    const store = loadStore();
    expect(store.accounts.map((a) => a.name)).toEqual(['Google Drive', 'Dropbox']);
    expect(store.accounts[1].suffix).not.toBe('');
  });

  it('starts empty when nothing was connected', () => {
    expect(loadStore().accounts).toHaveLength(0);
    expect(configFor(currentAccount()).provider).toBe('none');
  });

  it('gives a second account of the same provider its own sign-in and storage', () => {
    legacy();
    const first = currentAccount()!;
    const work = addAccount('Work', 'Nimbus', { provider: 'gdrive', tokens: tokens('two') });
    selectAccount(work.id);
    // This tab stays with the account it opened with.
    expect(currentAccount()!.id).toBe(first.id);
    expect(scopedName('db')).toBe('db');

    resetTabAccount(); // the reload
    expect(currentAccount()!.id).toBe(work.id);
    expect(scopedName('db')).toBe(`db_${work.id}`);
    expect(configFor(currentAccount()).oauthTokens?.gdrive?.access_token).toBe('two');
    expect(configFor(first).oauthTokens?.gdrive?.access_token).toBe('one');
  });

  it('saves a refreshed token to its own sign-in without changing the selection', () => {
    legacy();
    const first = currentAccount()!;
    const work = addAccount('Work', 'Nimbus', { provider: 'gdrive', tokens: tokens('two') });
    selectAccount(work.id);
    saveTokens(first.loginId, tokens('one-refreshed'));
    expect(loadStore().activeId).toBe(work.id);
    expect(configFor(first).oauthTokens?.gdrive?.access_token).toBe('one-refreshed');
    expect(configFor(work).oauthTokens?.gdrive?.access_token).toBe('two');
  });

  it('spots the same sign-in and folder being added twice', () => {
    const a = addAccount('A', 'Nimbus', { provider: 'gdrive', tokens: tokens('a'), identityKey: 'gdrive:1' });
    expect(findAccount('gdrive:1', '/nimbus/')?.id).toBe(a.id);
    expect(findAccount('gdrive:1', 'Comics')).toBeUndefined();
    expect(findAccount('gdrive:2', 'Nimbus')).toBeUndefined();
  });

  it('keeps a shared sign-in until nothing uses it', () => {
    const a = addAccount('A', 'Nimbus', { provider: 'gdrive', tokens: tokens('a') });
    const b = addAccount('B', 'Comics', { id: a.loginId, provider: 'gdrive' });
    removeAccount(b.id);
    expect(loadStore().logins).toHaveLength(1);
    removeAccount(a.id);
    expect(loadStore().logins).toHaveLength(0);
    expect(loadStore().activeId).toBe('');
  });
});
