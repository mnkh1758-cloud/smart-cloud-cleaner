import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import { seedFixtures } from '../src/testdata/seedFixtures.js';
import { normalizeFilename, l1Key } from '../src/normalize/filename.js';
import { classifyLocality, ATTR } from '../src/win/attributes.js';
import {
  assertContentReadAllowed,
  assertWritablePath,
  classifyScanRoot,
} from '../src/safety/pathPolicy.js';
import { sha256File } from '../src/hash/sha256.js';
import { runTestDataScan } from '../src/scanner/runScan.js';
import { buildL1Groups, listL1Groups } from '../src/duplicates/l1.js';
import { buildExactHashGroups, listExactGroups } from '../src/duplicates/exact.js';
import {
  addProtectRule,
  isProtectedPath,
  removeProtectRule,
  listProtectRules,
} from '../src/protect/registry.js';
import { buildCapacityReport } from '../src/report/capacity.js';
import { LocalFolderProvider } from '../src/providers/LocalFolderProvider.js';

test('D: filename normalization NFKC / copy suffixes', () => {
  const a = normalizeFilename('photo (1).jpg');
  const b = normalizeFilename('photo（2）.jpg');
  const c = normalizeFilename('photo - コピー.jpg');
  assert.equal(a.normalized_key, 'photo.jpg');
  assert.equal(b.normalized_key, 'photo.jpg');
  assert.equal(c.normalized_key, 'photo.jpg');
  assert.equal(a.copy_suspect, true);
  assert.equal(l1Key(100, 'photo (1).jpg'), '100::photo.jpg');
});

test('C: online-only classification signals', () => {
  assert.equal(
    classifyLocality({
      raw: ATTR.RECALL_ON_DATA_ACCESS,
      logicalSize: 10,
      onDiskSize: 0,
    }),
    'online_only',
  );
  assert.equal(
    classifyLocality({
      raw: ATTR.OFFLINE,
      logicalSize: 10,
      onDiskSize: 10,
    }),
    'online_only',
  );
  assert.equal(
    classifyLocality({
      raw: ATTR.NORMAL,
      logicalSize: 100,
      onDiskSize: 100,
    }),
    'local',
  );
  assert.equal(
    classifyLocality({
      raw: ATTR.REPARSE_POINT | ATTR.UNPINNED,
      logicalSize: 100000,
      onDiskSize: 100,
    }),
    'online_only',
  );
  assert.equal(
    classifyLocality({ raw: null, logicalSize: 1, onDiskSize: 1 }),
    'unknown',
  );
});

test('B: write / content gates', () => {
  assert.doesNotThrow(() => assertWritablePath(path.join(config.dataDir, 'x.sqlite')));
  assert.throws(() => assertWritablePath('C:\\Windows\\Temp\\scc-not-allowed.bin'));
  assert.throws(() => assertContentReadAllowed(path.join(config.oneDriveRoot, 'any.bin')));
  const kind = classifyScanRoot(config.oneDriveRoot);
  assert.equal(kind.contentHashAllowed, false);
});

test('A-J pipeline on dedicated testdata', async () => {
  const seeded = await seedFixtures();
  assert.ok(fs.existsSync(seeded.root));
  assert.doesNotThrow(() => assertContentReadAllowed(seeded.files[0]));

  // Cap entries so leftover perf trees cannot hang the suite (G06-A).
  const result = await runTestDataScan({ maxEntries: 800, maxDepth: 12 });
  assert.ok(result.scanRunId);
  assert.equal(result.contentHashAllowed, true);
  assert.ok(result.summary.fileCount >= 5);

  const l1 = buildL1Groups(result.scanRunId);
  assert.ok(l1.groupCount >= 1);
  const l1Groups = listL1Groups(result.scanRunId);
  assert.ok(l1Groups.some((g) => g.member_count >= 2));

  const digest = await sha256File(seeded.files[0]);
  assert.match(digest, /^[a-f0-9]{64}$/);

  const l3 = await buildExactHashGroups(result.scanRunId);
  assert.ok(l3.hashed >= 5);
  assert.ok(l3.groupCount >= 1);
  const exact = listExactGroups(result.scanRunId);
  assert.ok(exact.some((g) => g.member_count >= 2));

  const rule = addProtectRule({
    path: path.join(seeded.root, 'nested'),
    label: 'fixture-nested',
  });
  assert.ok(
    isProtectedPath(path.join(seeded.root, 'nested', 'a', 'readme.txt')).protected,
  );
  assert.ok(listProtectRules().some((r) => r.id === rule.id));

  const report = buildCapacityReport(result.scanRunId);
  assert.equal(report.scanRun.id, result.scanRunId);
  assert.ok(Array.isArray(report.byLocality));
  assert.ok(report.capacitySeparated);
  assert.ok(typeof report.capacitySeparated.logicalBytes === 'number');

  removeProtectRule(rule.id);
});

test('I: LocalFolderProvider is separated from OneDrive', async () => {
  await seedFixtures();
  const p = new LocalFolderProvider(config.testDataDir);
  assert.equal(p.id, 'testdata');
  assert.equal(p.detectRoot().exists, true);
  let files = 0;
  await p.enumerateMetadata({ maxEntries: 100, maxDepth: 10 }, (e) => {
    if (!e.isDir) files += 1;
  });
  assert.ok(files >= 1);
});
