import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Paperclip,
  Receipt,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import type { ExpenseItem } from '../types';

interface Props {
  accountId: string | null;
  onOpenThread: (threadId: string) => void;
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

export const ExpensesView: React.FC<Props> = ({ accountId, onOpenThread, onToast }) => {
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState<string>('');

  const loadExpenses = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const res = await api.getExpenses(accountId, selectedMonth || undefined);
      setExpenses(res.expenses);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [accountId, selectedMonth]);

  useEffect(() => {
    void loadExpenses();
  }, [loadExpenses]);

  const handleScan = async () => {
    if (!accountId) return;
    setScanning(true);
    try {
      const res = await api.scanExpenses(accountId);
      setExpenses(
        selectedMonth ? res.expenses.filter((e) => e.expenseDate.startsWith(selectedMonth)) : res.expenses
      );
      onToast(
        res.detected > 0
          ? `Found ${res.detected} new receipt${res.detected === 1 ? '' : 's'} across ${res.scanned} emails`
          : `Scanned ${res.scanned} emails — receipts are up to date`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Expense scan failed');
    } finally {
      setScanning(false);
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteExpense(id);
    setExpenses((prev) => prev.filter((e) => e.id !== id));
    onToast('Removed item from reimbursement list');
  };

  const totalsByCurrency = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of expenses) {
      map.set(e.currency, (map.get(e.currency) || 0) + e.amount);
    }
    return Array.from(map.entries());
  }, [expenses]);

  const attachmentCount = expenses.filter((e) => Boolean(e.attachmentId)).length;
  const csvUrl = `/api/expenses/export.csv?accountId=${encodeURIComponent(accountId || 'all')}${selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : ''}`;
  const zipUrl = `/api/expenses/export.zip?accountId=${encodeURIComponent(accountId || 'all')}${selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : ''}`;

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '28px 32px' }}>
      <div style={{ maxWidth: 960, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h1 style={{ font: 'var(--Heading2)', margin: 0 }}>Expenses &amp; invoices</h1>
            <p style={{ font: 'var(--Body2)', color: 'var(--text-secondary)', margin: '4px 0 0 0' }}>
              Auto-aggregated flights, hotels, transit, and SaaS receipts ready for month-end reimbursement.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="month"
              className="input input-compact"
              style={{ width: 150 }}
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              title="Filter by month"
            />
            {selectedMonth && (
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelectedMonth('')}>
                All months
              </button>
            )}
            <button type="button" className="btn btn-outline btn-sm" onClick={handleScan} disabled={scanning}>
              <RefreshCw size={13} className={scanning ? 'spin' : ''} />
              <span>{scanning ? 'Scanning…' : 'Scan inbox'}</span>
            </button>
            <a href={csvUrl} download className="btn btn-secondary btn-sm" style={{ textDecoration: 'none' }}>
              <FileSpreadsheet size={13} />
              <span>Export CSV</span>
            </a>
            <a href={zipUrl} download className="btn btn-solid btn-sm" style={{ textDecoration: 'none' }}>
              <Archive size={13} />
              <span>Download ZIP</span>
            </a>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
          <div
            style={{
              background: 'var(--fill-bg)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-16)',
              padding: 16,
            }}
          >
            <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>Receipts detected</div>
            <div style={{ font: 'var(--Heading2)', marginTop: 4 }}>{expenses.length}</div>
          </div>

          <div
            style={{
              background: 'var(--fill-bg)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-16)',
              padding: 16,
            }}
          >
            <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>Total spend</div>
            <div style={{ font: 'var(--Heading3)', marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
              {totalsByCurrency.length === 0 ? (
                <span>0.00</span>
              ) : (
                totalsByCurrency.map(([cur, sum]) => (
                  <span key={cur}>
                    {cur} {sum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                ))
              )}
            </div>
          </div>

          <div
            style={{
              background: 'var(--fill-bg)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-16)',
              padding: 16,
            }}
          >
            <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>Invoice files attached</div>
            <div style={{ font: 'var(--Heading2)', marginTop: 4 }}>{attachmentCount}</div>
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
              background: 'var(--fill-bg)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-16)',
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
            <div style={{ font: 'var(--Body2)', color: 'var(--text-secondary)', maxWidth: 420 }}>
              Click <strong>Scan inbox</strong> to automatically extract flights, hotels, ride receipts, SaaS bills, and PDF invoices into a one-click reimbursement pack.
            </div>
            <button type="button" className="btn btn-solid btn-sm" onClick={handleScan} disabled={scanning}>
              <RefreshCw size={13} className={scanning ? 'spin' : ''} />
              <span>{scanning ? 'Scanning…' : 'Scan inbox for receipts'}</span>
            </button>
          </div>
        ) : (
          <div
            style={{
              background: 'var(--fill-control-surface)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-16)',
              overflow: 'hidden',
            }}
          >
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', font: 'var(--Body2)' }}>
                <thead>
                  <tr style={{ background: 'var(--fill-bg)', borderBottom: '1px solid var(--border-subtle)', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Date</th>
                    <th style={{ padding: '10px 14px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Merchant</th>
                    <th style={{ padding: '10px 14px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Category</th>
                    <th style={{ padding: '10px 14px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', textAlign: 'right' }}>Amount</th>
                    <th style={{ padding: '10px 14px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)' }}>Attachment</th>
                    <th style={{ padding: '10px 14px', font: 'var(--Label-Emphasized)', color: 'var(--text-tertiary)', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {expenses.map((exp) => (
                    <tr key={exp.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td style={{ padding: '10px 14px', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                        {exp.expenseDate}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{exp.merchant}</div>
                        <div style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {exp.subject}
                        </div>
                      </td>
                      <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                        <span className={`pill ${CATEGORY_PILL[exp.category] || 'pill-neutral'}`}>{exp.category}</span>
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 600 }}>
                        {exp.currency} {exp.amount.toFixed(2)}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {exp.downloadUrl ? (
                          <a
                            href={`${exp.downloadUrl}?download=1`}
                            download={exp.filename || undefined}
                            className="btn btn-outline btn-xs"
                            style={{ textDecoration: 'none', height: 24 }}
                          >
                            <Paperclip size={11} />
                            <span style={{ maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {exp.filename || 'Invoice'}
                            </span>
                            <Download size={10} />
                          </a>
                        ) : (
                          <span style={{ font: 'var(--Label-regular)', color: 'var(--text-tertiary)' }}>Email receipt</span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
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
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
