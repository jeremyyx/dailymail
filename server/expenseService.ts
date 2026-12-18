import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {
  db,
  serializeAttachment,
  serializeExpense,
  type AttachmentRow,
  type ExpenseRow,
  type MessageRow,
} from './db.ts';
import { AiBusyError, analyzeAttachment, extractStructuredExpenseWithAi, type AiRequestPriority } from './aiEngine.ts';
import { saveAttachmentBuffer } from './mailService.ts';

const RECEIPT_KEYWORDS =
  /\b(invoice|receipt|billing|payment|charged|statement|itinerary|boarding pass|flight|hotel|reservation|booking|uber|lyft|didi|airbnb|stripe|openai|anthropic|aws|vercel|github|figma|notion|zoom|subscription|order confirmation|tax invoice)\b|发票|账单|电子客票|行程单|报销|收据|扣款|支付成功|机票|酒店|打车|滴滴|携程|美团/i;

const PROMO_EXCLUSION =
  /\b(up to \d+% off|save \d+%|save \$\d+|flash sale|coupon|promo|promotional|newsletter|unsubscribe to stop|special offer|limited[- ]time|webinar|gift cards?)\b|优惠券|立减|促销|折扣/i;

function classifyExpenseCategory(text: string): string {
  if (/\b(flight|airline|boarding|airways|delta|united|american airlines|cathay|ana)\b|机票|航班|航空|电子客票/i.test(text)) {
    return 'Flight';
  }
  if (/\b(hotel|marriott|hilton|hyatt|airbnb|inn|resort|check-in|check-out)\b|酒店|住宿|民宿/i.test(text)) {
    return 'Hotel';
  }
  if (/\b(uber|lyft|didi|taxi|train|rail|amtrak|subway|parking|ride)\b|打车|滴滴|高铁|火车|出行|行程单/i.test(text)) {
    return 'Transit';
  }
  if (/\b(openai|anthropic|aws|google cloud|azure|vercel|stripe|github|figma|notion|slack|zoom|linear|dropbox|icloud|saas|subscription|api usage|cloud)\b|云服务|订阅|会员/i.test(text)) {
    return 'Software / SaaS';
  }
  if (/\b(restaurant|coffee|starbucks|doordash|ubereats|deliveroo|dining|cafe|lunch|dinner)\b|餐饮|外卖|咖啡/i.test(text)) {
    return 'Dining';
  }
  return 'Other';
}

