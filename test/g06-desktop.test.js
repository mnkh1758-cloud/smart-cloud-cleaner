import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('G06-DESKTOP: easy home is three actions and does not delete', () => {
  const html = read('public/index.html');
  assert.match(html, /写真・動画を調べる/);
  assert.match(html, /フォルダ・書類を調べる/);
  assert.match(html, /クラウドを調べる/);
  assert.match(html, /調べるだけなので、写真やファイルは消えません。/);
  assert.match(html, /文字の大きさ/);
  assert.match(html, /調査を中断する/);
  assert.match(html, /Googleドライブ/);
  assert.match(html, /OneDrive/);
  assert.doesNotMatch(html, /削除する/);
  const easy = read('public/easy.js');
  assert.match(easy, /scc-text-size/);
  assert.match(easy, /似ている写真（参考・未確定）/);
  assert.doesNotMatch(easy, /同じ内容（SHA）/);
});

test('G06-DESKTOP: realOrganize stays off and phase is desktop', () => {
  assert.equal(config.realOrganizeEnabled, false);
  assert.equal(config.phase, 'GOAL-06-DESKTOP');
  assert.equal(config.host, '127.0.0.1');
});

test('G06-DESKTOP: launcher opens an app window and does not hand the user a raw URL', () => {
  const launch = read('scripts/launch.ps1');
  assert.match(launch, /Test-SameInstance/);
  assert.match(launch, /Find-OwnRunningPort/);
  assert.match(launch, /同一インスタンス/);
  assert.match(launch, /--app=/);
  assert.match(launch, /user-data-dir/);
  assert.match(launch, /scc-edge-/);
  assert.match(launch, /X-SCC-Shutdown/);
  assert.match(launch, /WScript\.Shell/);
  assert.match(launch, /別インスタンス/);
  assert.doesNotMatch(launch, /Start-Process\s+["']http:\/\//);
  assert.match(read('scripts/SmartCleaner.vbs'), /launch\.ps1/);
  assert.match(read('public/desktop-close.js'), /調べている途中です/);
  assert.match(read('public/index.html'), /desktop-close\.js/);
  assert.match(read('src/server.js'), /\/api\/desktop\/shutdown/);
  assert.match(read('src/server.js'), /accounts\.google\.com/);
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitHealth(port) {
  const deadline = Date.now() + 15000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return await res.json();
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = String(err.message || err);
    }
    await sleep(200);
  }
  throw new Error(`health timeout: ${last}`);
}

test('G06-DESKTOP: shutdown token stops only the launched server', async () => {
  const port = 18791;
  const token = 'desktop-test-token-not-a-secret';
  const dbPath = path.join(ROOT, 'data', 'desktop-shutdown-test.sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(dbPath + suffix, { force: true });
  }
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SCC_PORT: String(port),
      SCC_SHUTDOWN_TOKEN: token,
      SCC_DESKTOP_WINDOW: '1',
      SCC_DB_PATH: dbPath,
    },
    stdio: 'ignore',
  });
  try {
    const health = await waitHealth(port);
    assert.equal(health.ok, true);
    assert.equal(health.app, 'Smart Cleaner');
    assert.equal(health.desktopWindow, true);
    assert.equal(health.realOrganizeEnabled, false);
    assert.equal(health.bind, `127.0.0.1:${port}`);

    const missing = await fetch(`http://127.0.0.1:${port}/api/desktop/shutdown`, {
      method: 'POST',
    });
    assert.equal(missing.status, 403);

    const dash = await fetch(`http://127.0.0.1:${port}/api/dashboard`);
    const dashBody = await dash.json();
    const badUrl = await fetch(`http://127.0.0.1:${port}/api/desktop/open-browser`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': dashBody.csrfToken,
      },
      body: JSON.stringify({ url: 'https://evil.example/phish' }),
    });
    assert.equal(badUrl.status, 400);

    const stopped = await fetch(`http://127.0.0.1:${port}/api/desktop/shutdown`, {
      method: 'POST',
      headers: { 'X-SCC-Shutdown': token },
    });
    assert.equal(stopped.status, 200);
    const exitCode = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 8000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    assert.equal(exitCode, 0);
  } finally {
    if (child.exitCode == null && !child.killed) {
      child.kill();
    }
  }
});
