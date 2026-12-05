import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';
import { LocalFolderProvider } from '../src/providers/LocalFolderProvider.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('G06-A: realOrganize disabled; phase GOAL-06; test timeout in package scripts', () => {
  assert.equal(config.realOrganizeEnabled, false);
  assert.match(config.phase, /GOAL-06/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.test, /--test-timeout=/);
});

test('G06-A: LocalFolderProvider skips scale/decode perf trees', async () => {
  const provider = new LocalFolderProvider(config.testDataDir);
  const names = [];
  await provider.enumerateMetadata({ maxEntries: 5000, maxDepth: 8 }, (e) => {
    if (e.isDir) names.push(e.name);
  });
  assert.ok(!names.includes('g04-scale-50k'));
  assert.ok(!names.includes('g05-decode-1k'));
});

test('G06-A: SetupMain ownership / junction / shortcut checkbox; launch instance check', () => {
  const cs = fs.readFileSync(
    path.join(ROOT, 'scripts', 'installer', 'SetupMain.cs'),
    'utf8',
  );
  assert.match(cs, /IsReparsePoint/);
  assert.match(cs, /install\.marker/);
  assert.match(cs, /CheckBox/);
  assert.match(cs, /ProtectedDesktopShortcut/);
  assert.match(cs, /SCC_UNINSTALL_KEEP_DATA/);
  const launch = fs.readFileSync(path.join(ROOT, 'scripts', 'launch.ps1'), 'utf8');
  assert.match(launch, /Test-SameInstance|appRoot/);
  assert.match(launch, /Find-OwnRunningPort|同一インスタンス/);
  const smoke = fs.readFileSync(path.join(ROOT, 'scripts', 'smoke-setup.ps1'), 'utf8');
  assert.match(smoke, /ConvertFrom-JsonStrict/);
  assert.match(smoke, /JSON parse FAIL/);
  assert.match(smoke, /Uninstall\.ps1/);
});
