import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../../../src/store/database.ts';
import { rawFileName, writeRawFile } from '../../../src/store/job-pages.ts';
import { up as jobPageFiles } from '../../../migrations/005_job_page_files.ts';
import { up as descriptionChecks } from '../../../migrations/015_description_checks.ts';
import { up as appliedLifecycle } from '../../../migrations/016_applied_lifecycle.ts';
import { up as yamlPipeline } from '../../../migrations/019_yaml_pipeline.ts';
import { up as jobEvidenceDigests } from '../../../migrations/024_job_evidence_digests.ts';
import { up as retainOneJudgment } from '../../../migrations/029_retain_one_judgment.ts';
import { PipelineStore } from '../../../src/store/pipeline.ts';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const migration = (name: string) => readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), 'utf8');

function at002() {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  db.exec('BEGIN');
  db.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of ['001_jobs.sql', '002_job_pages.sql']) { db.exec(migration(name)); db.prepare('INSERT INTO migrations VALUES (?)').run(name); }
  for (const [i, body] of [Buffer.from('<html>one</html>'), Buffer.from([0, 255, 10, 13])].entries()) {
    const url = `https://example.com/jobs/${i}`;
    db.prepare("INSERT INTO jobs (url, data, first_seen, last_seen) VALUES (?, '{}', 'x', 'x')").run(url);
    db.prepare('INSERT INTO job_pages VALUES (?,?,?,?,?,?,?)').run(url, 'http', 200 + i * 204, `${url}?final`, i ? null : 'text/html', body, `2026-01-0${i + 1}T00:00:00.000Z`);
  }
  db.exec('COMMIT');
  db.close();
  return dataDir;
}

it('005 moves cached bodies to files with matching bytes and keeps the metadata', () => {
  const dataDir = at002();
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  const bodies = (before.prepare('SELECT url, body FROM job_pages ORDER BY url').all() as { url: string; body: Uint8Array }[]);
  before.close();

  const db = openDatabase(dataDir);
  try {
    const pages = db.prepare('SELECT * FROM job_pages ORDER BY url').all() as Record<string, any>[];
    expect(pages.map(({ raw_file, metadata, ...rest }) => rest)).toEqual([
      { url: 'https://example.com/jobs/0', via: 'http', status: 200, final_url: 'https://example.com/jobs/0?final', content_type: 'text/html', fetched_at: '2026-01-01T00:00:00.000Z', description: null, method: null },
      { url: 'https://example.com/jobs/1', via: 'http', status: 404, final_url: 'https://example.com/jobs/1?final', content_type: null, fetched_at: '2026-01-02T00:00:00.000Z', description: null, method: null },
    ]);
    const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    expect(pages.map(page => sha(readFileSync(join(dataDir, page.raw_file))))).toEqual(bodies.map(row => sha(row.body)));
    expect(pages[0]!.raw_file).toMatch(/^job-pages\/[0-9a-f]{64}-2026-01-01T00-00-00-000Z\.html$/);
  } finally { db.close(); }
});

it('005 rolls back when an existing raw file does not match', () => {
  const dataDir = at002();
  writeRawFile(dataDir, rawFileName('https://example.com/jobs/0', '2026-01-01T00:00:00.000Z', 'text/html'), Buffer.from('different'));
  expect(() => openDatabase(dataDir)).toThrow(/does not match/);
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  try {
    expect((db.prepare('SELECT count(*) AS n FROM job_pages WHERE body IS NOT NULL').get() as { n: number }).n).toBe(2);
    expect(db.prepare("SELECT name FROM migrations WHERE name = '005_job_page_files.ts'").get()).toBeUndefined();
  } finally { db.close(); }
});

