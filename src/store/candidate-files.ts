import { lstatSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RequestError } from '../routes/http.ts';

export type CandidateFile = { name: string; size: number; uploadedAt: string };
export type CandidateFileUpload = { file: CandidateFile; clashesWith: string | null };

const MAX_NAME_BYTES = 200;
export const MAX_CANDIDATE_FILE_BYTES = 10 * 1024 * 1024;

function capStem(stem: string, bytes: number) {
  let kept = '';
  let used = 0;
  for (const char of stem) {
    used += Buffer.byteLength(char);
    if (used > bytes) break;
    kept += char;
  }
  return kept;
}

const trimStem = (stem: string) => stem.replace(/^[ .]+|[ .]+$/g, '');

function cleanStem(name: string) {
  const stem = trimStem(name.normalize('NFC').replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-'));
  return stem.replace(/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])( *)(?=\.|$)/i, '$1-$2') || 'candidate-file';
}

function withSuffix(stem: string, suffix: string) {
  return `${trimStem(capStem(stem, MAX_NAME_BYTES - Buffer.byteLength(suffix))) || 'candidate-file'}${suffix}`;
}

export const normalizeCandidateFileName = (name: string) => withSuffix(cleanStem(name), '.pdf');

const isPlainName = (name: string) => /\.pdf$/i.test(name) && !/[/\\\0]/.test(name);

export class CandidateFiles {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'candidate-files');
  }

  list(): CandidateFile[] {
    let entries;
    try { entries = readdirSync(this.dir, { withFileTypes: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return entries.filter(entry => entry.isFile() && isPlainName(entry.name))
      .map(entry => {
        const stat = statSync(join(this.dir, entry.name));
        return { name: entry.name, size: stat.size, uploadedAt: stat.mtime.toISOString(), modified: stat.mtimeMs };
      })
      .sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name))
      .map(({ modified: _modified, ...file }) => file);
  }

  path(name: unknown) {
    if (typeof name !== 'string' || !isPlainName(name)) throw new RequestError(400, 'Invalid Candidate file name');
    const path = join(this.dir, name);
    let stat;
    try { stat = lstatSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new RequestError(404, 'Candidate file not found');
      throw error;
    }
    if (!stat.isFile()) throw new RequestError(404, 'Candidate file not found');
    return path;
  }

  save(uploadedName: string, localTime: string, body: Buffer): CandidateFileUpload {
    if (!/\.pdf$/i.test(uploadedName)) throw new RequestError(400, 'Only .pdf files can be uploaded');
    if (!body.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new RequestError(400, 'The file is not a PDF');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(localTime)) throw new RequestError(400, 'Expected localTime as YYYY-MM-DDTHH:MM:SS');
    mkdirSync(this.dir, { recursive: true });
    const taken = new Map(readdirSync(this.dir).map(name => [name.toLowerCase(), name]));
    const wanted = normalizeCandidateFileName(uploadedName);
    const clashesWith = taken.get(wanted.toLowerCase()) ?? null;
    let name = wanted;
    if (clashesWith) {
      const stem = clashesWith.slice(0, -'.pdf'.length);
      const stamp = localTime.replaceAll(':', '-');
      name = withSuffix(stem, ` (${stamp}).pdf`);
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = withSuffix(stem, ` (${stamp}-${n}).pdf`);
    }
    const path = join(this.dir, name);
    writeFileSync(path, body, { flag: 'wx', mode: 0o600 });
    return { file: this.describe(name, path), clashesWith };
  }

  replace(name: unknown, original: unknown): CandidateFile {
    const path = this.path(name);
    if (typeof original !== 'string' || !isPlainName(original) || normalizeCandidateFileName(original) !== original) {
      throw new RequestError(400, 'Invalid Candidate file name');
    }
    const suffix = /( \(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d+)?\)\.pdf)$/.exec(path)?.[1];
    if (!suffix || withSuffix(original.slice(0, -'.pdf'.length), suffix).toLowerCase() !== (name as string).toLowerCase()) {
      throw new RequestError(400, `${name as string} is not an upload that clashed with ${original}`);
    }
    const target = this.path(original);
    renameSync(path, target);
    return this.describe(original, target);
  }

  delete(name: unknown) {
    unlinkSync(this.path(name));
  }

  private describe(name: string, path: string): CandidateFile {
    const stat = statSync(path);
    return { name, size: stat.size, uploadedAt: stat.mtime.toISOString() };
  }
}
