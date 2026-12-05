import { getDb } from './db.js';
import { runOneDriveScan } from './scanner/runScan.js';

getDb();
const result = await runOneDriveScan();
console.log(JSON.stringify(result, null, 2));
