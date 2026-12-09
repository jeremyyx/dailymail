/**
 * Automated Studio-Grade Demo 1 Video Recorder
 * Drives real local Google Chrome against http://127.0.0.1:3001 (Demo 1 mailbox),
 * triggers real Local AI PDF extraction, Vision PNG analysis, Ask Inbox Q&A,
 * Bilingual reply draft, and Local AI Provider proof, then encodes crisp H.264 MP4 via ffmpeg.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';

const BASE_URL = 'http://127.0.0.1:3001';
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUTPUT_MP4 = path.resolve(process.cwd(), 'demo1-local-ai-showcase.mp4');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function apiJson<T>(urlPath: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  return data as T;
}

async function injectDemoOverlay(page: Page) {
  await page.evaluate(() => {
    if (document.getElementById('tiiny-demo-cursor')) return;

    const style = document.createElement('style');
    style.textContent = `
      #tiiny-demo-cursor {
        position: fixed;
        left: 720px;
        top: 450px;
        width: 22px;
        height: 22px;
        border-radius: 999px;
        background: rgba(0, 136, 255, 0.22);
        border: 2px solid #0088FF;
        box-shadow: 0 2px 10px rgba(0, 136, 255, 0.35);
        transform: translate(-50%, -50%);
        pointer-events: none;
        z-index: 999999;
        transition: left 420ms cubic-bezier(0.22, 1, 0.36, 1), top 420ms cubic-bezier(0.22, 1, 0.36, 1), transform 140ms ease;
      }
      #tiiny-demo-cursor.clicking {
        transform: translate(-50%, -50%) scale(0.72);
        background: rgba(0, 136, 255, 0.45);
      }
      #tiiny-demo-caption {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        height: 40px;
        z-index: 999998;
        pointer-events: none;
        padding: 0 20px;
        background: #0F172A;
        color: #F8FAFC;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
        font-size: 13px;
        font-weight: 500;
        letter-spacing: 0.01em;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        align-items: center;
        justify-content: space-between;
        white-space: nowrap;
      }
      #tiiny-demo-caption .left {
        display: inline-flex;
        align-items: center;
        gap: 9px;
      }
      #tiiny-demo-caption .dot {
        width: 8px;
        height: 8px;
        border-radius: 99px;
        background: #38BDF8;
        box-shadow: 0 0 10px #38BDF8;
      }
      #tiiny-demo-caption .tag {
        font-size: 11px;
        font-weight: 600;
        color: #94A3B8;
        padding: 2px 9px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
      }
      #root {
        padding-top: 40px;
        height: 100vh;
        box-sizing: border-box;
      }
      .app-shell {
        height: calc(100vh - 40px) !important;
      }
    `;
    document.head.appendChild(style);

    const cursor = document.createElement('div');
    cursor.id = 'tiiny-demo-cursor';
    document.body.appendChild(cursor);

    const caption = document.createElement('div');
    caption.id = 'tiiny-demo-caption';
    caption.innerHTML = '<span class="left"><span class="dot"></span><span class="txt">Tiiny Mail × Local AI</span></span><span class="tag">100% On-Premise · Zero Cloud Egress</span>';
    document.body.appendChild(caption);
  });
}

async function setCaption(page: Page, text: string | null) {
  await page.evaluate((t) => {
    const el = document.getElementById('tiiny-demo-caption');
    if (!el) return;
    if (!t) {
      el.classList.remove('visible');
      return;
    }
    const span = el.querySelector('.txt');
    if (span) span.textContent = t;
    el.classList.add('visible');
  }, text);
}

async function smoothClick(page: Page, locator: Locator, pauseAfterMs = 900) {
  await locator.waitFor({ state: 'visible', timeout: 15000 });
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('Element has no bounding box');
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(box.y + box.height / 2);

  await page.evaluate(
    ({ x, y }) => {
      const c = document.getElementById('tiiny-demo-cursor');
      if (c) {
        c.style.left = `${x}px`;
        c.style.top = `${y}px`;
      }
    },
    { x: cx, y: cy }
  );
  await sleep(480);

  await page.evaluate(() => {
    const c = document.getElementById('tiiny-demo-cursor');
    if (c) c.classList.add('clicking');
  });
  await page.mouse.move(cx, cy);
  await page.mouse.click(cx, cy);
  await sleep(160);
  await page.evaluate(() => {
    const c = document.getElementById('tiiny-demo-cursor');
    if (c) c.classList.remove('clicking');
  });
  await sleep(pauseAfterMs);
}

async function smoothScrollReader(page: Page, targetTop: number) {
  await page.evaluate((top) => {
    const col = document.querySelector('.thread-reader-col');
    if (!col) return;
    const scroller = Array.from(col.children).find((el) => {
      const style = window.getComputedStyle(el);
      return style.overflowY === 'auto' || style.overflowY === 'scroll';
    });
    if (scroller) scroller.scrollTo({ top, behavior: 'smooth' });
  }, targetTop);
  await sleep(900);
}

async function main() {
  console.log('[1/4] Resetting fresh Demo 1 mailbox & running initial Local AI triage...');
  const seeded = await apiJson<{ accountId: string }>('/api/demo/seed-demo1', {
    method: 'POST',
    body: JSON.stringify({ autoTriage: true }),
  });

  // Wait for triage to finish (attachments remain unanalyzed so AI summary runs LIVE on camera!)
  const startWait = Date.now();
  while (Date.now() - startWait < 90_000) {
    const { status } = await apiJson<{ status: { running: boolean } }>(
      `/api/accounts/${seeded.accountId}/organize/status`
    );
    if (!status.running) break;
    await sleep(800);
  }
  // Warm up Today briefing cache so Today loads immediately on camera
  await apiJson(`/api/briefing?accountId=${seeded.accountId}&refresh=1`);

  // Temporarily use a crisp 3s Undo Send window during recording so the sent reply lands on camera smoothly
  const origProfile = await apiJson<{ profile: { undoSendSeconds: number } }>('/api/profile');
  const prevUndoSec = origProfile.profile.undoSendSeconds ?? 8;
  await apiJson('/api/profile', {
    method: 'PATCH',
    body: JSON.stringify({ undoSendSeconds: 3 }),
  });

  const tmpVideoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiiny-demo1-video-'));
  console.log('[2/4] Launching local Chrome recorder (1440×900)...');

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--disable-gpu-sandbox', '--font-render-hinting=none'],
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    recordVideo: {
      dir: tmpVideoDir,
      size: { width: 1440, height: 900 },
    },
  });

  const page = await context.newPage();
  const videoStartEpoch = Date.now();
  let trimStartSec = 0;

  try {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await sleep(500);

    // Switch immediately to isolated Jeremy (Demo 1) mailbox BEFORE the trimmed video starts
    const demoMailboxBtn = page.locator('aside button', { hasText: 'Jeremy (Demo 1)' }).first();
    await demoMailboxBtn.waitFor({ state: 'visible', timeout: 10000 });
    await demoMailboxBtn.click();
    await sleep(1100);

    // Inject sleek cursor + caption overlay & mark trim start right on the clean Demo 1 Today screen
    await injectDemoOverlay(page);
    trimStartSec = (Date.now() - videoStartEpoch) / 1000;

    // --- SCENE 1: Today Briefing ---
    await setCaption(page, 'Tiiny Mail × 本地模型 · 涉密邮件与合同 100% 离线/内网处理，零云端外泄');
    await sleep(2400);

    // --- SCENE 2: Open Inbox & Sarah Chen's Confidential Contract ---
    await setCaption(page, '1 / 4 · 进入收件箱：优先邮件、中文急件、2FA 验证码自动分类');
    await smoothClick(page, page.locator('aside nav button', { hasText: 'Inbox' }).first(), 1500);

    await setCaption(page, '2 / 4 · 打开北美客户涉密合同邮件（含 PDF 合同 + 高清报价截图）');
    await smoothClick(
      page,
      page.locator('.thread-row', { hasText: 'CONFIDENTIAL: Q1 Enterprise Retainer' }).first(),
      1400
    );

    // Minimize composer briefly so attachments are fully visible in reader pane
    const minBtn = page.locator('button[aria-label="Minimize reply box"]');
    if (await minBtn.isVisible().catch(() => false)) {
      await smoothClick(page, minBtn, 500);
    }

    // Scroll reader pane smoothly down to show HTML email + Zoom .ics card + Attachments
    await smoothScrollReader(page, 680);
    await sleep(900);

    // Click "AI summary" on the PDF Contract (first attachment)
    await setCaption(page, '本地模型 2 秒读透涉密 PDF 合同 · 自动揪出 60 天自动续约风险条款');
    await smoothClick(page, page.locator('button', { hasText: 'AI summary' }).first(), 300);

    // Wait for real local AI PDF summary to render (first Re-analyze button appears)
    await page.locator('button', { hasText: 'Re-analyze' }).first().waitFor({ state: 'visible', timeout: 25000 });
    await smoothScrollReader(page, 820);
    await sleep(2800);

    // --- SCENE 3: Click "AI summary" on the PNG Pricing Quote Screenshot (Local Vision!) ---
    await setCaption(page, '本地多模态 Vision 直接识别高清报价单截图 · 精准核对每一项金额');
    await smoothClick(page, page.locator('button', { hasText: 'AI summary' }).first(), 300);

    // Wait for second Re-analyze button to appear
    await page.locator('button', { hasText: 'Re-analyze' }).nth(1).waitFor({ state: 'visible', timeout: 25000 });
    await smoothScrollReader(page, 1060);
    await sleep(3400);

    // --- SCENE 4: Ask Inbox (⌘K) Cross-Email + PDF Cited Q&A ---
    await setCaption(page, '3 / 4 · Ask Inbox (⌘K) 跨邮件与 PDF 合同溯源问答 · 全程 0 字节出网');
    await smoothClick(page, page.locator('aside button', { hasText: 'Ask Inbox' }).first(), 700);

    const askInput = page.locator('input[placeholder*="Ask"]').first();
    await askInput.waitFor({ state: 'visible', timeout: 8000 });
    await smoothClick(page, askInput, 300);
    await askInput.pressSequentially('Northstar 合同总价多少？有没有需要注意的续约风险条款？什么时候截止？', {
      delay: 36,
    });
    await sleep(450);
    await page.keyboard.press('Enter');

    // Wait for cited answer INSIDE the Ask Inbox modal (never match background text!)
    const askModal = page.locator('.modal-panel', { hasText: 'Ask your inbox' }).first();
    await askModal.locator('text=18,500').first().waitFor({ state: 'visible', timeout: 25000 });
    await sleep(4500);

    // Close Ask Inbox
    await page.keyboard.press('Escape');
    await sleep(600);

    // --- SCENE 5: Chinese Boss Urgent Email -> AI Shorthand Expand -> Actually Send Reply! ---
    await setCaption(page, '4 / 5 · 老板中文急件：输入一句口语要点，本地 AI 扩写成完整商务回复');
    await smoothClick(page, page.locator('.thread-row', { hasText: '王总' }).first(), 1600);

    // Ensure Reply dock is expanded
    const expandReplyBtn = page.locator('button[aria-label="Expand reply box"]');
    if (await expandReplyBtn.isVisible().catch(() => false)) {
      await smoothClick(page, expandReplyBtn, 500);
    }

    const shorthandInput = page.locator('input[placeholder*="Tell your AI what to say"]').first();
    await smoothClick(page, shorthandInput, 300);
    await shorthandInput.pressSequentially(
      '已用本地模型核对合同和截图：确认总价$18,500含2台本地节点+50席位（首付50%）；第4条确有12个月自动续约（需提前60天通知）和3个月赔付上限，建议签约前先让法务修改。',
      { delay: 24 }
    );
    await sleep(450);

    // Click Expand button so viewer sees live AI rewriting the reply draft
    await smoothClick(page, page.locator('button', { hasText: 'Expand' }).first(), 400);
    // Wait for generating spinner to complete ("Regenerate" / "Draft with AI" back and textarea updated)
    await page.locator('button', { hasText: 'Drafting…' }).waitFor({ state: 'hidden', timeout: 25000 }).catch(() => {});
    await sleep(2200);

    // Actually click Send!
    await setCaption(page, '确认无误直接点击发送（支持 3 秒 Undo 撤回防误发，随即真实入库呈现）');
    const sendBtn = page.locator('.composer-card button', { hasText: /^Send$/ }).first();
    await smoothClick(page, sendBtn, 800);

    // Wait for Undo Send window (3s) + auto-refresh so Jeremy's real sent reply card renders in the thread!
    await page.locator('article').nth(1).waitFor({ state: 'visible', timeout: 14000 }).catch(() => {});
    await smoothScrollReader(page, 900);
    await setCaption(page, '回复已成功发出 · 完整会话记录实时归档');
    await sleep(2800);

    // --- SCENE 6: Settings -> Local AI Provider Proof ---
    await setCaption(page, '5 / 5 · 100% 本地模型推理（http://10.77.25.25/v1）· 零云端留存 · 零 Token 账单');
    await smoothClick(page, page.locator('aside button', { hasText: 'Settings' }).first(), 800);

    const aiProviderSection = page.locator('section', { hasText: 'AI provider' }).first();
    await aiProviderSection.scrollIntoViewIfNeeded();
    await sleep(600);
    const aiConfigureBtn = aiProviderSection.locator('button', { hasText: 'Configure' }).first();
    await smoothClick(page, aiConfigureBtn, 2600);

    // Also click "Test & detect models" live to show green connected badge!
    const testBtn = aiProviderSection.locator('button', { hasText: 'Test' }).first();
    if (await testBtn.isVisible().catch(() => false)) {
      await smoothClick(page, testBtn, 2000);
    }

    await setCaption(page, 'Tiiny Mail × Local AI — 你的私有 AI 邮件副驾');
    await sleep(2000);
  } finally {
    // Restore user's original undoSendSeconds setting
    await apiJson('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify({ undoSendSeconds: prevUndoSec }),
    }).catch(() => {});

    const video = page.video();
    await context.close();
    await browser.close();

    if (video) {
      const rawWebm = await video.path();
      console.log(`[3/4] Encoding studio H.264 MP4 (trimming first ${trimStartSec.toFixed(2)}s setup)...`);
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          trimStartSec.toFixed(2),
          '-i',
          rawWebm,
          '-c:v',
          'libx264',
          '-preset',
          'slow',
          '-crf',
          '17',
          '-pix_fmt',
          'yuv420p',
          '-r',
          '30',
          '-movflags',
          '+faststart',
          OUTPUT_MP4,
        ],
        { stdio: 'inherit' }
      );
      fs.rmSync(tmpVideoDir, { recursive: true, force: true });
      const stat = fs.statSync(OUTPUT_MP4);
      console.log(`[4/4] Done! Saved MP4: ${OUTPUT_MP4} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);
    }
  }
}

main().catch((err) => {
  console.error('Video recording failed:', err);
  process.exit(1);
});
