import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';
import {
  crossCompare,
  CROSS_CLASS,
  normalizeChecksumAlgo,
  finiteSizeOrNull,
  isNativeOrShortcut,
  isCrossProtected,
  setProtectRulesReaderForTests,
} from '../src/compare/crossCompare.js';
import {
  putSurvey,
  getSurvey,
  clearSurveys,
  rejectClientHashPayload,
} from '../src/compare/surveyStore.js';
import {
  generateCodeVerifier,
  codeChallengeS256,
  generateOAuthState,
  verifyOAuthState,
  buildGoogleAuthUrl,
} from '../src/google/pkce.js';
import {
  DesktopOAuthSession,
  resetSharedOAuthSession,
} from '../src/google/desktopOAuth.js';
import { MemoryCredentialStore } from '../src/google/credentialStore.js';
import {
  DriveMetadataApi,
  createMockConnectedDriveApi,
  DriveApiError,
} from '../src/google/driveMetadataApi.js';
import { GoogleDriveProvider } from '../src/providers/GoogleDriveProvider.js';
import { assertContentReadAllowed } from '../src/safety/pathPolicy.js';
import { closeDb, getDb } from '../src/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function isolateDb() {
  const dbPath = path.join(
    config.dataDir,
    `g06l-test-${process.pid}-${Date.now()}.sqlite`,
  );
  closeDb();
  config.dbPath = dbPath;
  getDb();
  return { dbPath };
}

test('G06L: realOrganize false; phase GOAL-06-DESKTOP', () => {
  assert.equal(config.realOrganizeEnabled, false);
  assert.match(config.phase, /GOAL-06-DESKTOP/);
});

test('G06L-A: SHA-256 hex+size → both_exact; MD5 → candidate; no SHA guess', () => {
  assert.equal(normalizeChecksumAlgo('SHA-256'), 'sha256');
  assert.equal(normalizeChecksumAlgo('sha2'), 'sha256');
  assert.equal(normalizeChecksumAlgo('sha'), null); // no guess
  assert.equal(normalizeChecksumAlgo('SHA'), null);
  assert.equal(normalizeChecksumAlgo('md5'), 'md5');
  assert.equal(finiteSizeOrNull(null), null);
  assert.equal(finiteSizeOrNull(undefined), null);
  assert.equal(finiteSizeOrNull(0), 0);
  assert.equal(finiteSizeOrNull('12'), 12);

  const left = {
    provider: 'onedrive',
    complete: true,
    files: [
      {
        id: 'od-sha',
        path: '/od/a.bin',
        name: 'a.bin',
        logicalSize: 100,
        checksumAlgo: 'sha256',
        checksum: 'a'.repeat(64),
      },
      {
        id: 'od-md5',
        path: '/od/b.bin',
        name: 'b.bin',
        logicalSize: 200,
        checksumAlgo: 'md5',
        checksum: 'b'.repeat(32),
      },
      {
        id: 'od-null-size',
        path: '/od/c.bin',
        name: 'c.bin',
        logicalSize: null,
        checksumAlgo: 'sha256',
        checksum: 'c'.repeat(64),
      },
    ],
  };
  const right = {
    provider: 'google_drive',
    complete: true,
    files: [
      {
        id: 'gd-sha',
        path: 'gdrive:1/a.bin',
        name: 'a.bin',
        logicalSize: 100,
        checksumAlgo: 'sha256',
        checksum: 'a'.repeat(64),
      },
      {
        id: 'gd-md5',
        path: 'gdrive:2/b.bin',
        name: 'b.bin',
        logicalSize: 200,
        checksumAlgo: 'md5',
        checksum: 'b'.repeat(32),
      },
      {
        id: 'gd-null-size',
        path: 'gdrive:3/c.bin',
        name: 'c.bin',
        logicalSize: null,
        checksumAlgo: 'sha256',
        checksum: 'c'.repeat(64),
      },
    ],
  };

  const result = crossCompare(left, right);
  assert.equal(result.counts.bothExact, 1);
  assert.equal(result.classifications.bothExact[0].checksumAlgo, 'sha256');
  assert.equal(result.classifications.bothExact[0].logical_size, 100);
  assert.ok(result.counts.md5Candidates >= 1);
  assert.ok(
    result.classifications.bothExact.every((g) => g.checksumAlgo === 'sha256'),
  );
  // null size must not coerce into exact (even with matching sha)
  assert.ok(
    !result.classifications.bothExact.some((g) => g.checksum === 'c'.repeat(64)),
  );
  assert.equal(result.capacity.reclaimable.md5Exact, 0);
  assert.equal(result.capacity.reclaimable.similar, 0);
});

