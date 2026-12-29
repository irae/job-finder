import type { DatabaseSync } from 'node:sqlite';

export function markClosed(db: DatabaseSync, url: string, reason: string, closedAt: string, fromFetch = false) {
  db.prepare(`UPDATE jobs SET closed = 1, closed_reason = ?, closed_at = ?, closed_fetches = closed_fetches + ?,
    applied = CASE WHEN applied IN ('user-confirmed', 'agent-confirmed') THEN applied END WHERE url = ?`).run(reason, closedAt, Number(fromFetch), url);
  autoArchiveClosed(db, url);
}

export function autoArchiveClosed(db: DatabaseSync, url: string) {
  db.prepare(`UPDATE jobs SET archived = 1, closed_auto_archived = 1
    WHERE url = ? AND closed = 1 AND archived = 0 AND starred = 0 AND applied IS NULL`).run(url);
}

export function clearClosed(db: DatabaseSync, url: string, fromFetch = false) {
  db.prepare(`UPDATE jobs SET closed = 0, closed_reason = NULL, closed_at = NULL, closed_fetches = 0, closed_auto_archived = 0,
    archived = CASE WHEN ? AND closed_auto_archived = 1 THEN 0 ELSE archived END WHERE url = ?`).run(Number(fromFetch), url);
}
