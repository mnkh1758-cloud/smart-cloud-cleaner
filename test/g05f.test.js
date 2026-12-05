import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('G05F: realOrganize stays disabled; package path is Setup+payload', () => {
  assert.equal(config.realOrganizeEnabled, false);
  const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'),
  );
  assert.match(pkg.scripts.package, /package-release\.mjs/);
  const releaseScript = fs.readFileSync(
    path.join(ROOT, 'scripts', 'package-release.mjs'),
    'utf8',
  );
  assert.match(releaseScript, /SHASUMS256/);
  assert.match(releaseScript, /DOWNLOAD_MAX_ATTEMPTS/);
  assert.match(releaseScript, /SmartCleaner_Setup_Bundle\.zip/);
  assert.doesNotMatch(releaseScript, /size > 1_000_000\) \{\s*log\('cached/);
});

test('G05F: SetupMain refuses SmartCloudCleaner and protects desktop lnk', () => {
  const cs = fs.readFileSync(
    path.join(ROOT, 'scripts', 'installer', 'SetupMain.cs'),
    'utf8',
  );
  assert.match(cs, /SmartCloudCleaner/);
  assert.match(cs, /ProtectedDesktopShortcut/);
  assert.match(cs, /VerifyPayload/);
  assert.match(cs, /\.bak\./);
  assert.match(cs, /Smart Cleaner \(配布版\)\.lnk/);
  assert.ok(cs.includes('never touch') || cs.includes('Never') || cs.includes('上書きしません') || cs.includes('ProtectedDesktopShortcut'));
});
