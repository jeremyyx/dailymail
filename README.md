<div align="center">
  <img src="public/logo.png" alt="Daily Mail Logo" width="88" height="88" />
  <h1>Daily Mail</h1>
  <p>
    <strong>Local-first personal AI email workspace</strong><br />
    Organize your inbox, track commitments, audit contracts &amp; invoices, and triage at keyboard speed — 100% locally on Tiiny.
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

### Ports in Agent Store

The container always listens on **3001** internally. When deployed through
compose-manager, the platform assigns an external host port from its managed
pool (currently `51019`) and rewrites the Compose publication. Use the actual
published port in the browser, e.g. `http://10.77.54.241:51019`.

OAuth providers must allow the redirect URI shown in the app (for the example
above: `http://10.77.54.241:51019/api/oauth/gmail/callback` and the matching
Outlook URI). Local development with `scripts/deploy.sh` and `docker compose up`
keeps using port 3001.

## Enabling 1-Click Gmail & Outlook Sign-In

Daily Mail supports **two ways** to configure OAuth2 for 1-click Gmail (Gmail REST API over HTTPS) and Outlook / Hotmail / Microsoft 365 (Microsoft Graph API over HTTPS):

1. **Directly inside the Web UI (zero restart)**  
   Click **Continue with Gmail** or **Continue with Outlook** (or go to **Settings → 1-click sign-in providers**), copy the shown Redirect URI, paste your `Client ID` & `Client Secret`, and save. Credentials are encrypted locally in SQLite and activate immediately.
2. **Pre-configured at deploy time via `.env`**  
   Set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` in `.env` before running `./scripts/deploy.sh` or `docker compose up -d`. All end users immediately see 1-click **Continue with Gmail** / **Continue with Outlook**.

### Other Mail Providers (IMAP / SMTP)
Gmail (App Password), iCloud Mail, Fastmail, Yahoo, Zoho, QQ Mail, 163 Mail, and Custom IMAP/SMTP are pre-configured with auto-discovery and live connection testing.

## Key Capabilities

- **Calm Today & Adaptive Side-Peek Inbox**: Single-stream daily briefing, bidirectional **Commitment & Follow-up Radar** (*Promises I made* & *Waiting on them* with 1-click Gentle Nudge), full-width Inbox scanning that opens into a zero-back-and-forth side-peek drawer (`⤢` / `\` for full width, `Esc` to close), and full keyboard triage (`J/K`, `E`, `H`, `S`, `U`, `#`, `⌘K`).
- **40-Step Local Email Agent (`⌘K`)**: Autonomous multi-step search, filtering, and safe batch cleanup proposals (Trash / Archive / Label / Mark Read / Mute Senders) with checkable confirmation cards and 1-click Undo.
- **Local OCR, Contract Red-Flag Audit & Expense Collector**: Parses scanned PDFs, `.docx`, `.xlsx`, and receipt photos locally via Tiiny OCR & vision models; runs confidential contract red-flag & version-diff checks; extracts tax/VAT splits and exports QuickBooks/Xero CSV + receipt ZIP packs.
- **Autopilot IM Alerts & Briefs**: Connects **Slack, Microsoft Teams, Telegram, and Feishu (飞书)** for scheduled morning/evening digests, real-time VIP/2FA alerts, and natural-language custom notify rules.
- **Daily-Driver Mail Safety**: Undo Send recall window, Schedule Send, External Recipient Guard, Forgot-Attachment Guard, native `.ics` RSVP & Calendar free-slot Instant Events, RFC 8058 One-Click Unsubscribe, and `/` Quick Reply Snippets.

## Automated White-Collar E2E Suite

Run the isolated 12-scenario test suite (uses a temp SQLite DB + local Mock SMTP server — never touches your real mailbox):

```bash
npm run test:e2e
```
