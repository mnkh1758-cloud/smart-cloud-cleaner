import test from 'node:test';
import assert from 'node:assert/strict';
import { aHashFromRgb, meanColorBucket } from '../src/image/ahash.js';
import { groupFindings } from '../shared/groupFiles.js';

const shaA = 'ab'.repeat(32);
const shaB = 'cd'.repeat(32);
const pixel = '11'.repeat(32);

test('aHash fixture matches the shared 8x8 pattern', () => {
  const width = 8;
  const height = 8;
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const on = x < 4;
      rgb[i] = on ? 200 : 10;
      rgb[i + 1] = on ? 20 : 180;
      rgb[i + 2] = on ? 20 : 30;
    }
  }
  assert.equal(aHashFromRgb(rgb, width, height), '0f0f0f0f0f0f0f0f');
  assert.equal(meanColorBucket(rgb), '330');
});

test('exact groups keep the shorter name and do not invent missing sizes', () => {
  const report = groupFindings([
    { id: 'long', name: 'holiday-copy.jpg', size: 10, sha256: shaA, readable: true },
    { id: 'short', name: 'a.jpg', size: 10, sha256: shaA, readable: true },
    { id: 'unk', name: 'b.jpg', size: null, sha256: shaB, readable: true },
    { id: 'unk2', name: 'c.jpg', size: 4, sha256: shaB, readable: true },
  ]);
  assert.equal(report.exact.length, 2);
  const named = report.exact.find((g) => g.sha256 === shaA);
  assert.equal(named.keepId, 'short');
  assert.equal(named.theoreticalExtraBytes, 10);
  assert.equal(named.copySuspect, true);
  const missing = report.exact.find((g) => g.sha256 === shaB);
  assert.equal(missing.theoreticalExtraBytes, null);
});

test('similar photos stay pairs and are not one chained group', () => {
  const base = { colorBucket: '330', width: 100, height: 100, readable: true, kind: 'image' };
  const report = groupFindings([
    { ...base, id: 'a', name: 'a.jpg', sha256: 'aa'.repeat(32), ahash: '0000000000000000' },
    { ...base, id: 'b', name: 'b.jpg', sha256: 'bb'.repeat(32), ahash: '000000000000001f' },
    { ...base, id: 'c', name: 'c.jpg', sha256: 'cc'.repeat(32), ahash: '00000000000003ff' },
  ]);
  assert.equal(report.exact.length, 0);
  assert.deepEqual(
    report.similar.map((pair) => [pair.a, pair.b]).sort(),
    [['a', 'b'], ['b', 'c']],
  );
  assert.ok(report.similar.every((pair) => pair.distance <= 5 && pair.theoreticalExtraBytes == null));
});

test('resized photos outside the size tolerance are not called similar', () => {
  const report = groupFindings([
    { id: 'a', name: 'a.jpg', sha256: 'aa'.repeat(32), ahash: '0000000000000000', colorBucket: '100', width: 100, height: 100, readable: true, kind: 'image' },
    { id: 'b', name: 'b.jpg', sha256: 'bb'.repeat(32), ahash: '0000000000000000', colorBucket: '100', width: 200, height: 200, readable: true, kind: 'image' },
  ]);
  assert.equal(report.similar.length, 0);
});

test('pixel lookalikes are separate from file-byte matches', () => {
  const report = groupFindings([
    { id: 'a', name: 'a.jpg', size: 8, sha256: 'aa'.repeat(32), pixelSha256: pixel, readable: true },
    { id: 'b', name: 'b.jpg', size: 9, sha256: 'bb'.repeat(32), pixelSha256: pixel, readable: true },
  ]);
  assert.equal(report.exact.length, 0);
  assert.equal(report.visual.length, 1);
  assert.equal(report.visual[0].referenceBytes, 8);
});

test('unreadable files and large videos are listed without a delete amount', () => {
  const report = groupFindings([
    { id: 'bad', name: 'cloud.jpg', readable: false },
    { id: 'vid', name: 'clip.mp4', size: 10, kind: 'video', sha256: 'dd'.repeat(32), readable: true },
    { id: 'big', name: 'big.bin', size: 50 * 1024 * 1024, kind: 'file', sha256: 'ee'.repeat(32), readable: true },
    { id: 'small', name: 'note.txt', size: 20, kind: 'file', sha256: 'ff'.repeat(32), readable: true },
  ]);
  assert.deepEqual(report.unreadable, [{ id: 'bad', name: 'cloud.jpg' }]);
  assert.deepEqual(report.large.map((item) => item.id), ['big', 'vid']);
});
