const FREEMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'me.com',
  'yahoo.com',
  'qq.com',
  '163.com',
  '126.com',
  'foxmail.com',
  'proton.me',
  'protonmail.com',
  'fastmail.com',
]);

export function extractDomain(email: string): string {
  const parts = email.trim().toLowerCase().split('@');
  return parts.length === 2 ? parts[1] : '';
}

export function getTrustedInternalDomains(accountEmail: string, configuredInternalDomains: string[] = []): Set<string> {
  const set = new Set<string>();
  for (const d of configuredInternalDomains) {
    const clean = d.trim().toLowerCase().replace(/^@/, '');
    if (clean) set.add(clean);
  }
  const myDomain = extractDomain(accountEmail);
  if (myDomain && !FREEMAIL_DOMAINS.has(myDomain)) {
    set.add(myDomain);
  }
  return set;
}

export function isRecipientExternal(
  email: string,
  accountEmail: string,
  configuredInternalDomains: string[] = [],
  existingThreadEmails?: string[]
): boolean {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return false;
  if (cleanEmail === accountEmail.trim().toLowerCase()) return false;

  const domain = extractDomain(cleanEmail);
  const internalSet = getTrustedInternalDomains(accountEmail, configuredInternalDomains);

  // 1. If we know the user's internal/company domain(s), anything outside them is External
  if (internalSet.size > 0) {
    return !internalSet.has(domain);
  }

  // 2. For personal freemail accounts without configured company domains:
  // Flag newly added recipients whose domain wasn't part of the existing thread
  if (existingThreadEmails && existingThreadEmails.length > 0) {
    const threadDomains = new Set(existingThreadEmails.map(extractDomain).filter(Boolean));
    if (threadDomains.size > 0 && !threadDomains.has(domain)) {
      return true;
    }
  }

  return false;
}

export function findExternalRecipients(
  recipients: Array<{ name?: string; email: string }>,
  accountEmail: string,
  configuredInternalDomains: string[] = [],
  existingThreadEmails?: string[]
): Array<{ name?: string; email: string }> {
  return recipients.filter((r) =>
    isRecipientExternal(r.email, accountEmail, configuredInternalDomains, existingThreadEmails)
  );
}
