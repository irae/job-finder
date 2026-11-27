import { readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { RequestError } from '../routes/http.ts';

export type ProfileState = { files: string[]; selected: string | null; content: string | null };
export type PreferencesState = ProfileState & { path: string };
export type CandidateState = { profile: ProfileState; preferences: PreferencesState };
type Entry = { loaded: boolean; content: string | null; loading: Promise<string | null> | null };

export class CandidateStore {
  private db: DatabaseSync;
  private root: string;
  private preferencesPath: string;
  private readFile: (path: string) => Promise<string>;
  private selection: string | null | undefined;
  private entries = new Map<string, Entry>();

  constructor(db: DatabaseSync, dataDir: string, options: { readFile?: (path: string) => Promise<string> } = {}) {
    this.db = db;
    this.root = join(dataDir, 'profile');
    this.preferencesPath = join(dataDir, 'preferences.md');
    this.readFile = options.readFile ?? (path => readFile(path, 'utf8'));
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

  selectedProfile(): string | null {
    if (this.selection === undefined) this.selection = this.resolve(this.files());
    return this.selection;
  }

  async profile(): Promise<string | null> {
    const path = this.selectedProfile();
    return path === null ? null : this.read(join(this.root, path));
  }

  async profileState(force = false): Promise<ProfileState> {
    const files = this.files();
    if (!this.selection || !files.includes(this.selection)) this.selection = this.resolve(files);
    const selected = this.selection;
    return { files, selected, content: selected === null ? null : await this.read(join(this.root, selected), force) };
  }

  async select(path: unknown): Promise<ProfileState | null> {
    const files = this.files();
    if (typeof path !== 'string' || !files.includes(path)) return null;
    const content = await this.read(join(this.root, path));
    this.selection = path;
    this.save(path);
    return { files, selected: path, content };
  }

  async preferences(force = false) {
    const selected = this.db.prepare("SELECT value FROM system_settings WHERE key = 'selectedPreferences'").get() as { value: string } | undefined;
    const path = selected ? join(this.root, selected.value) : this.preferencesPath;
    return { selected: selected?.value ?? null, path, content: await this.read(path, force) };
  }

  async preferencesState(force = false): Promise<PreferencesState> {
    return { files: this.files(), ...await this.preferences(force) };
  }

  async selectPreferences(path: unknown): Promise<PreferencesState | null> {
    const files = this.files();
    if (path !== null && (typeof path !== 'string' || !files.includes(path))) return null;
    const file = path === null ? this.preferencesPath : join(this.root, path);
    const content = await this.read(file);
    if (path === null) this.db.prepare("DELETE FROM system_settings WHERE key = 'selectedPreferences'").run();
    else this.db.prepare(`INSERT INTO system_settings (key, value) VALUES ('selectedPreferences', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(path);
    return { files, selected: path, path: file, content };
  }

  async refresh(): Promise<CandidateState> {
    const [profile, preferences] = await Promise.all([this.profileState(true), this.preferencesState(true)]);
    return { profile, preferences };
  }

  private async read(path: string, force = false): Promise<string | null> {
    let entry = this.entries.get(path);
    if (!entry) this.entries.set(path, entry = { loaded: false, content: null, loading: null });
    if (!entry.loading) {
      if (entry.loaded && !force) return entry.content;
      const current = entry;
      current.loaded = false;
      current.loading = this.readFile(path).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        console.error(`Could not read Candidate document ${path}:`, error);
        throw new RequestError(500, 'Could not read Candidate document');
      }).then(content => {
        current.content = content;
        current.loaded = true;
        return content;
      }).finally(() => { current.loading = null; });
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RequestError(503, 'Timed out after 5 seconds reading a Candidate document. Try again.')), 5_000);
    });
    try { return await Promise.race([entry.loading, timeout]); }
    finally { clearTimeout(timer); }
  }

  private resolve(files: string[]) {
    const row = this.db.prepare("SELECT value FROM system_settings WHERE key = 'selectedProfile'").get() as { value: string } | undefined;
    const path = row && files.includes(row.value) ? row.value : files[0];
    if (path === undefined) return null;
    if (path !== row?.value) this.save(path);
    return path;
  }

  private save(path: string) {
    this.db.prepare(`INSERT INTO system_settings (key, value) VALUES ('selectedProfile', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(path);
  }
}