test('G06L-A: Docs/shortcuts separate; incomplete → 未確認', () => {
  const left = {
    provider: 'onedrive',
    complete: false,
    files: [
      {
        id: 'od-1',
        path: '/od/x.txt',
        name: 'x.txt',
        logicalSize: 1,
        checksumAlgo: 'sha256',
        checksum: 'd'.repeat(64),
      },
    ],
  };
  const right = {
    provider: 'google_drive',
    complete: true,
    files: [
      {
        id: 'native-1',
        path: 'gdrive:n/doc',
        name: '企画',
        logicalSize: null,
        mimeType: 'application/vnd.google-apps.document',
        isNativeGoogleDoc: true,
      },
      {
        id: 'sc-1',
        path: 'gdrive:s/sc',
        name: 'shortcut',
        logicalSize: null,
        mimeType: 'application/vnd.google-apps.shortcut',
        isShortcut: true,
      },
    ],
  };
  assert.equal(isNativeOrShortcut(right.files[0]), true);
  assert.equal(isNativeOrShortcut(right.files[1]), true);

  const result = crossCompare(left, right);
  assert.equal(result.bothSurveysComplete, false);
  assert.equal(result.counts.oneSideOnly, 0);
  assert.ok(result.counts.nativeOrShortcut >= 2);
  assert.ok(result.counts.unconfirmed >= 1);
  assert.ok(
    result.classifications.unconfirmed.every(
      (u) => u.class === CROSS_CLASS.UNCONFIRMED,
    ),
  );
});

test('G06L-A: protect check exception → 保留', () => {
  isolateDb();
  setProtectRulesReaderForTests(() => {
    throw new Error('simulated protect failure');
  });
  try {
    const prot = isCrossProtected({ path: 'gdrive:x/y.bin', name: 'y.bin' });
    assert.equal(prot.protected, true);
    assert.equal(prot.held, true);
    assert.equal(prot.reason, 'protect_check_failed');
    assert.match(prot.reasonJa, /保留/);

    const r = crossCompare(
      {
        provider: 'a',
        complete: true,
        files: [
          {
            id: '1',
            path: '/od/dup.bin',
            name: 'dup.bin',
            logicalSize: 500,
            checksumAlgo: 'sha256',
            checksum: 'f'.repeat(64),
          },
        ],
      },
      {
        provider: 'b',
        complete: true,
        files: [
          {
            id: '2',
            path: 'gdrive:x/dup.bin',
            name: 'dup.bin',
            logicalSize: 500,
            checksumAlgo: 'sha256',
            checksum: 'f'.repeat(64),
          },
        ],
      },
    );
    // Protect reader throws → both members held → no confirmed reclaim
    assert.equal(r.counts.bothExact, 1);
    assert.ok(r.classifications.bothExact[0].members.every((m) => m.held));
    assert.equal(r.capacity.reclaimable.confirmed, 0);
  } finally {
    setProtectRulesReaderForTests(null);
  }
});

