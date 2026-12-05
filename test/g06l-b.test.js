import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import {
  AGENT_PICKS_REAL_FOLDERS,
  artificialLocalFolderRoot,
  readSafetyStatus,
  verifyArtificialReadSafety,
} from '../src/safety/readOnlyPath.js';
import { assertContentReadAllowed } from '../src/safety/pathPolicy.js';

test('G06L-B: agent never picks real folders; realOrganize off', () => {
  assert.equal(AGENT_PICKS_REAL_FOLDERS, false);
  assert.equal(config.realOrganizeEnabled, false);
  const st = readSafetyStatus();
  assert.equal(st.agentPicksRealFolders, false);
  assert.equal(st.realOrganizeEnabled, false);
  assert.equal(st.realFolderPick, 'NOT_RUN');
});

test('G06L-B: artificial local_folder read-safety smoke', async () => {
  const result = await verifyArtificialReadSafety();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.realFolderPick, 'NOT_RUN');
  assert.equal(result.consentGatedContent, true);
  assert.equal(result.sha256Verified, true);
  assert.ok(fs.existsSync(artificialLocalFolderRoot()));
});

test('G06L-B: OneDrive / arbitrary real path content still blocked without consent', () => {
  const odProbe = path.join(config.oneDriveRoot || 'C:\\Users', 'g06l-nonexistent-probe.bin');
  assert.throws(() => assertContentReadAllowed(odProbe));
});
