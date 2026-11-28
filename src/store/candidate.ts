import type { DatabaseSync } from 'node:sqlite';
import { RequestError } from '../routes/http.ts';

export type CandidateKind = 'profile' | 'preferences';
export type CandidateDocument = {
  id: number; kind: CandidateKind; title: string; markdown: string;
  createdDate: string; savedDate: string; archivedDate: string | null; inUse: boolean;
};
type Row = { id: number; kind: CandidateKind; title: string; markdown: string; created_at: string; saved_at: string; archived_at: string | null };

const names: Record<CandidateKind, string> = { profile: 'Profile', preferences: 'Candidate Preferences' };
const inUseKey = (kind: CandidateKind) => `${kind}InUse`;

export function isCandidateKind(value: unknown): value is CandidateKind {
  return value === 'profile' || value === 'preferences';
}

export class CandidateStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) { this.db = db; }

  list(kind: CandidateKind): CandidateDocument[] {
    const inUse = this.inUseId(kind);
    return (this.db.prepare('SELECT * FROM candidate_documents WHERE kind = ?').all(kind) as Row[])
      .map(row => this.read(row, inUse))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id - b.id);
  }

  inUse(kind: CandidateKind): CandidateDocument | null {
    const id = this.inUseId(kind);
    const row = id === null ? undefined : this.row(id);
    return row && row.kind === kind ? this.read(row, id) : null;
  }

  create(kind: CandidateKind, title: unknown, markdown: unknown): CandidateDocument {
    const fields = this.validate(kind, title, markdown);
    const now = new Date().toISOString();
    return this.transaction(() => {
      const { lastInsertRowid } = this.db.prepare(`INSERT INTO candidate_documents (kind, title, markdown, created_at, saved_at)
        VALUES (?, ?, ?, ?, ?)`).run(kind, fields.title, fields.markdown, now, now);
      const id = Number(lastInsertRowid);
      if (!this.inUse(kind)) this.setInUse(kind, id);
      return this.get(id);
    });
  }

  save(id: number, title: unknown, markdown: unknown, lastSavedDate: unknown): CandidateDocument {
    return this.transaction(() => {
      const row = this.found(id);
      if (lastSavedDate !== row.saved_at) throw new RequestError(409, 'Changed elsewhere, reload to see the latest version');
      const fields = this.validate(row.kind, title, markdown, id);
      if (fields.title !== row.title || fields.markdown !== row.markdown) {
        const savedAt = new Date(Math.max(Date.now(), Date.parse(row.saved_at) + 1)).toISOString();
        this.db.prepare('UPDATE candidate_documents SET title = ?, markdown = ?, saved_at = ? WHERE id = ?')
          .run(fields.title, fields.markdown, savedAt, id);
      }
      return this.get(id);
    });
  }

  use(id: number): CandidateDocument {
    return this.transaction(() => {
      const row = this.found(id);
      if (row.archived_at) throw new RequestError(400, `Restore ${row.title} before putting it in use`);
      this.setInUse(row.kind, id);
      return this.get(id);
    });
  }

  archive(id: number): CandidateDocument {
    return this.transaction(() => {
      const row = this.found(id);
      if (row.id === this.inUseId(row.kind)) throw new RequestError(400, `Put another ${names[row.kind]} in use before archiving ${row.title}`);
      if (!row.archived_at) this.db.prepare('UPDATE candidate_documents SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), id);
      return this.get(id);
    });
  }

  restore(id: number): CandidateDocument {
    this.found(id);
    this.db.prepare('UPDATE candidate_documents SET archived_at = NULL WHERE id = ?').run(id);
    return this.get(id);
  }

  private found(id: number) {
    const row = this.row(id);
    if (!row) throw new RequestError(404, 'Candidate document not found');
    return row;
  }

  private validate(kind: CandidateKind, title: unknown, markdown: unknown, id?: number) {
    if (typeof markdown !== 'string' || !markdown.trim()) throw new RequestError(400, `Write the ${names[kind]} Markdown before saving`);
    const trimmed = typeof title === 'string' ? title.trim() : '';
    if (!trimmed) throw new RequestError(400, `Give the ${names[kind]} a title`);
    const clash = (this.db.prepare('SELECT id, title FROM candidate_documents WHERE kind = ?').all(kind) as { id: number; title: string }[])
      .find(row => row.id !== id && row.title.toLowerCase() === trimmed.toLowerCase());
    if (clash) throw new RequestError(400, `A ${names[kind]} titled "${clash.title}" already exists`);
    return { title: trimmed, markdown };
  }

  get(id: number) {
    const row = this.found(id);
    return this.read(row, this.inUseId(row.kind));
  }

  private row(id: number) {
    return this.db.prepare('SELECT * FROM candidate_documents WHERE id = ?').get(id) as Row | undefined;
  }

  private read(row: Row, inUse: number | null): CandidateDocument {
    return { id: row.id, kind: row.kind, title: row.title, markdown: row.markdown, createdDate: row.created_at,
      savedDate: row.saved_at, archivedDate: row.archived_at, inUse: row.id === inUse };
  }

  private inUseId(kind: CandidateKind) {
    const row = this.db.prepare('SELECT value FROM system_settings WHERE key = ?').get(inUseKey(kind)) as { value: string } | undefined;
    return row ? Number(row.value) : null;
  }

  private setInUse(kind: CandidateKind, id: number) {
    this.db.prepare(`INSERT INTO system_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(inUseKey(kind), String(id));
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
