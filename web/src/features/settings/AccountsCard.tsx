import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { buildWebCloudFS } from '../../cloud';
import {
  Account,
  AccountStore,
  configFor,
  loginFor,
  removeAccount,
  renameAccount,
  saveTokens,
} from '../../cloud/accounts';
import { deleteAccountData } from '../../sync/accountData';
import { describeAccount, switchAccount } from '../auth/AccountSwitcher';

interface Props {
  store: AccountStore;
  currentId: string;
  onAdd: () => void;
  onSignInAgain: (account: Account) => void;
}

const buttonClass =
  'rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';

export const AccountsCard: React.FC<Props> = ({ store, currentId, onAdd, onSignInAgain }) => {
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [, setRenamed] = useState(0);

  const rename = async (e: React.FormEvent, account: Account) => {
    e.preventDefault();
    const name = renaming?.name.trim();
    setRenaming(null);
    if (!name || name === account.name) return;
    renameAccount(account.id, name);
    account.name = name;
    setRenamed((n) => n + 1);
    const login = loginFor(account);
    try {
      // Suggests the same name when this library is added on another device.
      await buildWebCloudFS(configFor(account), (_, tokens) => login && saveTokens(login.id, tokens)).writeLibraryName(
        name,
      );
    } catch {
      // Only a suggestion, so failing to save it changes nothing here.
    }
  };

  const remove = async (account: Account) => {
    removeAccount(account.id);
    await deleteAccountData(account);
    window.location.reload();
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">Accounts</h3>
        <button
          onClick={onAdd}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-button dark:text-on-button dark:hover:bg-button dark:hover:brightness-110"
        >
          <Plus className="h-3.5 w-3.5" /> Add Account
        </button>
      </div>
      {store.accounts.length === 0 && <p className="text-xs text-slate-500">Not connected</p>}
      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {store.accounts.map((account) => (
          <li key={account.id} className="space-y-2 py-3">
            {renaming?.id === account.id ? (
              <form onSubmit={(e) => rename(e, account)} className="flex gap-2">
                <input
                  value={renaming.name}
                  onChange={(e) => setRenaming({ id: account.id, name: e.target.value })}
                  aria-label="Nickname"
                  autoFocus
                  className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-sm focus:border-emerald-500 focus:outline-none dark:border-slate-800 dark:bg-slate-950"
                />
                <button type="submit" className={buttonClass}>
                  Save
                </button>
                <button type="button" className={buttonClass} onClick={() => setRenaming(null)}>
                  Cancel
                </button>
              </form>
            ) : (
              <div>
                <p className="text-sm font-medium">
                  {account.name}
                  {account.id === currentId && (
                    <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                      Current
                    </span>
                  )}
                </p>
                <p className="break-all text-xs text-slate-500 dark:text-slate-400">{describeAccount(account, store)}</p>
              </div>
            )}
            {removing === account.id ? (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs">
                <p>
                  Remove {account.name} from this browser? Books downloaded here and any changes not yet uploaded are
                  deleted. The files in your cloud stay.
                </p>
                <div className="mt-2 flex gap-2">
                  <button className={buttonClass} onClick={() => remove(account)}>
                    Remove
                  </button>
                  <button className={buttonClass} onClick={() => setRemoving(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {account.id !== currentId && (
                  <button className={buttonClass} onClick={() => switchAccount(account.id)}>
                    Switch
                  </button>
                )}
                <button className={buttonClass} onClick={() => setRenaming({ id: account.id, name: account.name })}>
                  Edit nickname
                </button>
                <button className={buttonClass} onClick={() => onSignInAgain(account)}>
                  Sign in again
                </button>
                <button className={buttonClass} onClick={() => setRemoving(account.id)}>
                  Remove
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};