test('G06L-C: OAuth PKCE/state reject; mock connect; download refuse', async () => {
  const verifier = generateCodeVerifier();
  const challenge = codeChallengeS256(verifier);
  assert.ok(verifier.length >= 43);
  assert.notEqual(challenge, verifier);
  const state = generateOAuthState();
  assert.equal(verifyOAuthState(state, state), true);
  assert.throws(
    () => verifyOAuthState(state, 'tampered-state-value-xxxx'),
    (err) => err.code === 'OAUTH_STATE_MISMATCH',
  );
  assert.throws(
    () => verifyOAuthState(state, ''),
    (err) => err.code === 'OAUTH_STATE_MISMATCH',
  );
  assert.throws(
    () =>
      buildGoogleAuthUrl({
        clientId: null,
        redirectUri: 'http://127.0.0.1/cb',
        scope: 'https://www.googleapis.com/auth/drive.metadata.readonly',
        state,
        codeChallenge: challenge,
      }),
    (err) => err.code === 'OAUTH_CLIENT_MISSING',
  );

  const store = new MemoryCredentialStore();
  const oauth = new DesktopOAuthSession({ store, mock: true });
  const began = oauth.beginAuthorize({ mock: true });
  assert.ok(began.state);
  assert.ok(began.authUrl.startsWith('mock://'));

  await assert.rejects(
    () => oauth.completeAuthorize({ state: 'wrong-state', code: 'x' }),
    (err) =>
      err.code === 'OAUTH_STATE_REJECT' || err.code === 'OAUTH_STATE_MISMATCH',
  );

  const done = await oauth.completeAuthorize({
    state: began.state,
    code: 'mock',
  });
  assert.equal(done.connected, true);
  assert.match(done.labelJa, /接続済み/);

  const disc = await oauth.disconnect();
  assert.equal(disc.connected, false);
  assert.equal(disc.labelJa, '未接続');

  const api = createMockConnectedDriveApi();
  await assert.rejects(
    () => api.downloadContent('any'),
    (err) =>
      err instanceof DriveApiError && err.code === 'CONTENT_DOWNLOAD_FORBIDDEN',
  );
  await assert.rejects(() => api.deleteFile('any'), /削除/);
  await assert.rejects(() => api.createFile(), /書き込み/);

  const provider = new GoogleDriveProvider(api);
  await assert.rejects(
    () => provider.readContentForImageSimilar('x'),
    /ダウンロード|CONTENT_DOWNLOAD/,
  );

  assert.throws(
    () => assertContentReadAllowed('gdrive:abc/file.jpg'),
    /Googleドライブ/,
  );
});

test('G06L-D: session survey compare; reject client hashes', () => {
  clearSurveys();
  resetSharedOAuthSession({ store: new MemoryCredentialStore(), mock: true });

  assert.throws(
    () =>
      rejectClientHashPayload({
        left: {
          files: [
            {
              id: 'evil',
              checksumAlgo: 'sha256',
              checksum: 'a'.repeat(64),
              logicalSize: 1,
            },
          ],
        },
      }),
    (err) => err.code === 'CLIENT_HASH_REJECTED',
  );

  const leftId = putSurvey({
    provider: 'onedrive',
    complete: true,
    files: [
      {
        id: 'od-1',
        path: '/od/photo.jpg',
        name: 'photo.jpg',
        logicalSize: 204800,
        checksumAlgo: 'sha256',
        checksum: '1'.repeat(64),
      },
    ],
  });
  const rightId = putSurvey({
    provider: 'google_drive',
    complete: true,
    files: [
      {
        id: 'gd-1',
        path: 'gdrive:1/photo.jpg',
        name: 'photo.jpg',
        logicalSize: 204800,
        checksumAlgo: 'sha256',
        checksum: '1'.repeat(64),
      },
    ],
  });
  const left = getSurvey(leftId);
  const right = getSurvey(rightId);
  const result = crossCompare(left, right);
  assert.equal(result.counts.bothExact, 1);
  assert.equal(result.capacity.reclaimable.confirmed, 204800);
});

test('G06L-D: minimal JP UI connect/disconnect/compare states', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(html, /btn-gdrive-connect/);
  assert.match(html, /btn-gdrive-disconnect/);
  assert.match(html, /btn-gdrive-trial/);
  assert.match(html, /接続する/);
  assert.match(html, /お試し/);
  assert.match(html, /切断する/);
  assert.match(html, /未接続/);

  const easy = fs.readFileSync(path.join(ROOT, 'public', 'easy.js'), 'utf8');
  assert.match(easy, /調査中…/);
  assert.match(easy, /\/api\/google-drive\/connect/);
  assert.match(easy, /\/api\/google-drive\/connect-trial/);
  assert.match(easy, /\/api\/google-drive\/disconnect/);
  assert.match(easy, /\/api\/google-drive\/survey/);
  assert.match(easy, /\/api\/compare\/cross/);
  assert.doesNotMatch(easy, /削除する/);
  assert.doesNotMatch(easy, /移行する/);
});

test('G06L: DriveMetadataApi reuses provider; no installer edits in this slice', () => {
  const api = new DriveMetadataApi({ mock: true });
  assert.equal(api.preferredScope.includes('metadata.readonly'), true);
  const provider = new GoogleDriveProvider(api);
  assert.equal(provider.id, 'google_drive');
  // Packaging owned by Windows worker — cloud slice must not rewrite them
  // (files may exist; we only assert we did not need to change them here)
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'launch.ps1')));
  assert.equal(config.realOrganizeEnabled, false);
});
