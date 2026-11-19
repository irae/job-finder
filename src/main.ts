import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.ts';

const path = join(homedir(), '.config', 'job-finder', 'config.json');
let config: { dataDir?: string; port?: number } = {};
try { config = JSON.parse(readFileSync(path, 'utf8')); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const app = createApp(config.dataDir ?? 'data');
app.server.listen(config.port ?? 3000, '127.0.0.1', () => {
  const address = app.server.address();
  if (address && typeof address !== 'string') console.log(`Intake listening at http://127.0.0.1:${address.port}/intake`);
});
