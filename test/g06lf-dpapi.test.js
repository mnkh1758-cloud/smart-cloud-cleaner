import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import {
  MemoryCredentialStore,
  WindowsDpapiCredentialStore,
  createDefaultCredentialStore,
} from '../src/google/credentialStore.js';
import { isDpapiAvailable, dpapiProtect, dpapiUnprotect } from '../src/win/dpapi.js';

test('G06LF: DPAPI round-trip on Windows (or skip unavailable)', () => {
  if (process.platform !== 'win32') {
    assert.equal(isDpapiAvailable(), false);
    return;
  }
  assert.equal(isDpapiAvailable(), true);
  const blob = dpapiProtect('{"access_token":"test-token-not-real"}');
  assert.ok(blob.length > 20);
  assert.doesNotMatch(blob, /test-token-not-real/);
  const plain = dpapiUnprotect(blob);
  assert.match(plain, /test-token-not-real/);
});

test('G06LF: WindowsDpapiCredentialStore persists without plaintext', async () => {
  if (process.platform !== 'win32' || !isDpapiAvailable()) return;
  const dir = path.join(config.dataDir, 'secrets', 'g06lf-dpapi-test');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'cred.dpapi.json');
  const store = new WindowsDpapiCredentialStore(file);
  assert.equal(store.backend, 'windows_dpapi');
  await store.set({
    access_token: 'atk-secret',
    refresh_token: 'rtk-secret',
    scope: 'https://www.googleapis.com/auth/drive.metadata.readonly',
  });
  const raw = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(raw, /atk-secret/);
  assert.doesNotMatch(raw, /rtk-secret/);
  const store2 = new WindowsDpapiCredentialStore(file);
  const got = await store2.get();
  assert.equal(got.access_token, 'atk-secret');
  await store2.delete();
  assert.equal(await store2.get(), null);
});

test('G06LF: session-only store when SCC_OAUTH_SESSION_ONLY=1', async () => {
  const prev = process.env.SCC_OAUTH_SESSION_ONLY;
  process.env.SCC_OAUTH_SESSION_ONLY = '1';
  try {
    const store = createDefaultCredentialStore();
    assert.equal(store.backend, 'memory');
    assert.ok(store instanceof MemoryCredentialStore);
  } finally {
    if (prev === undefined) delete process.env.SCC_OAUTH_SESSION_ONLY;
    else process.env.SCC_OAUTH_SESSION_ONLY = prev;
  }
});

test('G06LF: write scopes refused by credential store', async () => {
  const store = new MemoryCredentialStore();
  await assert.rejects(
    () =>
      store.set({
        access_token: 'x',
        scope: 'https://www.googleapis.com/auth/drive',
      }),
    /書き込み/,
  );
});
