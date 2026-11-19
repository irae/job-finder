import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { start } from './server.ts';

const path = join(homedir(), '.config', 'job-finder', 'config.json');
let config: { dataDir?: string; port?: number } = {};
try { config = JSON.parse(readFileSync(path, 'utf8')); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const app = await start(config.dataDir ?? 'data', config.port ?? 3000);
console.log(`Intake listening at http://127.0.0.1:${app.port}/intake`);
