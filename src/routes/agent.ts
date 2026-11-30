import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename } from 'node:path';
import type { AgentHub } from '../agent/hub.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import { isConfirmedApplied, type JobDetail } from '../jobs/job.ts';
import { isObject } from '../judgment/prompt.ts';
import { listCandidateEntries } from '../agent/candidate-list.ts';
import type { CandidateFiles } from '../store/candidate-files.ts';
import type { CandidateStore } from '../store/candidate.ts';
import type { JobStore } from '../store/jobs.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { contentDisposition, json, readJson, RequestError, respond, sendFile } from './http.ts';

export const streamAgent = (agent: AgentHub) => (_req: IncomingMessage, res: ServerResponse) => {
  agent.subscribe(res);
};

export const postPairingToken = (agent: AgentHub) => (_req: IncomingMessage, res: ServerResponse) => {
  try {
    respond(res, 200, agent.mintPairingToken());
  } catch (error) {
    if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
    else respond(res, 500, { error: 'Could not create pairing token' });
  }
};

export const postPair = (agent: AgentHub) => json(async req => {
  const body = await readJson(req);
  if (!isObject(body)) throw new RequestError(400, 'Expected a JSON object');
  const pairingToken = typeof body.pairingToken === 'string' ? body.pairingToken : '';
  return agent.pair(pairingToken, body.name);
}, 'Could not pair Browser Agent');

export const disconnectAgent = (agent: AgentHub) => (_req: IncomingMessage, res: ServerResponse) => {
  agent.disconnect();
  respond(res, 200, { ok: true });
};

export function postApply(store: JobStore, judgments: JudgmentStore, agent: AgentHub) {
  return async (_req: IncomingMessage, res: ServerResponse, { id = '' }: { id?: string }) => {
    try {
      const url = decodeJobId(id);
      if (!url) throw new RequestError(404, 'Job not found');
      const stored = store.list(url)[0];
      if (!stored) throw new RequestError(404, 'Job not found');
      if (isConfirmedApplied(stored.applied)) throw new RequestError(409, 'Job is already confirmed Applied');
      agent.assertCanApply(url);
      store.setFlags(url, { applied: 'apply-clicked', read: true });
      const updated = store.list(url)[0]!;
      const { forJob } = await judgments.triageProjections(true);
      const detail = store.detail({ ...updated, ...forJob(url).triage });
      const strip = (value: JobDetail) => {
        const {
          judgments: _judgments,
          finalScore: _finalScore,
          finalScoreStale: _finalScoreStale,
          lastJudged: _lastJudged,
          incomplete: _incomplete,
          state: _state,
          ...stripped
        } = value as JobDetail & { judgments?: unknown };
        return stripped;
      };
      const job = strip(detail);
      if (agent.isConnected()) {
        const pending = store.list().filter(item => !item.archived && item.applied === 'apply-clicked')
          .map(item => strip(store.detail({ ...item, ...forJob(item.url).triage })));
        const sent = agent.sendApply(url, { job, pending });
        respond(res, 200, { ...sent, dispatched: true, applied: 'apply-clicked' });
      } else {
        respond(res, 200, { ok: true, dispatched: false, applied: 'apply-clicked' });
      }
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

export function getAgentCandidateFiles(documents: CandidateStore, files: CandidateFiles, agent: AgentHub) {
  return (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (!agent.verifyBearer(req)) throw new RequestError(401, 'Unauthorized');
      const archived = new URL(req.url ?? '/', 'http://localhost').searchParams.get('archived') === '1';
      respond(res, 200, { files: listCandidateEntries(documents, files, { archived }) });
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not list Candidate files' });
    }
  };
}

export function downloadAgentCandidateDocument(documents: CandidateStore, agent: AgentHub) {
  return (req: IncomingMessage, res: ServerResponse, { id = '' }: { id?: string }) => {
    try {
      if (!agent.verifyBearer(req)) throw new RequestError(401, 'Unauthorized');
      if (!/^\d+$/.test(id)) throw new RequestError(404, 'Candidate document not found');
      const body = Buffer.from(documents.get(Number(id)).markdown);
      res.writeHead(200, {
        'content-type': 'text/markdown; charset=utf-8',
        'content-length': String(body.length),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      });
      res.end(body);
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not download Candidate document' });
    }
  };
}

export function downloadAgentCandidateFile(files: CandidateFiles, agent: AgentHub) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (!agent.verifyBearer(req)) throw new RequestError(401, 'Unauthorized');
      const name = new URL(req.url ?? '/', 'http://localhost').searchParams.get('path');
      const path = files.path(name);
      await sendFile(res, path, {
        'content-type': 'application/pdf',
        'content-disposition': contentDisposition('attachment', basename(path)),
        'cache-control': 'no-store',
      }, 'Candidate file not found');
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not download Candidate file' });
    }
  };
}
