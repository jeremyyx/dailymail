/**
 * Demo 1 One-Click Setup & Live Client Email Simulator
 * ("Confidential PDF Contract + Quote Screenshot — 100% Local AI, Zero Cloud Egress")
 *
 * Usage:
 *   npm run demo:1                           -> Reset & seed isolated Demo 1 mailbox + run local AI triage & verify
 *   npm run demo:1 -- --send-to you@gmail.com -> Also send the realistic client email (with real PDF + PNG) via SMTP to a real Gmail
 *   npm run demo:1 -- --cleanup              -> Remove the Demo 1 mailbox cleanly after presenting
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.TIINY_URL || 'http://127.0.0.1:3001';

async function apiJson<T>(urlPath: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--cleanup')) {
    await apiJson('/api/demo/seed-demo1', { method: 'DELETE' });
    console.log('✓ Removed isolated Demo 1 mailbox (your real accounts were untouched).');
    return;
  }

  const sendToIdx = args.indexOf('--send-to');
  const sendToEmail = sendToIdx >= 0 ? args[sendToIdx + 1] : null;

  if (sendToEmail) {
    // Send the real confidential contract + pricing quote PNG via an already-connected account's SMTP
    const accountsRes = await apiJson<{ accounts: Array<{ id: string; email: string; provider: string }> }>('/api/accounts');
    const senderAcc = accountsRes.accounts.find((a) => a.id !== 'acc-demo1-confidential');
    if (!senderAcc) {
      throw new Error('No real connected account found to send via SMTP. Connect a Gmail/SMTP account first, or run `npm run demo:1` for local offline mode.');
    }

    const assetsDir = path.resolve(process.cwd(), 'scripts', 'demo-assets');
    const pdfBuf = fs.readFileSync(path.join(assetsDir, 'Northstar_Q1_Enterprise_Contract.pdf'));
    const pngBuf = fs.readFileSync(path.join(assetsDir, 'Northstar_Q1_Pricing_Breakdown.png'));

    const upPdf = await apiJson<{ attachment: { id: string } }>('/api/attachments/upload', {
      method: 'POST',
      body: JSON.stringify({
        accountId: senderAcc.id,
        filename: 'Northstar_Q1_Enterprise_Contract.pdf',
        contentType: 'application/pdf',
        contentBase64: pdfBuf.toString('base64'),
      }),
    });
    const upPng = await apiJson<{ attachment: { id: string } }>('/api/attachments/upload', {
      method: 'POST',
      body: JSON.stringify({
        accountId: senderAcc.id,
        filename: 'Northstar_Q1_Pricing_Breakdown.png',
        contentType: 'image/png',
        contentBase64: pngBuf.toString('base64'),
      }),
    });

    await apiJson('/api/messages/send', {
      method: 'POST',
      body: JSON.stringify({
        accountId: senderAcc.id,
        to: [{ name: 'Jeremy', email: sendToEmail }],
        subject: 'CONFIDENTIAL: Q1 Enterprise Retainer Contract ($18,500) & Pricing Quote',
        bodyText:
          'Hi Jeremy,\n\nAttached are the confidential Northstar Labs Q1 Enterprise Contract (PDF) and the board-approved Pricing Breakdown screenshot ($18,500 USD, valid through Dec 12).\n\nStrict compliance requirement: do NOT upload to public cloud AI tools. Please review Section 4 (renewal & liability clauses) and let me know if we can sign by Friday.\n\nBest,\nSarah Chen\nVP of Operations, Northstar Labs',
        attachmentIds: [upPdf.attachment.id, upPng.attachment.id],
      }),
    });

    console.log(`✓ Sent realistic Demo 1 email (PDF contract + PNG quote) to ${sendToEmail} via ${senderAcc.email}.`);
    console.log('  Click "Sync" in Tiiny Mail in ~10 seconds to pull it straight from Gmail!');
    return;
  }

  // Default: Seed isolated local Demo 1 mailbox & run full live local-AI verification
  console.log('[1/4] Seeding isolated Demo 1 mailbox (jeremy@tiiny.ai) with real PDF + PNG assets...');
  const seeded = await apiJson<{
    accountId: string;
    email: string;
    attachments: { pdfId: string; pngId: string };
  }>('/api/demo/seed-demo1', {
    method: 'POST',
    body: JSON.stringify({ autoTriage: true }),
  });

  console.log('[2/4] Waiting for Local AI (http://10.77.25.25/v1) to organize Demo 1 threads...');
  const start = Date.now();
  while (Date.now() - start < 90_000) {
    const { status } = await apiJson<{ status: { running: boolean; completed: number; total: number } }>(
      `/api/accounts/${seeded.accountId}/organize/status`
    );
    if (!status.running) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  console.log('[3/4] Running Local AI PDF contract extraction & Vision PNG quote analysis...');
  const pdfAi = await apiJson<{ summary: string }>(`/api/attachments/${seeded.attachments.pdfId}/analyze`, {
    method: 'POST',
  });
  const pngAi = await apiJson<{ summary: string }>(`/api/attachments/${seeded.attachments.pngId}/analyze`, {
    method: 'POST',
  });

  console.log('[4/4] Verifying Ask Inbox (⌘K) Q&A with inline citations...');
  const ask = await apiJson<{ answer: string; citations: Array<{ threadId: string; subject: string }> }>(
    '/api/ai/ask',
    {
      method: 'POST',
      body: JSON.stringify({
        accountId: seeded.accountId,
        question: 'Northstar 合同总价多少？有没有需要注意的续约风险条款？什么时候截止？',
      }),
    }
  );

  console.log('\n================ DEMO 1 READY ================\n');
  console.log('Mailbox: Jeremy (Demo 1) <jeremy@tiiny.ai>');
  console.log('Open URL: http://127.0.0.1:3001  (Switch to "Jeremy (Demo 1)" in bottom-left Mailboxes)\n');
  console.log('--- PDF Contract AI Summary (Local Model) ---');
  console.log(pdfAi.summary);
  console.log('\n--- PNG Pricing Quote Vision Summary (Local Model) ---');
  console.log(pngAi.summary);
  console.log('\n--- Ask Inbox (⌘K) Cited Answer ---');
  console.log(ask.answer);
  console.log(`Citations: ${ask.citations.map((c) => c.subject).join(' | ')}`);
  console.log('\n==============================================');
}

main().catch((err) => {
  console.error('Demo 1 setup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