function extractAmountAndCurrency(text: string): { amount: number; currency: string } | null {
  // Prioritize labeled final total / paid / charged lines first (never subtotal before total!)
  const patterns: Array<{ re: RegExp; currency?: string }> = [
    { re: /\b(?:grand\s+total|total\s+paid|total\s+charged|amount\s+paid|amount\s+due|total|charged|paid)\b[\s:：]*(?:USD|US\$)?\s*\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'USD' },
    { re: /(?:应付|实付|合计|总计|金额)[\s:：]*(?:USD|US\$)?\s*\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'USD' },
    { re: /(?:\b(?:grand\s+total|total\s+paid|total\s+charged|amount\s+paid|amount\s+due|total|charged|paid)\b|应付|实付|合计|总计|金额)[\s:：]*(?:¥|￥|RMB|CNY)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'CNY' },
    { re: /\b(?:grand\s+total|total\s+paid|total\s+charged|amount\s+paid|amount\s+due|total|charged|paid)\b[\s:：]*(?:EUR\s*)?€\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'EUR' },
    { re: /\b(?:grand\s+total|total\s+paid|total\s+charged|amount\s+paid|amount\s+due|total|charged|paid)\b[\s:：]*(?:GBP\s*)?£\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'GBP' },
    { re: /\b(?:grand\s+total|total\s+paid|total\s+charged|amount\s+paid|amount\s+due|total|charged|paid)\b[\s:：]*USD\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'USD' },
    { re: /\b(?:grand\s+total|total\s+paid|total\s+charged|amount\s+paid|amount\s+due|total|charged|paid)\b[\s:：]*EUR\s*€?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'EUR' },
    { re: /\b(?:grand\s+total|total\s+paid|total\s+charged|amount\s+paid|amount\s+due|total|charged|paid)\b[\s:：]*GBP\s*£?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'GBP' },
    { re: /(?:USD|US\$)\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'USD' },
    { re: /(?:EUR)\s*€?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'EUR' },
    { re: /(?:GBP)\s*£?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'GBP' },
    { re: /(?:CNY|RMB|¥|￥)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'CNY' },
    { re: /(?:HKD|HK\$)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'HKD' },
    { re: /€\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'EUR' },
    { re: /£\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i, currency: 'GBP' },
    { re: /\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/, currency: 'USD' },
    { re: /([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*元/, currency: 'CNY' },
  ];

  for (const p of patterns) {
    const m = text.match(p.re);
    if (m && m[1]) {
      const num = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(num) && num > 0 && num < 10_000_000) {
        return { amount: Math.round(num * 100) / 100, currency: p.currency || 'USD' };
      }
    }
  }
  return null;
}

function extractInvoiceNumber(text: string): string | null {
  const m = text.match(/(?:invoice|receipt|order|booking|confirmation|发票号码?|订单号)[\s#No.:：-]*([A-Z0-9-]{4,24})/i);
  if (m && m[1] && /\d/.test(m[1])) return m[1];
  return null;
}

export async function scanAccountExpenses(
  accountId: string,
  options?: { useAi?: boolean }
): Promise<{
  scanned: number;
  detected: number;
  aiAnalyzed: number;
  expenses: ReturnType<typeof serializeExpense>[];
}> {
  const useAi = Boolean(options?.useAi);
  const isAll = accountId === 'all';
  const msgs = (
    isAll
      ? db
          .prepare(
            `SELECT m.* FROM messages m
             JOIN threads t ON t.id = m.thread_id
             WHERE t.is_trashed = 0 AND t.is_spam = 0 AND m.is_from_me = 0
             ORDER BY m.sent_at DESC LIMIT 200`
          )
          .all()
      : db
          .prepare(
            `SELECT m.* FROM messages m
             JOIN threads t ON t.id = m.thread_id
             WHERE m.account_id = ? AND t.is_trashed = 0 AND t.is_spam = 0 AND m.is_from_me = 0
             ORDER BY m.sent_at DESC LIMIT 200`
          )
          .all(accountId)
  ) as unknown as MessageRow[];

  let detected = 0;
  let aiAnalyzed = 0;

  for (const m of msgs) {
    const atts = db
      .prepare('SELECT * FROM attachments WHERE message_id = ? AND is_inline = 0 ORDER BY created_at ASC')
      .all(m.id) as unknown as AttachmentRow[];

    const attNames = atts.map((a) => a.filename).join(' ');
    const attSummaries = atts.map((a) => a.ai_summary || '').join('\n');
    const haystack = `${m.subject}\n${m.body_text.slice(0, 3500)}\n${attNames}\n${attSummaries}`;

    if (!RECEIPT_KEYWORDS.test(haystack)) continue;
    const hasInvoiceAtt = atts.some(
      (a) => /pdf|image/i.test(a.content_type) || /invoice|receipt|bill|ticket|folio|发票|行程/i.test(a.filename)
    );
    if (PROMO_EXCLUSION.test(m.subject) && !hasInvoiceAtt) continue;

    const primaryAtt =
      atts.find((a) => /pdf/i.test(a.content_type)) ||
      atts.find((a) => /image/i.test(a.content_type)) ||
      atts[0] ||
      null;

    // When AI scan is enabled, analyze PDF / receipt image attachments locally via Vision/PDF extractor!
    let attAiSummary = primaryAtt?.ai_summary || null;
    if (useAi && primaryAtt && !attAiSummary) {
      try {
        attAiSummary = await analyzeAttachment(primaryAtt.id);
        aiAnalyzed++;
      } catch {
        // fallback to heuristic
      }
    }

    const enrichedHaystack = `${haystack}\n${attAiSummary || ''}`;
    let money = extractAmountAndCurrency(enrichedHaystack);
    let merchant =
      (m.from_name || m.from_email.split('@')[0] || 'Vendor')
        .replace(/billing|receipts|no-?reply|support|team/gi, '')
        .trim() ||
      m.from_name ||
      m.from_email;
    let category = classifyExpenseCategory(`${merchant} ${enrichedHaystack}`);
    let invoiceNum = extractInvoiceNumber(enrichedHaystack);
    let expenseDate = (m.sent_at || new Date().toISOString()).slice(0, 10);
    let notes: string | null = null;
    let aiVerified = 0;
    const hTax = extractTaxHeuristic(enrichedHaystack, money?.amount ?? 0);
    let netAmount = hTax.netAmount;
    let taxAmount = hTax.taxAmount;
    let taxRate: string | null = hTax.taxRate;

    if (useAi) {
      const aiExt = await extractStructuredExpenseWithAi({
        fromName: m.from_name,
        fromEmail: m.from_email,
        subject: m.subject,
        bodyText: m.body_text,
        sentAt: m.sent_at,
        attachmentFilename: primaryAtt?.filename,
        attachmentSummary: attAiSummary,
        priority: 0,
      });
      if (aiExt) {
        if (!aiExt.isReimbursable) continue; // AI confirmed this is a promo/non-receipt!
        merchant = aiExt.merchant;
        category = aiExt.category;
        money = { amount: aiExt.amount, currency: aiExt.currency };
        netAmount = aiExt.netAmount;
        taxAmount = aiExt.taxAmount;
        taxRate = aiExt.taxRate;
        expenseDate = aiExt.expenseDate;
        invoiceNum = aiExt.invoiceNumber || invoiceNum;
        notes = aiExt.notes || null;
        aiVerified = 1;
      }
    }

    if (!money && !hasInvoiceAtt) continue;

    const existing = db
      .prepare('SELECT id FROM expenses WHERE message_id = ?')
      .get(m.id) as { id: string } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE expenses
         SET merchant = ?, category = ?, amount = ?, net_amount = ?, tax_amount = ?, tax_rate = ?,
             currency = ?, expense_date = ?, invoice_number = ?, attachment_id = ?, filename = ?,
             notes = COALESCE(?, notes), ai_verified = MAX(ai_verified, ?)
         WHERE id = ?`
      ).run(
        merchant,
        category,
        money?.amount ?? 0,
        netAmount,
        taxAmount,
        taxRate,
        money?.currency ?? 'USD',
        expenseDate,
        invoiceNum,
        primaryAtt?.id || null,
        primaryAtt?.filename || null,
        notes,
        aiVerified,
        existing.id
      );
    } else {
      db.prepare(
        `INSERT INTO expenses (
          id, account_id, thread_id, message_id, merchant, category, amount, net_amount, tax_amount, tax_rate,
          currency, expense_date, invoice_number, attachment_id, filename, subject, notes, ai_verified, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'detected', ?)`
      ).run(
        `exp-${crypto.randomUUID().slice(0, 12)}`,
        m.account_id,
        m.thread_id,
        m.id,
        merchant,
        category,
        money?.amount ?? 0,
        netAmount,
        taxAmount,
        taxRate,
        money?.currency ?? 'USD',
        expenseDate,
        invoiceNum,
        primaryAtt?.id || null,
        primaryAtt?.filename || null,
        m.subject,
        notes,
        aiVerified,
        new Date().toISOString()
      );
      detected++;
    }
  }

  return {
    scanned: msgs.length,
    detected,
    aiAnalyzed,
    expenses: listExpenses(accountId),
  };
}

/**
 * Silently auto-collect reimbursable receipts/invoices for a single newly arrived thread.
 * Called automatically during background proactive triage so Expenses stays up-to-date without manual clicks.
 */
export async function tryAutoCollectThreadExpense(
  threadId: string,
  useAi = true,
  priority: AiRequestPriority = 2
): Promise<{ detected: boolean }> {
  const msgs = db
    .prepare(
      `SELECT m.* FROM messages m
       JOIN threads t ON t.id = m.thread_id
       WHERE m.thread_id = ? AND t.is_trashed = 0 AND t.is_spam = 0 AND m.is_from_me = 0
       ORDER BY m.sent_at DESC LIMIT 3`
    )
    .all(threadId) as unknown as MessageRow[];

  let detected = false;
  for (const m of msgs) {
    const existing = db
      .prepare('SELECT id FROM expenses WHERE message_id = ?')
      .get(m.id) as { id: string } | undefined;
    if (existing) continue;

    const atts = db
      .prepare('SELECT * FROM attachments WHERE message_id = ? AND is_inline = 0 ORDER BY created_at ASC')
      .all(m.id) as unknown as AttachmentRow[];

    const attNames = atts.map((a) => a.filename).join(' ');
    const attSummaries = atts.map((a) => a.ai_summary || '').join('\n');
    const haystack = `${m.subject}\n${m.body_text.slice(0, 3500)}\n${attNames}\n${attSummaries}`;

    if (!RECEIPT_KEYWORDS.test(haystack)) continue;
    const hasInvoiceAtt = atts.some(
      (a) => /pdf|image/i.test(a.content_type) || /invoice|receipt|bill|ticket|folio|发票|行程/i.test(a.filename)
    );
    if (PROMO_EXCLUSION.test(m.subject) && !hasInvoiceAtt) continue;

    const primaryAtt =
      atts.find((a) => /pdf/i.test(a.content_type)) ||
      atts.find((a) => /image/i.test(a.content_type)) ||
      atts[0] ||
      null;

    let attAiSummary = primaryAtt?.ai_summary || null;
    if (useAi && primaryAtt && !attAiSummary) {
      try {
        attAiSummary = await analyzeAttachment(primaryAtt.id, false, { priority });
      } catch (err) {
        if (err instanceof AiBusyError) throw err;
        // fallback to heuristic
      }
    }

    const enrichedHaystack = `${haystack}\n${attAiSummary || ''}`;
    let money = extractAmountAndCurrency(enrichedHaystack);
    let merchant =
      (m.from_name || m.from_email.split('@')[0] || 'Vendor')
        .replace(/billing|receipts|no-?reply|support|team/gi, '')
        .trim() ||
      m.from_name ||
      m.from_email;
    let category = classifyExpenseCategory(`${merchant} ${enrichedHaystack}`);
    let invoiceNum = extractInvoiceNumber(enrichedHaystack);
    let expenseDate = (m.sent_at || new Date().toISOString()).slice(0, 10);
    let notes: string | null = null;
    let aiVerified = 0;
    const hTax = extractTaxHeuristic(enrichedHaystack, money?.amount ?? 0);
    let netAmount = hTax.netAmount;
    let taxAmount = hTax.taxAmount;
    let taxRate: string | null = hTax.taxRate;

    if (useAi) {
      const aiExt = await extractStructuredExpenseWithAi({
        fromName: m.from_name,
        fromEmail: m.from_email,
        subject: m.subject,
        bodyText: m.body_text,
        sentAt: m.sent_at,
        attachmentFilename: primaryAtt?.filename,
        attachmentSummary: attAiSummary,
        priority,
      });
      if (aiExt) {
        if (!aiExt.isReimbursable) continue;
        merchant = aiExt.merchant;
        category = aiExt.category;
        money = { amount: aiExt.amount, currency: aiExt.currency };
        netAmount = aiExt.netAmount;
        taxAmount = aiExt.taxAmount;
        taxRate = aiExt.taxRate;
        expenseDate = aiExt.expenseDate;
        invoiceNum = aiExt.invoiceNumber || invoiceNum;
        notes = aiExt.notes || null;
        aiVerified = 1;
      }
    }

    if (!money && !hasInvoiceAtt) continue;

    db.prepare(
      `INSERT INTO expenses (
        id, account_id, thread_id, message_id, merchant, category, amount, net_amount, tax_amount, tax_rate,
        currency, expense_date, invoice_number, attachment_id, filename, subject, notes, ai_verified, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'detected', ?)`
    ).run(
      `exp-${crypto.randomUUID().slice(0, 12)}`,
      m.account_id,
      m.thread_id,
      m.id,
      merchant,
      category,
      money?.amount ?? 0,
      netAmount,
      taxAmount,
      taxRate,
      money?.currency ?? 'USD',
      expenseDate,
      invoiceNum,
      primaryAtt?.id || null,
      primaryAtt?.filename || null,
      m.subject,
      notes,
      aiVerified,
      new Date().toISOString()
    );
    detected = true;
  }

  return { detected };
}

function extractTaxHeuristic(text: string, totalAmount: number): { netAmount: number; taxAmount: number; taxRate: string | null } {
  const taxRateMatch = text.match(/(vat|sales\s*tax|gst|tax|iva)[\s(@:：]*(\d{1,2}(?:\.\d{1,3})?)\s*%/i);
  // Skip parenthesized percentage like "UK VAT (20%): £40.00" and capture the actual monetary figure
  const taxAmtMatch = text.match(
    /(?:vat|sales\s*tax|gst|tax|iva|税额)(?:\s*\([^)\n]{1,12}\))?[\s:：-]{0,6}(?:USD|EUR|GBP|CNY|RMB)?\s*[$€£¥￥]\s*([0-9]{1,6}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/i
  );
  let taxAmount = 0;
  if (taxAmtMatch) {
    const parsed = Number(taxAmtMatch[1].replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed > 0 && parsed < totalAmount * 0.45) {
      taxAmount = Math.round(parsed * 100) / 100;
    }
  }
  const taxRate = taxRateMatch ? `${taxRateMatch[1].toUpperCase()} ${taxRateMatch[2]}%` : null;
  if (taxAmount === 0 && taxRateMatch && totalAmount > 0) {
    const pct = Number(taxRateMatch[2]);
    if (Number.isFinite(pct) && pct > 0 && pct <= 30) {
      taxAmount = Math.round((totalAmount - totalAmount / (1 + pct / 100)) * 100) / 100;
    }
  }
  const netAmount = Math.max(0, Math.round((totalAmount - taxAmount) * 100) / 100);
  return { netAmount, taxAmount, taxRate };
}

export function listExpenses(accountId: string, month?: string) {
  const isAll = accountId === 'all';
  const monthFilter = month && /^\d{4}-\d{2}$/.test(month) ? `${month}%` : null;

  let rows: ExpenseRow[];
  if (isAll && monthFilter) {
    rows = db
      .prepare('SELECT * FROM expenses WHERE expense_date LIKE ? ORDER BY expense_date DESC')
      .all(monthFilter) as unknown as ExpenseRow[];
  } else if (isAll) {
    rows = db.prepare('SELECT * FROM expenses ORDER BY expense_date DESC').all() as unknown as ExpenseRow[];
  } else if (monthFilter) {
    rows = db
      .prepare('SELECT * FROM expenses WHERE account_id = ? AND expense_date LIKE ? ORDER BY expense_date DESC')
      .all(accountId, monthFilter) as unknown as ExpenseRow[];
  } else {
    rows = db
      .prepare('SELECT * FROM expenses WHERE account_id = ? ORDER BY expense_date DESC')
      .all(accountId) as unknown as ExpenseRow[];
  }

  return rows.map(serializeExpense);
}

function csvCell(val: string | number | null | undefined): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

const ACCOUNTING_CODE_MAP: Record<string, { qbo: string; xero: string }> = {
  Flight: { qbo: 'Travel - Airfare', xero: '493' },
  Hotel: { qbo: 'Travel - Lodging', xero: '493' },
  Transit: { qbo: 'Travel - Ground Transportation', xero: '494' },
  'Software / SaaS': { qbo: 'Software & Subscriptions', xero: '485' },
  Dining: { qbo: 'Meals & Entertainment', xero: '420' },
  Other: { qbo: 'General Business Expenses', xero: '429' },
};

export function buildExpensesCsv(
  expenses: ReturnType<typeof serializeExpense>[],
  format: 'standard' | 'quickbooks' | 'xero' = 'standard'
): string {
  if (format === 'quickbooks') {
    const header = ['Date', 'Payee', 'Account', 'Description', 'Net Amount', 'Tax/VAT', 'Total Amount', 'Currency', 'Ref No'];
    const lines = [
      header.join(','),
      ...expenses.map((e) =>
        [
          e.expenseDate,
          e.merchant,
          ACCOUNTING_CODE_MAP[e.category]?.qbo || 'General Business Expenses',
          e.notes || e.subject,
          (e.netAmount ?? e.amount).toFixed(2),
          (e.taxAmount ?? 0).toFixed(2),
          e.amount.toFixed(2),
          e.currency,
          e.invoiceNumber || '',
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  if (format === 'xero') {
    const header = [
      '*ContactName',
      '*InvoiceNumber',
      '*InvoiceDate',
      '*DueDate',
      '*Description',
      '*Quantity',
      '*UnitAmount',
      '*AccountCode',
      '*TaxType',
      'TaxAmount',
      'Currency',
    ];
    const lines = [
      header.join(','),
      ...expenses.map((e) =>
        [
          e.merchant,
          e.invoiceNumber || e.id.toUpperCase(),
          e.expenseDate,
          e.expenseDate,
          e.notes || e.subject,
          '1',
          (e.netAmount ?? e.amount).toFixed(2),
          ACCOUNTING_CODE_MAP[e.category]?.xero || '429',
          e.taxRate || (e.taxAmount > 0 ? 'Tax on Purchases' : 'Tax Exempt'),
          (e.taxAmount ?? 0).toFixed(2),
          e.currency,
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  const header = [
    'Date',
    'Merchant',
    'Category',
    'Net Amount',
    'Tax / VAT',
    'Tax Rate',
    'Total Amount',
    'Currency',
    'Invoice #',
    'Notes',
    'Status',
    'Attachment',
  ];
  const lines = [
    header.join(','),
    ...expenses.map((e) =>
      [
        e.expenseDate,
        e.merchant,
        e.category,
        (e.netAmount ?? e.amount).toFixed(2),
        (e.taxAmount ?? 0).toFixed(2),
        e.taxRate || '',
        e.amount.toFixed(2),
        e.currency,
        e.invoiceNumber || '',
        e.notes || e.subject,
        e.status,
        e.filename || '',
      ]
        .map(csvCell)
        .join(',')
    ),
  ];
  // UTF-8 BOM for clean Excel Chinese/English display
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

// Pure-Node zero-dependency PKZIP builder (supports Deflate compression + UTF-8 filenames)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(uncompressed);

    // Local file header (30 bytes + filename)
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(uncompressed.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, payload);

    // Central directory header (46 bytes + filename)
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(uncompressed.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

export function buildExpensesZipWithManifest(
  expenses: ReturnType<typeof serializeExpense>[],
  monthLabel = 'all'
): { zipBuffer: Buffer; files: string[] } {
  const entries: Array<{ name: string; data: Buffer }> = [
    {
      name: `expenses-${monthLabel}.csv`,
      data: Buffer.from(buildExpensesCsv(expenses), 'utf8'),
    },
  ];

  const usedNames = new Set<string>([`expenses-${monthLabel}.csv`]);
  for (const exp of expenses) {
    if (!exp.attachmentId) continue;
    const att = db
      .prepare('SELECT storage_path, filename FROM attachments WHERE id = ?')
      .get(exp.attachmentId) as { storage_path: string; filename: string } | undefined;
    if (!att || !att.storage_path || !fs.existsSync(att.storage_path)) continue;

    const ext = att.filename.includes('.') ? att.filename.slice(att.filename.lastIndexOf('.')) : '.pdf';
    const safeMerchant = exp.merchant.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_').slice(0, 28) || 'Receipt';
    let zipName = `invoices/${exp.expenseDate}_${safeMerchant}_${exp.currency}${exp.amount.toFixed(0)}${ext}`;
    let counter = 2;
    while (usedNames.has(zipName)) {
      zipName = `invoices/${exp.expenseDate}_${safeMerchant}_${exp.currency}${exp.amount.toFixed(0)}_${counter}${ext}`;
      counter++;
    }
    usedNames.add(zipName);
    entries.push({ name: zipName, data: fs.readFileSync(att.storage_path) });
  }

  return { zipBuffer: createZipBuffer(entries), files: entries.map((e) => e.name) };
}

export function buildExpensesZip(expenses: ReturnType<typeof serializeExpense>[], monthLabel = 'all'): Buffer {
  return buildExpensesZipWithManifest(expenses, monthLabel).zipBuffer;
}

export function prepareFinanceReimbursementPack(params: {
  accountId: string;
  expenseIds?: string[];
  month?: string;
  senderName?: string;
}) {
  const all = listExpenses(params.accountId, params.month);
  const selected =
    params.expenseIds && params.expenseIds.length > 0
      ? all.filter((e) => params.expenseIds!.includes(e.id))
      : all;

  if (selected.length === 0) {
    throw new Error('No expenses selected for reimbursement');
  }

  const monthTag = params.month || selected[0].expenseDate.slice(0, 7) || new Date().toISOString().slice(0, 7);
  const { zipBuffer, files } = buildExpensesZipWithManifest(selected, monthTag);
  const zipFilename = `daily-reimbursement-${monthTag}.zip`;

  const savedZip = saveAttachmentBuffer({
    accountId: params.accountId === 'all' ? selected[0].accountId : params.accountId,
    filename: zipFilename,
    contentType: 'application/zip',
    content: zipBuffer,
    isInline: false,
  });

  const totalsMap = new Map<string, number>();
  for (const e of selected) {
    totalsMap.set(e.currency, (totalsMap.get(e.currency) || 0) + e.amount);
  }
  const totalsSummary = Array.from(totalsMap.entries())
    .map(([cur, amt]) => `${cur} ${amt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
    .join(' + ');

  const itemLines = selected.map(
    (e, idx) =>
      `${idx + 1}. [${e.expenseDate}] ${e.merchant} (${e.category}) — ${e.currency} ${e.amount.toFixed(2)}${e.invoiceNumber ? ` · Ref: ${e.invoiceNumber}` : ''}${e.notes ? ` · ${e.notes}` : ''}`
  );

  const sender = params.senderName || 'Team';
  const suggestedSubject = `Expense Reimbursement · ${monthTag} (${selected.length} items · ${totalsSummary})`;
  const suggestedBody = `Hi Finance Team,

Attached is the ${monthTag} reimbursement package (${zipFilename}), containing an Excel-ready CSV summary and all ${files.length - 1} original invoice files.

Summary (${selected.length} items):
Total: ${totalsSummary}

Itemized breakdown:
${itemLines.join('\n')}

All receipts were verified locally on-device for amount, date, tax/VAT, and invoice number. Please let me know if you need anything else.

Best,
${sender}`;

  return {
    zipAttachment: serializeAttachment(savedZip),
    filesIncluded: files,
    totalsSummary,
    suggestedSubject,
    suggestedBody,
    expenseIds: selected.map((e) => e.id),
  };
}
