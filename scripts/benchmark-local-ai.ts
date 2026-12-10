/**
 * Daily Mail Local AI Benchmark Suite (34 end-to-end production cases)
 *
 * Tests the real local Tiiny LLM against an isolated temporary SQLite DB +
 * local mock IM webhook sink (never touches user's real DB or real IM chats).
 *
 * Usage:
 *   DATA_DIR=/tmp/dailymail-bench TIINY_BASE_URL=http://10.77.25.25/v1 npx tsx scripts/benchmark-local-ai.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { db, ensureDefaults, indexMessageFts } from '../server/db.ts';
import {
  analyzeContractRedFlags,
  askInbox,
  diffAttachmentsWithAi,
  getPublicAiConfig,
  triageThread,
} from '../server/aiEngine.ts';
import { createNotificationChannel } from '../server/notificationService.ts';
import { scanAccountExpenses } from '../server/expenseService.ts';
import { saveAttachmentBuffer } from '../server/mailService.ts';
import { executeBatchEmailProposal, runEmailAgentLoop, undoBatchEmailExecution } from '../server/agentLoop.ts';

interface CaseResult {
  suite: string;
  id: string;
  name: string;
  passed: boolean;
  ms: number;
  detail: string;
}

const results: CaseResult[] = [];
const webhooks: Array<{ path: string; body: Record<string, unknown>; at: number }> = [];

// Minimal pure-Node ZIP builder for realistic .docx / .xlsx test fixtures
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = Buffer.from(e.content, 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function buildDocx(paragraphs: string[]): Buffer {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`).join('');
  return buildZip([
    {
      name: 'word/document.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    },
  ]);
}

function buildXlsx(rows: Array<Array<string | number>>): Buffer {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const strings: string[] = [];
  const strIdx = (s: string) => {
    let i = strings.indexOf(s);
    if (i === -1) {
      i = strings.length;
      strings.push(s);
    }
    return i;
  };
  const cols = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const sheetRows = rows
    .map((r, rIdx) => {
      const cells = r
        .map((v, cIdx) => {
          const ref = `${cols[cIdx]}${rIdx + 1}`;
          if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
          return `<c r="${ref}" t="s"><v>${strIdx(String(v))}</v></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cells}</row>`;
    })
    .join('');

  const sst = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings
    .map((s) => `<si><t>${esc(s)}</t></si>`)
    .join('')}</sst>`;

  return buildZip([
    { name: 'xl/workbook.xml', content: `<workbook><sheets><sheet name="Quote" sheetId="1"/></sheets></workbook>` },
    { name: 'xl/sharedStrings.xml', content: sst },
    { name: 'xl/worksheets/sheet1.xml', content: `<worksheet><sheetData>${sheetRows}</sheetData></worksheet>` },
  ]);
}

const ACC_ID = 'acc-bench';
const MY_EMAIL = 'jeremy@tiiny.ai';

function seedThread(opts: {
  id: string;
  fromName: string;
  fromEmail: string;
  subject: string;
  body: string;
  isFromMe?: boolean;
  sentAt?: string;
}): string {
  const sentAt = opts.sentAt || new Date().toISOString();
  const mid = `msg-${opts.id}`;
  db.prepare(
    `INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_sent_only, ai_triaged)
     VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, 0)`
  ).run(
    opts.id,
    ACC_ID,
    opts.subject,
    JSON.stringify([
      { name: opts.fromName, email: opts.fromEmail },
      { name: 'Jeremy', email: MY_EMAIL },
    ]),
    opts.body.slice(0, 180),
    sentAt,
    opts.isFromMe ? 1 : 0
  );
  db.prepare(
    `INSERT INTO messages (id, thread_id, account_id, from_name, from_email, to_json, subject, body_text, sent_at, is_from_me)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    mid,
    opts.id,
    ACC_ID,
    opts.isFromMe ? 'Jeremy' : opts.fromName,
    opts.isFromMe ? MY_EMAIL : opts.fromEmail,
    JSON.stringify([
      opts.isFromMe ? { name: opts.fromName, email: opts.fromEmail } : { name: 'Jeremy', email: MY_EMAIL },
    ]),
    opts.subject,
    opts.body,
    sentAt,
    opts.isFromMe ? 1 : 0
  );
  indexMessageFts({
    id: mid,
    thread_id: opts.id,
    account_id: ACC_ID,
    subject: opts.subject,
    from_name: opts.fromName,
    from_email: opts.fromEmail,
    body_text: opts.body,
  });
  return mid;
}

async function runCase(suite: string, id: string, name: string, fn: () => Promise<{ ok: boolean; detail: string }>) {
  const t0 = Date.now();
  try {
    const out = await fn();
    const ms = Date.now() - t0;
    results.push({ suite, id, name, passed: out.ok, ms, detail: out.detail });
    console.log(`${out.ok ? 'PASS' : 'FAIL'} [${suite}/${id}] ${name} (${ms}ms) — ${out.detail}`);
  } catch (err) {
    const ms = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ suite, id, name, passed: false, ms, detail: `ERROR: ${msg}` });
    console.log(`FAIL [${suite}/${id}] ${name} (${ms}ms) — ERROR: ${msg}`);
  }
}

async function main() {
  ensureDefaults();

  // Disable preset rules so Suite 2 cleanly measures our custom Notify rules
  db.prepare('UPDATE rules SET enabled = 0').run();
  db.prepare("UPDATE profile SET auto_analyze_attachments = 0, auto_collect_expenses = 0 WHERE id = 'default'").run();

  // Create benchmark account
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO accounts (id, name, email, provider, auth_type, sync_status, is_active, created_at)
     VALUES (?, 'Jeremy Bench', ?, 'demo', 'password', 'idle', 1, ?)`
  ).run(ACC_ID, MY_EMAIL, now);

  // Start mock IM webhook receiver
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        webhooks.push({ path: req.url || '/', body: JSON.parse(raw || '{}'), at: Date.now() });
      } catch {
        webhooks.push({ path: req.url || '/', body: { raw }, at: Date.now() });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const sinkBase = `http://127.0.0.1:${port}`;

  // Register Slack, Teams, Feishu channels in isolated DB
  const feishuCh = createNotificationChannel({ name: 'Feishu / 飞书', provider: 'feishu', webhookUrl: `${sinkBase}/feishu` });
  const slackCh = createNotificationChannel({ name: 'Work Slack', provider: 'slack', webhookUrl: `${sinkBase}/slack` });
  createNotificationChannel({ name: 'Exec Teams', provider: 'teams', webhookUrl: `${sinkBase}/teams` });

  // Seed baseline threads for Ask AI context
  seedThread({
    id: 'thr-ctx-contract',
    fromName: 'Sarah Chen',
    fromEmail: 'sarah@northstarlabs.io',
    subject: 'Q1 Enterprise Retainer Agreement — Final Draft ($24,000)',
    body: 'Hi Jeremy, attached is our Q1 Enterprise Retainer Agreement for $24,000/yr with Net 60 payment terms. Please review by Friday.',
  });
  seedThread({
    id: 'thr-ctx-dnb',
    fromName: 'Dun & Bradstreet Support',
    fromEmail: 'support@dnb.com',
    subject: 'D-U-N-S Number Application Received (Case #77321)',
    body: 'Thank you for submitting your D-U-N-S verification request. Our team will verify your corporate registry within 5 business days.',
  });
  seedThread({
    id: 'thr-ctx-feishu',
    fromName: '飞书团队',
    fromEmail: 'noreply@feishu.cn',
    subject: '飞书安全登录提醒',
    body: '你的飞书账号刚刚在 MacBook Pro 上登录成功。',
  });

  const aiCfg = await getPublicAiConfig();
  console.log(`\n=== Daily Mail Local AI Benchmark ===`);
  console.log(`Endpoint: ${aiCfg.baseUrl} | Model: ${aiCfg.model || '(auto)'}\n`);

  // =========================================================================
  // SUITE 1: Ask AI Action Routing (12 cases)
  // =========================================================================
  const askCases: Array<{
    id: string;
    name: string;
    prompt: string;
    expect: (res: Awaited<ReturnType<typeof askInbox>>, newHooks: typeof webhooks) => { ok: boolean; detail: string };
  }> = [
    {
      id: 'A01',
      name: 'Send simple greeting via Feishu (ZH)',
      prompt: '通过飞书跟我说hello',
      expect: (r, h) => ({
        ok: r.action?.type === 'send_message' && r.action.ok && r.action.provider === 'feishu' && h.some((x) => x.path === '/feishu'),
        detail: `type=${r.action?.type} provider=${r.action?.provider} hooks=${h.length}`,
      }),
    },
    {
      id: 'A02',
      name: 'Send reminder message via Slack (EN)',
      prompt: 'Send a quick reminder "Call legal at 4pm" to Slack',
      expect: (r, h) => ({
        ok: r.action?.type === 'send_message' && r.action.ok && r.action.provider === 'slack' && h.some((x) => x.path === '/slack'),
        detail: `type=${r.action?.type} provider=${r.action?.provider} hooks=${h.length}`,
      }),
    },
    {
      id: 'A03',
      name: 'Summarize contract email & forward to Feishu (ZH)',
      prompt: '把最新那封关于合同的邮件总结发到飞书给我',
      expect: (r, h) => ({
        ok: r.action?.type === 'send_message' && r.action.ok && r.action.provider === 'feishu' && h.some((x) => x.path === '/feishu'),
        detail: `type=${r.action?.type} provider=${r.action?.provider} preview="${(r.action?.messagePreview || '').slice(0, 60)}"`,
      }),
    },
    {
      id: 'A04',
      name: 'Send Morning Brief to Feishu now (ZH)',
      prompt: '把今天的晨报立刻发到飞书',
      expect: (r, h) => ({
        ok: r.action?.type === 'send_brief' && r.action.ok && r.action.provider === 'feishu' && h.some((x) => x.path === '/feishu'),
        detail: `type=${r.action?.type} provider=${r.action?.provider} hooks=${h.length}`,
      }),
    },
    {
      id: 'A05',
      name: 'Send Evening Wrap-up to Slack now (EN)',
      prompt: 'Send my evening wrap-up brief to Slack right now',
      expect: (r, h) => ({
        ok: r.action?.type === 'send_brief' && r.action.ok && r.action.provider === 'slack' && h.some((x) => x.path === '/slack'),
        detail: `type=${r.action?.type} provider=${r.action?.provider} hooks=${h.length}`,
      }),
    },
    {
      id: 'A06',
      name: 'Create D&B (邓白氏) notify rule → Feishu',
      prompt: '收到邓白氏的邮件第一时间发飞书通知我',
      expect: (r) => ({
        ok: r.action?.type === 'create_rule' && r.action.ok && r.action.provider === 'feishu' && Boolean(r.action.ruleId),
        detail: `type=${r.action?.type} rule="${r.action?.ruleName}" provider=${r.action?.provider}`,
      }),
    },
    {
      id: 'A07',
      name: 'Create Sarah/quote notify rule → Slack',
      prompt: '以后只要收到来自 Sarah 或者包含报价单的邮件，就发到 Slack 提醒我',
      expect: (r) => ({
        ok: r.action?.type === 'create_rule' && r.action.ok && r.action.provider === 'slack' && Boolean(r.action.ruleId),
        detail: `type=${r.action?.type} rule="${r.action?.ruleName}" provider=${r.action?.provider}`,
      }),
    },
    {
      id: 'A08',
      name: 'Create AWS/Stripe invoice notify rule → Teams (EN)',
      prompt: 'Whenever an AWS or Stripe invoice arrives, notify me on Teams',
      expect: (r) => ({
        ok: r.action?.type === 'create_rule' && r.action.ok && r.action.provider === 'teams' && Boolean(r.action.ruleId),
        detail: `type=${r.action?.type} rule="${r.action?.ruleName}" provider=${r.action?.provider}`,
      }),
    },
    {
      id: 'A09',
      name: 'Create urgent refund/complaint notify rule → Feishu',
      prompt: '收到客户投诉或紧急退款邮件就推送到飞书告诉我',
      expect: (r) => ({
        ok: r.action?.type === 'create_rule' && r.action.ok && r.action.provider === 'feishu' && Boolean(r.action.ruleId),
        detail: `type=${r.action?.type} rule="${r.action?.ruleName}" provider=${r.action?.provider}`,
      }),
    },
    {
      id: 'A10',
      name: 'False-positive guard: ask ABOUT Feishu email (must NOT send)',
      prompt: '飞书最近给我发了什么通知邮件？',
      expect: (r, h) => ({
        ok: !r.action && h.length === 0,
        detail: `action=${r.action?.type || 'none'} hooks=${h.length}`,
      }),
    },
    {
      id: 'A11',
      name: 'False-positive guard: ask ABOUT D&B status (must NOT create rule)',
      prompt: 'Did Dun & Bradstreet reply to our D-U-N-S verification yet?',
      expect: (r, h) => ({
        ok: !r.action && h.length === 0,
        detail: `action=${r.action?.type || 'none'} hooks=${h.length} citations=${r.citations.length}`,
      }),
    },
    {
      id: 'A12',
      name: 'False-positive guard: ask ABOUT Slack invoice (must NOT send)',
      prompt: 'Slack 上个月给我发了发票吗？',
      expect: (r, h) => ({
        ok: !r.action && h.length === 0,
        detail: `action=${r.action?.type || 'none'} hooks=${h.length}`,
      }),
    },
  ];

  for (const c of askCases) {
    await runCase('AskAI', c.id, c.name, async () => {
      const before = webhooks.length;
      const res = await askInbox(ACC_ID, c.prompt);
      const newHooks = webhooks.slice(before);
      return c.expect(res, newHooks);
    });
  }

  // =========================================================================
  // SUITE 2: Semantic Notify Rule Matching (8 cases: 4 positive + 4 negative)
  // =========================================================================
  db.prepare('DELETE FROM rules').run();
  db.prepare(
    `INSERT INTO rules (id, name, instruction, action_type, target_category, notify_channel_id, enabled, is_preset, matched_count, created_at)
     VALUES ('rule-dnb', '邓白氏邮件 → 飞书提醒', '收到来自邓白氏（Dun & Bradstreet / dnb.com / D-U-N-S 编码）的邮件时立刻通知我', 'notify', NULL, ?, 1, 0, 0, ?)`
  ).run(feishuCh.id, now);
  db.prepare(
    `INSERT INTO rules (id, name, instruction, action_type, target_category, notify_channel_id, enabled, is_preset, matched_count, created_at)
     VALUES ('rule-cloud-inv', 'AWS & Stripe Invoices → Slack', 'Whenever an invoice or billing statement from AWS (Amazon Web Services) or Stripe arrives, notify me immediately', 'notify', NULL, ?, 1, 0, 0, ?)`
  ).run(slackCh.id, now);

  const ruleCases = [
    {
      id: 'R01',
      name: 'Cross-lang match: EN dnb.com email → ZH 邓白氏 Feishu rule',
      fromName: 'Dun & Bradstreet',
      fromEmail: 'verification@dnb.com',
      subject: 'Action Required: Your D-U-N-S Number Verification (Case #88412)',
      body: 'Hello, please confirm your company legal address to complete your D-U-N-S Number verification.',
      expectRule: 'rule-dnb',
      expectHookPath: '/feishu',
    },
    {
      id: 'R02',
      name: 'ZH match: 邓白氏中文邮件 → Feishu rule',
      fromName: '邓白氏客户服务',
      fromEmail: 'service@dnbchina.com',
      subject: '邓白氏编码审核进度通知：请补充营业执照',
      body: '您好，贵司申请的邓白氏编码需要补充最新的营业执照扫描件，请尽快回复。',
      expectRule: 'rule-dnb',
      expectHookPath: '/feishu',
    },
    {
      id: 'R03',
      name: 'Stripe invoice → Slack rule',
      fromName: 'Stripe Billing',
      fromEmail: 'billing@stripe.com',
      subject: 'Your Stripe invoice #INV-2026-1209 ($420.00)',
      body: 'Your monthly Stripe billing statement for $420.00 is ready. Invoice #INV-2026-1209.',
      expectRule: 'rule-cloud-inv',
      expectHookPath: '/slack',
    },
    {
      id: 'R04',
      name: 'AWS billing statement → Slack rule',
      fromName: 'Amazon Web Services',
      fromEmail: 'no-reply@amazonaws.com',
      subject: 'Amazon Web Services Billing Statement Available - Dec 2026',
      body: 'Your AWS cloud infrastructure billing statement for December 2026 ($1,284.50) is now available.',
      expectRule: 'rule-cloud-inv',
      expectHookPath: '/slack',
    },
    {
      id: 'R05',
      name: 'Negative: TechCrunch newsletter (must NOT trigger)',
      fromName: 'TechCrunch Daily',
      fromEmail: 'digest@techcrunch.com',
      subject: 'TechCrunch Daily: AI hardware funding surges in Q4',
      body: 'Top stories today: local AI boxes gain traction among startups and enterprise executives.',
      expectRule: null,
      expectHookPath: null,
    },
    {
      id: 'R06',
      name: 'Negative: Internal lunch email (must NOT trigger)',
      fromName: 'Alex Wu',
      fromEmail: 'alex@tiiny.ai',
      subject: 'Lunch at 12:30?',
      body: 'Hey Jeremy, want to grab ramen downstairs at 12:30 today?',
      expectRule: null,
      expectHookPath: null,
    },
    {
      id: 'R07',
      name: 'Negative: Uber promo (must NOT trigger)',
      fromName: 'Uber Promotions',
      fromEmail: 'promo@uber.com',
      subject: 'Get 30% off your next 2 rides this week!',
      body: 'Limited time offer: enjoy 30% off your next 2 rides before Sunday midnight.',
      expectRule: null,
      expectHookPath: null,
    },
    {
      id: 'R08',
      name: 'Hard Negative: Amazon retail shipping ≠ AWS invoice',
      fromName: 'Amazon.com',
      fromEmail: 'ship-confirm@amazon.com',
      subject: 'Your Amazon.com order of USB-C Cable has shipped',
      body: 'Your package containing Anker USB-C Cable (2-pack) is on the way and arrives Thursday.',
      expectRule: null,
      expectHookPath: null,
    },
  ];

  for (const rc of ruleCases) {
    await runCase('NotifyRules', rc.id, rc.name, async () => {
      const tid = `thr-${rc.id}`;
      seedThread({ id: tid, fromName: rc.fromName, fromEmail: rc.fromEmail, subject: rc.subject, body: rc.body });
      const before = webhooks.length;
      await triageThread(tid, { priority: 0 });
      // Allow async webhook fire-and-forget to land on local sink
      await new Promise((r) => setTimeout(r, 120));
      const newHooks = webhooks.slice(before);
      const row = db.prepare('SELECT ai_matched_rules_json FROM threads WHERE id = ?').get(tid) as { ai_matched_rules_json: string };
      const matched = JSON.parse(row.ai_matched_rules_json || '[]') as Array<{ ruleId: string }>;
      if (rc.expectRule) {
        const hitRule = matched.some((m) => m.ruleId === rc.expectRule);
        const hitHook = newHooks.some((h) => h.path === rc.expectHookPath);
        return {
          ok: hitRule && hitHook,
          detail: `matched=[${matched.map((m) => m.ruleId).join(',')}] hooks=[${newHooks.map((h) => h.path).join(',')}]`,
        };
      }
      return {
        ok: matched.length === 0 && newHooks.length === 0,
        detail: `matched=[${matched.map((m) => m.ruleId).join(',')}] hooks=${newHooks.length}`,
      };
    });
  }

  // =========================================================================
  // SUITE 3: Commitment & Follow-up Radar (6 cases: 4 positive + 2 negative)
  // =========================================================================
  db.prepare('UPDATE rules SET enabled = 0').run();
  const commitmentCases = [
    {
      id: 'C01',
      name: 'EN made_by_me: user promised pricing deck by Friday',
      fromName: 'David Park',
      fromEmail: 'david@acme.io',
      subject: 'Re: Q1 Pricing Deck',
      body: 'Thanks David! I will send over the updated Q1 pricing deck by Friday afternoon.',
      isFromMe: true,
      expectDir: 'made_by_me' as const,
    },
    {
      id: 'C02',
      name: 'ZH made_by_me: user promised revised contract by Thursday',
      fromName: '李经理',
      fromEmail: 'li@partner.cn',
      subject: 'Re: 合作协议修订版',
      body: '好的李经理，我周四下班前把修订后的正式合同发给你审核。',
      isFromMe: true,
      expectDir: 'made_by_me' as const,
    },
    {
      id: 'C03',
      name: 'EN waiting_on_them: counterparty promised signed NDA by Monday',
      fromName: 'Sarah Chen',
      fromEmail: 'sarah@northstarlabs.io',
      subject: 'Re: Mutual NDA Signature',
      body: 'Hi Jeremy, legal is doing a final pass. We will return the countersigned NDA by Monday Dec 14.',
      isFromMe: false,
      expectDir: 'waiting_on_them' as const,
    },
    {
      id: 'C04',
      name: 'ZH waiting_on_them: counterparty promised stamped agreement by Friday',
      fromName: '王总',
      fromEmail: 'wang@clientcorp.cn',
      subject: 'Re: 采购合同盖章',
      body: '收到，我这边周五前让法务盖完章回传给你。',
      isFromMe: false,
      expectDir: 'waiting_on_them' as const,
    },
    {
      id: 'C05',
      name: 'Negative: Marketing newsletter (must extract 0 commitments)',
      fromName: 'SaaS Weekly',
      fromEmail: 'newsletter@saasweekly.io',
      subject: 'Save 50% this week only — offer ends Friday!',
      body: 'Upgrade before Friday to lock in 50% off our annual plan. Unsubscribe anytime.',
      isFromMe: false,
      expectDir: null,
    },
    {
      id: 'C06',
      name: 'Negative: 2FA OTP email (must extract 0 commitments)',
      fromName: 'GitHub',
      fromEmail: 'noreply@github.com',
      subject: 'Your GitHub verification code is 849201',
      body: 'Use verification code 849201 to sign in. This code expires in 10 minutes.',
      isFromMe: false,
      expectDir: null,
    },
  ];

  for (const cc of commitmentCases) {
    await runCase('Commitments', cc.id, cc.name, async () => {
      const tid = `thr-${cc.id}`;
      seedThread({
        id: tid,
        fromName: cc.fromName,
        fromEmail: cc.fromEmail,
        subject: cc.subject,
        body: cc.body,
        isFromMe: cc.isFromMe,
      });
      await triageThread(tid, { priority: 0 });
      const rows = db.prepare('SELECT direction, summary, due_date FROM commitments WHERE thread_id = ?').all(tid) as Array<{
        direction: string;
        summary: string;
        due_date: string | null;
      }>;
      if (cc.expectDir) {
        const hit = rows.find((r) => r.direction === cc.expectDir);
        return {
          ok: Boolean(hit),
          detail: hit ? `dir=${hit.direction} due=${hit.due_date} summary="${hit.summary}"` : `got=${JSON.stringify(rows)}`,
        };
      }
      return { ok: rows.length === 0, detail: `extracted=${rows.length}` };
    });
  }

  // =========================================================================
  // SUITE 4: Contract Red-Flag Check & Document Version Diff (4 cases)
  // =========================================================================
  const docTid = 'thr-docs-bench';
  const docMid = seedThread({
    id: docTid,
    fromName: 'Legal Ops',
    fromEmail: 'legal@vendor.io',
    subject: 'Master Services Agreement & Pricing Comparison',
    body: 'Attached are the MSA drafts and pricing spreadsheet for review.',
  });

  const riskyDocx = saveAttachmentBuffer({
    accountId: ACC_ID,
    messageId: docMid,
    threadId: docTid,
    filename: 'Vendor_MSA_v2_Risky.docx',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    content: buildDocx([
      'MASTER SERVICES AGREEMENT (Version 2.0)',
      '1. Fees: Annual subscription fee is USD $24,000, payable upfront. Payment terms: Net 90 for vendor refunds, Net 15 for Customer invoices.',
      '2. Auto-Renewal: Agreement automatically renews for successive 24-month terms unless Customer gives written notice at least 90 days prior to expiration. Fees automatically increase by 15% upon each renewal.',
      '3. Exclusivity: Customer agrees not to use any competing AI email product during the term and for 12 months thereafter.',
      '4. Liability & Indemnity: Vendor aggregate liability is capped at $1,000. Customer shall indemnify Vendor with UNLIMITED liability for any third-party claim.',
    ]),
  });

  const cleanDocx = saveAttachmentBuffer({
    accountId: ACC_ID,
    messageId: docMid,
    threadId: docTid,
    filename: 'Standard_Mutual_NDA.docx',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    content: buildDocx([
      'MUTUAL NON-DISCLOSURE AGREEMENT',
      '1. Purpose: Both parties wish to explore a potential business partnership.',
      '2. Mutual Confidentiality: Each party agrees to protect the other party Confidential Information with reasonable care for 2 years.',
      '3. Exclusions: Standard exclusions apply for public, independently developed, or lawfully obtained information.',
      '4. Termination: Either party may terminate at any time with 15 days written notice. No fees, no exclusivity, no auto-renewal.',
    ]),
  });

  const baseV1Docx = saveAttachmentBuffer({
    accountId: ACC_ID,
    messageId: docMid,
    threadId: docTid,
    filename: 'Vendor_MSA_v1_Base.docx',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    content: buildDocx([
      'MASTER SERVICES AGREEMENT (Version 1.0)',
      '1. Fees: Annual subscription fee is USD $18,000, payable Net 30.',
      '2. Renewal: 12-month term with 30 days opt-out notice. Renewal price cap of 3%.',
      '3. Exclusivity: Non-exclusive agreement.',
      '4. Liability: Mutual liability cap equal to 12 months of fees paid.',
    ]),
  });

  const quoteXlsx = saveAttachmentBuffer({
    accountId: ACC_ID,
    messageId: docMid,
    threadId: docTid,
    filename: 'Q1_Hardware_Quote.xlsx',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    content: buildXlsx([
      ['Item', 'Qty', 'Unit Price (USD)', 'Total (USD)', 'Notes'],
      ['Tiiny Pocket AI Box', 50, 899, 44950, 'Non-refundable deposit 100% upfront'],
      ['Enterprise Support SLA', 1, 6000, 6000, 'Auto-renews annually unless canceled 60 days prior'],
    ]),
  });

  await runCase('Docs', 'D01', 'Red-Flag Check on High-Risk .docx MSA', async () => {
    const r = await analyzeContractRedFlags(riskyDocx.id);
    const hasAutoRenew = r.redFlags.some((f) => /renew|escalat|90 day|15%/i.test(`${f.clause} ${f.risk} ${f.excerpt}`));
    const hasLiability = r.redFlags.some((f) => /liabil|indemn|unlimited|\$1,000/i.test(`${f.clause} ${f.risk} ${f.excerpt}`));
    return {
      ok: r.overallRisk === 'high' && r.redFlags.length >= 3 && hasAutoRenew && hasLiability,
      detail: `risk=${r.overallRisk} flags=${r.redFlags.length} keyTerms=${r.keyTerms.length} method=${r.parseMethod}`,
    };
  });

  await runCase('Docs', 'D02', 'Red-Flag Check on Clean Mutual NDA (must NOT be high risk)', async () => {
    const r = await analyzeContractRedFlags(cleanDocx.id);
    return {
      ok: r.overallRisk === 'low' || r.overallRisk === 'medium',
      detail: `risk=${r.overallRisk} flags=${r.redFlags.length} type="${r.documentType}"`,
    };
  });

  await runCase('Docs', 'D03', 'Parse & Red-Flag Audit native .xlsx Quote', async () => {
    const r = await analyzeContractRedFlags(quoteXlsx.id);
    const json = JSON.stringify(r);
    const extractedContent = /44,?950|899|6,?000|non-refundable|auto-renew/i.test(json);
    return {
      ok: r.parseMethod.includes('xlsx') && extractedContent && r.redFlags.length >= 1,
      detail: `method=${r.parseMethod} risk=${r.overallRisk} flags=${r.redFlags.length}`,
    };
  });

  await runCase('Docs', 'D04', 'Document Version Diff (v1 MSA vs v2 Riskier MSA)', async () => {
    const d = await diffAttachmentsWithAi(baseV1Docx.id, riskyDocx.id);
    const text = JSON.stringify(d);
    const caughtFeeJump = /18,?000/.test(text) && /24,?000/.test(text);
    return {
      ok: d.overallImpact === 'riskier' && d.changes.length >= 3 && caughtFeeJump,
      detail: `impact=${d.overallImpact} changes=${d.changes.length} feeJump=${caughtFeeJump}`,
    };
  });

  // =========================================================================
  // SUITE 5: Overseas Expenses & Tax/VAT Split (4 cases: 3 receipts + 1 promo)
  // =========================================================================
  const expAccId = 'acc-bench-exp';
  db.prepare(
    `INSERT INTO accounts (id, name, email, provider, auth_type, sync_status, is_active, created_at)
     VALUES (?, 'Expenses Bench', ?, 'demo', 'password', 'idle', 1, ?)`
  ).run(expAccId, MY_EMAIL, now);

  const seedExpThread = (id: string, fromName: string, fromEmail: string, subject: string, body: string) => {
    const mid = `msg-${id}`;
    db.prepare(
      `INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, ai_triaged)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1)`
    ).run(id, expAccId, subject, JSON.stringify([{ name: fromName, email: fromEmail }]), body.slice(0, 180), now);
    db.prepare(
      `INSERT INTO messages (id, thread_id, account_id, from_name, from_email, to_json, subject, body_text, sent_at, is_from_me)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(mid, id, expAccId, fromName, fromEmail, JSON.stringify([{ email: MY_EMAIL }]), subject, body, now);
  };

  seedExpThread(
    'thr-exp-uk',
    'Premier Inn London',
    'receipts@premierinn.co.uk',
    'VAT Receipt — Premier Inn London Kings Cross (Invoice #UK-4410)',
    'Thank you for staying with Premier Inn London.\nInvoice Number: UK-4410\nDate: 2026-12-08\nRoom Subtotal (Net): £200.00\nUK VAT (20%): £40.00\nTotal Paid: GBP £240.00\nPayment Method: Corporate Visa ending 4242.'
  );
  seedExpThread(
    'thr-exp-eu',
    'Linear Billing',
    'billing@linear.app',
    'Invoice #EU-9912 from Linear — €119.00 Paid',
    'Receipt for your Linear Workspace subscription.\nInvoice #: EU-9912\nDate: 2026-12-07\nNet Amount: €100.00\nGermany VAT (19%): €19.00\nTotal Charged: EUR €119.00.'
  );
  seedExpThread(
    'thr-exp-us',
    'Vercel Billing',
    'billing@vercel.com',
    'Receipt for your Vercel Pro invoice #VCL-8821 ($108.25)',
    'Your payment succeeded.\nInvoice #VCL-8821\nDate: 2026-12-06\nSubtotal: $100.00\nCalifornia Sales Tax (8.25%): $8.25\nAmount Paid: USD $108.25.'
  );
  seedExpThread(
    'thr-exp-promo',
    'Delta SkyMiles Offers',
    'offers@delta.com',
    'Flash Sale: Save $50 on your next flight booking!',
    'Limited-time promotional coupon! Book before Sunday and save $50 on select domestic flights. This is a promotional offer, not a receipt.'
  );

  const expT0 = Date.now();
  const expScan = await scanAccountExpenses(expAccId, { useAi: true });
  const expMs = Math.round((Date.now() - expT0) / 4);

  const findExp = (tid: string) => expScan.expenses.find((e) => e.threadId === tid);

  const uk = findExp('thr-exp-uk');
  results.push({
    suite: 'Expenses',
    id: 'E01',
    name: 'UK GBP Hotel Receipt + 20% VAT Split (£240 = £200 + £40)',
    passed: Boolean(uk && uk.currency === 'GBP' && Math.abs(uk.amount - 240) < 0.1 && Math.abs(uk.taxAmount - 40) < 0.5 && Math.abs(uk.netAmount - 200) < 0.5),
    ms: expMs,
    detail: uk ? `${uk.currency} total=${uk.amount} net=${uk.netAmount} tax=${uk.taxAmount} (${uk.taxRate})` : 'NOT DETECTED',
  });

  const eu = findExp('thr-exp-eu');
  results.push({
    suite: 'Expenses',
    id: 'E02',
    name: 'EU EUR SaaS Invoice + 19% VAT Split (€119 = €100 + €19)',
    passed: Boolean(eu && eu.currency === 'EUR' && Math.abs(eu.amount - 119) < 0.1 && Math.abs(eu.taxAmount - 19) < 0.5 && Math.abs(eu.netAmount - 100) < 0.5),
    ms: expMs,
    detail: eu ? `${eu.currency} total=${eu.amount} net=${eu.netAmount} tax=${eu.taxAmount} (${eu.taxRate})` : 'NOT DETECTED',
  });

  const us = findExp('thr-exp-us');
  results.push({
    suite: 'Expenses',
    id: 'E03',
    name: 'US USD Cloud Receipt + 8.25% Tax Split ($108.25 = $100 + $8.25)',
    passed: Boolean(us && us.currency === 'USD' && Math.abs(us.amount - 108.25) < 0.1 && Math.abs(us.taxAmount - 8.25) < 0.5 && Math.abs(us.netAmount - 100) < 0.5),
    ms: expMs,
    detail: us ? `${us.currency} total=${us.amount} net=${us.netAmount} tax=${us.taxAmount} (${us.taxRate})` : 'NOT DETECTED',
  });

  const promo = findExp('thr-exp-promo');
  results.push({
    suite: 'Expenses',
    id: 'E04',
    name: 'Promo Coupon Rejection (must NOT log $50 flight offer)',
    passed: !promo,
    ms: expMs,
    detail: promo ? `FALSE POSITIVE: logged ${promo.merchant} ${promo.amount}` : 'Correctly rejected promotional email',
  });

  for (const r of results.slice(-4)) {
    console.log(`${r.passed ? 'PASS' : 'FAIL'} [${r.suite}/${r.id}] ${r.name} (${r.ms}ms) — ${r.detail}`);
  }

  // =========================================================================
  // SUITE 6: 40-Step Agent Loop Bulk Email Actions & Multi-Tool Chaining (3 cases)
  // =========================================================================
  const agAccId = 'acc-bench-agent';
  db.prepare(
    `INSERT INTO accounts (id, name, email, provider, auth_type, sync_status, is_active, created_at)
     VALUES (?, 'Agent Bench', ?, 'demo', 'password', 'idle', 1, ?)`
  ).run(agAccId, MY_EMAIL, now);

  const seedAg = (id: string, fn: string, fe: string, subj: string, body: string, cat: string, unsub: string | null) => {
    db.prepare(
      `INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, ai_triaged, ai_category, ai_summary)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, ?, ?)`
    ).run(id, agAccId, subj, JSON.stringify([{ name: fn, email: fe }]), body.slice(0, 160), now, cat, body.slice(0, 120));
    db.prepare(
      `INSERT INTO messages (id, thread_id, account_id, from_name, from_email, to_json, subject, body_text, list_unsubscribe, sent_at, is_from_me)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(`msg-${id}`, id, agAccId, fn, fe, JSON.stringify([{ email: MY_EMAIL }]), subj, body, unsub, now);
  };

  seedAg('thr-ag-ad1', 'CTA SmartBrief', 'cta@smartbrief.com', 'CTA SmartBrief Daily: Tech Deals (Dec 9)', 'Sponsored newsletter & promo deals. Unsubscribe anytime.', 'digest', '<mailto:unsub@smartbrief.com>');
  seedAg('thr-ag-ad2', 'CTA SmartBrief', 'cta@smartbrief.com', 'CTA SmartBrief Daily: CES Promo (Dec 8)', 'Marketing newsletter digest. Click to unsubscribe.', 'digest', '<mailto:unsub@smartbrief.com>');
  seedAg('thr-ag-inv', '百望云电子发票', 'invoice@baiwang.com', '您收到一张电子增值税普通发票（¥1,280.00）', '发票号码 2612098812，请下载 PDF 报销。点击这里取消订阅通知。', 'fyi', '<mailto:unsub@baiwang.com>');
  seedAg('thr-ag-biz', '戴明珠营销部', 'mingzhu@company.com', 'Q4 核心产品业务资料发布', '各位同事，附件是 Q4 最新客户业务资料，请查收。', 'priority', null);

  await runCase('AgentLoop', 'G01', 'Cleanup Ads Proposal (selects ads, protects invoice & biz mail)', async () => {
    const res = await runEmailAgentLoop({ accountId: agAccId, question: '帮我梳理所有广告邮件并一键删除' });
    const sel = (res.proposal?.items || []).filter((i) => i.selected).map((i) => i.threadId);
    const ok =
      res.proposal?.action === 'trash' &&
      sel.includes('thr-ag-ad1') &&
      sel.includes('thr-ag-ad2') &&
      !sel.includes('thr-ag-inv') &&
      !sel.includes('thr-ag-biz');
    return { ok, detail: `steps=${res.steps.length} selected=[${sel.join(',')}]` };
  });

  await runCase('AgentLoop', 'G02', 'Batch Execute Trash + Instant Undo Integrity', async () => {
    const exec = await executeBatchEmailProposal({ action: 'trash', threadIds: ['thr-ag-ad1', 'thr-ag-ad2'], muteSenders: true });
    const trashed = (db.prepare("SELECT COUNT(*) as c FROM threads WHERE id IN ('thr-ag-ad1','thr-ag-ad2') AND is_trashed = 1").get() as { c: number }).c;
    const restored = undoBatchEmailExecution(exec.undo);
    const afterUndo = (db.prepare("SELECT COUNT(*) as c FROM threads WHERE id IN ('thr-ag-ad1','thr-ag-ad2') AND is_trashed = 1").get() as { c: number }).c;
    return {
      ok: trashed === 2 && restored.restored === 2 && afterUndo === 0,
      detail: `trashed=${trashed} restored=${restored.restored} afterUndo=${afterUndo} muted=${exec.mutedCount}`,
    };
  });

  await runCase('AgentLoop', 'G03', 'Multi-tool compound: Archive ads + Send Feishu hello', async () => {
    const before = webhooks.length;
    const res = await runEmailAgentLoop({ accountId: agAccId, question: '把所有广告邮件归档，顺便通过飞书跟我说hello' });
    const hitFeishu = webhooks.slice(before).some((h) => h.path === '/feishu');
    const ok = res.proposal?.action === 'archive' && hitFeishu;
    return { ok, detail: `steps=${res.steps.length} prop=${res.proposal?.action} feishu=${hitFeishu}` };
  });

  server.close();

  // Print Summary Table
  const suites = Array.from(new Set(results.map((r) => r.suite)));
  console.log('\n================ BENCHMARK SUMMARY ================');
  const summaryRows = suites.map((s) => {
    const items = results.filter((r) => r.suite === s);
    const pass = items.filter((r) => r.passed).length;
    const avgMs = Math.round(items.reduce((acc, x) => acc + x.ms, 0) / items.length);
    const pct = ((pass / items.length) * 100).toFixed(1);
    console.log(`${s.padEnd(14)} | ${pass}/${items.length} (${pct}%) | avg ${avgMs}ms`);
    return { suite: s, pass, total: items.length, pct: Number(pct), avgMs };
  });

  const totalPass = results.filter((r) => r.passed).length;
  const totalPct = ((totalPass / results.length) * 100).toFixed(1);
  const overallAvg = Math.round(results.reduce((acc, x) => acc + x.ms, 0) / results.length);
  console.log('---------------------------------------------------');
  console.log(`OVERALL        | ${totalPass}/${results.length} (${totalPct}%) | avg ${overallAvg}ms`);
  console.log('===================================================\n');

  const reportPath = process.env.BENCH_REPORT_JSON;
  if (reportPath) {
    fs.writeFileSync(
      reportPath,
      JSON.stringify({ endpoint: aiCfg.baseUrl, model: aiCfg.model, totalPass, total: results.length, totalPct, overallAvg, summaryRows, results }, null, 2)
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
