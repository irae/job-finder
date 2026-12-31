import type { DatabaseSync } from 'node:sqlite';

export function markClosed(db: DatabaseSync, url: string, reason: string, closedAt: string) {
  db.prepare(`UPDATE jobs SET closed = 1, closed_reason = ?, closed_at = ?,
    applied = CASE WHEN applied IN ('user-confirmed', 'agent-confirmed') THEN applied END WHERE url = ?`).run(reason, closedAt, url);
  autoArchiveClosed(db, url);
}

export function autoArchiveClosed(db: DatabaseSync, url: string) {
  db.prepare(`UPDATE jobs SET archived = 1, closed_auto_archived = 1
    WHERE url = ? AND closed = 1 AND archived = 0 AND starred = 0 AND applied IS NULL`).run(url);
}

export function clearClosed(db: DatabaseSync, url: string, fromFetch = false) {
  db.prepare(`UPDATE jobs SET closed = 0, closed_reason = NULL, closed_at = NULL, closed_auto_archived = 0,
    archived = CASE WHEN ? AND closed_auto_archived = 1 THEN 0 ELSE archived END WHERE url = ?`).run(Number(fromFetch), url);
  clearStreaks(db, url);
}

export function recordClosedFetch(db: DatabaseSync, url: string, reason: string, at: string, giveUpBefore: string) {
  markClosed(db, url, reason, at);
  db.prepare(`UPDATE jobs SET closed_final = coalesce(closed_since < ?, 0), closed_since = coalesce(closed_since, ?),
    inconclusive_count = 0, inconclusive_since = NULL WHERE url = ?`)
    .run(giveUpBefore, at, url);
}

export function recordInconclusiveFetch(db: DatabaseSync, url: string, at: string) {
  db.prepare('UPDATE jobs SET inconclusive_count = inconclusive_count + 1, inconclusive_since = coalesce(inconclusive_since, ?) WHERE url = ?').run(at, url);
}

export function makeClosedFinal(db: DatabaseSync, url: string) {
  db.prepare('UPDATE jobs SET closed_final = 1 WHERE url = ?').run(url);
}

export function clearStreaks(db: DatabaseSync, url: string) {
  db.prepare('UPDATE jobs SET inconclusive_count = 0, inconclusive_since = NULL, closed_since = NULL, closed_final = 0 WHERE url = ?').run(url);
}
