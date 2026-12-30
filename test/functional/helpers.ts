import { inject } from 'light-my-request';
import { deepStrictEqual, strictEqual } from 'node:assert';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp, type AppOptions } from '../../src/app.ts';
import { DEFAULT_PIPELINE_YAML } from '../../src/pipeline/definition.ts';
import { refreshEvidenceDigests } from '../../src/store/description.ts';

export function testApp(t: { teardown: (callback: () => void) => unknown }, options: AppOptions = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  try {
    const app = createApp(dataDir, {
      ...options,
      jev: options.jev ?? (async () => { throw new Error('Unexpected JEV call in test'); }),
      fetchPage: options.fetchPage ?? (async () => { throw new Error('Unexpected Job Page fetch in test'); }),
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
    db.prepare(`INSERT OR REPLACE INTO job_pages VALUES (?, 'http', 200, ?, 'text/plain', 'job-pages/x', '2026-01-01', ?, 'selector', NULL)`)
      .run(url, url, description);
    checkPages(db);
  } finally { db.close(); }
}

export function checkPages(db: DatabaseSync) {
  db.exec(`UPDATE jobs SET page_check = CASE WHEN job_pages.status BETWEEN 200 AND 299 AND trim(coalesce(job_pages.description, '')) <> ''
    THEN 'passed' ELSE 'failed' END FROM job_pages WHERE job_pages.url = jobs.url`);
  for (const { url } of db.prepare('SELECT url FROM job_pages').all() as { url: string }[]) refreshEvidenceDigests(db, url);
}

export async function setJobFlags(app: Pick<ReturnType<typeof testApp>, 'handler'>, url: string, flags: object) {
  const response = await inject(app.handler, { method: 'PUT', url: `/api/jobs/${encodeJobId(url)}/flags`, payload: flags });
  strictEqual(response.statusCode, 200, response.body);
}

type ListedRow = { id: string; url: string; judgments: Record<string, unknown>[] } & Record<string, unknown>;
type DetailBody = { job: Record<string, unknown>; judgments: ({ prompt: { id: number } } & Record<string, unknown>)[] } & Record<string, unknown>;

export async function inboxAgreement(app: Pick<ReturnType<typeof testApp>, 'handler'>, query = 'view=inbox&incomplete=true') {
  const get = async (path: string) => {
    const response = await inject(app.handler, path);
    strictEqual(response.statusCode, 200, `${path}: ${response.body}`);
    return response.json();
  };
  const full = await get(`/api/jobs?${query}&limit=1000`);
  const listed = full.jobs as ListedRow[];
  const paged: ListedRow[] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const { jobs, hasMore, nextOffset, ...rest } = await get(`/api/jobs?${query}&limit=2&offset=${offset}`);
    const { jobs: _jobs, hasMore: _hasMore, nextOffset: _nextOffset, ...expected } = full;
    deepStrictEqual(rest, expected, `page at ${offset} of ${query}`);
    paged.push(...jobs);
    offset = nextOffset;
  }
  deepStrictEqual(paged, listed, `paged ${query}`);
  const params = new URLSearchParams(query);
  const view = params.get('view') ?? 'inbox';
  const toggle = (name: string) => params.get(name) === 'true' ? view : '';
  const filters = params.get('questionFilters');
  const counts = await get(`/api/jobs/counts?hideDealBreakers=${toggle('hideDealBreakers')}&incomplete=${toggle('incomplete')}${
    filters ? `&questionFilters=${encodeURIComponent(filters)}` : ''}`);
  strictEqual(counts[view], full.total, `counts for ${query}`);
  for (const [index, { judgments, ...job }] of listed.entries()) {
    const detail = await get(`/api/jobs/${job.id}?${query}`) as DetailBody;
    deepStrictEqual(
      { previous: detail.previous, next: detail.next, hidden: detail.hidden, position: detail.position, total: detail.total },
      { previous: listed[index - 1]?.id ?? null, next: listed[index + 1]?.id ?? null, hidden: false, position: index + 1, total: full.total },
      `detail neighbors of ${job.url} in ${query}`);
    deepStrictEqual(Object.fromEntries(Object.keys(job).map(key => [key, detail.job[key]])), job, `detail of ${job.url}`);
    deepStrictEqual(detail.judgments.map(({ prompt, ...judgment }) => ({ ...judgment, promptId: prompt.id })), judgments,
      `detail Judgments of ${job.url}`);
  }
  const unfiltered = (otherView: string) => {
    const broader = new URLSearchParams(params);
    broader.set('view', otherView);
    broader.set('incomplete', 'true');
    broader.delete('hideDealBreakers');
    broader.delete('questionFilters');
    return get(`/api/jobs?${broader}&limit=1000`);
  };
  const shown = new Set(listed.map(job => job.id));
  const inView = (await unfiltered(view)).jobs as ListedRow[];
  const elsewhere = new Map<string, ListedRow>();
  for (const other of ['inbox', 'unread', 'starred', 'started', 'applied', 'archived']) {
    for (const job of (await unfiltered(other)).jobs as ListedRow[]) elsewhere.set(job.id, job);
  }
  for (const job of inView) elsewhere.delete(job.id);
  const hiddenNeighbors = (index: number) => ({
    previous: inView.slice(0, index).findLast(job => shown.has(job.id))?.id ?? null,
    next: inView.slice(index + 1).find(job => shown.has(job.id))?.id ?? null,
  });
  for (const [job, expected] of [
    ...inView.flatMap((job, index) => shown.has(job.id) ? [] : [[job, hiddenNeighbors(index)] as const]),
    ...[...elsewhere.values()].map(job => [job, { previous: null, next: null }] as const),
  ]) {
    const detail = await get(`/api/jobs/${job.id}?${query}`) as DetailBody;
    deepStrictEqual(
      { previous: detail.previous, next: detail.next, hidden: detail.hidden, position: detail.position, total: detail.total },
      { ...expected, hidden: true, position: null, total: full.total },
      `detail neighbors of hidden ${job.url} in ${query}`);
  }
  return full as { jobs: ListedRow[]; total: number; inbox: Record<string, number>; result: Record<string, number> };
}

export async function setPipeline(
  app: Pick<ReturnType<typeof testApp>, 'handler'>,
  bindings: { descriptionCheck?: number | null; finalScore?: number | null; scoring?: number[]; steps?: Record<string, number | number[] | null> },
  yaml = DEFAULT_PIPELINE_YAML,
) {
  const response = await inject(app.handler, {
    method: 'PUT',
    url: '/api/pipeline',
    payload: {
      yaml,
      bindings: {
        descriptionCheck: bindings.descriptionCheck ?? null,
        finalScore: bindings.finalScore ?? null,
        steps: bindings.steps ?? { scoring: bindings.scoring ?? [] },
      },
    },
  });
  strictEqual(response.statusCode, 200, response.body);
  return response.json();
}

export async function setCandidateDocument(app: Pick<ReturnType<typeof testApp>, 'handler'>, kind: 'profile' | 'preferences', markdown: string) {
  const listed = await inject(app.handler, `/api/candidate/documents?kind=${kind}`);
  strictEqual(listed.statusCode, 200, listed.body);
  const inUse = (listed.json().documents as { id: number; title: string; savedDate: string; inUse: boolean }[]).find(document => document.inUse);
  const response = inUse
    ? await inject(app.handler, { method: 'PUT', url: `/api/candidate/documents/${inUse.id}`,
      payload: { title: inUse.title, markdown, lastSavedDate: inUse.savedDate } })
    : await inject(app.handler, { method: 'POST', url: '/api/candidate/documents',
      payload: { kind, title: kind === 'profile' ? 'Profile' : 'Candidate Preferences', markdown } });
  strictEqual(response.statusCode < 300, true, response.body);
  return response.json();
}

export function openSse(url: string) {
  const controller = new AbortController();
  const events: Record<string, unknown>[] = [];
  const waiters: ((event: Record<string, unknown>) => void)[] = [];
  const ready = fetch(url, { signal: controller.signal }).then(async res => {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          for (;;) {
            const idx = buffer.indexOf('\n\n');
            if (idx === -1) break;
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const dataLine = frame.split('\n').find(line => line.startsWith('data: '));
            if (!dataLine) continue;
            const parsed = JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
            const waiter = waiters.shift();
            if (waiter) waiter(parsed);
            else events.push(parsed);
          }
        }
      } catch {}
    })();
  });
  return {
    async next(): Promise<Record<string, unknown>> {
      await ready;
      if (events.length) return events.shift()!;
      return new Promise(resolve => waiters.push(resolve));
    },
    close() { controller.abort(); },
  };
}
