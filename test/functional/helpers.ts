import { inject } from 'light-my-request';
import { strictEqual } from 'node:assert';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp, type AppOptions } from '../../src/app.ts';

export function testApp(t: { teardown: (callback: () => void) => unknown }, options: AppOptions = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  try {
    const app = createApp(dataDir, {
      ...options,
      jev: options.jev ?? (async () => { throw new Error('Unexpected JEV call in test'); }),
    });
    t.teardown(async () => {
      try { await app.close(); }
      finally { rmSync(dataDir, { recursive: true, force: true }); }
    });
    return { ...app, dataDir };
  } catch (error) {
    rmSync(dataDir, { recursive: true, force: true });
    throw error;
  }
}

export function fixture(name: 'jobs' | 'run-estimate-jobs' | 'run-queue-jobs'): string {
  return readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8');
}

export function seedJobPage(app: Pick<ReturnType<typeof testApp>, 'dataDir'>, url: string, description: string) {
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  try {
    db.prepare(`INSERT OR REPLACE INTO job_pages VALUES (?, 'http', 200, ?, 'text/plain', 'job-pages/x', '2026-01-01', ?, 'selector')`)
      .run(url, url, description);
  } finally { db.close(); }
}

export async function setJobFlags(app: Pick<ReturnType<typeof testApp>, 'handler'>, url: string, flags: object) {
  const response = await inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(url)}/flags`, payload: flags });
  strictEqual(response.statusCode, 200, response.body);
}
