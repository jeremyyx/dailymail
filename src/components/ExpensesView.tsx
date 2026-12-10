import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Paperclip,
  Receipt,
  RefreshCw,
  ScanLine,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { ExpenseItem, MailAttachment } from '../types';

interface Props {
  accountId: string | null;
  undoSendSeconds: number;
  onOpenThread: (threadId: string) => void;
  onQueuedSend: (scheduledId: string, recipientLabel: string, isScheduledLater: boolean) => void;
  onToast: (msg: string) => void;
}

const CATEGORY_PILL: Record<string, string> = {
  Flight: 'pill-blue',
  Hotel: 'pill-purple',
  Transit: 'pill-teal',
  'Software / SaaS': 'pill-green',
  Dining: 'pill-orange',
  Other: 'pill-neutral',
};

const OVERSEAS_FINANCE_TARGETS = [
  { id: 'expensify', label: 'Expensify', email: 'receipts@expensify.com', hint: 'Auto-SmartScans attached receipts into your Expensify inbox' },
  { id: 'ramp', label: 'Ramp', email: 'receipts@ramp.com', hint: 'Matches receipts & VAT automatically to Ramp card transactions' },
  { id: 'brex', label: 'Brex', email: 'receipts@brex.com', hint: 'Auto-attaches invoices & receipts to your Brex expenses' },
  { id: 'quickbooks', label: 'QuickBooks', email: 'receipts@quickbooks.com', hint: 'Forwards into QuickBooks Online Receipts + QBO CSV format' },
  { id: 'xero', label: 'Xero', email: 'bills@xero.com', hint: 'Files into Xero Draft Bills with Tax/VAT line splits' },
  { id: 'finance', label: 'Company Finance', email: 'finance@company.com', hint: 'Send full CSV + original invoices ZIP pack to Finance' },
] as const;

