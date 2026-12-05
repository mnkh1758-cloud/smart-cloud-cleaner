import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import {
  MockGoogleDriveApi,
  DRIVE_METADATA_READONLY_SCOPE,
  FORBIDDEN_DRIVE_SCOPES,
  DriveAuthExpiredError,
  DriveRateLimitError,
  DriveApiError,
  defaultMockDriveFiles,
} from '../src/providers/mockGoogleDriveApi.js';
import { GoogleDriveProvider } from '../src/providers/GoogleDriveProvider.js';
import {
  crossCompare,
  CROSS_CLASS,
  normalizeChecksumAlgo,
} from '../src/compare/crossCompare.js';
import { closeDb, getDb } from '../src/db.js';
import {
  addProtectRule,
  removeProtectRule,
  listProtectRules,
} from '../src/protect/registry.js';

function isolateDb() {
  const dbPath = path.join(
    config.dataDir,
    `g06-test-${process.pid}-${Date.now()}.sqlite`,
  );
  closeDb();
  config.dbPath = dbPath;
  getDb();
  return { dbPath };
}

test('G06-C: preferred scope is metadata.readonly; write scopes forbidden', () => {
  const api = new MockGoogleDriveApi({ connected: true });
  assert.equal(api.preferredScope, DRIVE_METADATA_READONLY_SCOPE);
  assert.equal(api.assertsReadOnlyScope(), true);
  for (const bad of FORBIDDEN_DRIVE_SCOPES) {
    const evil = new MockGoogleDriveApi({ connected: true, scope: bad });
    assert.throws(() => evil.assertsReadOnlyScope(), /スコープ|拒否/);
  }
  const provider = new GoogleDriveProvider(api);
  assert.equal(provider.preferredScope, DRIVE_METADATA_READONLY_SCOPE);
  assert.equal(provider.id, 'google_drive');
});

test('G06-C: unconnected detectRoot shows 未接続; no real OAuth', () => {
  const provider = new GoogleDriveProvider(
    new MockGoogleDriveApi({ connected: false }),
  );
  const root = provider.detectRoot();
  assert.equal(root.connected, false);
  assert.equal(root.labelJa, '未接続');
  assert.equal(root.mock, true);
  assert.equal(config.realOrganizeEnabled, false);
});

test('G06-C: mock list pagination across pages', async () => {
  const files = [];
  for (let i = 0; i < 7; i++) {
    files.push({
      id: `f-${i}`,
      name: `file-${i}.txt`,
      mimeType: 'text/plain',
      size: String(100 + i),
      sha256Checksum: `${String(i).repeat(64)}`.slice(0, 64),
      parents: ['root'],
    });
  }
  const api = new MockGoogleDriveApi({
    connected: true,
    pageSize: 3,
    files,
  });
  const page1 = await api.listFiles({ pageSize: 3 });
  assert.equal(page1.files.length, 3);
  assert.ok(page1.nextPageToken);
  const page2 = await api.listFiles({
    pageSize: 3,
    pageToken: page1.nextPageToken,
  });
  assert.equal(page2.files.length, 3);
  const page3 = await api.listFiles({
    pageSize: 3,
    pageToken: page2.nextPageToken,
  });
  assert.equal(page3.files.length, 1);
  assert.equal(page3.nextPageToken, undefined);

  const provider = new GoogleDriveProvider(api);
  const seen = [];
  const summary = await provider.enumerateMetadata({ pageSize: 3 }, (e) => {
    seen.push(e);
  });
  assert.equal(summary.pages, 3);
  assert.equal(summary.complete, true);
  assert.equal(seen.filter((e) => !e.isDir).length, 7);
});

test('G06-C: native Docs, shortcuts, checksum absent mapped correctly', async () => {
  const api = new MockGoogleDriveApi({
    connected: true,
    pageSize: 50,
    files: defaultMockDriveFiles(),
  });
  const provider = new GoogleDriveProvider(api);
  const entries = [];
  const summary = await provider.enumerateMetadata({}, (e) => entries.push(e));

  const native = entries.filter((e) => e.isNativeGoogleDoc);
  assert.ok(native.length >= 2);
  for (const n of native) {
    assert.equal(n.logicalSize, null);
    assert.equal(n.checksum, null);
    assert.equal(n.checksumAlgo, null);
  }

  const shortcuts = entries.filter((e) => e.isShortcut);
  assert.ok(shortcuts.length >= 1);
  assert.equal(shortcuts[0].shortcutTargetId, 'bin-photo-1');

  const noHash = entries.find((e) => e.remoteId === 'bin-no-hash');
  assert.ok(noHash);
  assert.equal(noHash.checksum, null);
  assert.ok(summary.checksumAbsentCount >= 1);

  const pdf = entries.find((e) => e.remoteId === 'bin-doc-pdf');
  assert.ok(pdf);
  assert.equal(pdf.checksumAlgo, 'md5');
  assert.ok(pdf.md5Checksum);
  assert.equal(pdf.sha256Checksum, null);
});

