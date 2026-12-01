import type { DatabaseSync } from 'node:sqlite';

export function up(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE jobs ADD COLUMN applied_lifecycle TEXT
      CHECK (applied_lifecycle IS NULL OR applied_lifecycle IN ('apply-clicked', 'agent-acknowledged', 'user-confirmed', 'agent-confirmed'));
    UPDATE jobs SET applied_lifecycle = CASE
      WHEN applied = 0 THEN NULL
      WHEN apply_proof_path IS NOT NULL THEN 'agent-confirmed'
      ELSE 'user-confirmed'
    END;
    ALTER TABLE jobs DROP COLUMN applied;
    ALTER TABLE jobs RENAME COLUMN applied_lifecycle TO applied;
  `);
}
