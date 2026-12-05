/**
 * Per-job analysis context (GOAL 03).
 * Real-data content reads require an active server-side consent scope.
 * Never trust client-only flags — context is set only by the job runner.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

/**
 * @typedef {object} AnalysisContext
 * @property {boolean} allowRealContent
 * @property {string[]} roots
 * @property {string[]} files
 * @property {string|null} reference
 * @property {string|null} consentId
 * @property {number} [scanRunId]
 */

export function getAnalysisContext() {
  return store.getStore() || null;
}

export function runWithAnalysisContext(ctx, fn) {
  return store.run(ctx, fn);
}
