import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config();

export const config = {
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT || 3001),
  appUrl: process.env.APP_URL || 'http://127.0.0.1:5173',
  isProd: process.env.NODE_ENV === 'production',
  dataDir: path.resolve(process.cwd(), process.env.DATA_DIR || 'data'),
  dbPath: path.resolve(process.cwd(), process.env.DB_PATH || path.join(process.env.DATA_DIR || 'data', 'tiiny-mail.db')),
  attachmentsDir: path.resolve(
    process.cwd(),
    process.env.ATTACHMENTS_DIR || path.join(process.env.DATA_DIR || 'data', 'attachments')
  ),
  ai: {
    baseUrl: (process.env.AI_BASE_URL || 'http://10.77.25.25/v1').replace(/\/+$/, ''),
    apiKey: process.env.AI_API_KEY || '',
    model: process.env.AI_MODEL || 'Qwen/Qwen3.6-35B-A3B-Turbo',
  },
  credentialSecret:
    process.env.CREDENTIAL_SECRET || 'tiiny-mail-local-vault-secret-change-me',
  oauth: {
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    microsoftClientId: process.env.MICROSOFT_CLIENT_ID || '',
    microsoftClientSecret: process.env.MICROSOFT_CLIENT_SECRET || '',
  },
};
