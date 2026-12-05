import path from 'node:path';
import { getDb, audit } from '../db.js';

export function listProtectRules() {
  return getDb()
    .prepare(
      `SELECT id, path, label, mode, created_at, note
       FROM protect_rules ORDER BY id ASC`,
    )
    .all();
}

export function addProtectRule({ path: rulePath, label = null, mode = 'strong', note = null }) {
  const abs = path.resolve(String(rulePath || ''));
  if (!abs) throw new Error('保護パスが空です');
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO protect_rules(path, label, mode, created_at, note)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      abs,
      label || path.basename(abs),
      mode === 'soft' ? 'soft' : 'strong',
      new Date().toISOString(),
      note,
    );
  audit('protect_rule_add', { id: Number(info.lastInsertRowid), path: abs });
  return getProtectRule(Number(info.lastInsertRowid));
}

export function getProtectRule(id) {
  return getDb().prepare(`SELECT * FROM protect_rules WHERE id = ?`).get(id);
}

export function removeProtectRule(id) {
  const existing = getProtectRule(id);
  if (!existing) return false;
  getDb().prepare(`DELETE FROM protect_rules WHERE id = ?`).run(id);
  audit('protect_rule_remove', { id, path: existing.path });
  return true;
}

/**
 * Check if a file path is covered by any protect rule (prefix match).
 */
export function isProtectedPath(filePath) {
  const abs = path.resolve(filePath).toLowerCase();
  const rules = listProtectRules();
  for (const r of rules) {
    const root = path.resolve(r.path).toLowerCase();
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (abs === root || abs.startsWith(prefix)) {
      return { protected: true, rule: r };
    }
  }
  return { protected: false, rule: null };
}
