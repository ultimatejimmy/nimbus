import React, { useEffect, useState } from 'react';
import { Check, CloudLightning, Copy, ExternalLink, Loader2, X } from 'lucide-react';
import { buildWebCloudFS } from '../../cloud';
import {
  Account,
  addAccount,
  cleanRoot,
  configFor,
  findAccount,
  loadStore,
  Login,
  loginFor,
  PROVIDER_NAMES,
  selectAccount,
  SignedInProvider,
  updateLogin,
} from '../../cloud/accounts';
import { DeviceCodeInfo, OAuthProvider, pollTokenOnce, requestDeviceCode } from '../../cloud/oauth';
import { CloudIdentity, OAuthTokens } from '../../cloud/types';
import { PrivacyNote } from './PrivacyNote';

interface Props {
  /** Sign in again to this account, instead of adding one. */
  reauth?: Account;
  onClose: () => void;
}

type NewLogin = Omit<Login, 'id'> & { id?: string };

/** A client for a sign-in that is not saved yet, or one that is. */
function cloudFor(login: NewLogin, remoteRoot: string) {
  return buildWebCloudFS(
    {
      provider: login.provider,
      remoteRoot,
      deviceId: configFor(undefined).deviceId,
      webdav: login.webdav,
      oauthTokens: login.tokens ? { [login.provider]: login.tokens } : {},
    },
    (_, tokens) => {
      login.tokens = tokens;
      if (login.id) updateLogin(login.id, { tokens });
    },
  );
}

/** Accounts from before accounts had names don't know who they are signed in as, so ask now. */
async function fillIdentities(provider: SignedInProvider): Promise<void> {
  for (const login of loadStore().logins) {
    if (login.provider !== provider || login.identityKey) continue;
    try {
      const who = await cloudFor({ ...login }, 'Nimbus').identify();
      updateLogin(login.id, { identityKey: who.key, identityLabel: who.label });
    } catch {
      // That sign-in has expired; it cannot be compared.
    }
  }
}

const inputClass =
  'w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100';
const primaryClass =
  'flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50 dark:bg-button dark:text-on-button dark:hover:bg-button dark:hover:brightness-110';

