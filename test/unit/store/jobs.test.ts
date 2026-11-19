import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../../../src/store/database.ts';
import { JobStore } from '../../../src/store/jobs.ts';
import { intake } from '../../../src/intake/intake.ts';
import { parseBatch } from '../../../src/intake/parse.ts';
import type { DatabaseSync } from 'node:sqlite';

let data: string;
let db: DatabaseSync;
let store: JobStore;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'job-finder-'));
  db = openDatabase(data);
  store = new JobStore(db, data);
});
afterEach(() => { db.close(); rmSync(data, { recursive: true, force: true }); });

describe('Intake and Job persistence', () => {
  it('repeats only advance last seen; changed and mixed batches schedule only changed Jobs', () => {
    const text = '{"source":"example","jobs":[ { "url": "https://example.com/1", "title": "One", "extra": 1 }, {"url":"https://example.com/2"} ]}';
    const batch = parseBatch(text);
    expect(intake(batch, store).map(r => r.status)).toEqual(['created', 'created']);
    db.exec("UPDATE jobs SET fetch_required = 0, judgment_required = 0, last_seen = '2000-01-01'");
    const before = db.prepare('SELECT * FROM jobs ORDER BY url').all();
    expect(intake(batch, store).map(r => r.status)).toEqual(['already known', 'already known']);
    const after = db.prepare('SELECT * FROM jobs ORDER BY url').all();
    expect(after).toHaveLength(2);
    for (let i = 0; i < 2; i++) {
      expect(after[i].last_seen).not.toBe(before[i].last_seen);
      expect({ ...after[i], last_seen: before[i].last_seen }).toEqual({ ...before[i] });
    }
    const contents = readdirSync(join(data, 'intake')).map(f => readFileSync(join(data, 'intake', f), 'utf8'));
    expect(contents).toContain('{ "url": "https://example.com/1", "title": "One", "extra": 1 }');
    const mixed = parseBatch(JSON.stringify({ source: 'other', jobs: [
      { url: 'https://example.com/1', title: 'Updated', extra: 2 },
      { url: 'https://example.com/2' }, { title: 'No URL' }, { url: 'https://example.com/3' },
    ] }));
    expect(intake(mixed, store).map(r => r.status)).toEqual(['updated', 'already known', 'rejected', 'created']);
    const rows = db.prepare('SELECT * FROM jobs ORDER BY url').all();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ title: 'Updated', fetch_required: 1, judgment_required: 1 });
    expect(rows[1].fetch_required).toBe(0);
    expect(readdirSync(join(data, 'intake'))).toHaveLength(5);
  });

  it('persists across restarts, distinguishes exact URLs and replaces Source backups', () => {
    const one = { url: 'https://example.com/job', title: 'First' };
    const two = { url: 'https://example.com/job?ref=1' };
    store.save('one', one, JSON.stringify(one));
    store.save('one', two, JSON.stringify(two));
    db.close();
    db = openDatabase(data);
    store = new JobStore(db, data);
    const changed = { ...one, title: 'Second' };
    expect(store.save('one', changed, JSON.stringify(changed)).status).toBe('updated');
    expect(store.save('one', two, JSON.stringify(two)).status).toBe('already known');
    const files = readdirSync(join(data, 'intake'));
    expect(files).toHaveLength(2);
    expect(files.map(f => readFileSync(join(data, 'intake', f), 'utf8'))).toContain(JSON.stringify(changed));
  });

  it('reports failed file writes without keeping a Job and continues the batch', () => {
    const url = 'https://example.com/blocked';
    const hash = createHash('sha256').update(url).digest('hex');
    mkdirSync(join(data, 'intake', `${hash}-ok.json`));
    const batch = parseBatch(JSON.stringify({ source: 'ok', jobs: [{ url }, { url: 'https://example.com/ok' }, {}] }));
    const results = intake(batch, store);
    expect(results.map(r => r.status)).toEqual(['failed-to-write', 'created', 'rejected']);
    expect(results[0]).toHaveProperty('error');
    expect(db.prepare('SELECT url FROM jobs').all()).toHaveLength(1);
    expect(readdirSync(join(data, 'intake')).some(f => f.endsWith('.tmp'))).toBe(false);
  });
});
