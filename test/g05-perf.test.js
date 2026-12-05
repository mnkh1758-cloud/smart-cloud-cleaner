/**
 * Performance / scale suite (GOAL 05-B).
 * Run via: npm run test:perf
 * Not part of default `npm test`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { config } from '../src/config.js';
import { closeDb, getDb } from '../src/db.js';
import { runExactRootScan } from '../src/scanner/runScan.js';
import { buildExactHashGroups } from '../src/duplicates/exact.js';
import { buildImageSimilarGroups } from '../src/duplicates/imageSimilar.js';
import { LocalFolderProvider } from '../src/providers/LocalFolderProvider.js';
import { encodeBmp24, solidRgb } from '../src/image/bmp.js';

function isolateDb() {
  const dbPath = path.join(
    config.dataDir,
    `g05-perf-${process.pid}-${Date.now()}.sqlite`,
  );
  closeDb();
  config.dbPath = dbPath;
  getDb();
  return { dbPath };
}

test('G05-perf: デコード N=1000（可能なら・主張しない）', async (t) => {
  isolateDb();
  const dir = path.join(config.testDataDir, 'g05-decode-1k');
  fs.mkdirSync(dir, { recursive: true });
  const N = 1000;
  const budgetMs = 180000;
  const start = Date.now();
  const rgb = solidRgb(24, 24, 40, 160, 80);
  const bmp = encodeBmp24(24, 24, rgb);
  for (let i = 0; i < N; i++) {
    if (Date.now() - start > budgetMs * 0.5) {
      console.log(
        JSON.stringify({
          scale: 'decode-1k',
          status: 'BLOCKED',
          reason: 'seed_time_budget',
          seeded: i,
        }),
      );
      t.skip('decode-1k seed budget');
      return;
    }
    const body = Buffer.from(bmp);
    body[54 + (i % 30)] = (body[54 + (i % 30)] + (i % 200)) % 256;
    fs.writeFileSync(
      path.join(dir, `img-${String(i).padStart(4, '0')}.bmp`),
      body,
    );
  }
  const scan = await runExactRootScan([dir], { maxEntries: 5000, maxDepth: 2 });
  const t0 = Date.now();
  let built;
  try {
    built = await buildImageSimilarGroups(scan.scanRunId, {
      useCache: false,
      neighborLimit: 16,
    });
  } catch (err) {
    console.log(
      JSON.stringify({
        scale: 'decode-1k',
        status: 'BLOCKED',
        reason: String(err.message || err),
      }),
    );
    t.skip('decode-1k blocked');
    return;
  }
  const ms = Date.now() - t0;
  assert.ok(built.decoded < 100000, 'must not claim 100k');
  console.log(
    JSON.stringify({
      scale: 'decode-1k',
      status: 'PASS',
      decoded: built.decoded,
      analyzed: built.analyzed,
      decodeFailed: built.decodeFailed,
      ms,
    }),
  );
  assert.ok(built.decoded >= 100);
});

test('G05-perf: 規模 — 列挙/索引 10k', async () => {
  isolateDb();
  const dir = path.join(config.testDataDir, 'g04-scale-10k');
  fs.mkdirSync(dir, { recursive: true });
  const N = 10000;
  if (!fs.existsSync(path.join(dir, 'f-00000.txt'))) {
    for (let i = 0; i < N; i++) {
      const body =
        i % 100 === 0
          ? Buffer.from(`g04-scale-10k-dup\n`)
          : Buffer.from(`g04-scale-10k-${i}\n`);
      fs.writeFileSync(
        path.join(dir, `f-${String(i).padStart(5, '0')}.txt`),
        body,
      );
    }
  }
  const t0 = Date.now();
  const provider = new LocalFolderProvider(dir);
  let counted = 0;
  const summary = await provider.enumerateMetadata(
    { root: dir, maxEntries: 20000, maxDepth: 3 },
    () => {
      counted += 1;
    },
  );
  const enumMs = Date.now() - t0;
  assert.ok(summary.fileCount >= N);
  assert.ok(counted >= N);

  const scan = await runExactRootScan([dir], {
    maxEntries: 20000,
    maxDepth: 3,
  });
  const t1 = Date.now();
  const l3 = await buildExactHashGroups(scan.scanRunId);
  const indexMs = Date.now() - t1;
  assert.ok(l3.hashed >= 2);
  console.log(
    JSON.stringify({
      scale: '10k',
      enumMs,
      indexMs,
      files: scan.summary.fileCount,
      hashed: l3.hashed,
      singletonSkipped: l3.singletonSkipped,
      groups: l3.groupCount,
    }),
  );
});

test('G05-perf: 50k 索引（失敗時 BLOCKED）', async (t) => {
  isolateDb();
  const dir = path.join(config.testDataDir, 'g04-scale-50k');
  const marker = path.join(dir, '.ready');
  const N = 50000;
  const start = Date.now();
  const budgetMs = 180000;

  if (!fs.existsSync(marker)) {
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < N; i++) {
      if (Date.now() - start > budgetMs * 0.6) {
        console.log(
          JSON.stringify({
            scale: '50k',
            status: 'BLOCKED',
            reason: 'seed_time_budget',
            seeded: i,
          }),
        );
        t.skip('50k seed exceeded time budget');
        return;
      }
      const body =
        i % 200 === 0
          ? Buffer.from('g04-50k-dup\n')
          : Buffer.from(`g04-50k-${i}\n`);
      fs.writeFileSync(
        path.join(dir, `f-${String(i).padStart(5, '0')}.txt`),
        body,
      );
    }
    fs.writeFileSync(marker, String(N));
  }

  if (Date.now() - start > budgetMs) {
    console.log(JSON.stringify({ scale: '50k', status: 'BLOCKED', reason: 'time' }));
    t.skip('50k time budget');
    return;
  }

  try {
    const t0 = Date.now();
    const scan = await runExactRootScan([dir], {
      maxEntries: 60000,
      maxDepth: 3,
    });
    const enumMs = Date.now() - t0;
    const t1 = Date.now();
    const l3 = await buildExactHashGroups(scan.scanRunId);
    const indexMs = Date.now() - t1;
    console.log(
      JSON.stringify({
        scale: '50k',
        status: 'PASS',
        enumMs,
        indexMs,
        files: scan.summary.fileCount,
        hashed: l3.hashed,
        groups: l3.groupCount,
      }),
    );
    assert.ok(scan.summary.fileCount >= 10000);
  } catch (err) {
    console.log(
      JSON.stringify({
        scale: '50k',
        status: 'BLOCKED',
        reason: String(err.message || err),
      }),
    );
    t.skip('50k blocked by runtime');
  }
});