it('007 drops in_inbox and its index, and keeps only Answered Judgment rows', () => {
  const dataDir = at002();
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  db.exec('BEGIN');
  for (const name of ['003_judgment.sql', '004_starred.sql']) { db.exec(migration(name)); db.prepare('INSERT INTO migrations VALUES (?)').run(name); }
  db.exec('DELETE FROM job_pages');
  jobPageFiles(db, dataDir);
  db.prepare("INSERT INTO migrations VALUES ('005_job_page_files.ts')").run();
  db.exec(migration('006_preview_judgments.sql'));
  db.prepare("INSERT INTO migrations VALUES ('006_preview_judgments.sql')").run();
  db.exec(`INSERT INTO prompts VALUES (1, '{}')`);
  const insert = db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at, in_inbox, input_tokens, output_tokens)
    VALUES (?, 1, '{"questions":[]}', ?, ?, '2026-01-01', ?, 3, 4)`);
  insert.run('https://example.com/jobs/0', 'a', '{"status":"Answered","model":"m","answers":{}}', 1);
  insert.run('https://example.com/jobs/0', null, '{"status":"Skipped","reason":"Job has no description."}', 1);
  insert.run('https://example.com/jobs/1', 'b', '{"status":"Failed","reason":"JEV timed out."}', 0);
  insert.run('https://example.com/jobs/1', 'c', '{"status":"Answered","model":"m","answers":{}}', 0);
  db.exec('COMMIT');
  db.close();

  const migrated = openDatabase(dataDir);
  try {
    expect(migrated.prepare('SELECT id, input_digest, outcome, input_tokens, output_tokens FROM judgments ORDER BY id').all()).toEqual([
      { id: 1, input_digest: 'a', outcome: '{"status":"Answered","model":"m","answers":{}}', input_tokens: 3, output_tokens: 4 },
      { id: 4, input_digest: 'c', outcome: '{"status":"Answered","model":"m","answers":{}}', input_tokens: 3, output_tokens: 4 },
    ]);
    const columns = (migrated.prepare('PRAGMA table_info(judgments)').all() as { name: string }[]).map(column => column.name);
    expect(columns).not.toContain('in_inbox');
    const indexes = (migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'judgments'").all() as { name: string }[]).map(index => index.name);
    expect(indexes).toEqual(['judgments_answered']);
  } finally { migrated.close(); }
});

it('018 adds nullable Apply Blocker state to existing Jobs', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  let db = openDatabase(dataDir);
  db.prepare("INSERT INTO jobs (url, data, first_seen, last_seen) VALUES ('https://example.com/existing', '{}', 'x', 'x')").run();
  db.exec(`ALTER TABLE jobs DROP COLUMN apply_blocker_at; ALTER TABLE jobs DROP COLUMN apply_blocker_reason; ALTER TABLE jobs DROP COLUMN apply_blocker;
    DELETE FROM migrations WHERE name = '018_apply_blocker.sql'`);
  db.close();
  db = openDatabase(dataDir);
  try {
    expect(db.prepare('SELECT apply_blocker, apply_blocker_reason, apply_blocker_at FROM jobs').get()).toEqual({ apply_blocker: null, apply_blocker_reason: null, apply_blocker_at: null });
  } finally { db.close(); }
});

it('009 adds a system_settings key/value table', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const db = openDatabase(dataDir);
  try {
    db.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('selectedProfile', 'a.md');
    expect(db.prepare('SELECT key, value FROM system_settings').all()).toEqual([{ key: 'selectedProfile', value: 'a.md' }]);
    expect(() => db.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('selectedProfile', 'b.md')).toThrow();
  } finally { db.close(); }
});

it('008 adds Read and Archived flags to Jobs, off by default, and keeps stars', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const first = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  first.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of ['001_jobs.sql', '002_job_pages.sql', '003_judgment.sql', '004_starred.sql']) { first.exec(migration(name)); first.prepare('INSERT INTO migrations VALUES (?)').run(name); }
  first.prepare("INSERT INTO jobs (url, data, first_seen, last_seen, starred) VALUES ('https://example.com/a', '{}', 'x', 'x', 1)").run();
  first.close();

  const db = openDatabase(dataDir);
  try {
    expect(db.prepare('SELECT url, starred, read, archived FROM jobs').all()).toEqual([{ url: 'https://example.com/a', starred: 1, read: 0, archived: 0 }]);
    db.prepare("INSERT INTO jobs (url, data, first_seen, last_seen) VALUES ('https://example.com/b', '{}', 'x', 'x')").run();
    expect(db.prepare("SELECT starred, read, archived FROM jobs WHERE url = 'https://example.com/b'").get()).toEqual({ starred: 0, read: 0, archived: 0 });
  } finally { db.close(); }
});

it('010 adds runs and run_calls tables with a run_calls_run index', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(migration('010_runs.sql'));
  try {
    const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(column => column.name);
    expect(columns('runs')).toEqual(['id', 'kind', 'scope', 'started_at', 'ended_at', 'jobs_count', 'prompts_count',
      'answered', 'reused', 'failed', 'not_fetched', 'invalid', 'input_tokens', 'output_tokens']);
    expect(columns('run_calls')).toEqual(['id', 'run_id', 'url', 'prompt_id', 'prompt_title', 'evaluated_at', 'duration_ms',
      'input_tokens', 'output_tokens', 'outcome']);
    const index = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'run_calls_run'").get();
    expect(index).toEqual({ name: 'run_calls_run' });
    expect((db.prepare("PRAGMA index_info('run_calls_run')").all() as { name: string }[]).map(c => c.name)).toEqual(['run_id', 'id']);
  } finally { db.close(); }
});

it('012 preserves session telemetry and backfills only the known original inputs', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(migration('010_runs.sql'));
    db.exec(migration('011_runs_streaming.sql'));
    db.exec(`INSERT INTO runs (id, kind, scope, started_at, jobs_count, prompts_count, answered, reused, failed,
        not_fetched, invalid, input_tokens, output_tokens, prompt_snapshot, profile_path, sessions_count)
      VALUES (8, 'run', 'all', 'x', 3, 1, 2, 1, 0, 0, 0, 5, 2, '{"title":"Fit"}', 'original.md', 2);
      INSERT INTO run_sessions (run_id, session_number, selection, started_at, answered, reused)
      VALUES (8, 1, 'all', 'x', 1, 1), (8, 2, 'all', 'y', 1, 0);`);
    db.exec(migration('012_run_session_inputs.sql'));
    expect(db.prepare('SELECT answered, reused, prompt_snapshot, profile_path FROM run_sessions ORDER BY id').all()).toEqual([
      { answered: 1, reused: 1, prompt_snapshot: '{"title":"Fit"}', profile_path: 'original.md' },
      { answered: 1, reused: 0, prompt_snapshot: null, profile_path: null },
    ]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { db.close(); }
});

it('011 preserves legacy telemetry and enables file-backed WAL', () => {
  const dataDir = at002();
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec(migration('010_runs.sql'));
  before.exec(`INSERT INTO migrations VALUES ('010_runs.sql');
    INSERT INTO runs VALUES (8, 'run', 'Starred', '2026-01-01T00:00:00.100Z', '2026-01-01T00:00:01.250Z', 1, 1, 1, 0, 0, 0, 0, 5, 2);
    INSERT INTO run_calls VALUES (12, 8, 'https://example.com/job', 3, 'Fit', 'x', 90, 5, 2, 'Answered');`);
  const oldRun = before.prepare('SELECT * FROM runs').get();
  const oldCall = before.prepare('SELECT * FROM run_calls').get();
  before.close();

  const db = openDatabase(dataDir);
  try {
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    expect(db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    expect(db.prepare('SELECT * FROM runs').get()).toEqual({ ...oldRun, status: 'completed', stop_reason: 'completed',
      sessions_count: 1, elapsed_ms: 1150, prompt_id: null, prompt_title: null, prompt_digest: null, prompt_snapshot: null,
      profile_path: null, model: null, pipeline_digest: null, pipeline_snapshot: null, workers: null,
      jobs_finished: 0, jobs_stopped: 0, jobs_error: 0, jobs_deferred: 0, jobs_superseded: 0 });
    expect(db.prepare('SELECT * FROM run_calls').get()).toEqual({ ...oldCall, session_id: null, model: null, input_digest: null,
      http_status: null, error_kind: null, request_bytes: null, retry_after_ms: null });
    db.exec(`UPDATE runs SET ended_at = NULL WHERE id = 8;
      INSERT INTO run_sessions (id, run_id, session_number, selection, started_at) VALUES (4, 8, 1, 'all', 'x');
      INSERT INTO run_events (run_id, session_id, at, level, kind, message) VALUES (8, 4, 'x', 'info', 'start', 'Start');
      UPDATE run_calls SET session_id = 4 WHERE id = 12;`);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(() => db.exec('UPDATE run_calls SET run_id = 999')).toThrow(/FOREIGN KEY/);
    expect(db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'index' AND name LIKE 'run%' ORDER BY name`).all())
      .toEqual(['run_calls_run', 'run_calls_run_url', 'run_events_run', 'run_jobs_run_status_position', 'run_sessions_run', 'runs_unfinished_unique_prompt'].map(name => ({ name })));
  } finally { db.close(); }
});

