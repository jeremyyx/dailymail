import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const dataDir = path.resolve(process.cwd(), process.env.DATA_DIR || 'data');

/**
 * Persist the local credential-encryption key inside the data volume so mail
 * credentials stay decryptable across container restarts/re-downloads and no
 * shared plaintext secret ships in the image or the Compose file.
 */
function resolveCredentialSecret(): string {
  if (process.env.CREDENTIAL_SECRET) return process.env.CREDENTIAL_SECRET;
  const secretPath = path.join(dataDir, '.credential-secret');
  try {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // first run (or unreadable file) -> generate below
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  return generated;
}

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT || 3001),
  appUrl: process.env.APP_URL || 'http://127.0.0.1:5173',
  isProd: process.env.NODE_ENV === 'production',
  dataDir,
  dbPath: path.resolve(process.cwd(), process.env.DB_PATH || path.join(process.env.DATA_DIR || 'data', 'tiiny-mail.db')),
  attachmentsDir: path.resolve(
    process.cwd(),
    process.env.ATTACHMENTS_DIR || path.join(process.env.DATA_DIR || 'data', 'attachments')
  ),
  ai: {
    // Tiiny local-model gateway inside the box. The Docker host mapping keeps
    // this portable across boxes; no box-specific IP is baked into the image.
    baseUrl: (process.env.TIINY_BASE_URL || process.env.AI_BASE_URL || 'http://host.docker.internal:8800/v1').replace(/\/+$/, ''),
    apiKey: process.env.TIINY_API_KEY || process.env.AI_API_KEY || '',
    // Intentionally empty by default: the running chat model is discovered from
    // the live /v1/models catalogue instead of pinning one model ID.
    model: (process.env.TIINY_MODEL || process.env.AI_MODEL || '').trim(),
  },
  credentialSecret: resolveCredentialSecret(),
  oauth: {
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    microsoftClientId: process.env.MICROSOFT_CLIENT_ID || '',
    microsoftClientSecret: process.env.MICROSOFT_CLIENT_SECRET || '',
  },
};