test('G06-C: auth expired / rate limit / content download refused', async () => {
  const authApi = new MockGoogleDriveApi({
    connected: true,
    authExpired: true,
  });
  await assert.rejects(() => authApi.listFiles(), DriveAuthExpiredError);

  const rateApi = new MockGoogleDriveApi({
    connected: true,
    rateLimited: true,
  });
  await assert.rejects(() => rateApi.listFiles(), DriveRateLimitError);

  const ok = new MockGoogleDriveApi({ connected: true });
  await assert.rejects(
    () => ok.downloadContent('bin-photo-1'),
    (err) =>
      err instanceof DriveApiError &&
      err.code === 'CONTENT_DOWNLOAD_FORBIDDEN',
  );

  const provider = new GoogleDriveProvider(ok);
  await assert.rejects(
    () => provider.readContentForImageSimilar('bin-photo-1'),
    /ダウンロード|CONTENT_DOWNLOAD/,
  );
});

test('G06-D: cross-compare exact same-algo, name+size, never mix MD5/SHA-256', () => {
  assert.equal(normalizeChecksumAlgo('SHA-256'), 'sha256');
  assert.equal(normalizeChecksumAlgo('md5'), 'md5');

  const left = {
    provider: 'onedrive',
    complete: true,
    files: [
      {
        id: 'od-1',
        path: '/od/vacation.jpg',
        name: 'vacation.jpg',
        logicalSize: 204800,
        checksumAlgo: 'sha256',
        checksum:
          '1111111111111111111111111111111111111111111111111111111111111111',
      },
      {
        id: 'od-2',
        path: '/od/report.pdf',
        name: 'report.pdf',
        logicalSize: 4096,
        checksumAlgo: 'md5',
        checksum: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
      {
        id: 'od-only',
        path: '/od/only-left.txt',
        name: 'only-left.txt',
        logicalSize: 10,
        checksumAlgo: 'sha256',
        checksum: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
      },
      {
        id: 'od-mix',
        path: '/od/mixed.bin',
        name: 'mixed.bin',
        logicalSize: 50,
        checksumAlgo: 'sha256',
        checksum: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
      },
    ],
  };
  const right = {
    provider: 'google_drive',
    complete: true,
    files: [
      {
        id: 'gd-1',
        path: 'gdrive:bin-photo-1/vacation.jpg',
        name: 'vacation.jpg',
        logicalSize: 204800,
        checksumAlgo: 'sha256',
        checksum:
          '1111111111111111111111111111111111111111111111111111111111111111',
      },
      {
        id: 'gd-2',
        path: 'gdrive:bin-doc-pdf/report.pdf',
        name: 'report.pdf',
        logicalSize: 4096,
        checksumAlgo: 'md5',
        checksum: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
      {
        id: 'gd-name',
        path: 'gdrive:x/vacation (1).jpg',
        name: 'vacation (1).jpg',
        logicalSize: 999,
        checksumAlgo: null,
        checksum: null,
      },
      {
        id: 'gd-mix',
        path: 'gdrive:y/mixed.bin',
        name: 'mixed.bin',
        logicalSize: 50,
        checksumAlgo: 'md5',
        checksum: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      },
    ],
  };

  const result = crossCompare(left, right);
  assert.equal(result.bothSurveysComplete, true);
  // GOAL 06 LIVE: both_exact is SHA-256 only; MD5 is candidate
  assert.ok(result.counts.bothExact >= 1);
  assert.ok(
    result.classifications.bothExact.every((g) => g.checksumAlgo === 'sha256'),
  );
  assert.ok(result.counts.md5Candidates >= 1);
  // Never create an exact group that mixes algos
  for (const g of result.classifications.bothExact) {
    const algos = new Set(
      g.members.map((m) => normalizeChecksumAlgo(m.checksumAlgo)),
    );
    assert.equal(algos.size, 1);
  }
  assert.ok(result.counts.oneSideOnly >= 1);
  assert.ok(
    result.classifications.unconfirmed.some(
      (u) => u.reason === 'checksum_algo_mismatch',
    ),
  );
  assert.equal(result.capacity.reclaimable.similar, 0);
  assert.equal(result.capacity.reclaimable.md5Exact, 0);
  assert.ok(result.capacity.reclaimable.confirmed >= 0);
  assert.ok(result.capacity.buckets.sha_exact);
});

test('G06-D: incomplete survey → 未確認; one-side-only withheld', () => {
  const left = {
    provider: 'onedrive',
    complete: false,
    files: [
      {
        id: 'a',
        path: '/od/a.txt',
        name: 'a.txt',
        logicalSize: 1,
        checksumAlgo: 'sha256',
        checksum: 'a'.repeat(64),
      },
    ],
  };
  const right = {
    provider: 'google_drive',
    complete: true,
    files: [
      {
        id: 'b',
        path: 'gdrive:b/b.txt',
        name: 'b.txt',
        logicalSize: 2,
        checksumAlgo: 'sha256',
        checksum: 'b'.repeat(64),
      },
    ],
  };
  const result = crossCompare(left, right);
  assert.equal(result.bothSurveysComplete, false);
  assert.equal(result.counts.oneSideOnly, 0);
  assert.equal(result.classifications.oneSideOnly.length, 0);
  assert.ok(result.counts.unconfirmed >= 2);
  assert.ok(
    result.classifications.unconfirmed.every(
      (u) => u.class === CROSS_CLASS.UNCONFIRMED,
    ),
  );
});

test('G06-D: protect reduces reclaimable; capacity buckets separated', () => {
  isolateDb();
  const rule = addProtectRule({
    path: '/od/protected',
    label: 'g06-protect',
  });
  try {
    const left = {
      provider: 'onedrive',
      complete: true,
      files: [
        {
          id: 'p1',
          path: path.join('/od/protected', 'dup.bin'),
          name: 'dup.bin',
          logicalSize: 1000,
          checksumAlgo: 'sha256',
          checksum: 'f'.repeat(64),
        },
      ],
    };
    const right = {
      provider: 'google_drive',
      complete: true,
      files: [
        {
          id: 'p2',
          path: 'gdrive:z/dup.bin',
          name: 'dup.bin',
          logicalSize: 1000,
          checksumAlgo: 'sha256',
          checksum: 'f'.repeat(64),
        },
      ],
    };
    const result = crossCompare(left, right);
    assert.equal(result.counts.bothExact, 1);
    const members = result.classifications.bothExact[0].members;
    assert.ok(members.some((m) => m.protected));
    // One protected + one unprotected → keep one → reclaimable 0
    assert.equal(result.capacity.reclaimable.confirmed, 0);
    assert.ok(result.capacity.protectedFileCount >= 1);
  } finally {
    removeProtectRule(rule.id);
    assert.ok(!listProtectRules().some((r) => r.id === rule.id));
  }
});

test('G06-E: easy UI exposes Googleドライブ + 比べる; no delete/migrate', () => {
  const html = fs.readFileSync(
    path.join(config.appRoot, 'public', 'index.html'),
    'utf8',
  );
  assert.match(html, /Googleドライブ/);
  assert.match(html, /ワンドライブとGoogleドライブを比べる/);
  assert.match(html, /未接続/);
  assert.match(html, /調べるだけ/);
  assert.match(html, /無断でダウンロードしません/);
  assert.match(html, /接続する/);
  assert.match(html, /切断する/);
  assert.doesNotMatch(html, /data-place="delete"/);
  assert.doesNotMatch(html, /移行する/);
  assert.doesNotMatch(html, /削除する/);

  const easy = fs.readFileSync(
    path.join(config.appRoot, 'public', 'easy.js'),
    'utf8',
  );
  assert.match(easy, /openGoogleDrivePanel/);
  assert.match(easy, /openCrossComparePanel/);
  assert.match(easy, /\/api\/google-drive\/status/);
  assert.match(easy, /\/api\/google-drive\/connect/);
  assert.match(easy, /\/api\/compare\/cross/);
});

test('G06: realOrganize stays disabled; phase GOAL-06*', () => {
  assert.equal(config.realOrganizeEnabled, false);
  assert.match(config.phase, /^GOAL-06/);
  // Windows packaging scripts exist but this slice must not modify them
  assert.ok(fs.existsSync(path.join(config.appRoot, 'scripts', 'launch.ps1')));
  assert.ok(
    fs.existsSync(path.join(config.appRoot, 'scripts', 'package-release.mjs')),
  );
});