it('013 adds application metadata and 016 migrates its state on existing and fresh databases', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of [
    '001_jobs.sql', '002_job_pages.sql', '003_judgment.sql', '004_starred.sql',
    '006_preview_judgments.sql', '007_answers_only.sql', '008_read_archived.sql',
    '009_system_settings.sql', '010_runs.sql', '011_runs_streaming.sql', '012_run_session_inputs.sql',
  ]) {
    before.exec(migration(name));
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  jobPageFiles(before, dataDir);
  before.prepare("INSERT INTO migrations VALUES ('005_job_page_files.ts')").run();
  before.prepare("INSERT INTO jobs (url, data, first_seen, last_seen, starred, read) VALUES ('https://example.com/a', '{}', 'x', 'x', 1, 1)").run();
  before.exec('COMMIT');
  before.close();

  const db = openDatabase(dataDir);
  try {
    expect(db.prepare('SELECT url, starred, read, archived, applied, applied_at, apply_proof_path FROM jobs').all()).toEqual([
      { url: 'https://example.com/a', starred: 1, read: 1, archived: 0, applied: null, applied_at: null, apply_proof_path: null },
    ]);
    db.prepare("INSERT INTO jobs (url, data, first_seen, last_seen) VALUES ('https://example.com/b', '{}', 'x', 'x')").run();
    expect(db.prepare("SELECT applied, applied_at, apply_proof_path FROM jobs WHERE url = 'https://example.com/b'").get()).toEqual({
      applied: null, applied_at: null, apply_proof_path: null,
    });
  } finally { db.close(); }

  const freshDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(freshDir);
  const fresh = openDatabase(freshDir);
  try {
    fresh.prepare("INSERT INTO jobs (url, data, first_seen, last_seen) VALUES ('https://example.com/c', '{}', 'x', 'x')").run();
    expect(fresh.prepare("SELECT applied, applied_at, apply_proof_path FROM jobs WHERE url = 'https://example.com/c'").get()).toEqual({
      applied: null, applied_at: null, apply_proof_path: null,
    });
  } finally { fresh.close(); }
});

