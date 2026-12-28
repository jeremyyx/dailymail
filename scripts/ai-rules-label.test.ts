import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';

test('AI Rules Apply label action end-to-end', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dailymail-rules-label-'));
  process.env.DATA_DIR = dir;
  process.env.DB_PATH = path.join(dir, 'test.db');
  process.env.ATTACHMENTS_DIR = path.join(dir, 'attachments');
  process.env.DISABLE_AUTO_SYNC = '1';
  process.env.TIINY_BASE_URL = 'http://mock-ai.local/v1';
  process.env.TIINY_API_KEY = 'test-key';
  process.env.TIINY_MODEL = 'mock-model';

  const { db } = await import('../server/db.ts');
  const { encryptSecret } = await import('../server/crypto.ts');
  const { organizeAccountThreads, triageThread } = await import('../server/aiEngine.ts');

  const realFetch = globalThis.fetch;
  let forceRuleIdsForAi: string[] = [];

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('http://mock-ai.local/')) {
      const bodyObj = init?.body ? JSON.parse(String(init.body)) : {};
      const userPrompt = String(bodyObj?.messages?.find((m: { role: string }) => m.role === 'user')?.content || '');

      // Support both micro-batch triage ("Triage ALL N emails") and single-thread triage.
      const batchMatches = [...userPrompt.matchAll(/=== EMAIL i=(\d+) ===\nSubject: ([^\n]+)/g)];
      let content: string;
      if (batchMatches.length > 0) {
        const items = batchMatches.map((m) => {
          const idx = Number(m[1]);
          const subj = m[2].toLowerCase();
          const matchedIds =
            forceRuleIdsForAi.length > 0
              ? forceRuleIdsForAi
              : subj.includes('invoice') || subj.includes('receipt')
                ? [...userPrompt.matchAll(/- id="([^"]+)"/g)]
                    .map((r) => r[1])
                    .filter((id) => id.startsWith('rule-') && id !== 'rule-promo-archive')
                : [];
          return {
            i: idx,
            cat: subj.includes('invoice') ? 'digest' : 'priority',
            urg: 'normal',
            reply: !subj.includes('invoice'),
            sum: `Summary for ${m[2]}`,
            rules: matchedIds,
          };
        });
        content = JSON.stringify(items);
      } else {
        const subjMatch = userPrompt.match(/Subject: ([^\n]+)/);
        const subj = (subjMatch?.[1] || '').toLowerCase();
        const matchedIds =
          forceRuleIdsForAi.length > 0
            ? forceRuleIdsForAi
            : subj.includes('invoice') || subj.includes('receipt')
              ? [...userPrompt.matchAll(/- id="([^"]+)"/g)]
                  .map((r) => r[1])
                  .filter((id) => id.startsWith('rule-') && id !== 'rule-promo-archive')
              : [];
        content = JSON.stringify({
          cat: subj.includes('invoice') ? 'digest' : 'priority',
          urg: 'normal',
          reply: !subj.includes('invoice'),
          sum: `Summary for ${subjMatch?.[1] || 'email'}`,
          rules: matchedIds,
        });
      }

      return new Response(
        JSON.stringify({
          id: 'chatcmpl-mock',
          choices: [{ index: 0, message: { role: 'assistant', content } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return realFetch(input, init);
  });

  let server: Server;
  t.mock.method(express.application, 'listen', function (this: express.Express) {
    server = createServer(this);
    return server.listen(0, '127.0.0.1');
  });
  t.after(() => {
    server?.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await import('../server/index.ts');
  if (!server!.listening) await once(server!, 'listening');
  const address = server!.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const apiCall = async <T = Record<string, unknown>>(route: string, method = 'GET', body?: object) => {
    const res = await realFetch(`${baseUrl}${route}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  };

  const now = new Date().toISOString();
  // Read-only account (two_way_sync = 0) to verify local-only label persistence works without remote writes.
  db.prepare(`
    INSERT INTO accounts (id, name, email, provider, auth_type, encrypted_secret, created_at, two_way_sync)
    VALUES ('ro-acc', 'ReadOnly', 'user@example.com', 'custom', 'password', ?, ?, 0)
  `).run(encryptSecret({ password: 'secret' }), now);

  // Seed two inbox threads: an invoice and a regular team email.
  db.prepare(`
    INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_starred, is_archived, is_trashed, is_spam, is_sent_only, ai_triaged)
    VALUES
      ('thr-inv', 'ro-acc', 'Invoice #4092 — Cloud Hosting Payment Receipt', '[{"name":"Billing","email":"billing@cloud.test"}]', 'Your monthly invoice #4092 payment receipt is attached.', ?, 1, 1, 0, 0, 0, 0, 0, 0),
      ('thr-team', 'ro-acc', 'Q4 Launch Sync Notes', '[{"name":"Alex","email":"alex@team.test"}]', 'Here are the action items from our launch sync.', ?, 1, 1, 0, 0, 0, 0, 0, 0)
  `).run(now, now);

  db.prepare(`
    INSERT INTO messages (id, thread_id, account_id, from_name, from_email, to_json, cc_json, subject, body_text, sent_at, is_from_me)
    VALUES
      ('msg-inv', 'thr-inv', 'ro-acc', 'Billing', 'billing@cloud.test', '[{"name":"ReadOnly","email":"user@example.com"}]', '[]', 'Invoice #4092 — Cloud Hosting Payment Receipt', 'Payment receipt for invoice #4092 ($120.00).', ?, 0),
      ('msg-team', 'thr-team', 'ro-acc', 'Alex', 'alex@team.test', '[{"name":"ReadOnly","email":"user@example.com"}]', '[]', 'Q4 Launch Sync Notes', 'Let us confirm the launch checklist by Thursday.', ?, 0)
  `).run(now, now);

  // Create two labels: Finance review + Manual tag
  const finLblRes = await apiCall<{ label: { id: string; name: string; color: string } }>('/api/labels', 'POST', {
    name: 'Finance review',
    color: '#10B981',
  });
  assert.equal(finLblRes.status, 201);
  const financeLabelId = finLblRes.data.label.id;

  const manualLblRes = await apiCall<{ label: { id: string } }>('/api/labels', 'POST', {
    name: 'Keep me',
    color: '#6366F1',
  });
  assert.equal(manualLblRes.status, 201);
  const manualLabelId = manualLblRes.data.label.id;

  // Manually attach 'Keep me' to thr-inv before running AI rules.
  await apiCall(`/api/threads/thr-inv/labels`, 'POST', { labelId: manualLabelId, attach: true });

  await t.test('rejects Apply label rule without a valid existing label', async () => {
    const missing = await apiCall('/api/rules', 'POST', {
      name: 'Missing target',
      instruction: 'Match invoices',
      actionType: 'label',
    });
    assert.equal(missing.status, 400);

    const unknown = await apiCall('/api/rules', 'POST', {
      name: 'Unknown target',
      instruction: 'Match invoices',
      actionType: 'label',
      targetLabelId: 'lbl-does-not-exist',
    });
    assert.equal(unknown.status, 400);
  });

  let financeRuleId = '';
  await t.test('creates an Apply label rule and applies it during Organize and Run rules on inbox without duplicates', async () => {
    const created = await apiCall<{
      rule: {
        id: string;
        actionType: string;
        targetLabelId: string;
        targetLabelName: string;
        targetLabelColor: string;
        targetLabelMissing: boolean;
      };
    }>('/api/rules', 'POST', {
      name: 'Finance review tagger',
      instruction: 'When a thread contains an invoice or payment receipt, apply Finance review.',
      actionType: 'label',
      targetLabelId: financeLabelId,
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.rule.actionType, 'label');
    assert.equal(created.data.rule.targetLabelId, financeLabelId);
    assert.equal(created.data.rule.targetLabelName, 'Finance review');
    assert.equal(created.data.rule.targetLabelColor, '#10B981');
    assert.equal(created.data.rule.targetLabelMissing, false);
    financeRuleId = created.data.rule.id;

    // 1. Initial Organize pass (untriaged threads)
    const state1 = await organizeAccountThreads('ro-acc', false, { proactive: false });
    assert.equal(state1.running, false);
    assert.equal(state1.error, undefined);

    const invLabels1 = db
      .prepare('SELECT label_id FROM thread_labels WHERE thread_id = ? ORDER BY label_id')
      .all('thr-inv') as Array<{ label_id: string }>;
    assert.deepEqual(
      invLabels1.map((r) => r.label_id).sort(),
      [financeLabelId, manualLabelId].sort()
    );

    const teamLabels1 = db
      .prepare('SELECT label_id FROM thread_labels WHERE thread_id = ?')
      .all('thr-team') as Array<{ label_id: string }>;
    assert.equal(teamLabels1.length, 0);

    // 2. Re-run "Run rules on inbox" (forceAll = true): preserves manual label and avoids duplicates
    const state2 = await organizeAccountThreads('ro-acc', true, { proactive: false });
    assert.equal(state2.running, false);
    assert.equal(state2.error, undefined);

    const invLabels2 = db
      .prepare('SELECT label_id FROM thread_labels WHERE thread_id = ?')
      .all('thr-inv') as Array<{ label_id: string }>;
    assert.equal(invLabels2.length, 2);
    assert.deepEqual(
      invLabels2.map((r) => r.label_id).sort(),
      [financeLabelId, manualLabelId].sort()
    );

    // Verify rule matchedCount and label thread count via API
    const rulesList = await apiCall<{ rules: Array<{ id: string; matchedCount: number }> }>('/api/rules');
    const ruleRow = rulesList.data.rules.find((r) => r.id === financeRuleId);
    assert.equal(ruleRow?.matchedCount, 1);

    const labelsList = await apiCall<{ labels: Array<{ id: string; count: number }> }>('/api/labels?accountId=ro-acc');
    const finCount = labelsList.data.labels.find((l) => l.id === financeLabelId)?.count;
    assert.equal(finCount, 1);
  });

  await t.test('flags unavailable label when deleted and continues organizing other threads safely', async () => {
    const delRes = await apiCall(`/api/labels/${financeLabelId}`, 'DELETE');
    assert.equal(delRes.status, 200);

    // Rule still exists but reports targetLabelMissing = true
    const rulesList = await apiCall<{
      rules: Array<{
        id: string;
        targetLabelId: string | null;
        targetLabelName: string | null;
        targetLabelMissing: boolean;
        enabled: boolean;
      }>;
    }>('/api/rules');
    const brokenRule = rulesList.data.rules.find((r) => r.id === financeRuleId);
    assert.ok(brokenRule);
    assert.equal(brokenRule.targetLabelId, financeLabelId);
    assert.equal(brokenRule.targetLabelName, null);
    assert.equal(brokenRule.targetLabelMissing, true);

    // Toggling enabled on an unavailable rule must still work
    const disableRes = await apiCall<{ rule: { enabled: boolean; targetLabelMissing: boolean } }>(
      `/api/rules/${financeRuleId}`,
      'PATCH',
      { enabled: false }
    );
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.data.rule.enabled, false);
    assert.equal(disableRes.data.rule.targetLabelMissing, true);

    // Re-enable the broken rule and seed a 3rd untriaged thread; Organize must succeed without crashing
    await apiCall(`/api/rules/${financeRuleId}`, 'PATCH', { enabled: true });
    db.prepare(`
      INSERT INTO threads (id, account_id, subject, participants_json, snippet, last_message_at, message_count, is_unread, is_starred, is_archived, is_trashed, is_spam, is_sent_only, ai_triaged)
      VALUES ('thr-new', 'ro-acc', 'Invoice #5001 Follow-up', '[{"name":"Billing","email":"billing@cloud.test"}]', 'Another invoice after label deletion.', ?, 1, 1, 0, 0, 0, 0, 0, 0)
    `).run(now);
    db.prepare(`
      INSERT INTO messages (id, thread_id, account_id, from_name, from_email, to_json, cc_json, subject, body_text, sent_at, is_from_me)
      VALUES ('msg-new', 'thr-new', 'ro-acc', 'Billing', 'billing@cloud.test', '[{"name":"ReadOnly","email":"user@example.com"}]', '[]', 'Invoice #5001 Follow-up', 'Invoice #5001 ready.', ?, 0)
    `).run(now);

    // Also simulate a mid-flight race where the LLM still returns the deleted label's rule ID
    forceRuleIdsForAi = [financeRuleId];
    const triaged = await triageThread('thr-new', { allowFastPath: false });
    assert.equal(triaged.ai_triaged, 1);
    const orphanLinks = db
      .prepare('SELECT label_id FROM thread_labels WHERE thread_id = ?')
      .all('thr-new') as Array<{ label_id: string }>;
    assert.equal(orphanLinks.length, 0);

    // Full Organize across inbox still finishes cleanly and preserves remaining manual labels
    forceRuleIdsForAi = [];
    const state3 = await organizeAccountThreads('ro-acc', true, { proactive: false });
    assert.equal(state3.running, false);
    assert.equal(state3.error, undefined);
    const remainingInvLabels = db
      .prepare('SELECT label_id FROM thread_labels WHERE thread_id = ?')
      .all('thr-inv') as Array<{ label_id: string }>;
    assert.deepEqual(
      remainingInvLabels.map((r) => r.label_id),
      [manualLabelId]
    );

    // Reassigning the unavailable rule to an existing label restores it
    const reassignRes = await apiCall<{
      rule: { targetLabelId: string; targetLabelName: string; targetLabelMissing: boolean };
    }>(`/api/rules/${financeRuleId}`, 'PATCH', { targetLabelId: manualLabelId });
    assert.equal(reassignRes.status, 200);
    assert.equal(reassignRes.data.rule.targetLabelId, manualLabelId);
    assert.equal(reassignRes.data.rule.targetLabelName, 'Keep me');
    assert.equal(reassignRes.data.rule.targetLabelMissing, false);
  });
});
