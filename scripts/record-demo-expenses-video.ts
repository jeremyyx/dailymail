/**
 * Automated Studio-Grade Reimbursement Demo Video Recorder
 * Demonstrates REAL end-to-end white-collar reimbursement with Local AI:
 *  1. Mixed trip receipts in Inbox (Air China PDF, Shangri-La Hotel PNG photo with NO price in body, DiDi PDF, OpenAI SaaS PDF) + Uber 85% off promo spam
 *  2. Expenses Hub -> "AI Scan Inbox" -> Local Vision reads hotel PNG photo (CNY 2,180) + reads all 3 PDF invoices + ignores Uber promo
 *  3. Inspects hotel receipt source email to prove Local Vision extracted CNY 2,180 directly from the image
 *  4. Clicks "Send to Finance" -> auto-packs real PKZIP (CSV + renamed PDF/PNG invoices) + drafts itemized Finance email -> actually clicks Send!
 *  5. Opens Sent view -> proves real Finance email with attached ZIP was sent & expenses marked "Submitted"
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';

const BASE_URL = 'http://127.0.0.1:3001';
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUTPUT_MP4 = path.resolve(process.cwd(), 'demo-expenses-reimbursement.mp4');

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
        background: #34D399;
        box-shadow: 0 0 10px #34D399;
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
    caption.innerHTML =
      '<span class="left"><span class="dot"></span><span class="txt">Tiiny Mail · 本地 AI 差旅报销全自动归集</span></span><span class="tag">Local Vision + PDF · 1-Click Finance ZIP</span>';
    document.body.appendChild(caption);
  });
}

async function setCaption(page: Page, text: string) {
  await page.evaluate((t) => {
    const span = document.querySelector('#tiiny-demo-caption .txt');
    if (span) span.textContent = t;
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
  await sleep(460);

  await page.evaluate(() => {
    const c = document.getElementById('tiiny-demo-cursor');
    if (c) c.classList.add('clicking');
  });
  await page.mouse.move(cx, cy);
  await page.mouse.click(cx, cy);
  await sleep(150);
  await page.evaluate(() => {
    const c = document.getElementById('tiiny-demo-cursor');
    if (c) c.classList.remove('clicking');
  });
  await sleep(pauseAfterMs);
}

async function main() {
  console.log('[1/4] Seeding fresh Expenses Demo mailbox (4 real PDF/PNG invoices + 1 Uber promo noise)...');
  await apiJson('/api/demo/seed-expenses', { method: 'POST' });

  const origProfile = await apiJson<{ profile: { undoSendSeconds: number } }>('/api/profile');
  const prevUndoSec = origProfile.profile.undoSendSeconds ?? 8;
  await apiJson('/api/profile', {
    method: 'PATCH',
    body: JSON.stringify({ undoSendSeconds: 3 }),
  });

  const tmpVideoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiiny-expenses-video-'));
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

    // Switch to Expenses Demo mailbox & open Inbox BEFORE trim starts
    const demoMailboxBtn = page.locator('aside button', { hasText: 'Jeremy (Expenses Demo)' }).first();
    await demoMailboxBtn.waitFor({ state: 'visible', timeout: 10000 });
    await demoMailboxBtn.click();
    await sleep(500);
    await page.locator('aside nav button', { hasText: 'Inbox' }).first().click();
    await sleep(900);

    await injectDemoOverlay(page);
    trimStartSec = (Date.now() - videoStartEpoch) / 1000;

    // --- SCENE 1: Show messy monthly trip receipts + hotel email (no price in body!) ---
    await setCaption(page, '1 / 5 · 月底收件箱散落机票/酒店水单图/打车/SaaS 账单，还混着营销优惠邮件');
    await sleep(2200);

    await setCaption(page, '注意：香格里拉酒店邮件正文里没有写金额，价格只在附件水单照片里');
    await smoothClick(page, page.locator('.thread-row', { hasText: '上海静安香格里拉' }).first(), 2200);

    // --- SCENE 2: Switch to Expenses & run LIVE Local AI Scan (PDF + Vision PNG!) ---
    await setCaption(page, '2 / 5 · 切到 Expenses 报销中心，一键启动本地 AI 全量识图与 PDF 提取');
    await smoothClick(page, page.locator('aside nav button', { hasText: 'Expenses' }).first(), 1000);

    await setCaption(page, '本地模型正在并行读取 PDF 发票 + Vision 识别酒店水单照片，并自动过滤促销垃圾…');
    await smoothClick(page, page.locator('button', { hasText: 'AI Scan Inbox' }).first(), 400);

    // Wait until table renders all 4 real expenses (CNY 2,180.00 read from hotel PNG via Vision!)
    await page.locator('table tbody tr').nth(3).waitFor({ state: 'visible', timeout: 60000 });
    await setCaption(page, '3 / 5 · 自动识别 4 笔真实发票（含 Vision 读出的酒店 ¥2,180）并剔除 Uber 促销广告！');
    await sleep(3600);

    // --- SCENE 3: Click "Send to Finance" -> Auto-pack real ZIP + Itemized Email ---
    await setCaption(page, '4 / 5 · 一键打包「CSV 汇总表 + 规范命名的全部发票原件 ZIP」并生成财务报销邮件');
    await smoothClick(page, page.locator('button', { hasText: 'Send to Finance' }).first(), 1400);

    // Pause so viewers can clearly read the itemized email + ZIP file manifest!
    await page.locator('.modal-panel', { hasText: 'Send reimbursement pack to Finance' }).waitFor({ state: 'visible', timeout: 10000 });
    await sleep(3800);

    // Actually click Send to Finance inside the modal!
    await setCaption(page, '确认明细与压缩包无误，一键真实发送给财务（finance@tiiny.ai）');
    const modalSendBtn = page
      .locator('.modal-panel')
      .locator('button', { hasText: 'Send to Finance' })
      .first();
    await smoothClick(page, modalSendBtn, 1500);

    // Show all 4 rows now badged with green "Submitted" status!
    await setCaption(page, '5 / 5 · 报销单状态自动标记为 Submitted ✓，等待 3 秒撤回窗口完成投递');
    await sleep(3600);

    // --- SCENE 4: Open Inbox -> Sent tab to prove the Finance email + ZIP actually landed! ---
    await setCaption(page, '打开 Sent 已发送：完整财务报销邮件与 tiiny-reimbursement-2026-12.zip 已真实发出！');
    await smoothClick(page, page.locator('aside nav button', { hasText: 'Inbox' }).first(), 700);
    await smoothClick(page, page.locator('button', { hasText: /^Sent$/ }).first(), 1100);
    await smoothClick(page, page.locator('.thread-row', { hasText: '报销申请' }).first(), 2800);

    await setCaption(page, 'Tiiny Mail × Local AI — 30 秒搞定全月差旅报销，0 字节财务数据出网');
    await sleep(2200);
  } finally {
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
  console.error('Expenses video recording failed:', err);
  process.exit(1);
});