it('014 forgets the file-backed Profile and Candidate Preferences selections and imports no documents', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(new URL('../../../migrations/', import.meta.url)).filter(name => name < '014').sort()) {
    if (name.endsWith('.sql')) before.exec(migration(name));
    else jobPageFiles(before, dataDir);
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  const settings = before.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)');
  for (const [key, value] of [['selectedProfile', 'resume.md'], ['selectedPreferences', 'prefs.md'], ['unrelatedSetting', 'kept']]) settings.run(key, value);
  before.exec('COMMIT');
  before.close();

  const db = openDatabase(dataDir);
  try {
    expect(db.prepare('SELECT key, value FROM system_settings').all()).toEqual([{ key: 'unrelatedSetting', value: 'kept' }]);
    expect(db.prepare('SELECT count(*) AS count FROM candidate_documents').get()).toEqual({ count: 0 });
  } finally { db.close(); }
});

it('016 maps boolean application state to nullable lifecycle values without losing proof metadata', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(new URL('../../../migrations/', import.meta.url)).filter(name => name < '016').sort()) {
    if (name.endsWith('.sql')) before.exec(migration(name));
    else if (name === '005_job_page_files.ts') jobPageFiles(before, dataDir);
    else descriptionChecks(before);
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  before.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, applied, applied_at, apply_proof_path)
    VALUES (?, '{}', 'x', 'x', ?, ?, ?)`)
    .run('https://example.com/proof', 1, 'proof-time', 'apply-proofs/proof.json');
  before.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, applied, applied_at)
    VALUES (?, '{}', 'x', 'x', 1, ?)`)
    .run('https://example.com/manual', 'manual-time');
  before.prepare("INSERT INTO jobs (url, data, first_seen, last_seen) VALUES ('https://example.com/not-applied', '{}', 'x', 'x')").run();
  before.exec('COMMIT');
  before.close();

  const db = openDatabase(dataDir);
  try {
    expect(db.prepare('SELECT url, applied, applied_at, apply_proof_path FROM jobs ORDER BY url').all()).toEqual([
      { url: 'https://example.com/manual', applied: 'user-confirmed', applied_at: 'manual-time', apply_proof_path: null },
      { url: 'https://example.com/not-applied', applied: null, applied_at: null, apply_proof_path: null },
      { url: 'https://example.com/proof', applied: 'agent-confirmed', applied_at: 'proof-time', apply_proof_path: 'apply-proofs/proof.json' },
    ]);
    expect(() => db.prepare(`UPDATE jobs SET applied = 'other' WHERE url = 'https://example.com/manual'`).run()).toThrow();
  } finally { db.close(); }
});

it('015 maps Job Pages to per-source Description Check results, creates no Judgments and drops the Intake flags', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(new URL('../../../migrations/', import.meta.url)).filter(name => name < '015').sort()) {
    if (name.endsWith('.sql')) before.exec(migration(name));
    else jobPageFiles(before, dataDir);
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  const job = before.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen) VALUES (?, '{"description":"Intake"}', 'x', 'x')`);
  const page = before.prepare(`INSERT INTO job_pages (url, via, status, final_url, raw_file, fetched_at, description) VALUES (?, 'http', ?, ?, 'x', 'x', ?)`);
  for (const [name, status, description] of [['good', 200, 'Page'], ['blank', 200, '  '], ['error', 404, 'Not found'], ['never', null, null], ['deferred', null, null]] as const) {
    const url = `https://example.com/${name}`;
    job.run(url);
    if (status !== null) page.run(url, status, url, description);
  }
  before.prepare(`INSERT INTO job_page_deferrals VALUES ('https://example.com/deferred', 429, '2999-01-01', 'x')`).run();
  before.exec('COMMIT');
  before.close();

  const db = openDatabase(dataDir);
  try {
    expect(db.prepare('SELECT url, intake_check, page_check FROM jobs ORDER BY url').all()).toEqual([
      { url: 'https://example.com/blank', intake_check: 'failed', page_check: 'failed' },
      { url: 'https://example.com/deferred', intake_check: null, page_check: null },
      { url: 'https://example.com/error', intake_check: 'failed', page_check: 'failed' },
      { url: 'https://example.com/good', intake_check: 'failed', page_check: 'passed' },
      { url: 'https://example.com/never', intake_check: null, page_check: null },
    ]);
    const columns = (db.prepare('PRAGMA table_info(jobs)').all() as { name: string }[]).map(column => column.name);
    expect(columns).not.toContain('fetch_required');
    expect(columns).not.toContain('judgment_required');
    expect(db.prepare('SELECT count(*) AS count FROM judgments').get()).toEqual({ count: 0 });
  } finally { db.close(); }
});

