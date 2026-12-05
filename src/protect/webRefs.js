/**
 * Mock web reference protection (GOAL 01-E).
 * Extracts src / href / url(...) from HTML/CSS under testdata/mock-web only.
 * Real homepage / other project paths are refused.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { assertContentReadAllowed, isUnder } from '../safety/pathPolicy.js';
import { addProtectRule, listProtectRules } from './registry.js';
import { audit } from '../db.js';

export function mockWebRoot() {
  return path.join(config.testDataDir, 'mock-web');
}

function assertMockWebOnly(targetPath, purpose = '模擬Web参照') {
  const abs = path.resolve(targetPath);
  const root = path.resolve(mockWebRoot());
  if (!isUnder(root, abs) && abs.toLowerCase() !== root.toLowerCase()) {
    throw new Error(
      `${purpose}拒否: testdata/mock-web 配下のみ許可（実HP・他PJ禁止）: ${abs}`,
    );
  }
  // Also enforce content-read gate (testdata only)
  assertContentReadAllowed(abs, purpose);
  return abs;
}

const ATTR_RE =
  /\b(?:src|href)\s*=\s*(?:\"([^\"]+)\"|'([^']+)'|([^\s>]+))/gi;
const CSS_URL_RE = /url\(\s*(?:\"([^\"]+)\"|'([^']+)'|([^)\s]+))\s*\)/gi;

export function extractRefsFromText(text, sourcePath) {
  const refs = [];
  const push = (raw, kind) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('#')) return;
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      // Absolute URL / protocol — skip external; local file: still skip for safety
      return;
    }
    refs.push({ raw: trimmed, kind, source: sourcePath });
  };

  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(text))) {
    push(m[1] || m[2] || m[3], 'attr');
  }
  CSS_URL_RE.lastIndex = 0;
  while ((m = CSS_URL_RE.exec(text))) {
    push(m[1] || m[2] || m[3], 'css-url');
  }
  return refs;
}

export function resolveRef(sourceFile, rawRef) {
  const baseDir = path.dirname(sourceFile);
  const cleaned = rawRef.split(/[?#]/)[0];
  const abs = path.resolve(baseDir, cleaned);
  return abs;
}

/**
 * Scan mock-web HTML/CSS, resolve local refs, return inventory.
 */
export function scanMockWebReferences() {
  const root = assertMockWebOnly(mockWebRoot(), '模擬Webルート');
  if (!fs.existsSync(root)) {
    throw new Error('mock-web がありません。npm run seed:testdata を実行してください');
  }

  const sources = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      const st = fs.statSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (/\.(html?|css)$/i.test(name)) sources.push(abs);
    }
  };
  walk(root);

  const resolved = new Map();
  const missing = [];
  const skippedExternal = [];

  for (const src of sources) {
    assertMockWebOnly(src);
    const text = fs.readFileSync(src, 'utf8');
    const refs = extractRefsFromText(text, src);
    for (const ref of refs) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(ref.raw.trim())) {
        skippedExternal.push(ref);
        continue;
      }
      const abs = resolveRef(src, ref.raw);
      try {
        assertMockWebOnly(abs, '模擬Web参照先');
      } catch (err) {
        missing.push({ ...ref, path: abs, error: String(err.message || err) });
        continue;
      }
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        missing.push({ ...ref, path: abs, error: '欠落' });
        continue;
      }
      if (!resolved.has(abs)) {
        resolved.set(abs, { path: abs, sources: [], kinds: new Set() });
      }
      const entry = resolved.get(abs);
      entry.sources.push(src);
      entry.kinds.add(ref.kind);
    }
  }

  return {
    root,
    sourceCount: sources.length,
    protectedPaths: [...resolved.values()].map((e) => ({
      path: e.path,
      sources: e.sources,
      kinds: [...e.kinds],
    })),
    missing,
    skippedExternal,
  };
}

/**
 * Register extracted mock-web refs as protect rules (mode=web_ref).
 * Never touches paths outside testdata/mock-web.
 */
export function applyMockWebProtection() {
  const scan = scanMockWebReferences();
  const added = [];
  const existing = new Set(
    listProtectRules().map((r) => path.resolve(r.path).toLowerCase()),
  );

  for (const item of scan.protectedPaths) {
    const abs = assertMockWebOnly(item.path);
    if (existing.has(abs.toLowerCase())) continue;
    const rule = addProtectRule({
      path: abs,
      label: 'mock-web-ref',
      mode: 'web_ref',
      note: `sources=${item.sources.length}`,
    });
    added.push(rule);
    existing.add(abs.toLowerCase());
  }
  // Note: do NOT register mock-web root as strong prefix — that would shield
  // unreferenced assets (e.g. unused.png). Ref-only protection is intentional.

  audit('mock_web_protect_applied', {
    added: added.length,
    refs: scan.protectedPaths.length,
    missing: scan.missing.length,
  });

  return { scan, added };
}
