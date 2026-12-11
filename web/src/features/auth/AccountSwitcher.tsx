import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Plus } from 'lucide-react';
import { Account, AccountStore, loginFor, PROVIDER_NAMES, selectAccount } from '../../cloud/accounts';

/** "Google Drive · reader@example.com" */
export function describeAccount(account: Account, store: AccountStore): string {
  const login = loginFor(account, store);
  if (!login) return 'Signed out';
  const parts = [PROVIDER_NAMES[login.provider]];
  if (login.identityLabel) parts.push(login.identityLabel);
  if (account.remoteRoot !== 'Nimbus') parts.push(`/${account.remoteRoot}`);
  return parts.join(' · ');
}

export function switchAccount(id: string): void {
  selectAccount(id);
  window.location.reload();
}

interface Props {
  store: AccountStore;
  currentId: string;
  onAdd: () => void;
}

export const AccountSwitcher: React.FC<Props> = ({ store, currentId, onAdd }) => {
  const [open, setOpen] = useState(false);
  const current = store.accounts.find((a) => a.id === currentId);
  const root = useRef<HTMLDivElement>(null);

  // Not a full-screen backdrop: inside the blurred nav bar it would only cover the bar.
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex max-w-[14rem] items-center gap-1 rounded px-1 py-0.5 text-sm text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      >
        <span className="truncate">{current?.name ?? 'Choose account'}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
      </button>
      {open && (
          <div
            role="menu"
            className="absolute left-0 top-full z-50 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            {store.accounts.map((account) => (
              <button
                key={account.id}
                role="menuitemradio"
                aria-checked={account.id === currentId}
                onClick={() => (account.id === currentId ? setOpen(false) : switchAccount(account.id))}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Check
                  className={`h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400 ${
                    account.id === currentId ? '' : 'invisible'
                  }`}
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{account.name}</span>
                  <span className="block truncate text-xs text-slate-500 dark:text-slate-400">
                    {describeAccount(account, store)}
                  </span>
                </span>
              </button>
            ))}
            <button
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onAdd();
              }}
              className="mt-1 flex w-full items-center gap-2 rounded-lg border-t border-slate-200 px-2.5 py-2 text-sm font-medium hover:bg-slate-100 dark:border-slate-800 dark:hover:bg-slate-800"
            >
              <Plus className="h-4 w-4" /> Add account
            </button>
          </div>
      )}
    </div>
  );
};