it('019 migrates existing selectors and In use Prompts into the default YAML Pipeline while preserving Jobs and Judgments', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(new URL('../../../migrations/', import.meta.url)).filter(name => name < '019').sort()) {
    if (name.endsWith('.sql')) before.exec(migration(name));
    else if (name === '005_job_page_files.ts') jobPageFiles(before, dataDir);
    else if (name === '015_description_checks.ts') descriptionChecks(before);
    else if (name === '016_applied_lifecycle.ts') appliedLifecycle(before);
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  const noul = { id: 1, kind: 'noul', instructions: 'Real?', yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [] };
  const rating = { id: 2, kind: 'score', instructions: 'Overall?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] };
  const insertPrompt = before.prepare('INSERT INTO prompts (id, definition) VALUES (?, ?)');
  insertPrompt.run(10, JSON.stringify({ id: 10, title: 'Check', summary: '', context: '<Job>', questions: [noul], archived: false, enabled: false, created: 'x', edited: 'x' }));
  insertPrompt.run(20, JSON.stringify({ id: 20, title: 'Fit', summary: '', context: '<Job>', questions: [noul], archived: false, enabled: true, created: 'x', edited: 'x' }));
  insertPrompt.run(21, JSON.stringify({ id: 21, title: 'Pay', summary: '', context: '<Job>', questions: [rating], archived: false, enabled: true, created: 'x', edited: 'x' }));
  insertPrompt.run(22, JSON.stringify({ id: 22, title: 'Archived', summary: '', context: '<Job>', questions: [noul], archived: true, enabled: true, created: 'x', edited: 'x' }));
  insertPrompt.run(30, JSON.stringify({ id: 30, title: 'Final', summary: '', context: '<Outlet>', questions: [rating], archived: false, enabled: false, created: 'x', edited: 'x' }));
  before.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('descriptionCheckPromptId', '10');
  before.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('finalScorePromptId', '30');
  before.prepare("INSERT INTO jobs (url, data, first_seen, last_seen, intake_check) VALUES ('https://example.com/a', '{\"description\":\"Existing\"}', 'x', 'x', 'passed')").run();
  before.prepare("INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at) VALUES ('https://example.com/a', 20, '{\"questions\":[]}', 'd', '{\"status\":\"Answered\",\"model\":\"m\",\"answers\":{}}', 'x')").run();
  before.exec('COMMIT');
  before.close();

  const db = openDatabase(dataDir);
  try {
    const row = db.prepare('SELECT yaml, bindings FROM pipeline_config WHERE id = 1').get() as { yaml: string; bindings: string };
    expect(row.yaml).toContain('intake-check:');
    expect(row.yaml).toContain('final-score:');
    expect(JSON.parse(row.bindings)).toEqual({ descriptionCheck: 10, finalScore: 30, steps: { scoring: [20, 21] } });
    expect(db.prepare("SELECT key FROM system_settings WHERE key IN ('descriptionCheckPromptId', 'finalScorePromptId')").all()).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM judgments').get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT intake_check FROM jobs WHERE url = 'https://example.com/a'").get()).toEqual({ intake_check: 'passed' });
  } finally { db.close(); }
});

it('019 leaves unavailable or ineligible selectors unbound so the Pipeline starts disabled', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(new URL('../../../migrations/', import.meta.url)).filter(name => name < '019').sort()) {
    if (name.endsWith('.sql')) before.exec(migration(name));
    else if (name === '005_job_page_files.ts') jobPageFiles(before, dataDir);
    else if (name === '015_description_checks.ts') descriptionChecks(before);
    else if (name === '016_applied_lifecycle.ts') appliedLifecycle(before);
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  before.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('descriptionCheckPromptId', '999');
  before.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('finalScorePromptId', '888');
  before.exec('COMMIT');
  before.close();

  const db = openDatabase(dataDir);
  try {
    const row = db.prepare('SELECT bindings FROM pipeline_config WHERE id = 1').get() as { bindings: string };
    expect(JSON.parse(row.bindings)).toEqual({ descriptionCheck: null, finalScore: null, steps: { scoring: [] } });
  } finally { db.close(); }
});

