import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { respond } from './http.ts';

const skillRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../skills/job-finder-apply');
const contentTypes: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.ts': 'text/typescript; charset=utf-8',
};

function skillFiles(directory = skillRoot): { path: string; content: Buffer }[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return skillFiles(path);
    if (!entry.isFile() || !contentTypes[extname(path)]) return [];
    return [{ path: relative(skillRoot, path).split(sep).join('/'), content: readFileSync(path) }];
  }).sort((a, b) => a.path.localeCompare(b.path));
}

function manifest() {
  const files = skillFiles().map(({ path, content }) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
    size: content.length,
  }));
  const version = createHash('sha256').update(files.map(file => `${file.path}\0${file.sha256}\0${file.size}`).join('\n')).digest('hex');
  return { name: 'job-finder-apply', version, files };
}

export function getAgentSkill(_req: IncomingMessage, res: ServerResponse) {
  try {
    respond(res, 200, manifest());
  } catch {
    respond(res, 500, { error: 'Could not load Browser Agent skill' });
  }
}

export function getAgentSkillFile(_req: IncomingMessage, res: ServerResponse, params: Record<string, string | undefined>) {
  try {
    const path = params['*'] ?? '';
    if (!path || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')) {
      respond(res, 404, { error: 'Skill file not found' });
      return;
    }
    const file = manifest().files.find(entry => entry.path === path);
    if (!file) {
      respond(res, 404, { error: 'Skill file not found' });
      return;
    }
    const absolute = resolve(skillRoot, path);
    if (!absolute.startsWith(`${skillRoot}${sep}`)) {
      respond(res, 404, { error: 'Skill file not found' });
      return;
    }
    const content = readFileSync(absolute);
    res.writeHead(200, {
      'content-type': contentTypes[extname(path)] ?? 'application/octet-stream',
      'content-length': String(content.length),
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    });
    res.end(content);
  } catch {
    respond(res, 404, { error: 'Skill file not found' });
  }
}
