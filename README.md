<div align="center">
  <img src="public/logo.png" alt="Daily Mail Logo" width="88" height="88" />
  <h1>Daily Mail</h1>
  <p>
    <strong>Local-first personal AI email workspace</strong><br />
    Organize your inbox, track commitments, audit contracts &amp; invoices, and triage at keyboard speed, 100% locally on Tiiny.
  </p>
</div>

---

## One-Click Deploy

The Agent Store package runs the prebuilt ARM64 image `wa-dailymail` with Docker
Compose and keeps all mailbox data encrypted locally in `./data`:

```bash
docker compose up -d
```

Open **http://127.0.0.1:3001**.

### Local Model (Tiiny)

AI features use the box-local Tiiny gateway by default
(`TIINY_BASE_URL=http://host.docker.internal:8800/v1`). The running chat model is
discovered live from `GET /v1/models`; no model ID is pinned in the image or
Compose file. A custom OpenAI-compatible endpoint can still be configured at
runtime in **Settings -> Advanced · AI provider**.

### Ports & Reverse Proxy in Agent Store

The container always listens on **3001** internally. When deployed through
compose-manager, the platform assigns an external host port from its managed
pool and rewrites the Compose publication. Use the actual published port in the
browser, e.g. `http://10.77.54.241:51000`. Local development with
`scripts/deploy.sh` and `docker compose up` keeps using port 3001.

If you want 1-click Google OAuth on a hosted or LAN box, note that Google blocks
private LAN IP redirect URIs (such as `192.168.x.x` or `10.x.x.x`). Put Daily
Mail behind an HTTPS reverse proxy (like nginx or Caddy) and either forward
`X-Forwarded-Proto` / `X-Forwarded-Host`, set `OAUTH_REDIRECT_ORIGIN` (or
`PUBLIC_URL`), or enter your public `https://` origin directly in the Gmail
OAuth setup dialog. For zero-proxy LAN setups, Gmail App Password works out of
the box.

## Enabling 1-Click Gmail & Outlook Sign-In

Daily Mail supports **three ways** to connect Gmail and Outlook / Hotmail / Microsoft 365:

1. **Zero-Azure Outlook via Tiiny Connectors**  
   On Tiiny Box deployments (or when `OUTLOOK_CLOUD_BASE_URL` and `OUTLOOK_CLOUD_API_KEY` are injected at startup), Outlook Mail and Calendar work with 1-click sign-in and no Azure app setup.
2. **Directly inside the Web UI (zero restart)**  
   Click **Continue with Gmail** or **Continue with Outlook** (or go to **Settings -> 1-click sign-in providers**), copy the shown Redirect URI, paste your `Client ID` & `Client Secret` (and optional public HTTPS origin behind a reverse proxy), and save. Credentials are encrypted locally in SQLite and activate immediately.