it('024 backfills Description and Job Metadata identities for every Job, and a second startup keeps them', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(new URL('../../../migrations/', import.meta.url)).filter(name => name < '024').sort()) {
    if (name.endsWith('.sql')) before.exec(migration(name));
    else if (name === '005_job_page_files.ts') jobPageFiles(before, dataDir);
    else if (name === '015_description_checks.ts') descriptionChecks(before);
    else if (name === '016_applied_lifecycle.ts') appliedLifecycle(before);
    else if (name === '019_yaml_pipeline.ts') yamlPipeline(before);
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  const job = before.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, intake_check, page_check) VALUES (?, ?, 'x', 'x', ?, ?)`);
  const page = before.prepare(`INSERT INTO job_pages (url, via, status, final_url, raw_file, fetched_at, description) VALUES (?, 'http', 200, ?, 'x', 'x', ?)`);
  job.run('https://example.com/intake', JSON.stringify({ title: 'Engineer', company: 'Acme', description: ' Intake text ', remote: true }), 'passed', 'passed');
  page.run('https://example.com/intake', 'https://example.com/intake', 'Page text');
  job.run('https://example.com/page', JSON.stringify({ description: 'Rejected' }), 'failed', 'passed');
  page.run('https://example.com/page', 'https://example.com/page', 'Page text');
  job.run('https://example.com/unchecked', JSON.stringify({ title: 'Unchecked', description: 'Intake text' }), null, null);
  job.run('https://example.com/invalid', '{}', 'failed', 'failed');
  for (let i = 0; i < 1100; i++) job.run(`https://example.com/bulk/${i}`, JSON.stringify({ title: `Bulk ${i}` }), null, null);
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  jobEvidenceDigests(before);
  expect(before.prepare(`SELECT description_digest FROM jobs WHERE url = 'https://example.com/intake'`).get())
    .toEqual({ description_digest: sha('Intake text') });
  before.prepare("INSERT INTO migrations VALUES ('024_job_evidence_digests.ts')").run();
  before.exec('COMMIT');
  before.close();
  const expected = [
    { url: 'https://example.com/intake', description: sha('Page text'), metadata: sha('Job title: Engineer\nCompany: Acme\nWork arrangement: Remote') },
    { url: 'https://example.com/invalid', description: null, metadata: sha('missing') },
    { url: 'https://example.com/page', description: sha('Page text'), metadata: sha('missing') },
    { url: 'https://example.com/unchecked', description: null, metadata: sha('Job title: Unchecked') },
  ];
  const read = (db: DatabaseSync) => db.prepare(`SELECT url, description_digest AS description, job_metadata_digest AS metadata FROM jobs
    WHERE url NOT LIKE '%/bulk/%' ORDER BY url`).all();
  for (let startup = 0; startup < 2; startup++) {
    const db = openDatabase(dataDir);
    try {
      expect(read(db)).toEqual(expected);
      expect(db.prepare(`SELECT count(*) AS n FROM jobs WHERE url LIKE '%/bulk/%' AND job_metadata_digest IS NULL`).get()).toEqual({ n: 0 });
      expect(db.prepare(`SELECT job_metadata_digest AS metadata FROM jobs WHERE url = 'https://example.com/bulk/1099'`).get())
        .toEqual({ metadata: sha('Job title: Bulk 1099') });
    } finally { db.close(); }
  }
});

