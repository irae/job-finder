import { createReadStream, readdirSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AgentHub } from '../agent/hub.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import type { JobDetail } from '../jobs/job.ts';
import { isObject } from '../judgment/prompt.ts';
import type { CandidateStore } from '../store/candidate.ts';
import type { JobStore } from '../store/jobs.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { readJson, RequestError, respond } from './http.ts';

export const streamAgent = (agent: AgentHub) => (_req: IncomingMessage, res: ServerResponse) => {
  agent.subscribe(res);
};

export const disconnectAgent = (agent: AgentHub) => (_req: IncomingMessage, res: ServerResponse) => {
  agent.disconnect();
  respond(res, 200, { ok: true });
};

export function postApply(store: JobStore, judgments: JudgmentStore, candidates: CandidateStore, agent: AgentHub) {
  return async (_req: IncomingMessage, res: ServerResponse, { id = '' }: { id?: string }) => {
    try {
      const url = decodeJobId(id);
      if (!url) throw new RequestError(404, 'Job not found');
      const stored = store.list(url)[0];
      if (!stored) throw new RequestError(404, 'Job not found');
      agent.assertCanApply(url);
      const { forJob } = await judgments.triageProjections(true);
      const detail = store.detail({ ...stored, ...forJob(url).triage });
      // Intentional drift contract: this payload mirrors JobDetail as it evolves,
      // stripping only judgment/scoring properties; update this list only if those property names change.
      const {
        judgments: _judgments,
        finalScore: _finalScore,
        finalScoreStale: _finalScoreStale,
        lastJudged: _lastJudged,
        incomplete: _incomplete,
        state: _state,
        ...job
      } = detail as JobDetail & { judgments?: unknown };
      const [profile, preferences] = await Promise.all([
        candidates.profile(),
        candidates.preferences().then(result => result.content),
      ]);
      const sent = agent.sendApply(url, { job, profile, preferences });
      store.setFlags(url, { read: true });
      respond(res, 200, sent);
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not dispatch Apply payload' });
    }
  };
}

export function postApplyProof(store: JobStore, agent: AgentHub) {
  return async (req: IncomingMessage, res: ServerResponse, { id = '' }: { id?: string }) => {
    try {
      if (!agent.verifyBearer(req)) throw new RequestError(401, 'Unauthorized');
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new RequestError(415, 'Expected application/json');
      }
      const body = await readJson(req);
      if (!isObject(body)) throw new RequestError(400, 'Expected a JSON object');
      const url = decodeJobId(id);
      if (!url) throw new RequestError(404, 'Job not found');
      const result = store.saveApplyProof(url, body);
      if (result === 'not-found') throw new RequestError(404, 'Job not found');
      respond(res, 200, { id, ...result });
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not save Apply Proof' });
    }
  };
}

function isInside(root: string, target: string) {
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

export function getAgentCandidateFiles(dataDir: string, agent: AgentHub) {
  const profileDir = join(dataDir, 'profile');
  return (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (!agent.verifyBearer(req)) throw new RequestError(401, 'Unauthorized');
      let realRoot: string;
      try { realRoot = realpathSync(profileDir); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return respond(res, 200, { files: [] });
        throw error;
      }
      const entries = readdirSync(realRoot, { recursive: true, withFileTypes: true });
      const files: Array<{ path: string; size: number; modifiedAt: string }> = [];
      for (const entry of entries) {
        if (!/\.pdf$/i.test(entry.name) || (!entry.isFile() && !entry.isSymbolicLink())) continue;
        const full = join(entry.parentPath, entry.name);
        let real: string;
        let stat;
        try {
          real = realpathSync(full);
          stat = statSync(real);
        } catch { continue; }
        if (!stat.isFile() || !isInside(realRoot, real)) continue;
        files.push({
          path: relative(realRoot, full).split(sep).join('/'),
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        });
      }
      files.sort((a, b) => a.path.localeCompare(b.path));
      respond(res, 200, { files });
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not list Candidate files' });
    }
  };
}

export function downloadAgentCandidateFile(dataDir: string, agent: AgentHub) {
  const profileDir = join(dataDir, 'profile');
  return (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (!agent.verifyBearer(req)) throw new RequestError(401, 'Unauthorized');
      const rel = new URL(req.url ?? '/', 'http://localhost').searchParams.get('path');
      if (!rel || rel.includes('\0') || isAbsolute(rel) || rel.startsWith('/') || rel.startsWith('\\')
        || rel.split(/[\\/]/).includes('..') || !/\.pdf$/i.test(rel)) {
        throw new RequestError(400, 'Invalid PDF path');
      }
      let realRoot: string;
      try { realRoot = realpathSync(profileDir); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new RequestError(404, 'File not found');
        throw error;
      }
      const candidate = resolve(realRoot, rel);
      if (!isInside(realRoot, candidate)) throw new RequestError(400, 'Invalid PDF path');
      let realFile: string;
      try { realFile = realpathSync(candidate); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new RequestError(404, 'File not found');
        throw error;
      }
      if (!isInside(realRoot, realFile)) throw new RequestError(400, 'Invalid PDF path');
      const stat = statSync(realFile);
      if (!stat.isFile()) throw new RequestError(404, 'File not found');
      const filename = basename(realFile).replace(/["\\\r\n]/g, '_');
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${filename}"`,
        'content-length': String(stat.size),
        'cache-control': 'no-store',
      });
      createReadStream(realFile).pipe(res);
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not download Candidate file' });
    }
  };
}
