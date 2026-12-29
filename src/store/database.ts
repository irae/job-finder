import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { up as jobPageFiles } from '../../migrations/005_job_page_files.ts';
import { up as descriptionChecks } from '../../migrations/015_description_checks.ts';
import { up as appliedLifecycle } from '../../migrations/016_applied_lifecycle.ts';
import { up as yamlPipeline } from '../../migrations/019_yaml_pipeline.ts';
import { up as jobEvidenceDigests } from '../../migrations/024_job_evidence_digests.ts';
import { up as retainOneJudgment } from '../../migrations/029_retain_one_judgment.ts';
import { up as fetchFirstEvidence } from '../../migrations/031_fetch_first_evidence.ts';

const scripted: Record<string, (db: DatabaseSync, dataDir: string) => void> = {
  '005_job_page_files.ts': jobPageFiles,
  '015_description_checks.ts': descriptionChecks,
  '016_applied_lifecycle.ts': appliedLifecycle,
  '019_yaml_pipeline.ts': yamlPipeline,
  '024_job_evidence_digests.ts': jobEvidenceDigests,
  '029_retain_one_judgment.ts': retainOneJudgment,
  '031_fetch_first_evidence.ts': fetchFirstEvidence,
};

export function openDatabase(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL');
    db.exec('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY)');
    const directory = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
    for (const name of readdirSync(directory).filter(name => /^\d+.*\.(sql|ts)$/.test(name)).sort()) {
      if (db.prepare('SELECT name FROM migrations WHERE name = ?').get(name)) continue;
      db.exec('BEGIN');
      try {
        if (name.endsWith('.ts')) scripted[name]!(db, dataDir);
        else db.exec(readFileSync(join(directory, name), 'utf8'));
        db.prepare('INSERT INTO migrations VALUES (?)').run(name);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    return db;
  } catch (error) { db.close(); throw error; }
}
