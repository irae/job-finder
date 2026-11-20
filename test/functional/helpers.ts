import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PageFetcher } from '../../src/jobpages/fetch.ts';
import { createApp } from '../../src/app.ts';

export function testApp(t: { teardown: (callback: () => void) => unknown }, options: { fetchPage?: PageFetcher } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  try {
    const app = createApp(dataDir, options);
    t.teardown(() => {
      try { app.close(); }
      finally { rmSync(dataDir, { recursive: true, force: true }); }
    });
    return { ...app, dataDir };
  } catch (error) {
    rmSync(dataDir, { recursive: true, force: true });
    throw error;
  }
}

export function fixture(name: 'jobs'): string {
  return readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8');
}
