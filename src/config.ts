import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function loadConfig() {
  const path = join(homedir(), '.config', 'job-finder', 'config.json');
  let config: { dataDir?: string; port?: number; giveUpAfterHours?: number } = {};
  try { config = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return {
    dataDir: process.env.JOB_FINDER_DATA_DIR ?? config.dataDir ?? 'data',
    port: Number(process.env.JOB_FINDER_PORT ?? config.port ?? 3000),
    giveUpAfterHours: Number(process.env.JOB_FINDER_GIVE_UP_AFTER_HOURS ?? config.giveUpAfterHours ?? 48),
  };
}