it('025 creates judgment_facts keyed by Job and Prompt without touching existing judgments, and is idempotent', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(new URL('../../../migrations/', import.meta.url)).filter(name => name < '025').sort()) {
    if (name.endsWith('.sql')) before.exec(migration(name));
    else if (name === '005_job_page_files.ts') jobPageFiles(before, dataDir);
    else if (name === '015_description_checks.ts') descriptionChecks(before);
    else if (name === '016_applied_lifecycle.ts') appliedLifecycle(before);
    else if (name === '019_yaml_pipeline.ts') yamlPipeline(before);
    else if (name === '024_job_evidence_digests.ts') jobEvidenceDigests(before);
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  before.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at)
    VALUES ('https://example.com/a', 2, '{}', 'd1', '{"status":"Answered","model":"m","answers":{}}', '2026-01-01T00:00:00.000Z')`).run();
  before.exec('COMMIT');
  before.close();

  for (let startup = 0; startup < 2; startup++) {
    const db = openDatabase(dataDir);
    try {
      const columns = (db.prepare(`PRAGMA table_info(judgment_facts)`).all() as { name: string }[]).map(col => col.name);
      expect(columns).toEqual([
        'url', 'prompt_id', 'judgment_id', 'input_digest', 'unique_prompt_digest',
        'description_digest', 'job_metadata_digest', 'outlet_digest', 'evaluated_at',
        'noul_probabilities', 'normalized_ratings', 'non_scoring_use', 'answer_digest', 'outlet_recipe', 'last_judged_at',
      ]);
      expect(db.prepare('SELECT count(*) AS n FROM judgments').get()).toEqual({ n: 1 });
    } finally { db.close(); }
  }
});

it('030 closes Jobs a Browser Agent reported gone, keeps their Apply Blocker, accepts job-closed, and survives a restart', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  before.exec('BEGIN');
  before.exec('CREATE TABLE migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(new URL('../../../migrations/', import.meta.url)).filter(name => name < '030').sort()) {
    if (name.endsWith('.sql')) before.exec(migration(name));
    else if (name === '005_job_page_files.ts') jobPageFiles(before, dataDir);
    else if (name === '015_description_checks.ts') descriptionChecks(before);
    else if (name === '016_applied_lifecycle.ts') appliedLifecycle(before);
    else if (name === '019_yaml_pipeline.ts') yamlPipeline(before);
    else if (name === '024_job_evidence_digests.ts') jobEvidenceDigests(before);
    else if (name === '029_retain_one_judgment.ts') retainOneJudgment(before);
    before.prepare('INSERT INTO migrations VALUES (?)').run(name);
  }
  const at = '2026-01-02T03:04:05.000Z';
  const insert = before.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, starred, archived, apply_blocker, apply_blocker_reason, apply_blocker_at)
    VALUES (?, '{}', 'x', 'x', ?, ?, ?, ?, ?)`);
  insert.run('https://example.com/not-found', 0, 1, 'job-not-found', 'Gone', at);
  insert.run('https://example.com/restored', 0, 0, 'job-unavailable', null, at);
  insert.run('https://example.com/starred', 1, 0, 'job-unavailable', null, at);
  insert.run('https://example.com/ineligible', 0, 1, 'candidate-ineligible', 'Location', at);
  insert.run('https://example.com/open', 0, 0, null, null, null);
  before.exec('COMMIT');
  before.close();

  const blocked = (url: string, blocker: string, reason: string | null) => ({ url: `https://example.com/${url}`, apply_blocker: blocker, apply_blocker_reason: reason, apply_blocker_at: at });
  const open = { closed: 0, closed_reason: null, closed_at: null, closed_auto_archived: 0, last_checked_at: null, last_check_outcome: null };
  const expected = [
    { ...blocked('ineligible', 'candidate-ineligible', 'Location'), archived: 1, ...open },
    { ...blocked('not-found', 'job-not-found', 'Gone'), archived: 1, ...open, closed: 1, closed_reason: 'agent:job-not-found', closed_at: at },
    { url: 'https://example.com/open', apply_blocker: null, apply_blocker_reason: null, apply_blocker_at: null, archived: 0, ...open },
    { ...blocked('restored', 'job-unavailable', null), archived: 1, ...open, closed: 1, closed_reason: 'agent:job-unavailable', closed_at: at, closed_auto_archived: 1 },
    { ...blocked('starred', 'job-unavailable', null), archived: 0, ...open, closed: 1, closed_reason: 'agent:job-unavailable', closed_at: at },
  ];
  for (let startup = 0; startup < 2; startup++) {
    const db = openDatabase(dataDir);
    try {
      expect(db.prepare(`SELECT url, apply_blocker, apply_blocker_reason, apply_blocker_at, archived, closed, closed_reason, closed_at,
        closed_auto_archived, last_checked_at, last_check_outcome FROM jobs ORDER BY url`).all()).toEqual(expected);
      db.prepare("UPDATE jobs SET apply_blocker = 'job-closed' WHERE url = 'https://example.com/open'").run();
      db.prepare("UPDATE jobs SET apply_blocker = NULL WHERE url = 'https://example.com/open'").run();
      expect(() => db.prepare("UPDATE jobs SET apply_blocker = 'nonsense'").run()).toThrow(/CHECK/);
    } finally { db.close(); }
  }
});

