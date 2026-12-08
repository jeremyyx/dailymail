# Tiiny Mail

> Organize emails, surface what matters, and draft replies with your personal AI.

## One-Click Deploy

```bash
chmod +x scripts/deploy.sh
./scripts/deploy.sh
```

Or with Docker Compose directly:

```bash
docker compose up -d --build
```

Open **http://127.0.0.1:3001**.

## Enabling 1-Click Gmail & Outlook Sign-In

Tiiny Mail supports **two ways** to configure OAuth2 for 1-click Gmail (Gmail REST API over HTTPS) and Outlook / Hotmail / Microsoft 365 (Microsoft Graph API over HTTPS):

1. **Directly inside the Web UI (zero restart)**  
   Click **Continue with Gmail** or **Continue with Outlook** (or go to **Settings → 1-click sign-in providers**), copy the shown Redirect URI, paste your `Client ID` & `Client Secret`, and save. Credentials are encrypted locally in SQLite and activate immediately.
2. **Pre-configured at deploy time via `.env`**  
   Set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` in `.env` before running `./scripts/deploy.sh` or `docker compose up -d`. All end users immediately see 1-click **Continue with Gmail** / **Continue with Outlook**.

### Other Mail Providers (IMAP / SMTP)
Gmail (App Password), iCloud Mail, Fastmail, Yahoo, Zoho, QQ Mail, 163 Mail, and Custom IMAP/SMTP are pre-configured with auto-discovery and live connection testing.
