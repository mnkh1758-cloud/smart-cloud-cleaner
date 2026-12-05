import { getDb } from './db.js';
import { runScan } from './scanner/runScan.js';

getDb();
const target = process.argv[2] || 'onedrive';
const root = process.argv[3];
const result = await runScan({
  target,
  root,
});
console.log(JSON.stringify(result, null, 2));