for (const customized of [false, true]) {
  it(`031 ${customized ? 'keeps the customized graph editable but disabled' : 'upgrades the old default graph without changing bindings'}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'job-finder-'));
    made.push(dir);
    const defaultYaml = readFileSync(new URL('../../fixtures/intake-first-pipeline.yaml', import.meta.url), 'utf8');
    const yaml = customized ? defaultYaml.replaceAll('scoring', 'fit') : defaultYaml;
    const bindings = { descriptionCheck: 1, finalScore: 2, steps: { [customized ? 'fit' : 'scoring']: [3] } };
    const db = openDatabase(dir);
    db.prepare('UPDATE pipeline_config SET yaml = ?, bindings = ? WHERE id = 1').run(yaml, JSON.stringify(bindings));
    db.exec("ALTER TABLE jobs DROP COLUMN passed_intake_description; ALTER TABLE jobs DROP COLUMN intake_fetch_pending; DELETE FROM migrations WHERE name LIKE '031_%'");
    db.close();

    const migrated = openDatabase(dir);
    try {
      const snapshot = new PipelineStore(migrated).read();
      expect(snapshot.bindings).toEqual(bindings);
      expect(snapshot.definition.order[0]).toBe(customized ? 'intake-check' : 'fetch-page');
      expect(snapshot.enabled).toBe(!customized);
      if (customized) expect(snapshot.yaml).toBe(yaml);
    } finally { migrated.close(); }
  });
}

it('032_check_streaks starts streaks from the recorded checks, makes nothing final, and drops the Closed fetch count', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = openDatabase(dataDir);
  before.exec(`ALTER TABLE jobs DROP COLUMN inconclusive_count; ALTER TABLE jobs DROP COLUMN inconclusive_since;
    ALTER TABLE jobs DROP COLUMN closed_since; ALTER TABLE jobs DROP COLUMN closed_final; ALTER TABLE jobs DROP COLUMN last_conclusive_check_at;
    ALTER TABLE jobs ADD COLUMN closed_fetches INTEGER NOT NULL DEFAULT 0; DELETE FROM migrations WHERE name = '032_check_streaks.sql'`);
  const checked = '2026-01-05T00:00:00.000Z';
  const closed = '2026-01-04T00:00:00.000Z';
  const insert = before.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, closed, closed_at, closed_fetches, last_checked_at, last_check_outcome)
    VALUES (?, '{}', 'x', 'x', ?, ?, ?, ?, ?)`);
  insert.run('agent-closed', 1, closed, 0, null, null);
  insert.run('capped', 1, closed, 3, checked, 'closed:http-404');
  insert.run('closed-then-inconclusive', 1, closed, 1, checked, 'inconclusive:http-5xx');
  for (const outcome of ['open', 'updated', 'reopened', 'deferred:http-429', 'inconclusive:http-403', 'inconclusive:unextractable',
    'inconclusive:bot-wall', 'inconclusive:http-202-challenge', 'inconclusive:description-check-error']) insert.run(outcome, 0, null, 0, checked, outcome);
  insert.run('never', 0, null, 0, null, null);
  before.close();

  const none = { inconclusive_count: 0, inconclusive_since: null, closed_since: null, closed_final: 0, last_conclusive_check_at: null };
  const counted = { ...none, last_conclusive_check_at: checked };
  const streak = { ...none, inconclusive_count: 1, inconclusive_since: checked };
  const migrated = openDatabase(dataDir);
  try {
    const rows = migrated.prepare(`SELECT url, inconclusive_count, inconclusive_since, closed_since, closed_final, last_conclusive_check_at FROM jobs`).all();
    expect(Object.fromEntries(rows.map(({ url, ...row }) => [url, row]))).toEqual({
      'agent-closed': none, capped: { ...counted, closed_since: closed }, 'closed-then-inconclusive': { ...streak, closed_since: closed },
      open: counted, updated: counted, reopened: counted, never: none, 'deferred:http-429': none,
      'inconclusive:http-403': streak, 'inconclusive:unextractable': streak,
      'inconclusive:bot-wall': none, 'inconclusive:http-202-challenge': none, 'inconclusive:description-check-error': none,
    });
    expect(migrated.prepare('PRAGMA table_info(jobs)').all().map(column => column.name)).not.toContain('closed_fetches');
  } finally { migrated.close(); }
});

it('032_job_page_metadata applies to a database that already ran the later 033', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = openDatabase(dataDir);
  before.exec("ALTER TABLE job_pages DROP COLUMN metadata; DELETE FROM migrations WHERE name = '032_job_page_metadata.sql'");
  before.close();

  const migrated = openDatabase(dataDir);
  try {
    expect(migrated.prepare('PRAGMA table_info(job_pages)').all().map(column => column.name)).toContain('metadata');
  } finally { migrated.close(); }
});

it('033 dates the update of Jobs whose last check updated them and leaves Read alone', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'job-finder-'));
  made.push(dataDir);
  const before = openDatabase(dataDir);
  before.exec("ALTER TABLE jobs DROP COLUMN description_updated_at; DELETE FROM migrations WHERE name LIKE '033_%'");
  const checked = '2026-01-05T00:00:00.000Z';
  const insert = before.prepare(`INSERT INTO jobs (url, data, first_seen, last_seen, read, last_checked_at, last_check_outcome)
    VALUES (?, '{}', 'x', 'x', ?, ?, ?)`);
  insert.run('updated-read', 1, checked, 'updated');
  insert.run('updated-unread', 0, checked, 'updated');
  for (const outcome of ['open', 'reopened', 'closed:http-404', 'inconclusive:http-5xx']) insert.run(outcome, 1, checked, outcome);
  insert.run('never', 1, null, null);
  before.close();

  const migrated = openDatabase(dataDir);
  try {
    const rows = migrated.prepare('SELECT url, read, description_updated_at AS at FROM jobs').all();
    expect(Object.fromEntries(rows.map(({ url, read, at }) => [url, [read, at]]))).toEqual({
      'updated-read': [1, checked], 'updated-unread': [0, checked], open: [1, null], reopened: [1, null],
      'closed:http-404': [1, null], 'inconclusive:http-5xx': [1, null], never: [1, null],
    });
  } finally { migrated.close(); }
});