export const ConnectModal: React.FC<Props> = ({ reauth, onClose }) => {
  const [store] = useState(() => loadStore());
  const previous = reauth ? loginFor(reauth, store) : undefined;
  const [provider, setProvider] = useState<SignedInProvider>(previous?.provider ?? 'gdrive');
  const [wdUrl, setWdUrl] = useState(previous?.webdav?.url || '');
  const [wdUser, setWdUser] = useState(previous?.webdav?.username || '');
  const [wdPass, setWdPass] = useState(previous?.webdav?.password || '');
  const [wdProxy, setWdProxy] = useState(previous?.webdav?.corsProxy || '');
  const [deviceInfo, setDeviceInfo] = useState<DeviceCodeInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);
  /** Set once signed in: what is left is naming the account. */
  const [signedIn, setSignedIn] = useState<{ login: NewLogin; label?: string } | null>(null);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('Nimbus');

  const suggestName = (p: SignedInProvider) => {
    const used = new Set(store.accounts.map((a) => a.name));
    let candidate = PROVIDER_NAMES[p];
    for (let n = 2; used.has(candidate); n++) candidate = `${PROVIDER_NAMES[p]} ${n}`;
    return candidate;
  };

  const askForName = async (login: NewLogin, label?: string) => {
    const cloudName = await cloudFor(login, 'Nimbus').readLibraryName();
    setName(cloudName || suggestName(login.provider));
    setSignedIn({ login, label });
    setStatusMsg('');
  };

  const finishSignIn = async (login: NewLogin) => {
    setStatusMsg('Checking account...');
    const who: CloudIdentity = await cloudFor(login, 'Nimbus').identify();
    login.identityKey = who.key;
    login.identityLabel = who.label;

    if (reauth && previous) {
      // A different account here would attach this library's local data to someone else's.
      if (provider !== 'webdav' && previous.identityKey && who.key && who.key !== previous.identityKey) {
        setStatusMsg('');
        setErrorMsg(`That is a different account (${who.label}). Add it as a new account instead.`);
        return;
      }
      updateLogin(previous.id, {
        tokens: login.tokens,
        webdav: login.webdav,
        identityKey: who.key,
        identityLabel: who.label,
      });
      window.location.reload();
      return;
    }
    await fillIdentities(login.provider);
    await askForName(login, who.label);
  };

  useEffect(() => {
    if (!deviceInfo || provider === 'webdav') return;
    let active = true;
    const timer = setInterval(async () => {
      try {
        const tokens: OAuthTokens | null = await pollTokenOnce(provider as OAuthProvider, deviceInfo.device_code);
        if (tokens && active) {
          clearInterval(timer);
          setDeviceInfo(null);
          await finishSignIn({ provider, tokens });
        }
      } catch (e: any) {
        if (active) {
          clearInterval(timer);
          setDeviceInfo(null);
          setStatusMsg('');
          setErrorMsg(e?.message || String(e));
        }
      }
    }, Math.max(3000, deviceInfo.interval * 1000));
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [deviceInfo, provider]);

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      return true;
    } catch {
      setCopied(false);
      return false;
    }
  };

  const startOAuth = async () => {
    if (provider === 'webdav') return;
    setErrorMsg('');
    setCopied(false);
    setStatusMsg('Requesting authorization code...');
    setBusy(true);
    try {
      const info = await requestDeviceCode(provider);
      setDeviceInfo(info);
      const didCopy = info.user_code ? await copyCode(info.user_code) : false;
      setStatusMsg(
        didCopy
          ? 'Code copied to clipboard — paste it in the opened tab!'
          : 'Waiting for browser authorization...',
      );
      if (info.verification_url) window.open(info.verification_url, '_blank', 'noopener');
    } catch (e: any) {
      setErrorMsg(e?.message || String(e));
      setStatusMsg('');
    } finally {
      setBusy(false);
    }
  };

  const connectWebDAV = async () => {
    setErrorMsg('');
    setBusy(true);
    try {
      const webdav = { url: wdUrl.trim(), username: wdUser.trim(), password: wdPass, corsProxy: wdProxy.trim() };
      await finishSignIn({ provider: 'webdav', webdav });
    } catch (e: any) {
      setStatusMsg('');
      setErrorMsg(
        (e?.message || String(e)) +
          ' — If connecting to Nextcloud/NAS from a browser, ensure CORS headers allow this origin or configure a CORS proxy below.',
      );
    } finally {
      setBusy(false);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signedIn) return;
    const root = cleanRoot(folder);
    const existing = findAccount(signedIn.login.identityKey, root);
    if (existing) {
      setErrorMsg(`${existing.name} already uses this account and folder. Choose another folder.`);
      return;
    }
    setBusy(true);
    const account = addAccount(name, root, signedIn.login);
    selectAccount(account.id);
    try {
      await cloudFor({ ...signedIn.login }, root).writeLibraryName(account.name);
    } catch {
      // Only used to suggest the name on other devices.
    }
    window.location.reload();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm dark:bg-slate-950/80">
      <div className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CloudLightning className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <h3 className="text-lg font-semibold">
              {reauth
                ? `Sign In to ${reauth.name}`
                : signedIn
                  ? 'Name This Account'
                  : store.accounts.length
                    ? 'Add Account'
                    : 'Connect Cloud Storage'}
            </h3>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4">
          {signedIn ? (
            <form onSubmit={save} className="space-y-3">
              {signedIn.label && (
                <p className="break-all text-sm text-slate-600 dark:text-slate-300">Signed in as {signedIn.label}</p>
              )}
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400">
                Nickname (shown when you switch accounts)
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Fiction or Work"
                  className={`mt-1 ${inputClass}`}
                  autoFocus
                />
              </label>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400">
                Nimbus Folder
                <input value={folder} onChange={(e) => setFolder(e.target.value)} className={`mt-1 ${inputClass}`} />
              </label>
              <button type="submit" disabled={busy} className={primaryClass}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Add Account
              </button>
            </form>
          ) : (
            <>
              {!reauth && (
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(PROVIDER_NAMES) as SignedInProvider[]).map((id) => (
                    <button
                      key={id}
                      onClick={() => {
                        setProvider(id);
                        setDeviceInfo(null);
                        setStatusMsg('');
                        setErrorMsg('');
                      }}
                      className={`rounded-lg border px-3 py-2 text-sm font-medium transition ${
                        provider === id
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      {PROVIDER_NAMES[id]}
                    </button>
                  ))}
                </div>
              )}

              {provider === 'webdav' ? (
                <div className="space-y-3">
                  <input
                    value={wdUrl}
                    onChange={(e) => setWdUrl(e.target.value)}
                    placeholder="https://cloud.example.com/remote.php/dav/files/user/"
                    className={inputClass}
                  />
                  <input value={wdUser} onChange={(e) => setWdUser(e.target.value)} placeholder="Username" className={inputClass} />
                  <input
                    type="password"
                    value={wdPass}
                    onChange={(e) => setWdPass(e.target.value)}
                    placeholder="Password / App Password"
                    className={inputClass}
                  />
                  <input
                    value={wdProxy}
                    onChange={(e) => setWdProxy(e.target.value)}
                    placeholder="Optional CORS Proxy URL (Advanced)"
                    className={inputClass}
                  />
                  <button disabled={busy} onClick={connectWebDAV} className={primaryClass}>
                    {busy ? 'Testing Connection...' : 'Connect WebDAV'}
                  </button>
                </div>
              ) : deviceInfo ? (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-center">
                  <p className="text-xs text-slate-600 dark:text-slate-300">Enter this code in the opened browser tab:</p>
                  <div className="my-2 flex items-center justify-center gap-2">
                    <p className="font-mono text-2xl font-bold tracking-widest text-emerald-700 dark:text-emerald-300">
                      {deviceInfo.user_code}
                    </p>
                    <button
                      type="button"
                      onClick={() => copyCode(deviceInfo.user_code)}
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-1.5 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                      title={copied ? 'Copied!' : 'Copy code'}
                    >
                      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    </button>
                  </div>
                  <a
                    href={deviceInfo.verification_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-emerald-600 underline dark:text-emerald-400"
                  >
                    Open authorization page <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              ) : (
                <button disabled={busy} onClick={startOAuth} className={primaryClass}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Sign In with {PROVIDER_NAMES[provider]}
                </button>
              )}

              {!reauth && store.accounts.length > 0 && (
                <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    To add a second account from the same provider, switch accounts on the sign-in page or use a
                    private window.
                  </p>
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Or use another folder on a sign-in you already added:
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {store.logins.map((login) => (
                      <button
                        key={login.id}
                        onClick={() => void askForName({ ...login }, login.identityLabel)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                      >
                        {store.accounts.find((a) => a.loginId === login.id)?.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {statusMsg && <p className="text-xs text-emerald-600 dark:text-emerald-400">{statusMsg}</p>}
          {errorMsg && <p className="rounded-lg bg-rose-500/10 p-2.5 text-xs text-rose-600 dark:text-rose-300">{errorMsg}</p>}

          <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
            <PrivacyNote provider={provider} />
          </div>
        </div>
      </div>
    </div>
  );
};
