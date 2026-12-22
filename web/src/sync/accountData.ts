import Dexie from 'dexie';
import { Account } from '../cloud/accounts';
import { db, DB_NAME } from './db';
import { GOALS_KEY } from './goals';
import { HOME_KEY } from './homeLayout';
import { OUTBOX_KEY } from './sessionOutbox';

const scoped = (base: string, suffix: string) => (suffix ? `${base}_${suffix}` : base);

/** Deletes what this browser keeps for an account: its books, caches and unsent changes. */
export async function deleteAccountData(account: Pick<Account, 'suffix'>): Promise<void> {
  const name = scoped(DB_NAME, account.suffix);
  if (db.name === name) db.close();
  await Dexie.delete(name);
  try {
    localStorage.removeItem(scoped(OUTBOX_KEY, account.suffix));
    localStorage.removeItem(scoped(GOALS_KEY, account.suffix));
    localStorage.removeItem(scoped(HOME_KEY, account.suffix));
  } catch {
    // ignore
  }
}
