import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function valueEnd(text: string, start: number): number {
  let depth = 0, string = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (string) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') string = false;
    } else if (c === '"') string = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      if (depth === 0) return i;
      depth--;
    } else if (c === ',' && depth === 0) return i;
  }
  return text.length;
}

function rawJobs(text: string): string[] {
  let i = text.indexOf('{') + 1;
  let result: string[] = [];
  while (i < text.length) {
    while (/[\s,]/.test(text[i] ?? '')) i++;
    if (text[i] === '}') break;
    const end = valueEnd(text, i);
    let colon = i + 1, escaped = false;
    while (colon < end) {
      if (!escaped && text[colon] === '"') break;
      if (!escaped && text[colon] === '\\') escaped = true; else escaped = false;
      colon++;
    }
    const key = JSON.parse(text.slice(i, colon + 1));
    let start = colon + 1;
    while (/[\s:]/.test(text[start] ?? '')) start++;
    if (key === 'jobs' && text[start] === '[') {
      const items: string[] = [];
      i = start + 1;
      while (true) {
        while (/[\s,]/.test(text[i] ?? '')) i++;
        if (text[i] === ']') break;
        const itemEnd = valueEnd(text, i);
        items.push(text.slice(i, itemEnd).trimEnd());
        i = itemEnd;
      }
      result = items;
    }
    i = end;
  }
  return result;
}

export async function start(dataDir: string, port: number) {
  mkdirSync(dataDir, { recursive: true });
  const rawDir = join(dataDir, 'intake');
  mkdirSync(rawDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'jobs.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY)');
  const migrations = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
  for (const name of readdirSync(migrations).filter(n => /^\d+.*\.sql$/.test(n)).sort()) {
    if (!db.prepare('SELECT name FROM migrations WHERE name = ?').get(name)) {
      db.exec('BEGIN');
      try {
        db.exec(readFileSync(join(migrations, name), 'utf8'));
        db.prepare('INSERT INTO migrations VALUES (?)').run(name);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
  }
  const server = createServer(async (req, res) => {
    const respond = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'POST' || req.url !== '/intake') return respond(404, { error: 'Not found' });
    try {
      let text = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 10_000_000) return respond(413, { error: 'Batch too large' });
      }
      let body: any;
      try { body = JSON.parse(text); } catch { return respond(400, { error: 'Invalid JSON' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.source !== 'string' || !/^[a-z0-9-]+$/.test(body.source) || !Array.isArray(body.jobs) || body.jobs.length === 0) return respond(400, { error: 'Expected source and a non-empty jobs array' });
      const raw = rawJobs(text);
      const results = body.jobs.map((job: any, index: number) => {
        if (!job || typeof job !== 'object' || Array.isArray(job) || typeof job.url !== 'string' || !URL.canParse(job.url) || !['http:', 'https:'].includes(new URL(job.url).protocol) || (job.title !== undefined && typeof job.title !== 'string') || (job.company !== undefined && typeof job.company !== 'string')) return { index, status: 'rejected', error: 'Expected an HTTP(S) url and optional string title and company' };
        const url: string = job.url;
        const path = join(rawDir, `${createHash('sha256').update(url).digest('hex')}-${body.source}.json`);
        const temp = `${path}.${randomUUID()}.tmp`;
        try {
          const previous = db.prepare('SELECT data FROM jobs WHERE url = ?').get(url) as { data: string } | undefined;
          const data = canonical(job);
          const status = !previous ? 'created' : previous.data === data ? 'already known' : 'updated';
          const now = new Date().toISOString();
          writeFileSync(temp, raw[index]);
          db.exec('BEGIN');
          try {
            if (!previous) db.prepare('INSERT INTO jobs (url,title,company,data,first_seen,last_seen) VALUES (?,?,?,?,?,?)').run(url, job.title ?? null, job.company ?? null, data, now, now);
            else if (status === 'updated') db.prepare('UPDATE jobs SET title = COALESCE(?,title), company = COALESCE(?,company), data = ?, last_seen = ?, fetch_required = 1, judgment_required = 1 WHERE url = ?').run(job.title ?? null, job.company ?? null, data, now, url);
            else db.prepare('UPDATE jobs SET last_seen = ? WHERE url = ?').run(now, url);
            renameSync(temp, path);
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
          return { url, status };
        } catch (error) {
          rmSync(temp, { force: true });
          return { url, status: 'failed-to-write', error: error instanceof Error ? error.message : 'Write failed' };
        }
      });
      respond(results.some((r: { status: string }) => ['created', 'updated', 'already known'].includes(r.status)) ? 200 : 400, { results });
    } catch { respond(500, { error: 'Intake failed' }); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  return { port: address.port, close: () => new Promise<void>((resolve, reject) => server.close(error => { db.close(); error ? reject(error) : resolve(); })) };
}