3. **Pre-configured at deploy time via `.env`**  
   Set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET`, and optionally `OAUTH_REDIRECT_ORIGIN` in `.env` before running `./scripts/deploy.sh` or `docker compose up -d`.

### Other Mail Providers (IMAP / SMTP)
Gmail (App Password), iCloud Mail, Fastmail, Yahoo, Zoho, QQ Mail, 163 Mail, and Custom IMAP/SMTP are pre-configured with auto-discovery, live connection testing, and Sent folder sync.

## Key Capabilities

- **Calm Today & Adaptive Side-Peek Inbox**: Single-stream daily briefing, live aggregated All Inboxes view, bidirectional **Commitment & Follow-up Radar** (*Promises I made* & *Waiting on them* with 1-click Gentle Nudge), full-width Inbox scanning that opens into a side-peek drawer (`⤢` / `\` for full width, `Esc` to close), and full keyboard triage (`J/K`, `E`, `H`, `S`, `U`, `#`, `⌘K`).
- **Lightweight Personal Email Memory**: Learns durable contact notes, writing preferences, and facts in a single compact SQLite table with verbatim quote guardrails. Explicit writing rules are always recalled into AI drafts, and any memory can be edited or deleted in one click under Settings.
- **People Drawer**: Click any sender name or avatar in a thread to open a quick contact sheet showing their role/memory notes, open follow-ups, shared files with file-type badges, and recent conversations.
- **Per-Account Signatures & Rich-Text Replies**: Set an independent signature block per mailbox (auto-switched when changing the From account, with AI draft deduplication), format replies with bold, italic, lists, links, and blockquotes, and preview or toggle quoted replies cleanly.
- **Multilingual "Match Email" AI**: Detects the incoming email's language (English, Dutch, German, French, Spanish, Chinese, Japanese, Korean, and more) and picks same-language sent samples so replies stay in the right language even in multilingual workspaces.
- **True 2-Way Sync & Mobile Task Auto-Completion**: Syncs read, star, archive, inbox restore, trash, and spam states with Gmail (OAuth and IMAP) and Outlook. When you reply to, archive, or trash a thread directly in Gmail on your phone, Daily Mail clears Needs Reply, checks off thread action items, and closes your open commitments on the next background sync.
- **40-Step Local Email Agent (`⌘K`)**: Autonomous multi-step search, filtering, and safe batch cleanup proposals (Trash / Archive / Label / Mark Read / Mute Senders) with checkable confirmation cards and 1-click Undo.
- **Local OCR, Contract Red-Flag Audit & Expense Collector**: Parses scanned PDFs, `.docx`, `.xlsx`, and receipt photos locally via Tiiny OCR & vision models; runs confidential contract red-flag & version-diff checks; extracts tax/VAT splits and exports QuickBooks/Xero CSV + receipt ZIP packs.
- **Autopilot IM Alerts & Briefs**: Connects **Slack, Microsoft Teams, Telegram, and Feishu** for scheduled morning/evening digests, real-time VIP/2FA alerts, and natural-language custom notify rules.
- **Daily-Driver Mail Safety**: Undo Send recall window, Schedule Send, External Recipient Guard, Forgot-Attachment Guard, native `.ics` RSVP & Calendar free-slot Instant Events, RFC 8058 One-Click Unsubscribe, and `/` Quick Reply Snippets.

## Recent Updates (Dec 2026)

- **Dec 22**: Fixed Google OAuth behind reverse proxies (`trust proxy`, `OAUTH_REDIRECT_ORIGIN`, UI public origin field, and LAN IP warning), improved multilingual "Match email" reply drafting across non-English workspaces, fixed 2-way Gmail sync (OAuth and IMAP) without dropping Inbox items, added auto-completion for tasks handled externally on mobile Gmail, and fixed empty expanded Summary cards (#2).
- **Dec 21**: Added per-mailbox independent signatures, rich-text formatting and quoted-reply previews, the redesigned People Drawer contact card, Lightweight Personal Email Memory, and full inline image preservation (fixing 400KB HTML truncation on multi-image emails and auto-repairing older messages on sync).
- **Dec 18**: Merged community Outlook OAuth folder and two-way sync improvements (#1), added continuous background auto-sync with an onboarding toggle, resurfaced archived threads when new inbox replies arrive, and finished migrating all UI strings and agent prompts to English.
- **Dec 15 to Dec 17**: Added Tiiny Cloud Connectors for zero-Azure Outlook Mail & Calendar, IMAP Sent folder sync, Sent navigation, multi-inbox badges, resizable reply composer, newest-message-first thread reader with collapsed quote chains, and persistent mailbox selection.

## Automated Tests

Run the Outlook sync & actions test suite and Issue #2 regression tests:

```bash
npm run test:outlook-folders
npx tsx --test scripts/issue2-fixes.test.ts
```

Run the isolated 12-scenario E2E suite (uses a temp SQLite DB and local Mock SMTP server, never touches your real mailbox):

```bash
npm run test:e2e
```
