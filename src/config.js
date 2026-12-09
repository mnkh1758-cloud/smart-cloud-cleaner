import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..');

/**
 * Per-user data root (GOAL 05-D).
 * - Dev checkout keeps data beside the app (APP_ROOT/data).
 * - Installed / SCC_USER_DATA mode uses %LOCALAPPDATA%\SmartCleaner
 *   so the installer never overwrites the developer checkout DB.
 */
function resolveUserDataRoot() {
  if (process.env.SCC_USER_DATA) {
    return path.resolve(process.env.SCC_USER_DATA);
  }
  if (process.env.SCC_INSTALL_MODE === '1') {
    return path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
      'SmartCleaner',
    );
  }
  // Heuristic: Programs\SmartCleaner install layout
  const normalized = APP_ROOT.replace(/\\/g, '/').toLowerCase();
  if (
    normalized.includes('/programs/smartcleaner') ||
    normalized.endsWith('/smartcleaner')
  ) {
    const localAppData =
      process.env.LOCALAPPDATA ||
      path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'SmartCleaner');
  }
  return APP_ROOT;
}

const userDataRoot = resolveUserDataRoot();
const dataBesideApp = userDataRoot === APP_ROOT;

export const config = {
  appName: 'Smart Cleaner',
  /** Display / schema phase tag for GOAL 06 DESKTOP FINAL */
  phase: 'GOAL-06-DESKTOP',
  productTagline: 'かんたん写真・ファイル整理',
  host: '127.0.0.1',
  port: Number(process.env.SCC_PORT || 8787),
  appRoot: APP_ROOT,
  userDataRoot,
  /** Real organize stays disabled in shipped / distribute builds. */
  realOrganizeEnabled: false,
  dataDir: dataBesideApp
    ? path.join(APP_ROOT, 'data')
    : path.join(userDataRoot, 'data'),
  logsDir: dataBesideApp
    ? path.join(APP_ROOT, 'logs')
    : path.join(userDataRoot, 'logs'),
  reportsDir: dataBesideApp
    ? path.join(APP_ROOT, 'reports')
    : path.join(userDataRoot, 'reports'),
  // Testdata stays under app root (fixtures ship with the app; quarantine too).
  testDataDir: path.join(APP_ROOT, 'testdata'),
  dbPath: process.env.SCC_DB_PATH
    ? path.resolve(process.env.SCC_DB_PATH)
    : path.join(
        dataBesideApp ? path.join(APP_ROOT, 'data') : path.join(userDataRoot, 'data'),
        'app.sqlite',
      ),
  oneDriveRoot:
    process.env.OneDrive ||
    process.env.OneDriveConsumer ||
    path.join(os.homedir(), 'OneDrive'),
  // Safety caps for interactive scans
  maxEntries: Number(process.env.SCC_MAX_ENTRIES || 200000),
  maxDepth: Number(process.env.SCC_MAX_DEPTH || 40),
};
