/**
 * Destructive actions are blocked on normal / real-data UI.
 * Testdata quarantine is a separate organize path (GOAL 04-E), not Recycle Bin.
 */

export const DESTRUCTIVE_ACTIONS = Object.freeze([
  'delete',
  'move',
  'rename',
  'overwrite',
  'trash',
  'upload',
  'sync_change',
]);

/**
 * @param {string} action
 * @returns {{ blocked: true, action: string, status: 403, error: string }}
 */
export function blockDestructiveAction(action) {
  const name = String(action || '').trim().toLowerCase() || 'unknown';
  return {
    blocked: true,
    action: name,
    status: 403,
    error: `「${name}」は通常 UI では禁止されています（実データ削除・ごみ箱は不可）`,
  };
}

/** True when every known destructive action is blocked by policy. */
export function probeDestructiveActionsBlocked() {
  for (const action of DESTRUCTIVE_ACTIONS) {
    const result = blockDestructiveAction(action);
    if (!result.blocked || result.status !== 403) return false;
  }
  // Unknown actions must also be refused (fail closed)
  const unknown = blockDestructiveAction('format_drive');
  return unknown.blocked === true && unknown.status === 403;
}
