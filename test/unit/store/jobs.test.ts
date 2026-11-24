import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../../../src/store/database.ts';
import { JobStore } from '../../../src/store/jobs.ts';
import { intake } from '../../../src/intake/intake.ts';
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
    const text = '{"source":"example","jobs":[ { "url": "  https://example.com/1  ", "title": "One", "extra": 1 }, {"url":"https://example.com/2"} ]}';
    const batch = JSON.parse(text);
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
    expect(contents).toContain('{"url":"https://example.com/1","title":"One","extra":1}');
    const mixed = { source: 'other', jobs: [
      { url: 'https://example.com/1', title: 'Updated', extra: 2 },
      { url: 'https://example.com/2' }, { title: 'No URL' }, { url: 'https://example.com/3' },
    ] };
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
    const batch = { source: 'ok', jobs: [{ url }, { url: 'https://example.com/ok' }, {}] };
    const results = intake(batch, store);
    expect(results.map(r => r.status)).toEqual(['failed-to-write', 'created', 'rejected']);
    expect(results[0]).toHaveProperty('error');
    expect(db.prepare('SELECT url FROM jobs').all()).toHaveLength(1);
    expect(readdirSync(join(data, 'intake')).some(f => f.endsWith('.tmp'))).toBe(false);
  });

  it('toggles applied flag with appliedAt lifecycle without deleting saved proof files', () => {
    const url = 'https://example.com/applied-flag';
    store.save('one', { url, title: 'Role' }, JSON.stringify({ url, title: 'Role' }));
    expect(store.list(url)[0]).toMatchObject({ applied: false, appliedAt: null });

    const first = store.setFlags(url, { applied: true });
    expect(first).toEqual({ starred: false, read: false, archived: false, applied: true });
    const afterOn = store.list(url)[0]!;
    expect(afterOn.applied).toBe(true);
    expect(afterOn.appliedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const proof = store.saveApplyProof(url, { submittedAt: '2026-11-24T20:00:00.000Z', url, fields: { name: 'Jane' }, extraData: { custom: 1 } });
    expect(proof).not.toBe('not-found');
    if (proof === 'not-found') throw new Error('expected proof result');
    const savedAt = proof.appliedAt;
    const diskPath = join(data, proof.proofPath);
    expect(JSON.parse(readFileSync(diskPath, 'utf8'))).toEqual({
      submittedAt: '2026-11-24T20:00:00.000Z', url, fields: { name: 'Jane' }, extraData: { custom: 1 },
    });

    store.setFlags(url, { applied: true });
    expect(store.list(url)[0]!.appliedAt).toBe(savedAt);

    expect(store.setFlags(url, { applied: false })).toEqual({ starred: false, read: false, archived: false, applied: false });
    expect(store.list(url)[0]).toMatchObject({ applied: false, appliedAt: null });
    expect(JSON.parse(readFileSync(diskPath, 'utf8'))).toMatchObject({ url });
  });

  it('saveApplyProof writes proof JSON atomically under apply-proofs/ and returns not-found for unknown URLs', () => {
    expect(store.saveApplyProof('https://example.com/missing', { notes: 'none' })).toBe('not-found');

    const url = 'https://example.com/proof-job';
    store.save('one', { url, title: 'Engineer' }, JSON.stringify({ url, title: 'Engineer' }));
    const hash = createHash('sha256').update(url).digest('hex');
    const result = store.saveApplyProof(url, { url, notes: 'Submitted', extraData: { ok: true } });
    expect(result).not.toBe('not-found');
    if (result === 'not-found') throw new Error('expected proof result');
    expect(result.applied).toBe(true);
    expect(result.appliedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.proofPath).toMatch(new RegExp(`^apply-proofs/${hash}-\\d{4}-\\d{2}-\\d{2}T.+\\.json$`));
    expect(JSON.parse(readFileSync(join(data, result.proofPath), 'utf8'))).toEqual({
      url, notes: 'Submitted', extraData: { ok: true },
    });
    expect(readdirSync(join(data, 'apply-proofs')).some(f => f.endsWith('.tmp'))).toBe(false);
    expect(store.list(url)[0]).toMatchObject({ applied: true, appliedAt: result.appliedAt });
    expect(db.prepare('SELECT applied, applied_at, apply_proof_path FROM jobs WHERE url = ?').get(url)).toEqual({
      applied: 1, applied_at: result.appliedAt, apply_proof_path: result.proofPath,
    });
  });
});
