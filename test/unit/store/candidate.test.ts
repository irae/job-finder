import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../src/store/database.ts';
import { CandidateStore } from '../../../src/store/candidate.ts';

let dir: string;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'job-finder-')); db = openDatabase(dir); });
afterEach(() => { vi.useRealTimers(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const absent = () => Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });

function controlledDisk() {
  const reads: { path: string; resolve: (content: string) => void; reject: (error: Error) => void }[] = [];
  const readFile = (path: string) => new Promise<string>((resolve, reject) => { reads.push({ path, resolve, reject }); });
  return { reads, readFile };
}

it('reads a Candidate document once for concurrent first callers and serves later callers from memory', async () => {
  const disk = controlledDisk();
  const store = new CandidateStore(db, dir, disk);
  const first = Promise.all([store.preferences(), store.preferences(), store.preferences()]);
  await Promise.resolve();
  expect(disk.reads.map(read => read.path)).toEqual([join(dir, 'preferences.md')]);
  disk.reads[0]!.resolve('Remote, USD 150k');
  expect((await first).map(state => state.content)).toEqual(['Remote, USD 150k', 'Remote, USD 150k', 'Remote, USD 150k']);
  expect((await store.preferences()).content).toBe('Remote, USD 150k');
  expect(disk.reads).toHaveLength(1);
});

it('caches an absent document as absent until Refresh re-reads it', async () => {
  let content: string | null = null;
  let reads = 0;
  const store = new CandidateStore(db, dir, { readFile: async () => {
    reads++;
    if (content === null) throw absent();
    return content;
  } });
  expect(await store.preferences()).toEqual({ path: join(dir, 'preferences.md'), selected: null, content: null });
  content = 'Hybrid is fine';
  expect((await store.preferences()).content).toBeNull();
  expect(reads).toBe(1);
  expect((await store.refresh()).preferences.content).toBe('Hybrid is fine');
  expect((await store.preferences()).content).toBe('Hybrid is fine');
  expect(reads).toBe(2);
});

it('retries on the next call after a failed read', async () => {
  let fail = true;
  const store = new CandidateStore(db, dir, { readFile: async () => {
    if (fail) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return 'Readable now';
  } });
  await expect(store.preferences()).rejects.toThrow(`Could not read ${join(dir, 'preferences.md')}`);
  fail = false;
  expect((await store.preferences()).content).toBe('Readable now');
});

it('shares a Refresh already in progress rather than returning old content or starting another read', async () => {
  const disk = controlledDisk();
  const store = new CandidateStore(db, dir, disk);
  const initial = store.preferences();
  disk.reads[0]!.resolve('Original');
  await initial;

  const refreshing = store.refresh();
  const waiting = store.preferences();
  const refreshingAgain = store.refresh();
  for (const read of disk.reads.slice(1)) read.resolve('Replacement');
  expect((await waiting).content).toBe('Replacement');
  expect((await refreshing).preferences.content).toBe('Replacement');
  expect((await refreshingAgain).preferences.content).toBe('Replacement');
  expect(disk.reads).toHaveLength(2);
});

it('retries a failed Refresh on the next ordinary read instead of serving the old content', async () => {
  let content: string | null = 'Original';
  const store = new CandidateStore(db, dir, { readFile: async () => {
    if (content === null) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return content;
  } });
  expect((await store.preferences()).content).toBe('Original');
  content = null;
  await expect(store.refresh()).rejects.toThrow(`Could not read ${join(dir, 'preferences.md')}`);
  content = 'Replacement';
  expect((await store.preferences()).content).toBe('Replacement');
});

it('fails waiting callers after 5 seconds with a clear error and keeps the late read', async () => {
  vi.useFakeTimers();
  const disk = controlledDisk();
  const store = new CandidateStore(db, dir, disk);
  const waiting = store.preferences();
  const failed = expect(waiting).rejects.toThrow(`Timed out after 5 seconds reading ${join(dir, 'preferences.md')}`);
  await vi.advanceTimersByTimeAsync(4_999);
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  const again = store.preferences();
  disk.reads[0]!.resolve('Late content');
  expect((await again).content).toBe('Late content');
  expect(disk.reads).toHaveLength(1);
});
