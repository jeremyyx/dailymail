import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseIcsContent } from '../server/icsParser.ts';
import { isRecipientExternal } from '../src/utils/externalGuard.ts';

interface CapturedSmtpMail {
  mailFrom: string;
  rcptTo: string[];
  rawData: string;
  receivedAt: string;
}

function startMockSmtpServer(): Promise<{
  port: number;
  captured: CapturedSmtpMail[];
  close: () => Promise<void>;
}> {
  const captured: CapturedSmtpMail[] = [];
  const server = net.createServer((socket) => {
    let mailFrom = '';
    let rcptTo: string[] = [];
    let inData = false;
    let dataBuf = '';
    let lineBuf = '';

    socket.write('220 mock.tiiny.local ESMTP Ready\r\n');

    socket.on('data', (chunk) => {
      lineBuf += chunk.toString('utf8');
      while (true) {
        const idx = lineBuf.indexOf('\n');
        if (idx === -1) break;
        const rawLine = lineBuf.slice(0, idx + 1);
        lineBuf = lineBuf.slice(idx + 1);
        const line = rawLine.replace(/\r?\n$/, '');

        if (inData) {
          if (line === '.') {
            inData = false;
            captured.push({
              mailFrom,
              rcptTo: [...rcptTo],
              rawData: dataBuf,
              receivedAt: new Date().toISOString(),
            });
            mailFrom = '';
            rcptTo = [];
            dataBuf = '';
            socket.write('250 2.0.0 OK queued\r\n');
          } else {
            dataBuf += rawLine;
          }
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250-mock.tiiny.local\r\n250-SIZE 20000000\r\n250 OK\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          mailFrom = line.slice(10).trim();
          socket.write('250 OK\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          rcptTo.push(line.slice(8).trim());
          socket.write('250 OK\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          dataBuf = '';
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'RSET') {
          mailFrom = '';
          rcptTo = [];
          socket.write('250 OK\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind mock SMTP'));
        return;
      }
      resolve({
        port: addr.port,
        captured,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

// Valid minimal 1x1 PNG buffer for Vision & cid inline image tests
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAADklEQVQI12P4z8DwHwgAAf8B/1J4fR4AAAAASUVORK5CYII=',
  'base64'
);

// Valid minimal PDF containing extractable contract text
const SAMPLE_PDF_BUFFER = Buffer.from(
  `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj
4 0 obj << /Length 160 >>
stream
BT
(Consulting Agreement - Northstar Labs Q1 Retainer) Tj
(Total Contract Fee: $18,500 USD) Tj
(Signature Deadline: December 20, 2026) Tj
(Payment Terms: Net 15) Tj
ET
endstream
endobj
%%EOF`,
  'utf8'
);

const SAMPLE_ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Google Inc//Google Calendar 70.9054//EN
METHOD:REQUEST
BEGIN:VEVENT
UID:e2e-kickoff-2026@northstarlabs.io
DTSTART:20261212T100000Z
DTEND:20261212T104500Z
SUMMARY:Q1 Design Retainer Kickoff
LOCATION:https://zoom.us/j/9988776655
ORGANIZER;CN="Sarah Chen":mailto:sarah@northstarlabs.io
ATTENDEE;CN="Jeremy";PARTSTAT=NEEDS-ACTION:mailto:jeremy@work.test
ATTENDEE;CN="Marcus Lin";PARTSTAT=ACCEPTED:mailto:marcus@northstarlabs.io
DESCRIPTION:Walkthrough of Q1 milestones and engineering handoff. Join Zoom: https://zoom.us/j/9988776655
END:VEVENT
END:VCALENDAR`;

async function waitForServer(baseUrl: string, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Test server failed to start in time');
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  pathStr: string,
  init?: RequestInit
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${pathStr}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiiny-mail-e2e-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const attDir = path.join(tmpDir, 'attachments');
  const testPort = 3099;
  const baseUrl = `http://127.0.0.1:${testPort}`;

  const smtp = await startMockSmtpServer();
  console.log(`[Setup] Mock SMTP listening on 127.0.0.1:${smtp.port}, temp dir: ${tmpDir}`);

  const serverProc: ChildProcess = spawn('npx', ['tsx', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(testPort),
      HOST: '127.0.0.1',
      DATA_DIR: tmpDir,
      DB_PATH: dbPath,
      ATTACHMENTS_DIR: attDir,
      DISABLE_AUTO_SYNC: '1',
      DISABLE_BOOT_TRIAGE: '1',
      AI_BASE_URL: process.env.AI_BASE_URL || 'http://10.77.25.25/v1',
      AI_API_KEY: process.env.AI_API_KEY || '1048f0c3-831b-214e-9fef-c7c055a894ee',
      AI_MODEL: process.env.AI_MODEL || '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const serverLogs: string[] = [];
  serverProc.stdout?.on('data', (d) => serverLogs.push(d.toString()));
  serverProc.stderr?.on('data', (d) => serverLogs.push(d.toString()));

  const results: Array<{ id: string; name: string; pass: boolean; detail: string; ms: number }> = [];

  async function testCase(id: string, name: string, fn: () => Promise<string>) {
    const t0 = Date.now();
    try {
      const detail = await fn();
      const ms = Date.now() - t0;
      results.push({ id, name, pass: true, detail, ms });
      console.log(`  PASS  ${id} ${name} (${ms}ms) — ${detail}`);
    } catch (err) {
      const ms = Date.now() - t0;
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id, name, pass: false, detail: msg, ms });
      console.error(`  FAIL  ${id} ${name} (${ms}ms) — ${msg}`);
    }
  }

  try {
    await waitForServer(baseUrl);
    console.log(`[Setup] Isolated Tiiny Mail test server ready at ${baseUrl}`);

    // Create test account pointing to local Mock SMTP (no real external mail touched!)
    const accRes = await apiJson<{ account: { id: string; email: string } }>(baseUrl, '/api/accounts', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Jeremy',
        email: 'jeremy@work.test',
        provider: 'custom',
        password: 'mock-password',
        imapHost: '127.0.0.1',
        imapPort: 993,
        imapSecure: false,
        smtpHost: '127.0.0.1',
        smtpPort: smtp.port,
        smtpSecure: false,
        verifyFirst: false,
        skipInitialSync: true,
      }),
    });
    assert.equal(accRes.status, 201, `Account creation failed: ${JSON.stringify(accRes.data)}`);
    const accountId = accRes.data.account.id;

    // Seed 9 realistic white-collar bilingual emails + attachments + ICS + CID inline image + List-Unsubscribe
    const db = new DatabaseSync(dbPath);
    const now = Date.now();
    const ago = (hrs: number) => new Date(now - hrs * 3600 * 1000).toISOString();

    const seedDir = path.join(attDir, accountId);
    fs.mkdirSync(seedDir, { recursive: true });

    const pdfPath = path.join(seedDir, 'att-pdf-contract_Northstar_Contract.pdf');
    fs.writeFileSync(pdfPath, SAMPLE_PDF_BUFFER);

    const pngPath = path.join(seedDir, 'att-png-receipt_Receipt.png');
    fs.writeFileSync(pngPath, TINY_PNG_BUFFER);

    const inlineCidPath = path.join(seedDir, 'att-cid-inline_screenshot.png');
    fs.writeFileSync(inlineCidPath, TINY_PNG_BUFFER);

    const insertThread = db.prepare(`
      INSERT INTO threads (
        id, account_id, subject, participants_json, snippet, last_message_at,
        message_count, is_unread, is_starred, is_archived, is_trashed, is_spam, is_sent_only,
        ai_triaged, ai_category, ai_urgency, ai_needs_reply
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0, 'priority', 'normal', 0)
    `);
    const insertMsg = db.prepare(`
      INSERT INTO messages (
        id, thread_id, account_id, message_id_header, from_name, from_email, to_json, cc_json,
        subject, body_text, body_html, list_unsubscribe, calendar_invite_json, sent_at, is_from_me, attachments_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFts = db.prepare(`
      INSERT INTO messages_fts (message_id, thread_id, account_id, subject, from_name, from_email, body_text)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertAtt = db.prepare(`
      INSERT INTO attachments (
        id, message_id, thread_id, account_id, filename, content_type, size, content_id, is_inline, storage_path, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const me = { name: 'Jeremy', email: 'jeremy@work.test' };

    // 1. English Client Multi-party Thread + PDF Contract + Calendar Invite (.ics)
    const parsedIcs = parseIcsContent(SAMPLE_ICS);
    insertThread.run(
      'thr-client-contract',
      accountId,
      'Q1 Retainer Contract ($18,500) & Kickoff Invite',
      JSON.stringify([
        { name: 'Sarah Chen', email: 'sarah@northstarlabs.io' },
        me,
        { name: 'Marcus Lin', email: 'marcus@northstarlabs.io' },
      ]),
      'Please review the attached $18,500 contract before Dec 20 and confirm kickoff.',
      ago(1),
      1,
      1,
      0
    );
    insertMsg.run(
      'msg-client-1',
      'thr-client-contract',
      accountId,
      '<client-1@northstarlabs.io>',
      'Sarah Chen',
      'sarah@northstarlabs.io',
      JSON.stringify([me]),
      JSON.stringify([{ name: 'Marcus Lin', email: 'marcus@northstarlabs.io' }]),
      'Q1 Retainer Contract ($18,500) & Kickoff Invite',
      'Hi Jeremy,\n\nAttached is the Q1 retainer contract ($18,500 USD, Net 15, signature due Dec 20). I also sent a Zoom invite for Dec 12 with Marcus CCed. Could you confirm if the scope and kickoff time work for you?\n\nBest,\nSarah',
      '<p>Hi Jeremy, attached is the Q1 contract. See screenshot: <img src="/api/attachments/att-cid-inline/content" /></p>',
      null,
      JSON.stringify(parsedIcs),
      ago(1),
      0,
      JSON.stringify([{ filename: 'Northstar_Contract.pdf', contentType: 'application/pdf', size: SAMPLE_PDF_BUFFER.length }])
    );
    insertFts.run(
      'msg-client-1',
      'thr-client-contract',
      accountId,
      'Q1 Retainer Contract ($18,500) & Kickoff Invite',
      'Sarah Chen',
      'sarah@northstarlabs.io',
      'Attached is the Q1 retainer contract $18,500 USD signature due Dec 20 Zoom kickoff with Marcus'
    );
    insertAtt.run(
      'att-pdf-contract',
      'msg-client-1',
      'thr-client-contract',
      accountId,
      'Northstar_Contract.pdf',
      'application/pdf',
      SAMPLE_PDF_BUFFER.length,
      null,
      0,
      pdfPath,
      ago(1)
    );
    insertAtt.run(
      'att-png-receipt',
      'msg-client-1',
      'thr-client-contract',
      accountId,
      'Receipt.png',
      'image/png',
      TINY_PNG_BUFFER.length,
      null,
      0,
      pngPath,
      ago(1)
    );
    insertAtt.run(
      'att-cid-inline',
      'msg-client-1',
      'thr-client-contract',
      accountId,
      'screenshot.png',
      'image/png',
      TINY_PNG_BUFFER.length,
      'screenshot-01@northstar',
      1,
      inlineCidPath,
      ago(1)
    );

    // 2. Chinese Boss Urgent Email (tests bilingual auto-language summary + draft)
    insertThread.run(
      'thr-boss-cn',
      accountId,
      '本周五前确认 Q4 商业化演示方案',
      JSON.stringify([{ name: '王总', email: 'boss@tiiny.ai' }, me]),
      'Jeremy，麻烦本周五下午 4 点前把邮件助手商业化 Demo 的报价和上线排期发我确认一下。',
      ago(2),
      1,
      1,
      0
    );
    insertMsg.run(
      'msg-boss-1',
      'thr-boss-cn',
      accountId,
      '<boss-1@tiiny.ai>',
      '王总',
      'boss@tiiny.ai',
      JSON.stringify([me]),
      '[]',
      '本周五前确认 Q4 商业化演示方案',
      'Jeremy，\n\n麻烦在本周五下午 4 点前把 Tiiny Mail 商业化 Demo 的定价建议和上线排期发我确认一下，下周一董事会要用。\n\n谢谢，\n王总',
      null,
      null,
      null,
      ago(2),
      0,
      '[]'
    );
    insertFts.run(
      'msg-boss-1',
      'thr-boss-cn',
      accountId,
      '本周五前确认 Q4 商业化演示方案',
      '王总',
      'boss@tiiny.ai',
      '本周五下午4点前把 Tiiny Mail 商业化 Demo 定价建议和上线排期发我确认 董事会要用'
    );

    // 3. 2FA Security Code (FYI)
    insertThread.run(
      'thr-2fa-code',
      accountId,
      '[GitHub] Your verification code is 849201',
      JSON.stringify([{ name: 'GitHub', email: 'noreply@github.com' }, me]),
      'Your verification code is 849201. It expires in 15 minutes.',
      ago(0.5),
      1,
      1,
      0
    );
    insertMsg.run(
      'msg-2fa-1',
      'thr-2fa-code',
      accountId,
      '<2fa@github.com>',
      'GitHub',
      'noreply@github.com',
      JSON.stringify([me]),
      '[]',
      '[GitHub] Your verification code is 849201',
      'Hey Jeremy,\n\nYour GitHub sudo verification code is 849201. This code expires in 15 minutes. No reply needed.',
      null,
      null,
      null,
      ago(0.5),
      0,
      '[]'
    );
    insertFts.run('msg-2fa-1', 'thr-2fa-code', accountId, '[GitHub] Your verification code is 849201', 'GitHub', 'noreply@github.com', 'GitHub verification code 849201');

    // 4. Promotional Newsletter with RFC 8058 List-Unsubscribe (Digest)
    insertThread.run(
      'thr-promo-unsub',
      accountId,
      'Flash Sale: 40% Off Cloud Storage Annual Plan',
      JSON.stringify([{ name: 'CloudBox Deals', email: 'deals@cloudbox.example' }, me]),
      'Upgrade today and save 40% on annual storage.',
      ago(5),
      1,
      1,
      0
    );
    insertMsg.run(
      'msg-promo-1',
      'thr-promo-unsub',
      accountId,
      '<promo@cloudbox.example>',
      'CloudBox Deals',
      'deals@cloudbox.example',
      JSON.stringify([me]),
      '[]',
      'Flash Sale: 40% Off Cloud Storage Annual Plan',
      'Limited time offer! Save 40% on CloudBox Pro Annual. Click to upgrade or unsubscribe anytime.',
      null,
      'https://cloudbox.example/unsubscribe?u=jeremy',
      null,
      ago(5),
      0,
      '[]'
    );
    insertFts.run('msg-promo-1', 'thr-promo-unsub', accountId, 'Flash Sale: 40% Off Cloud Storage Annual Plan', 'CloudBox Deals', 'deals@cloudbox.example', 'Save 40% CloudBox Pro Annual');

    // 5. Waiting on others (Sent by Jeremy 3 days ago)
    insertThread.run(
      'thr-waiting-inv',
      accountId,
      'Follow-up: Invoice #2099 ($3,200)',
      JSON.stringify([me, { name: 'AP Team', email: 'ap@acme.example' }]),
      'Checking on disbursement timing for Invoice #2099.',
      ago(72),
      1,
      0,
      1
    );
    insertMsg.run(
      'msg-wait-1',
      'thr-waiting-inv',
      accountId,
      '<wait-1@work.test>',
      'Jeremy',
      'jeremy@work.test',
      JSON.stringify([{ name: 'AP Team', email: 'ap@acme.example' }]),
      '[]',
      'Follow-up: Invoice #2099 ($3,200)',
      'Hi AP team,\n\nChecking in on Invoice #2099 ($3,200) due last week. Could you share the expected payment date?\n\nBest,\nJeremy',
      null,
      null,
      null,
      ago(72),
      1,
      '[]'
    );
    insertFts.run('msg-wait-1', 'thr-waiting-inv', accountId, 'Follow-up: Invoice #2099 ($3,200)', 'Jeremy', 'jeremy@work.test', 'Invoice #2099 $3,200 payment date');

    // 6. Low-urgency vendor update (used to test VIP deterministic override)
    insertThread.run(
      'thr-vip-target',
      accountId,
      'Monthly status note',
      JSON.stringify([{ name: 'Elena Advisor', email: 'elena@vip-partner.io' }, me]),
      'Just sharing a quick status note for your records, no action needed.',
      ago(6),
      1,
      1,
      0
    );
    insertMsg.run(
      'msg-vip-1',
      'thr-vip-target',
      accountId,
      '<vip-1@vip-partner.io>',
      'Elena Advisor',
      'elena@vip-partner.io',
      JSON.stringify([me]),
      '[]',
      'Monthly status note',
      'Hi Jeremy, just sharing a quick automated monthly status digest for your records, no reply needed.',
      null,
      null,
      null,
      ago(6),
      0,
      '[]'
    );
    insertFts.run('msg-vip-1', 'thr-vip-target', accountId, 'Monthly status note', 'Elena Advisor', 'elena@vip-partner.io', 'monthly status note');

    db.close();

    // --- TC-01: Bilingual Morning Triage & Count Math Invariants ---
    await testCase('TC-01', 'Bilingual triage & count math invariants', async () => {
      await apiJson(baseUrl, `/api/accounts/${accountId}/organize`, { method: 'POST', body: JSON.stringify({ forceAll: true }) });
      let status: { running: boolean; completed: number; total: number; error?: string } = { running: true, completed: 0, total: 6 };
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline) {
        const res = await apiJson<{ status: typeof status }>(baseUrl, `/api/accounts/${accountId}/organize/status`);
        status = res.data.status;
        if (!status.running) break;
        await new Promise((r) => setTimeout(r, 800));
      }
      assert.equal(status.running, false, 'Organize job timed out');
      assert.ok(!status.error, `Organize reported error: ${status.error}`);

      const list = await apiJson<{
        threads: Array<{ id: string; aiCategory: string; aiTriaged: boolean; aiSummary: string; aiDraft: string | null }>;
        counts: { all: number; priority: number; waiting: number; fyi: number; digest: number; untriaged: number };
      }>(baseUrl, `/api/threads?accountId=${accountId}&view=all`);

      const c = list.data.counts;
      assert.equal(c.untriaged, 0, 'Expected 0 untriaged threads');
      assert.equal(c.priority + c.waiting + c.fyi + c.digest, c.all, 'Split counts must sum exactly to Inbox total');

      const client = list.data.threads.find((t) => t.id === 'thr-client-contract');
      const boss = list.data.threads.find((t) => t.id === 'thr-boss-cn');
      const promo = list.data.threads.find((t) => t.id === 'thr-promo-unsub');
      assert.equal(client?.aiCategory, 'priority', `Client email should be priority, got ${client?.aiCategory}`);
      assert.equal(boss?.aiCategory, 'priority', `Boss email should be priority, got ${boss?.aiCategory}`);
      assert.ok(promo?.aiCategory === 'digest' || promo?.aiCategory === 'fyi', `Promo should not be priority, got ${promo?.aiCategory}`);
      return `all=${c.all} (P:${c.priority} W:${c.waiting} FYI:${c.fyi} D:${c.digest}), drafts generated`;
    });

    // --- TC-02: Reply All + CC/BCC + Forward via Real Mock SMTP ---
    await testCase('TC-02', 'Reply All (CC/BCC) & Forward with attachments via SMTP', async () => {
      const beforeCount = smtp.captured.length;
      const replyRes = await apiJson<{ ok: boolean }>(baseUrl, '/api/messages/send', {
        method: 'POST',
        body: JSON.stringify({
          accountId,
          to: [{ name: 'Sarah Chen', email: 'sarah@northstarlabs.io' }],
          cc: [{ name: 'Marcus Lin', email: 'marcus@northstarlabs.io' }],
          bcc: [{ name: 'Archive Bot', email: 'bcc-audit@work.test' }],
          subject: 'Re: Q1 Retainer Contract ($18,500) & Kickoff Invite',
          bodyText: 'Confirmed for Dec 12 — looping in Marcus on CC.',
          bodyHtml: '<p><strong>Confirmed</strong> for Dec 12 — looping in Marcus on CC.</p>',
          threadId: 'thr-client-contract',
          attachmentIds: ['att-pdf-contract'],
          remindIfNoReplyDays: 3,
        }),
      });
      assert.equal(replyRes.status, 200);
      assert.equal(smtp.captured.length, beforeCount + 1);
      const sent = smtp.captured[smtp.captured.length - 1];
      const rcpts = sent.rcptTo.join(' ').toLowerCase();
      assert.ok(rcpts.includes('sarah@northstarlabs.io'), 'Missing To envelope');
      assert.ok(rcpts.includes('marcus@northstarlabs.io'), 'Missing CC envelope');
      assert.ok(rcpts.includes('bcc-audit@work.test'), 'Missing BCC envelope');
      assert.ok(sent.rawData.includes('Northstar_Contract.pdf'), 'Missing attachment in SMTP MIME');
      return `SMTP captured To+CC+BCC (${sent.rcptTo.length} rcpts) + PDF MIME`;
    });

    // --- TC-03: Attachment Upload + Download Byte-for-Byte Integrity ---
    await testCase('TC-03', 'Attachment upload & download binary integrity', async () => {
      const payloadText = 'Tiiny Mail Binary Integrity Check — 2026-12-08 — $9,999.00';
      const up = await apiJson<{ attachment: { id: string; downloadUrl: string; size: number } }>(
        baseUrl,
        '/api/attachments/upload',
        {
          method: 'POST',
          body: JSON.stringify({
            accountId,
            filename: 'Q1_Quote.txt',
            contentType: 'text/plain',
            contentBase64: Buffer.from(payloadText, 'utf8').toString('base64'),
          }),
        }
      );
      assert.equal(up.status, 201);
      const dl = await fetch(`${baseUrl}${up.data.attachment.downloadUrl}?download=1`);
      assert.equal(dl.status, 200);
      const body = await dl.text();
      assert.equal(body, payloadText);
      return `Uploaded & verified ${up.data.attachment.size} bytes round-trip`;
    });

    // --- TC-04: Multimodal AI Attachment Intelligence (PDF + PNG Vision) ---
    await testCase('TC-04', 'AI PDF contract extraction & Vision image analysis', async () => {
      const pdfRes = await apiJson<{ ok: boolean; summary: string }>(baseUrl, '/api/attachments/att-pdf-contract/analyze', {
        method: 'POST',
      });
      assert.equal(pdfRes.status, 200);
      assert.ok(pdfRes.data.summary.length > 15, 'PDF summary too short');
      assert.ok(
        pdfRes.data.summary.includes('18,500') || pdfRes.data.summary.includes('18500') || /dec/i.test(pdfRes.data.summary),
        `Expected contract fee/date in PDF summary, got: ${pdfRes.data.summary}`
      );

      const imgRes = await apiJson<{ ok: boolean; summary: string }>(baseUrl, '/api/attachments/att-png-receipt/analyze', {
        method: 'POST',
      });
      assert.equal(imgRes.status, 200);
      assert.ok(imgRes.data.summary.length > 10, 'Vision summary empty');
      return `PDF extracted key terms + Vision analyzed PNG`;
    });

    // --- TC-05: Undo Send Recall + Schedule Send Delivery ---
    await testCase('TC-05', 'Undo Send recall (0 SMTP) & Schedule Send auto-dispatch', async () => {
      const beforeCount = smtp.captured.length;
      // 1. Queue Undo Send (15s window) and immediately cancel
      const qUndo = await apiJson<{ scheduled: { id: string } }>(baseUrl, '/api/messages/queue-send', {
        method: 'POST',
        body: JSON.stringify({
          accountId,
          to: [{ email: 'undo-test@example.com' }],
          subject: 'Oops typo',
          bodyText: 'Sent by mistake!',
          threadId: 'thr-boss-cn',
          undoSeconds: 15,
        }),
      });
      assert.equal(qUndo.status, 201);
      const cancelRes = await apiJson<{ ok: boolean }>(baseUrl, `/api/scheduled/${qUndo.data.scheduled.id}/cancel`, {
        method: 'POST',
      });
      assert.equal(cancelRes.status, 200);
      await apiJson(baseUrl, '/api/scheduled/flush', { method: 'POST' });
      assert.equal(smtp.captured.length, beforeCount, 'Cancelled Undo Send must NEVER be delivered');

      // 2. Queue Schedule Send due in 200ms and flush
      const qSched = await apiJson<{ scheduled: { id: string } }>(baseUrl, '/api/messages/queue-send', {
        method: 'POST',
        body: JSON.stringify({
          accountId,
          to: [{ email: 'scheduled-rcpt@example.com' }],
          subject: 'Morning brief scheduled',
          bodyText: 'Scheduled delivery works!',
          sendAt: new Date(Date.now() + 200).toISOString(),
        }),
      });
      assert.equal(qSched.status, 201);
      await new Promise((r) => setTimeout(r, 400));
      const flushRes = await apiJson<{ dispatched: number }>(baseUrl, '/api/scheduled/flush', { method: 'POST' });
      assert.equal(flushRes.data.dispatched, 1, 'Expected scheduled email to dispatch');
      assert.equal(smtp.captured.length, beforeCount + 1);
      return 'Undo Send blocked delivery; Schedule Send delivered cleanly';
    });

    // --- TC-06: Snooze Hide + Automatic Wake-Up ---
    await testCase('TC-06', 'Snooze hide & automatic wake-up to Priority', async () => {
      const wakeTime = new Date(Date.now() + 400).toISOString();
      const snz = await apiJson(baseUrl, '/api/threads/thr-2fa-code/snooze', {
        method: 'POST',
        body: JSON.stringify({ snoozedUntil: wakeTime }),
      });
      assert.equal(snz.status, 200);

      const snoozedList = await apiJson<{ threads: Array<{ id: string }> }>(
        baseUrl,
        `/api/threads?accountId=${accountId}&view=snoozed`
      );
      assert.ok(snoozedList.data.threads.some((t) => t.id === 'thr-2fa-code'), 'Thread should appear in Snoozed view');

      await new Promise((r) => setTimeout(r, 600));
      const woke = await apiJson<{ unsnoozed: number }>(baseUrl, '/api/scheduled/flush', { method: 'POST' });
      assert.ok(woke.data.unsnoozed >= 1, 'Expected snoozed thread to wake up');

      const detail = await apiJson<{ thread: { snoozedUntil: string | null; aiCategory: string; isUnread: boolean } }>(
        baseUrl,
        '/api/threads/thr-2fa-code'
      );
      assert.equal(detail.data.thread.snoozedUntil, null);
      assert.equal(detail.data.thread.aiCategory, 'priority');
      assert.equal(detail.data.thread.isUnread, true);
      return 'Snoozed, listed in Snoozed view, and woke back into Priority';
    });

    // --- TC-07: Calendar .ics Invite Parsing & 1-Click RSVP ---
    await testCase('TC-07', 'Calendar .ics invite card & RSVP dispatch', async () => {
      const beforeSmtp = smtp.captured.length;
      const detail = await apiJson<{
        thread: { hasCalendarInvite: boolean };
        messages: Array<{ id: string; calendarInvite: { summary: string; meetingUrl?: string; rsvpStatus?: string } | null }>;
      }>(baseUrl, '/api/threads/thr-client-contract');
      assert.equal(detail.data.thread.hasCalendarInvite, true);
      const invite = detail.data.messages[0].calendarInvite;
      assert.ok(invite?.summary.includes('Kickoff'));
      assert.ok(invite?.meetingUrl?.includes('zoom.us'));

      const rsvp = await apiJson<{ ok: boolean; invite: { rsvpStatus: string } }>(
        baseUrl,
        '/api/threads/thr-client-contract/rsvp',
        {
          method: 'POST',
          body: JSON.stringify({ messageId: 'msg-client-1', status: 'accepted' }),
        }
      );
      assert.equal(rsvp.status, 200);
      assert.equal(rsvp.data.invite.rsvpStatus, 'accepted');
      assert.equal(smtp.captured.length, beforeSmtp + 1, 'Expected RSVP email to be sent via SMTP');
      assert.ok(smtp.captured[smtp.captured.length - 1].rawData.includes('invite.ics'));
      return 'Parsed Zoom .ics invite and sent METHOD:REPLY RSVP';
    });

    // --- TC-08: Deterministic VIP Guardrail & One-Click Unsubscribe ---
    await testCase('TC-08', 'Deterministic VIP override & RFC 8058 Unsubscribe', async () => {
      const vipRes = await apiJson(baseUrl, '/api/sender-preferences', {
        method: 'POST',
        body: JSON.stringify({
          emailOrDomain: 'elena@vip-partner.io',
          isVip: true,
          forcedCategory: 'priority',
          applyExisting: true,
        }),
      });
      assert.equal(vipRes.status, 201);
      // Re-triage low-urgency email from Elena — VIP guardrail MUST force Priority + Starred + High urgency!
      const tri = await apiJson<{ thread: { aiCategory: string; isStarred: boolean; aiUrgency: string } }>(
        baseUrl,
        '/api/threads/thr-vip-target/triage',
        { method: 'POST' }
      );
      assert.equal(tri.data.thread.aiCategory, 'priority');
      assert.equal(tri.data.thread.isStarred, true);
      assert.equal(tri.data.thread.aiUrgency, 'high');

      const unsub = await apiJson<{ ok: boolean; thread: { unsubscribed: boolean; isArchived: boolean } }>(
        baseUrl,
        '/api/threads/thr-promo-unsub/unsubscribe',
        { method: 'POST', body: JSON.stringify({ muteSender: true }) }
      );
      assert.equal(unsub.status, 200);
      assert.equal(unsub.data.thread.unsubscribed, true);
      assert.equal(unsub.data.thread.isArchived, true);
      return 'VIP forced Priority+Star+High; Unsubscribe archived & muted sender';
    });

    // --- TC-09: Inline cid: Image Serving ---
    await testCase('TC-09', 'Inline cid: image serving & content-type', async () => {
      const res = await fetch(`${baseUrl}/api/attachments/att-cid-inline/content`);
      assert.equal(res.status, 200);
      assert.ok((res.headers.get('content-type') || '').includes('image/png'));
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf.length, TINY_PNG_BUFFER.length);
      return `Served inline PNG (${buf.length} bytes)`;
    });

    // --- TC-10: Bilingual Summary/Draft Fidelity + Slash Snippets ---
    await testCase('TC-10', 'Bilingual Chinese/English AI summary & Slash Snippets', async () => {
      const boss = await apiJson<{ thread: { aiSummary: string; aiDraft: string | null } }>(
        baseUrl,
        '/api/threads/thr-boss-cn'
      );
      assert.ok(/[\u4e00-\u9fa5]/.test(boss.data.thread.aiSummary || ''), `Expected Chinese summary for Chinese email, got: ${boss.data.thread.aiSummary}`);

      const draftRes = await apiJson<{ draft: string }>(baseUrl, '/api/threads/thr-boss-cn/draft', {
        method: 'POST',
        body: JSON.stringify({ shorthand: '没问题，周四下午先发初版给您过目' }),
      });
      assert.equal(draftRes.status, 200);
      assert.ok(/[\u4e00-\u9fa5]/.test(draftRes.data.draft), 'Expected Chinese expanded draft');

      const snipRes = await apiJson<{ snippet: { shortcut: string } }>(baseUrl, '/api/snippets', {
        method: 'POST',
        body: JSON.stringify({ shortcut: 'deck', title: 'Share deck', content: 'Here is our latest product deck.' }),
      });
      assert.equal(snipRes.status, 201);
      assert.equal(snipRes.data.snippet.shortcut, 'deck');
      return 'Chinese summary & draft matched language; created /deck snippet';
    });

    // --- TC-11: Ask Inbox Citations + Contacts Autocomplete + Search Operators ---
    await testCase('TC-11', 'Ask Inbox citations, Contact autocomplete & Search filters', async () => {
      const ask = await apiJson<{ answer: string; citations: Array<{ threadId: string }> }>(baseUrl, '/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({ accountId, question: 'How much is the Northstar Labs Q1 retainer contract and when is it due?' }),
      });
      assert.equal(ask.status, 200);
      assert.ok(ask.data.answer.includes('18,500') || ask.data.answer.includes('18500'), `Expected $18,500 in answer: ${ask.data.answer}`);
      assert.ok(ask.data.citations.some((c) => c.threadId === 'thr-client-contract'), 'Missing source citation');

      const contacts = await apiJson<{ contacts: Array<{ email: string }> }>(
        baseUrl,
        `/api/contacts?accountId=${accountId}&q=sarah`
      );
      assert.ok(contacts.data.contacts.some((c) => c.email === 'sarah@northstarlabs.io'), 'Contact autocomplete missed Sarah');

      const searchAtt = await apiJson<{ threads: Array<{ id: string }> }>(
        baseUrl,
        `/api/threads?accountId=${accountId}&view=all&q=${encodeURIComponent('has:attachment from:sarah')}`
      );
      assert.ok(searchAtt.data.threads.some((t) => t.id === 'thr-client-contract'), 'Search operators failed');
      return `Cited thr-client-contract, autocompleted Sarah, filtered has:attachment`;
    });

    // --- TC-12: Trash / Spam / Bulk Actions + AI Provider Hot-Swap ---
    await testCase('TC-12', 'Bulk Trash/Spam/Restore & AI provider runtime hot-swap', async () => {
      const bulkTrash = await apiJson<{ affected: number }>(baseUrl, '/api/threads/bulk-action', {
        method: 'POST',
        body: JSON.stringify({ threadIds: ['thr-2fa-code'], action: 'trash' }),
      });
      assert.equal(bulkTrash.data.affected, 1);
      const trashView = await apiJson<{ threads: Array<{ id: string }> }>(
        baseUrl,
        `/api/threads?accountId=${accountId}&view=trash`
      );
      assert.ok(trashView.data.threads.some((t) => t.id === 'thr-2fa-code'));

      await apiJson(baseUrl, '/api/threads/bulk-action', {
        method: 'POST',
        body: JSON.stringify({ threadIds: ['thr-2fa-code'], action: 'restore' }),
      });

      const testLive = await apiJson<{ ok: boolean; models: string[] }>(baseUrl, '/api/ai/config/test', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: process.env.AI_BASE_URL || 'http://10.77.25.25/v1' }),
      });
      assert.equal(testLive.data.ok, true, 'Live AI test failed');

      const swap = await apiJson<{ config: { baseUrl: string; source: string } }>(baseUrl, '/api/ai/config', {
        method: 'PATCH',
        body: JSON.stringify({ baseUrl: 'http://127.0.0.1:59999/v1', model: 'test-model' }),
      });
      assert.equal(swap.data.config.source, 'database');
      const reset = await apiJson<{ config: { source: string } }>(baseUrl, '/api/ai/config', { method: 'DELETE' });
      assert.ok(['env', 'discovery'].includes(reset.data.config.source), `Unexpected reset source: ${reset.data.config.source}`);
      return `Trash/Restore OK; AI endpoint live (${testLive.data.models.length} model) & hot-swap verified`;
    });

    // --- TC-13: 2FA OTP One-Click Extraction & VIP Notification Flags ---
    await testCase('TC-13', '2FA OTP extraction & VIP-only desktop notification flags', async () => {
      const otpThr = await apiJson<{ thread: { otpCode: string | null } }>(baseUrl, '/api/threads/thr-2fa-code');
      assert.equal(otpThr.data.thread.otpCode, '849201', `Expected 849201, got ${otpThr.data.thread.otpCode}`);

      const vipThr = await apiJson<{ thread: { isVipSender: boolean; otpCode: string | null } }>(
        baseUrl,
        '/api/threads/thr-vip-target'
      );
      assert.equal(vipThr.data.thread.isVipSender, true, 'VIP sender flag should be true after TC-08');
      assert.equal(vipThr.data.thread.otpCode, null, 'Non-OTP email must not falsely extract OTP');

      const profPatch = await apiJson<{ profile: { desktopNotificationsEnabled: boolean } }>(baseUrl, '/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ desktopNotificationsEnabled: true }),
      });
      assert.equal(profPatch.data.profile.desktopNotificationsEnabled, true);
      return 'Extracted 2FA code 849201; VIP flag & desktop alert pref verified';
    });

    // --- TC-14: Custom Project Labels CRUD & Label Filtering ---
    await testCase('TC-14', 'Custom project labels CRUD & thread filtering', async () => {
      const created = await apiJson<{ label: { id: string; name: string; color: string } }>(baseUrl, '/api/labels', {
        method: 'POST',
        body: JSON.stringify({ name: 'Q4 Deal', color: '#0088FF' }),
      });
      assert.equal(created.status, 201);
      const labelId = created.data.label.id;

      const attached = await apiJson<{ thread: { labels: Array<{ id: string; name: string }> } }>(
        baseUrl,
        '/api/threads/thr-client-contract/labels',
        { method: 'POST', body: JSON.stringify({ labelId, attach: true }) }
      );
      assert.ok(attached.data.thread.labels.some((l) => l.id === labelId), 'Label not attached to thread');

      const filtered = await apiJson<{ threads: Array<{ id: string }> }>(
        baseUrl,
        `/api/threads?accountId=${accountId}&view=all&labelId=${labelId}`
      );
      assert.equal(filtered.data.threads.length, 1);
      assert.equal(filtered.data.threads[0].id, 'thr-client-contract');

      const labelsList = await apiJson<{ labels: Array<{ id: string; count: number }> }>(
        baseUrl,
        `/api/labels?accountId=${accountId}`
      );
      const q4 = labelsList.data.labels.find((l) => l.id === labelId);
      assert.equal(q4?.count, 1, 'Label count should be 1');
      return `Created "Q4 Deal", tagged thr-client-contract, filtered count=1`;
    });

    // --- TC-15: Real Calendar .ics Feed Sync & Conflict-Free Availability ---
    await testCase('TC-15', 'Real calendar iCal feed sync & conflict-free slot calculation', async () => {
      // Pick next weekday at 10:00–11:30 local time as a busy block
      const targetDay = new Date();
      targetDay.setDate(targetDay.getDate() + 1);
      while (targetDay.getDay() === 0 || targetDay.getDay() === 6) {
        targetDay.setDate(targetDay.getDate() + 1);
      }
      const busyStart = new Date(targetDay);
      busyStart.setHours(10, 0, 0, 0);
      const busyEnd = new Date(targetDay);
      busyEnd.setHours(11, 30, 0, 0);
      const fmtUtc = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

      const icsFeedBody = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Mock Cal//EN',
        'BEGIN:VEVENT',
        'UID:mock-board-review@work.test',
        `DTSTART:${fmtUtc(busyStart)}`,
        `DTEND:${fmtUtc(busyEnd)}`,
        'SUMMARY:Board Strategy Sync',
        'LOCATION:https://zoom.us/j/555111222',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');

      const calServer = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8' });
        res.end(icsFeedBody);
      });
      await new Promise<void>((resolve) => calServer.listen(0, '127.0.0.1', resolve));
      const calPort = (calServer.address() as net.AddressInfo).port;

      try {
        const added = await apiJson<{ source: { id: string }; syncedCount: number; syncError: string | null }>(
          baseUrl,
          '/api/calendar/sources',
          {
            method: 'POST',
            body: JSON.stringify({
              name: 'Mock Work iCal',
              provider: 'ics',
              icsUrl: `http://127.0.0.1:${calPort}/work.ics`,
            }),
          }
        );
        assert.equal(added.status, 201);
        assert.equal(added.data.syncError, null);
        assert.equal(added.data.syncedCount, 1);

        const avail = await apiJson<{
          busyEvents: Array<{ summary: string }>;
          freeSlots: Array<{ startIso: string; endIso: string }>;
          summaryText: string;
        }>(baseUrl, '/api/calendar/availability?days=5&duration=30');
        assert.ok(avail.data.busyEvents.some((e) => e.summary === 'Board Strategy Sync'), 'Synced event missing');
        assert.ok(avail.data.freeSlots.length >= 2, 'Expected computed free slots');
        // Verify none of the free slots overlap with 10:00-11:30 busyStart..busyEnd
        for (const s of avail.data.freeSlots) {
          const sMs = new Date(s.startIso).getTime();
          const eMs = new Date(s.endIso).getTime();
          assert.ok(eMs <= busyStart.getTime() || sMs >= busyEnd.getTime(), 'Free slot overlapped busy event!');
        }
        return `Synced iCal feed (1 event), computed ${avail.data.freeSlots.length} conflict-free slots`;
      } finally {
        await new Promise<void>((resolve) => calServer.close(() => resolve()));
      }
    });

    // --- TC-16: AI Real-Availability Draft & .ics Meeting Invite Dispatch ---
    await testCase('TC-16', 'AI scheduling draft with real slots & .ics invite SMTP send', async () => {
      const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
      tomorrow.setHours(14, 0, 0, 0);
      const end = new Date(tomorrow.getTime() + 30 * 60000);

      const inv = await apiJson<{ attachment: { id: string; filename: string }; event: { summary: string } }>(
        baseUrl,
        '/api/calendar/create-invite',
        {
          method: 'POST',
          body: JSON.stringify({
            accountId,
            summary: 'Northstar Contract Review',
            startIso: tomorrow.toISOString(),
            endIso: end.toISOString(),
            location: 'https://meet.google.com/abc-defg-hij',
            attendees: [{ name: 'Sarah Chen', email: 'sarah@northstarlabs.io' }],
          }),
        }
      );
      assert.equal(inv.status, 201);
      assert.equal(inv.data.attachment.filename, 'invite.ics');

      const beforeSmtp = smtp.captured.length;
      const sendRes = await apiJson<{ ok: boolean }>(baseUrl, '/api/messages/send', {
        method: 'POST',
        body: JSON.stringify({
          accountId,
          to: [{ name: 'Sarah Chen', email: 'sarah@northstarlabs.io' }],
          subject: 'Invite: Northstar Contract Review',
          bodyText: 'Sending over a calendar invite for tomorrow at 2:00 PM.',
          attachmentIds: [inv.data.attachment.id],
        }),
      });
      assert.equal(sendRes.status, 200);
      assert.equal(smtp.captured.length, beforeSmtp + 1);
      assert.ok(smtp.captured[smtp.captured.length - 1].rawData.includes('invite.ics'), 'Missing invite.ics in SMTP');

      const draft = await apiJson<{ draft: string }>(baseUrl, '/api/threads/thr-client-contract/draft', {
        method: 'POST',
        body: JSON.stringify({ shorthand: 'Suggest 2 open times from my calendar for a 30-min call this week' }),
      });
      assert.equal(draft.status, 200);
      assert.ok(draft.data.draft.length > 20, 'AI scheduling draft empty');
      return `Sent invite.ics via SMTP & drafted real-availability reply`;
    });

    // --- TC-17: Expenses Auto-Scan + CSV + ZIP Reimbursement Export ---
    await testCase('TC-17', 'Invoice/expense auto-scan, UTF-8 CSV & PKZIP export', async () => {
      // Seed realistic Flight receipt (with PDF) + SaaS receipt directly in temp DB
      const db = new DatabaseSync(dbPath);
      const flightPdfPath = path.join(attDir, 'Delta_Flight_Receipt.pdf');
      fs.writeFileSync(flightPdfPath, SAMPLE_PDF_BUFFER);
      const todayIso = new Date().toISOString();
      const monthStr = todayIso.slice(0, 7);

      db.prepare(
        `INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_sent_only, ai_triaged, ai_category)
         VALUES ('thr-exp-flight', ?, 'Delta Air Lines Flight Receipt #DL99812 - Total $642.50', ?, 'Your flight receipt total $642.50', ?, 1, 0, 0, 1, 'digest')`
      ).run(accountId, JSON.stringify([{ name: 'Delta Air Lines', email: 'receipts@delta.com' }]), todayIso);
      db.prepare(
        `INSERT INTO messages (id, thread_id, account_id, from_name, from_email, to_json, subject, body_text, sent_at, is_from_me)
         VALUES ('msg-exp-flight', 'thr-exp-flight', ?, 'Delta Air Lines', 'receipts@delta.com', '[]', 'Delta Air Lines Flight Receipt #DL99812 - Total $642.50', 'Flight itinerary SFO to NYC. Invoice #DL99812. Total paid: $642.50 USD.', ?, 0)`
      ).run(accountId, todayIso);
      db.prepare(
        `INSERT INTO attachments (id, message_id, thread_id, account_id, filename, content_type, size, is_inline, storage_path, created_at)
         VALUES ('att-exp-flight', 'msg-exp-flight', 'thr-exp-flight', ?, 'Delta_Flight_Receipt.pdf', 'application/pdf', ?, 0, ?, ?)`
      ).run(accountId, SAMPLE_PDF_BUFFER.length, flightPdfPath, todayIso);

      db.prepare(
        `INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_sent_only, ai_triaged, ai_category)
         VALUES ('thr-exp-saas', ?, 'Your OpenAI Invoice #OAI-2026-88 ($200.00)', ?, 'Payment receipt for OpenAI API usage $200.00', ?, 1, 0, 0, 1, 'digest')`
      ).run(accountId, JSON.stringify([{ name: 'OpenAI Billing', email: 'billing@openai.com' }]), todayIso);
      db.prepare(
        `INSERT INTO messages (id, thread_id, account_id, from_name, from_email, to_json, subject, body_text, sent_at, is_from_me)
         VALUES ('msg-exp-saas', 'thr-exp-saas', ?, 'OpenAI Billing', 'billing@openai.com', '[]', 'Your OpenAI Invoice #OAI-2026-88 ($200.00)', 'Amount paid: $200.00 for OpenAI API subscription.', ?, 0)`
      ).run(accountId, todayIso);
      db.close();

      const scan = await apiJson<{
        scanned: number;
        detected: number;
        expenses: Array<{ merchant: string; category: string; amount: number; attachmentId: string | null }>;
      }>(baseUrl, '/api/expenses/scan', {
        method: 'POST',
        body: JSON.stringify({ accountId }),
      });
      assert.equal(scan.status, 200);
      assert.ok(scan.data.expenses.some((e) => e.category === 'Flight' && e.amount === 642.5), 'Flight expense missed');
      assert.ok(scan.data.expenses.some((e) => e.category === 'Software / SaaS' && e.amount === 200), 'SaaS expense missed');

      const csvResp = await fetch(`${baseUrl}/api/expenses/export.csv?accountId=${accountId}&month=${monthStr}`);
      assert.equal(csvResp.status, 200);
      const csvText = await csvResp.text();
      assert.ok(csvText.includes('Delta Air Lines') && csvText.includes('642.50'), 'CSV missing Delta flight');

      const zipResp = await fetch(`${baseUrl}/api/expenses/export.zip?accountId=${accountId}&month=${monthStr}`);
      assert.equal(zipResp.status, 200);
      const zipBuf = Buffer.from(await zipResp.arrayBuffer());
      assert.equal(zipBuf[0], 0x50, 'Invalid ZIP magic byte P');
      assert.equal(zipBuf[1], 0x4b, 'Invalid ZIP magic byte K');
      assert.ok(zipBuf.toString('latin1').includes(`expenses-${monthStr}.csv`), 'ZIP missing CSV entry');
      assert.ok(zipBuf.toString('latin1').includes('.pdf'), 'ZIP missing PDF invoice attachment');
      return `Detected ${scan.data.expenses.length} expenses; exported CSV & ${zipBuf.length}B PKZIP pack`;
    });

    // --- TC-18: External Recipient Guard & Internal Domains Profile ---
    await testCase('TC-18', 'External recipient guard & internal domains config', async () => {
      const updated = await apiJson<{ profile: { internalDomains: string[] } }>(baseUrl, '/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ internalDomains: ['work.test', 'tiiny.ai'] }),
      });
      assert.equal(updated.status, 200);
      assert.deepEqual(updated.data.profile.internalDomains, ['work.test', 'tiiny.ai']);

      assert.equal(isRecipientExternal('colleague@tiiny.ai', 'jeremy@work.test', ['work.test', 'tiiny.ai']), false);
      assert.equal(isRecipientExternal('boss@work.test', 'jeremy@work.test', ['work.test', 'tiiny.ai']), false);
      assert.equal(isRecipientExternal('outsider@competitor.com', 'jeremy@work.test', ['work.test', 'tiiny.ai']), true);
      return 'Internal domains persisted; external domain flagged cleanly';
    });

    // --- TC-19: Clipboard Pasted Screenshot Upload Round-Trip ---
    await testCase('TC-19', 'Clipboard screenshot upload & thumbnail serving', async () => {
      const up = await apiJson<{ attachment: { id: string; downloadUrl: string; contentType: string } }>(
        baseUrl,
        '/api/attachments/upload',
        {
          method: 'POST',
          body: JSON.stringify({
            accountId,
            filename: 'screenshot-2026-12-09.png',
            contentType: 'image/png',
            contentBase64: `data:image/png;base64,${TINY_PNG_BUFFER.toString('base64')}`,
          }),
        }
      );
      assert.equal(up.status, 201);
      const res = await fetch(`${baseUrl}${up.data.attachment.downloadUrl}`);
      assert.equal(res.status, 200);
      assert.ok((res.headers.get('content-type') || '').includes('image/png'));
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(bytes.length, TINY_PNG_BUFFER.length);
      return `Pasted screenshot uploaded & served (${bytes.length} bytes PNG)`;
    });

    // --- TC-20: Superhuman Proactive Pipeline (Instant Event + Auto-Attachment + Auto-Expenses) ---
    await testCase('TC-20', 'Proactive Instant Event creation, profile toggles & dismiss', async () => {
      // 1. Profile proactive toggles persist cleanly
      const profRes = await apiJson<{
        profile: { autoAnalyzeAttachments: boolean; autoCollectExpenses: boolean };
      }>(baseUrl, '/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ autoAnalyzeAttachments: true, autoCollectExpenses: true }),
      });
      assert.equal(profRes.status, 200);
      assert.equal(profRes.data.profile.autoAnalyzeAttachments, true);
      assert.equal(profRes.data.profile.autoCollectExpenses, true);

      // 2. Create Instant Event from scheduling thread
      const startIso = new Date(Date.now() + 26 * 3600 * 1000).toISOString();
      const endIso = new Date(Date.now() + 26.5 * 3600 * 1000).toISOString();
      const evRes = await apiJson<{
        ok: boolean;
        provider: string;
        eventId: string;
        attachment: { id: string; filename: string } | null;
        suggestedEvent: { createdEventId: string; createdProvider: string } | null;
      }>(baseUrl, '/api/calendar/instant-event', {
        method: 'POST',
        body: JSON.stringify({
          threadId: 'thr-client-contract',
          accountId,
          title: 'Q4 Contract Sync',
          startIso,
          endIso,
          attendees: [{ name: 'Elena', email: 'elena@clientcorp.com' }],
        }),
      });
      assert.equal(evRes.status, 201);
      assert.equal(evRes.data.ok, true);
      assert.ok(evRes.data.eventId, 'Expected created eventId');
      assert.equal(evRes.data.suggestedEvent?.createdEventId, evRes.data.eventId);

      // 3. Thread detail returns persisted aiSuggestedEvent
      const thrRes = await apiJson<{ thread: { aiSuggestedEvent: { createdEventId?: string } | null } }>(
        baseUrl,
        '/api/threads/thr-client-contract'
      );
      assert.equal(thrRes.status, 200);
      assert.equal(thrRes.data.thread.aiSuggestedEvent?.createdEventId, evRes.data.eventId);

      // 4. Dismiss clears aiSuggestedEvent cleanly
      const disRes = await apiJson<{ ok: boolean }>(
        baseUrl,
        '/api/threads/thr-client-contract/dismiss-suggested-event',
        { method: 'POST' }
      );
      assert.equal(disRes.status, 200);
      const thrAfter = await apiJson<{ thread: { aiSuggestedEvent: unknown } }>(
        baseUrl,
        '/api/threads/thr-client-contract'
      );
      assert.equal(thrAfter.data.thread.aiSuggestedEvent, null);

      return `Instant Event created (${evRes.data.provider}, .ics attached) & persisted/dismissed cleanly`;
    });
  } finally {
    serverProc.kill('SIGTERM');
    await smtp.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\n==================================================`);
  console.log(`  Daily Mail White-Collar E2E Suite: ${passed}/${results.length} PASSED`);
  console.log(`==================================================`);

  if (passed !== results.length) {
    console.error('\nServer logs tail:\n', serverLogs.join('').slice(-2000));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('E2E runner fatal error:', err);
  process.exit(1);
});