export const ExpensesView: React.FC<Props> = ({
  accountId,
  undoSendSeconds,
  onOpenThread,
  onQueuedSend,
  onToast,
}) => {
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [csvFormat, setCsvFormat] = useState<'standard' | 'quickbooks' | 'xero'>('standard');

  // Send-to-Finance modal state
  const [financeOpen, setFinanceOpen] = useState(false);
  const [preparingPack, setPreparingPack] = useState(false);
  const [sendingFinance, setSendingFinance] = useState(false);
  const [financePresetId, setFinancePresetId] = useState<string>('expensify');
  const [financeTo, setFinanceTo] = useState('receipts@expensify.com');
  const [financeSubject, setFinanceSubject] = useState('');
  const [financeBody, setFinanceBody] = useState('');
  const [financeZip, setFinanceZip] = useState<MailAttachment | null>(null);
  const [financeFiles, setFinanceFiles] = useState<string[]>([]);
  const [financeExpenseIds, setFinanceExpenseIds] = useState<string[]>([]);

  const loadExpenses = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const res = await api.getExpenses(accountId, selectedMonth || undefined);
      setExpenses(res.expenses);
      setSelectedIds(new Set(res.expenses.filter((e) => e.status !== 'submitted').map((e) => e.id)));
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [accountId, selectedMonth]);

  useEffect(() => {
    void loadExpenses();
  }, [loadExpenses]);

  const handleScan = async (useAi = true) => {
    if (!accountId) return;
    setScanning(true);
    try {
      const res = await api.scanExpenses(accountId, useAi);
      const filtered = selectedMonth
        ? res.expenses.filter((e) => e.expenseDate.startsWith(selectedMonth))
        : res.expenses;
      setExpenses(filtered);
      setSelectedIds(new Set(filtered.filter((e) => e.status !== 'submitted').map((e) => e.id)));
      onToast(
        useAi
          ? `Local AI scanned ${res.scanned} emails & analyzed ${res.aiAnalyzed || 0} PDF/image invoices (${filtered.length} reimbursable)`
          : `Scanned ${res.scanned} emails — ${filtered.length} receipts ready`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Expense scan failed');
    } finally {
      setScanning(false);
    }
  };

  const handleOpenFinanceModal = async () => {
    if (!accountId || expenses.length === 0) return;
    const ids = selectedIds.size > 0 ? Array.from(selectedIds) : expenses.map((e) => e.id);
    setPreparingPack(true);
    try {
      const pack = await api.prepareFinancePack({
        accountId,
        expenseIds: ids,
        month: selectedMonth || undefined,
      });
      setFinanceZip(pack.zipAttachment);
      setFinanceFiles(pack.filesIncluded);
      setFinanceSubject(pack.suggestedSubject);
      setFinanceBody(pack.suggestedBody);
      setFinanceExpenseIds(pack.expenseIds);
      setFinanceOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not prepare reimbursement pack');
    } finally {
      setPreparingPack(false);
    }
  };

  const handleSendToFinance = async () => {
    if (!accountId || !financeTo.trim() || !financeZip) return;
    setSendingFinance(true);
    try {
      const targetAccountId = accountId === 'all' ? expenses[0]?.accountId || accountId : accountId;
      const res = await api.queueSend({
        accountId: targetAccountId,
        to: [{ name: 'Finance Team', email: financeTo.trim() }],
        subject: financeSubject.trim(),
        bodyText: financeBody.trim(),
        attachmentIds: [financeZip.id],
        undoSeconds: undoSendSeconds,
      });
      await api.markExpensesSubmitted(financeExpenseIds);
      setExpenses((prev) =>
        prev.map((e) => (financeExpenseIds.includes(e.id) ? { ...e, status: 'submitted' } : e))
      );
      setSelectedIds(new Set());
      setFinanceOpen(false);
      onQueuedSend(res.scheduled.id, financeTo.trim(), false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not send reimbursement email');
    } finally {
      setSendingFinance(false);
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteExpense(id);
    setExpenses((prev) => prev.filter((e) => e.id !== id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    onToast('Removed item from reimbursement list');
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const activeForTotals = useMemo(() => {
    if (selectedIds.size === 0) return expenses;
    return expenses.filter((e) => selectedIds.has(e.id));
  }, [expenses, selectedIds]);

  const totalsByCurrency = useMemo(() => {
    const map = new Map<string, { total: number; tax: number }>();
    for (const e of activeForTotals) {
      const prev = map.get(e.currency) || { total: 0, tax: 0 };
      map.set(e.currency, {
        total: prev.total + e.amount,
        tax: prev.tax + (e.taxAmount || 0),
      });
    }
    return Array.from(map.entries());
  }, [activeForTotals]);

  const attachmentCount = expenses.filter((e) => Boolean(e.attachmentId)).length;
  const aiVerifiedCount = expenses.filter((e) => e.aiVerified).length;
  const csvUrl = `/api/expenses/export.csv?accountId=${encodeURIComponent(accountId || 'all')}&format=${csvFormat}${selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : ''}`;
  const zipUrl = `/api/expenses/export.zip?accountId=${encodeURIComponent(accountId || 'all')}${selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : ''}`;

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '28px 34px 48px 34px', background: 'var(--fill-bg)' }}>
      <div style={{ maxWidth: 1000, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h1 style={{ fontSize: 24, lineHeight: '30px', fontWeight: 670, letterSpacing: '-0.028em', margin: 0 }}>
              Expenses &amp; invoices
            </h1>
            <p style={{ font: 'var(--Body2)', color: 'var(--text-secondary)', margin: '4px 0 0 0' }}>
              Local Tiiny OCR &amp; Vision read scanned PDFs, receipt photos, DOCX &amp; XLSX invoices with automatic USD/EUR/GBP Tax/VAT splits.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="month"
              className="input input-compact"
              style={{ width: 146 }}
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              title="Filter by month"
            />
            {selectedMonth && (
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelectedMonth('')}>
                All months
              </button>
            )}
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => void handleScan(true)}
              disabled={scanning}
            >
              {scanning ? (
                <RefreshCw size={13} className="spin" />
              ) : (
                <ScanLine size={13} style={{ color: 'var(--icon-primary)' }} />
              )}
              <span>{scanning ? 'AI reading PDFs & photos…' : 'AI Scan Inbox'}</span>
            </button>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <select
                className="input input-compact"
                style={{ width: 122, height: 30, fontSize: 12 }}
                value={csvFormat}
                onChange={(e) => setCsvFormat(e.target.value as 'standard' | 'quickbooks' | 'xero')}
                title="Accounting CSV format"
              >
                <option value="standard">Standard CSV</option>
                <option value="quickbooks">QuickBooks</option>
                <option value="xero">Xero Bills</option>
              </select>
              <a href={csvUrl} download className="btn btn-secondary btn-sm" style={{ textDecoration: 'none' }}>
                <FileSpreadsheet size={13} />
                <span>Export CSV</span>
              </a>
            </div>
            <a href={zipUrl} download className="btn btn-secondary btn-sm" style={{ textDecoration: 'none' }}>
              <Archive size={13} />
              <span>ZIP</span>
            </a>
            <button
              type="button"
              className="btn btn-solid btn-sm"
              disabled={expenses.length === 0 || preparingPack}
              onClick={handleOpenFinanceModal}
            >
              <Send size={13} />
              <span>{preparingPack ? 'Packing…' : 'Forward / Finance'}</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
          <div
            style={{
              background: 'var(--fill-container)',
              border: '1px solid var(--border-default)',
              boxShadow: 'var(--shadow-card)',
              borderRadius: 'var(--radius-12)',
              padding: '14px 16px',
            }}
          >
            <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Reimbursable receipts</div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 4 }}>
              <span className="tabular-nums" style={{ font: 'var(--Heading2)' }}>{expenses.length}</span>
              {aiVerifiedCount > 0 && (
                <span className="pill pill-blue">{aiVerifiedCount} AI verified</span>
              )}
            </div>
          </div>

          <div
            style={{
              background: 'var(--fill-container)',
              border: '1px solid var(--border-default)',
              boxShadow: 'var(--shadow-card)',
              borderRadius: 'var(--radius-12)',
              padding: '14px 16px',
            }}
          >
            <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
              {selectedIds.size > 0 && selectedIds.size < expenses.length
                ? `Selected spend (${selectedIds.size})`
                : 'Total reimbursable spend'}
            </div>
            <div className="tabular-nums" style={{ font: 'var(--Heading3)', marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
              {totalsByCurrency.length === 0 ? (
                <span>0.00</span>
              ) : (
                totalsByCurrency.map(([cur, agg]) => (
                  <span key={cur} style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                    <span>
                      {cur} {agg.total.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                    {agg.tax > 0 && (
                      <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-tertiary)' }}>
                        incl. {cur} {agg.tax.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Tax/VAT
                      </span>
                    )}
                  </span>
                ))
              )}
            </div>
          </div>

          <div
            style={{
              background: 'var(--fill-container)',
              border: '1px solid var(--border-default)',
              boxShadow: 'var(--shadow-card)',
              borderRadius: 'var(--radius-12)',
              padding: '14px 16px',
            }}
          >
            <div style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Original invoices attached</div>
            <div className="tabular-nums" style={{ font: 'var(--Heading2)', marginTop: 4 }}>{attachmentCount}</div>
          </div>
        </div>

        {/* Table / Empty state */}
        {loading && expenses.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="tiiny-skeleton" style={{ height: 48, borderRadius: 'var(--radius-12)' }} />
            ))}
          </div>
        ) : expenses.length === 0 ? (
          <div
            style={{
              background: 'var(--fill-container)',
              border: '1px solid var(--border-default)',
              boxShadow: 'var(--shadow-card)',
              borderRadius: 'var(--radius-12)',
              padding: '44px 24px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <Receipt size={28} strokeWidth={1.5} style={{ color: 'var(--icon-secondary)' }} />
            <div style={{ font: 'var(--Title2-Emphasized)' }}>No receipts collected yet</div>
            <div style={{ font: 'var(--Body2)', color: 'var(--text-secondary)', maxWidth: 460 }}>
              Click <strong>AI Scan Inbox</strong> to read flight PDFs, hotel folio photos (via Local Vision), ride receipts &amp; SaaS bills — while automatically ignoring promotional spam.
            </div>
            <button type="button" className="btn btn-solid btn-sm" onClick={() => void handleScan(true)} disabled={scanning}>
              {scanning ? <RefreshCw size={13} className="spin" /> : <ScanLine size={13} />}
              <span>{scanning ? 'AI reading PDFs & photos…' : 'AI Scan Inbox for Receipts'}</span>
            </button>
          </div>
        ) : (
          <div
            style={{
              background: 'var(--fill-container)',
              border: '1px solid var(--border-default)',
              boxShadow: 'var(--shadow-card)',
              borderRadius: 'var(--radius-12)',
              overflow: 'hidden',
            }}
          >
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', font: 'var(--Body2)' }}>
                <thead>
                  <tr style={{ background: 'var(--fill-bg)', borderBottom: '1px solid var(--border-subtle)', textAlign: 'left' }}>
                    <th style={{ padding: '10px 12px', width: 34 }}>
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedIds.size === expenses.length) setSelectedIds(new Set());
                          else setSelectedIds(new Set(expenses.map((e) => e.id)));
                        }}
                        aria-label="Select all expenses"
                        style={{
                          width: 16,
                          height: 16,
                          borderRadius: 'var(--radius-4)',
                          border: selectedIds.size === expenses.length ? 'none' : '1px solid var(--border-default)',
                          background: selectedIds.size === expenses.length ? 'var(--fill-control-selected)' : 'transparent',
                          color: 'var(--icon-primary-inverse)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        {selectedIds.size === expenses.length && <Check size={11} strokeWidth={2.5} />}
                      </button>
                    </th>
                    <th style={{ padding: '10px 12px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Date</th>
                    <th style={{ padding: '10px 12px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Merchant &amp; Details</th>
                    <th style={{ padding: '10px 12px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Category</th>
                    <th style={{ padding: '10px 12px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', textAlign: 'right' }}>Tax / VAT</th>
                    <th style={{ padding: '10px 12px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', textAlign: 'right' }}>Total</th>
                    <th style={{ padding: '10px 12px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Invoice File</th>
                    <th style={{ padding: '10px 12px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {expenses.map((exp) => {
                    const checked = selectedIds.has(exp.id);
                    return (
                      <tr key={exp.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                        <td style={{ padding: '10px 12px' }}>
                          <button
                            type="button"
                            onClick={() => toggleSelect(exp.id)}
                            aria-label={`Select ${exp.merchant}`}
                            style={{
                              width: 16,
                              height: 16,
                              borderRadius: 'var(--radius-4)',
                              border: checked ? 'none' : '1px solid var(--border-default)',
                              background: checked ? 'var(--fill-control-selected)' : 'transparent',
                              color: 'var(--icon-primary-inverse)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              padding: 0,
                            }}
                          >
                            {checked && <Check size={11} strokeWidth={2.5} />}
                          </button>
                        </td>
                        <td className="tabular-nums" style={{ padding: '10px 12px', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                          {exp.expenseDate}
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{exp.merchant}</span>
                            {exp.aiVerified && (
                              <span className="pill pill-blue" style={{ height: 18, fontSize: 10 }}>
                                <Check size={9} strokeWidth={2.5} /> AI
                              </span>
                            )}
                            {exp.status === 'submitted' && (
                              <span className="pill pill-green" style={{ height: 18, fontSize: 10 }}>
                                <CheckCircle2 size={9} /> Submitted
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              font: 'var(--Label-regular)',
                              color: 'var(--text-tertiary)',
                              maxWidth: 230,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {exp.invoiceNumber ? `#${exp.invoiceNumber} · ` : ''}
                            {exp.notes || exp.subject}
                          </div>
                        </td>
                        <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>
                          <span className={`pill ${CATEGORY_PILL[exp.category] || 'pill-neutral'}`}>{exp.category}</span>
                        </td>
                        <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--text-secondary)', fontSize: 12 }}>
                          {exp.taxAmount && exp.taxAmount > 0 ? (
                            <div>
                              <div>
                                {exp.currency} {exp.taxAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </div>
                              {exp.taxRate && (
                                <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>{exp.taxRate}</div>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--text-tertiary)' }}>—</span>
                          )}
                        </td>
                        <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 600 }}>
                          {exp.currency} {exp.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          {exp.downloadUrl ? (
                            <a
                              href={`${exp.downloadUrl}?download=1`}
                              download={exp.filename || undefined}
                              className="btn btn-outline btn-xs"
                              style={{ textDecoration: 'none', height: 24 }}
                            >
                              <Paperclip size={11} />
                              <span style={{ maxWidth: 115, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {exp.filename || 'Invoice'}
                              </span>
                              <Download size={10} />
                            </a>
                          ) : (
                            <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>Email receipt</span>
                          )}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 26, height: 26 }}
                              onClick={() => onOpenThread(exp.threadId)}
                              title="Open source email"
                            >
                              <ExternalLink size={13} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ width: 26, height: 26 }}
                              onClick={() => void handleDelete(exp.id)}
                              title="Remove expense"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Send Reimbursement Pack to Finance Modal */}
      {financeOpen && (
        <div
          className="modal-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setFinanceOpen(false);
          }}
        >
          <div className="modal-panel" style={{ maxWidth: 640 }}>
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Receipt size={16} />
                <span style={{ font: 'var(--Title2-Emphasized)' }}>Send reimbursement pack to Finance</span>
              </div>
              <button className="icon-btn" onClick={() => setFinanceOpen(false)} aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto' }}>
              {/* 1-Click Overseas Finance & Expense Tool Presets */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>
                  Quick-forward to overseas expense / accounting tool
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {OVERSEAS_FINANCE_TARGETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`chip-btn ${financePresetId === preset.id ? 'emphasis' : ''}`}
                      onClick={() => {
                        setFinancePresetId(preset.id);
                        setFinanceTo(preset.email);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                  {OVERSEAS_FINANCE_TARGETS.find((p) => p.id === financePresetId)?.hint}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', width: 52 }}>To</span>
                <input
                  className="input input-compact"
                  value={financeTo}
                  onChange={(e) => setFinanceTo(e.target.value)}
                  placeholder="finance@company.com"
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', width: 52 }}>Subject</span>
                <input
                  className="input input-compact"
                  value={financeSubject}
                  onChange={(e) => setFinanceSubject(e.target.value)}
                />
              </div>

              <textarea
                className="textarea"
                rows={9}
                value={financeBody}
                onChange={(e) => setFinanceBody(e.target.value)}
              />

              {/* Attached ZIP Manifest Card */}
              {financeZip && (
                <div
                  style={{
                    background: 'var(--fill-bg)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-12)',
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, font: 'var(--Label-Emphasized)' }}>
                      <Archive size={13} style={{ color: 'var(--state-info)' }} />
                      <span>{financeZip.filename}</span>
                      <span className="pill pill-blue" style={{ height: 18, fontSize: 10 }}>
                        {financeFiles.length} files · {Math.max(1, Math.round(financeZip.size / 1024))} KB
                      </span>
                    </span>
                    {financeZip.downloadUrl && (
                      <a
                        href={`${financeZip.downloadUrl}?download=1`}
                        download={financeZip.filename}
                        className="btn btn-ghost btn-xs"
                        style={{ textDecoration: 'none' }}
                      >
                        <Download size={11} /> Download copy
                      </a>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {financeFiles.map((fname) => (
                      <span
                        key={fname}
                        style={{
                          font: 'var(--Label-regular)',
                          fontFamily: 'var(--font-family-code)',
                          fontSize: 11,
                          padding: '2px 7px',
                          borderRadius: 'var(--radius-6)',
                          background: 'var(--fill-input)',
                          border: '1px solid var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {fname}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setFinanceOpen(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-solid btn-sm"
                  disabled={sendingFinance || !financeTo.trim()}
                  onClick={handleSendToFinance}
                >
                  <Send size={13} />
                  <span>{sendingFinance ? 'Sending…' : 'Send to Finance'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
