import { db, safeJsonParse, type AccountRow, type ProfileRow, type ScheduledSendRow } from './db.ts';
import { sendEmailMessage, syncMailAccount } from './mailService.ts';
import { organizeAccountThreads, processPendingProactiveAi } from './aiEngine.ts';
import {
  notifyRealtimeOtpForNewThreads,
  pollTelegramBotCommands,
  processScheduledNotifications,
} from './notificationService.ts';

let dispatchBusy = false;
let autoSyncBusy = false;
let proactiveRetryBusy = false;
let lastAutoSyncAt = 0;

export async function processDueScheduledSends(): Promise<number> {
  if (dispatchBusy) return 0;
  dispatchBusy = true;
  let dispatched = 0;

  try {
    const nowIso = new Date().toISOString();
    const due = db
      .prepare("SELECT * FROM scheduled_sends WHERE status = 'pending' AND send_at <= ? ORDER BY send_at ASC LIMIT 10")
      .all(nowIso) as unknown as ScheduledSendRow[];

    for (const job of due) {
      // Optimistically lock row
      const claimed = db
        .prepare("UPDATE scheduled_sends SET status = 'sending' WHERE id = ? AND status = 'pending'")
        .run(job.id);
      if (claimed.changes === 0) continue;

      try {
        await sendEmailMessage({
          accountId: job.account_id,
          to: safeJsonParse<Array<{ name?: string; email: string }>>(job.to_json, []),
          cc: safeJsonParse<Array<{ name?: string; email: string }>>(job.cc_json, []),
          bcc: safeJsonParse<Array<{ name?: string; email: string }>>(job.bcc_json, []),
          subject: job.subject,
          bodyText: job.body_text,
          bodyHtml: job.body_html,
          threadId: job.thread_id,
          inReplyTo: job.in_reply_to,
          attachmentIds: safeJsonParse<string[]>(job.attachment_ids_json, []),
          remindIfNoReplyDays: job.remind_if_no_reply_days,
        });
        db.prepare("UPDATE scheduled_sends SET status = 'sent', error = NULL WHERE id = ?").run(job.id);
        dispatched += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        db.prepare("UPDATE scheduled_sends SET status = 'failed', error = ? WHERE id = ?").run(msg, job.id);
        console.error(`[Scheduled send failed: ${job.id}]`, msg);
      }
    }
  } finally {
    dispatchBusy = false;
  }

  return dispatched;
}

export function processDueSnoozesAndReminders(): { unsnoozed: number; reminders: number } {
  const nowIso = new Date().toISOString();

  // Wake up snoozed threads
  const dueSnoozed = db
    .prepare(
      'SELECT id, account_id FROM threads WHERE snoozed_until IS NOT NULL AND snoozed_until <= ? AND is_trashed = 0 AND is_spam = 0'
    )
    .all(nowIso) as unknown as Array<{ id: string; account_id: string }>;

  const touchedAccounts = new Set<string>();
  for (const row of dueSnoozed) {
    db.prepare(`
      UPDATE threads
      SET snoozed_until = NULL,
          is_archived = 0,
          is_unread = 1,
          ai_category = 'priority',
          ai_urgency = 'high',
          last_message_at = ?
      WHERE id = ?
    `).run(nowIso, row.id);
    touchedAccounts.add(row.account_id);
  }

  // Escalate follow-up reminders when no reply arrived
  const dueReminders = db
    .prepare(
      "SELECT id, account_id FROM threads WHERE remind_if_no_reply_at IS NOT NULL AND remind_if_no_reply_at <= ? AND is_archived = 0 AND is_outside_synced_outlook_folders = 0 AND is_trashed = 0 AND ai_category = 'waiting'"
    )
    .all(nowIso) as unknown as Array<{ id: string; account_id: string }>;

  for (const row of dueReminders) {
    db.prepare(`
      UPDATE threads
      SET remind_if_no_reply_at = NULL,
          ai_urgency = 'high',
          is_unread = 1
      WHERE id = ?
    `).run(row.id);
    touchedAccounts.add(row.account_id);
  }

  for (const accId of touchedAccounts) {
    db.prepare('DELETE FROM briefings WHERE account_id = ?').run(accId);
  }

  return { unsnoozed: dueSnoozed.length, reminders: dueReminders.length };
}

async function runBackgroundAutoSync(): Promise<void> {
  if (autoSyncBusy || process.env.DISABLE_AUTO_SYNC === '1') return;

  const profile = db.prepare('SELECT * FROM profile WHERE id = ?').get('default') as unknown as ProfileRow | undefined;
  const intervalSec = profile?.auto_sync_interval_sec ?? 90;
  if (intervalSec <= 0) return;
  if (Date.now() - lastAutoSyncAt < intervalSec * 1000) return;

  autoSyncBusy = true;
  lastAutoSyncAt = Date.now();
  try {
    const accounts = db
      .prepare("SELECT * FROM accounts WHERE is_active = 1 AND provider != 'demo' AND sync_status != 'syncing'")
      .all() as unknown as AccountRow[];

    for (const acc of accounts) {
      try {
        const res = await syncMailAccount(acc.id);
        if (res.newThreads.length > 0) {
          void notifyRealtimeOtpForNewThreads(res.newThreads);
          if (profile?.auto_triage_enabled) {
            void organizeAccountThreads(acc.id, false, { proactive: true });
          }
        }
      } catch (err) {
        console.warn(`[Auto-sync skipped for ${acc.email}]`, err instanceof Error ? err.message : err);
      }
    }
  } finally {
    autoSyncBusy = false;
  }
}

async function runProactiveAiRetry(): Promise<void> {
  if (proactiveRetryBusy) return;
  proactiveRetryBusy = true;
  try {
    await processPendingProactiveAi();
  } catch (err) {
    console.warn('[Proactive AI retry tick error]', err instanceof Error ? err.message : err);
  } finally {
    proactiveRetryBusy = false;
  }
}

export function startBackgroundSchedulers(): void {
  // Fast 1.5s tick for Undo Send & Schedule Send delivery
  setInterval(() => {
    void processDueScheduledSends();
  }, 1500);

  // 15s tick for Snooze wake-up, Follow-up reminders & periodic Auto-Sync
  setInterval(() => {
    processDueSnoozesAndReminders();
    void runBackgroundAutoSync();
  }, 15000);

  // 30s tick for periodic retry of deferred priority=2 proactive AI tasks + scheduled IM briefs
  setInterval(() => {
    void runProactiveAiRetry();
    void processScheduledNotifications();
  }, 30000);

  // 4s tick for Telegram interactive bot commands & inline buttons (no-ops unless an interactive Telegram channel is active)
  setInterval(() => {
    void pollTelegramBotCommands();
  }, 4000);
}
