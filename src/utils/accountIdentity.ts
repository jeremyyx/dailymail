import type { MailAccount } from '../types';

const ACCOUNT_PALETTE = [
  '#0088FF', // blue
  '#12B76A', // emerald
  '#8B5CF6', // violet
  '#F97316', // orange
  '#0EA5E9', // sky
  '#EC4899', // pink
  '#14B8A6', // teal
  '#EAB308', // amber
];

export function getAccountColor(accountId: string, accounts: MailAccount[]): string {
  const idx = accounts.findIndex((a) => a.id === accountId);
  if (idx >= 0) {
    return ACCOUNT_PALETTE[idx % ACCOUNT_PALETTE.length];
  }
  let hash = 0;
  for (let i = 0; i < accountId.length; i++) {
    hash = (hash * 31 + accountId.charCodeAt(i)) >>> 0;
  }
  return ACCOUNT_PALETTE[hash % ACCOUNT_PALETTE.length];
}

/**
 * Compact badge label for All Inboxes rows:
 * - If the user gave the mailbox a custom name (distinct from the email & email prefix), show that name.
 * - Otherwise show the domain (e.g. "sjtu.edu.cn", "tiiny.ai", "gmail.com") so accounts sharing the same
 *   username prefix (e.g. yzmizeyu@gmail.com vs yzmizeyu@sjtu.edu.cn) stay immediately distinguishable.
 */
export function getShortAccountLabel(account: MailAccount, allAccounts?: MailAccount[]): string {
  const email = (account.email || '').trim().toLowerCase();
  const [prefix = '', domain = ''] = email.split('@');
  const rawName = (account.name || '').trim();
  const lowerName = rawName.toLowerCase();

  const isDuplicateName =
    Boolean(lowerName) &&
    Array.isArray(allAccounts) &&
    allAccounts.filter((a) => (a.name || '').trim().toLowerCase() === lowerName).length > 1;

  if (rawName && lowerName !== email && lowerName !== prefix && !isDuplicateName) {
    return rawName.length > 16 ? `${rawName.slice(0, 15)}…` : rawName;
  }
  if (domain) {
    return domain;
  }
  return rawName || email || 'Mail';
}
