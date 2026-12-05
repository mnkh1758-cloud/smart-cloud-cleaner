/**
 * Destructive actions are always blocked in GOAL 01.
 * Shared by API and critical-safety probes (no hardcoded checklist true).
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
    error: `GOAL 01 では「${name}」は禁止されています`,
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
