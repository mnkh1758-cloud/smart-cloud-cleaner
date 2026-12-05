import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..');

export const config = {
  appName: 'Smart Cloud Cleaner',
  phase: '1',
  host: '127.0.0.1',
  port: Number(process.env.SCC_PORT || 8787),
  appRoot: APP_ROOT,
  dataDir: path.join(APP_ROOT, 'data'),
  logsDir: path.join(APP_ROOT, 'logs'),
  dbPath: path.join(APP_ROOT, 'data', 'app.sqlite'),
  oneDriveRoot:
    process.env.OneDrive ||
    process.env.OneDriveConsumer ||
    path.join(os.homedir(), 'OneDrive'),
  // Safety caps for Phase 1 interactive scans
  maxEntries: Number(process.env.SCC_MAX_ENTRIES || 200000),
  maxDepth: Number(process.env.SCC_MAX_DEPTH || 40),
};
