# Tiiny Mail

> Organize emails, surface what matters, and draft replies with your personal AI.

## One-Click Deploy

The Agent Store package runs the prebuilt ARM64 image `wa-dailymail` with Docker
Compose and keeps all mailbox data in `./data`:

```bash
docker compose up -d
```

Open **http://127.0.0.1:3001**.

### Local model (Tiiny)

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

Tiiny Mail supports **two ways** to configure OAuth2 for 1-click Gmail (Gmail REST API over HTTPS) and Outlook / Hotmail / Microsoft 365 (Microsoft Graph API over HTTPS):

1. **Directly inside the Web UI (zero restart)**  
   Click **Continue with Gmail** or **Continue with Outlook** (or go to **Settings → 1-click sign-in providers**), copy the shown Redirect URI, paste your `Client ID` & `Client Secret`, and save. Credentials are encrypted locally in SQLite and activate immediately.
2. **Pre-configured at deploy time via `.env`**  
   Set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` in `.env` before running `./scripts/deploy.sh` or `docker compose up -d`. All end users immediately see 1-click **Continue with Gmail** / **Continue with Outlook**.

### Other Mail Providers (IMAP / SMTP)
Gmail (App Password), iCloud Mail, Fastmail, Yahoo, Zoho, QQ Mail, 163 Mail, and Custom IMAP/SMTP are pre-configured with auto-discovery and live connection testing.

## Daily-Driver Capabilities

- **Full Mail Actions**: Reply, Reply All, Forward, editable To/CC/BCC with contact autocomplete, file attachments (upload/download/inline `cid:` images), Forgot-Attachment guard, Trash/Spam/Restore, multi-select Bulk Actions, and search operators (`from:`, `has:attachment`, `is:unread`, `is:starred`).
- **Send Safety & Focus**: Configurable **Undo Send** recall window, **Schedule Send** outbox, **Snooze** (`H`) with automatic wake-up, **Remind if no reply** follow-up escalations, **RFC 8058 One-Click Unsubscribe**, and **Background Auto-Sync**.
- **Native Calendar & Multimodal AI**: Native `.ics` invite card with Zoom/Meet/Teams join link & Yes/Maybe/No RSVP, **AI PDF & Vision image attachment summaries**, bilingual auto-language summaries & replies, deterministic **VIP / Always-Category / Mute** sender guardrails, and `/` **Quick Reply Snippets**.
- **Custom AI Provider**: Uses the Tiiny local-model gateway out of the box, with live model discovery from `/v1/models`. Any other OpenAI-compatible endpoint (`baseUrl`, `apiKey`, `model`) can still be configured in **Settings → Advanced · AI provider** with live connection testing and zero restart.

## Automated White-Collar E2E Suite

Run the isolated 12-scenario test suite (uses a temp SQLite DB + local Mock SMTP server — never touches your real mailbox):

```bash
npm run test:e2e
```
