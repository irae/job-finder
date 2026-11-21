import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export type ProfileState = { files: string[]; selected: string | null; content: string | null };

export class ProfileStore {
  private db: DatabaseSync;
  private root: string;
  private cached: { path: string; content: string } | null = null;

  constructor(db: DatabaseSync, dataDir: string) {
    this.db = db;
    this.root = join(dataDir, 'profile');
    this.cached = this.resolve(this.files());
  }

  files(): string[] {
    let entries;
    try { entries = readdirSync(this.root, { recursive: true, withFileTypes: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return entries.filter(entry => entry.isFile() && entry.name.endsWith('.md'))
      .map(entry => {
        const path = relative(this.root, join(entry.parentPath, entry.name));
        return { path, modified: statSync(join(this.root, path)).mtimeMs };
      })
      .sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path))
      .map(file => file.path);
  }

  selected(): { path: string; content: string } | null {
    return this.cached;
  }

  refresh(): ProfileState {
    const files = this.files();
    if (!this.cached || !files.includes(this.cached.path)) this.cached = this.resolve(files);
    return { files, selected: this.cached?.path ?? null, content: this.cached?.content ?? null };
  }

  select(path: unknown): ProfileState | null {
    const files = this.files();
    if (typeof path !== 'string' || !files.includes(path)) return null;
    this.cached = { path, content: readFileSync(join(this.root, path), 'utf8') };
    this.save(path);
    return { files, selected: path, content: this.cached.content };
  }

  private resolve(files: string[]) {
    const row = this.db.prepare("SELECT value FROM system_settings WHERE key = 'selectedProfile'").get() as { value: string } | undefined;
    const path = row && files.includes(row.value) ? row.value : files[0];
    if (path === undefined) return null;
    if (path !== row?.value) this.save(path);
    return { path, content: readFileSync(join(this.root, path), 'utf8') };
  }

  private save(path: string) {
    this.db.prepare(`INSERT INTO system_settings (key, value) VALUES ('selectedProfile', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(path);
  }
}
