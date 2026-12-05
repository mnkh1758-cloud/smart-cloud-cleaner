/**
 * Selection / job history (GOAL 02-D). Stored under data/ only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { assertWritablePath } from '../safety/pathPolicy.js';

const HISTORY_FILE = () => path.join(config.dataDir, 'selection-history.json');
const MAX_ENTRIES = 20;

function readAll() {
  const file = HISTORY_FILE();
  try {
    assertWritablePath(file, 'history');
    if (!fs.existsSync(file)) return { lastTargets: null, jobs: [] };
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { lastTargets: null, jobs: [] };
  }
}

function writeAll(data) {
  const file = assertWritablePath(HISTORY_FILE(), 'history');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

export function getHistory() {
  return readAll();
}

export function saveLastTargets(targets) {
  const data = readAll();
  data.lastTargets = {
    ...targets,
    savedAt: new Date().toISOString(),
  };
  writeAll(data);
  return data.lastTargets;
}

export function pushJobRecord(record) {
  const data = readAll();
  data.jobs = [
    {
      ...record,
      at: new Date().toISOString(),
    },
    ...(data.jobs || []),
  ].slice(0, MAX_ENTRIES);
  writeAll(data);
  return data.jobs[0];
}
