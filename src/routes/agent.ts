import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename } from 'node:path';
import type { AgentHub } from '../agent/hub.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import { applyBlockers, isConfirmedApplied, type ApplyBlocker, type JobDetail } from '../jobs/job.ts';
import { isObject } from '../judgment/prompt.ts';
import { listCandidateEntries } from '../agent/candidate-list.ts';
import type { CandidateFiles } from '../store/candidate-files.ts';
import type { CandidateStore } from '../store/candidate.ts';
import type { JobStore } from '../store/jobs.ts';
import type { ApplyAnswersStore } from '../store/apply-answers.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { contentDisposition, json, readJson, RequestError, respond, sendFile } from './http.ts';

export const streamAgent = (agent: AgentHub) => (_req: IncomingMessage, res: ServerResponse) => {
  agent.subscribe(res);
};

export function stripAgentJob(value: JobDetail) {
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
}

async function pendingJobs(store: JobStore, judgments: JudgmentStore, includeAcknowledged: boolean) {
  const pending = store.list()
    .filter(item => !item.archived && (item.applied === 'apply-clicked' || (includeAcknowledged && item.applied === 'agent-acknowledged')));
  const triage = new Map((await judgments.inbox(false)).rows(pending.map(item => item.url)).map(row => [row.url, row.triage]));
  return pending.map(item => stripAgentJob(store.detail({ ...item, ...triage.get(item.url)! })));
}

function requireBearer(agent: AgentHub, req: IncomingMessage) {
  if (!agent.verifyBearer(req)) throw new RequestError(401, 'Unauthorized');
}

export function getAgentPending(store: JobStore, judgments: JudgmentStore, agent: AgentHub) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      requireBearer(agent, req);
      const includeAcknowledged = new URL(req.url ?? '/', 'http://localhost').searchParams.get('includeAcknowledged') === '1';
      respond(res, 200, { jobs: await pendingJobs(store, judgments, includeAcknowledged), candidate: agent.candidateList() });
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not list pending Jobs' });
    }
  };
}

export function postApplyBlocker(store: JobStore, agent: AgentHub) {
  return async (req: IncomingMessage, res: ServerResponse, { id = '' }: { id?: string }) => {
    try {
      requireBearer(agent, req);
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new RequestError(400, 'Expected application/json');
      }
      const body = await readJson(req);
      if (!isObject(body) || !applyBlockers.includes(body.blocker as ApplyBlocker)) throw new RequestError(400, 'Invalid Apply Blocker');
      if (body.reason !== undefined && typeof body.reason !== 'string') throw new RequestError(400, 'Reason must be a string');
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (body.blocker === 'other' && !reason) throw new RequestError(400, 'Other requires a reason');
      if (reason.length > 500) throw new RequestError(400, 'Reason must be 500 characters or fewer');
      const url = decodeJobId(id);
      if (!url) throw new RequestError(404, 'Job not found');
      const saved = store.setApplyBlocker(url, body.blocker as ApplyBlocker, reason || null);
      if (saved === 'not-found') throw new RequestError(404, 'Job not found');
      respond(res, 200, { id, applied: saved.applied, archived: saved.archived, applyBlocker: saved.applyBlocker, applyBlockerReason: saved.applyBlockerReason,
        applyBlockerAt: saved.applyBlockerAt, closed: saved.closed, closedReason: saved.closedReason });
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not save Apply Blocker' });
    }
  };
}

export function postAgentAck(store: JobStore, agent: AgentHub) {
  return (req: IncomingMessage, res: ServerResponse, { id = '' }: { id?: string }) => {
    try {
      requireBearer(agent, req);
      const url = decodeJobId(id);
      if (!url || store.setFlags(url, { applied: 'agent-acknowledged' }) === 'not-found') {
        throw new RequestError(404, 'Job not found');
      }
      respond(res, 200, { id, applied: 'agent-acknowledged' });
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not acknowledge Job' });
    }
  };
}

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
      store.setFlags(url, { applied: 'apply-clicked', read: true, archived: false });
      const updated = store.list(url)[0]!;
      const [{ triage }] = (await judgments.inbox(false)).rows([url]);
      const detail = store.detail({ ...updated, ...triage });
      const job = stripAgentJob(detail);
      if (agent.isConnected()) {
        const pending = await pendingJobs(store, judgments, false);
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

export function postAgentAnswers(store: JobStore, answers: ApplyAnswersStore, agent: AgentHub) {
  return async (req: IncomingMessage, res: ServerResponse, { id = '' }: { id?: string }) => {
    try {
      requireBearer(agent, req);
      const url = decodeJobId(id);
      if (!url || !store.list(url)[0]) throw new RequestError(404, 'Job not found');
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new RequestError(400, 'Expected application/json');
      }
      const body = await readJson(req);
      if (!isObject(body) || !Array.isArray(body.answers) || body.answers.length === 0) {
        throw new RequestError(400, 'Expected a non-empty answers array');
      }
      if (body.host !== undefined && typeof body.host !== 'string') throw new RequestError(400, 'Expected host to be a string');
      const normalized = body.answers.map((entry: unknown) => {
        if (!isObject(entry) || typeof entry.question !== 'string' || !entry.question.trim()
            || typeof entry.answer !== 'string' || !entry.answer.trim()
            || (entry.field !== undefined && typeof entry.field !== 'string')) {
          throw new RequestError(400, 'Each answer requires non-empty question and answer strings');
        }
        return { question: entry.question.trim(), answer: entry.answer.trim(), field: typeof entry.field === 'string' && entry.field.trim() ? entry.field.trim() : null };
      });
      const job = store.list(url)[0]!;
      const explicitHost = typeof body.host === 'string' ? body.host.trim() : '';
      let host = explicitHost || null;
      if (!host) {
        try { host = new URL(url).hostname || null; } catch { host = null; }
      }
      respond(res, 200, answers.save(url, host, job.company, job.title, normalized));
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not save captured answers' });
    }
  };
}

export function getAgentAnswers(answers: ApplyAnswersStore, agent: AgentHub) {
  return (req: IncomingMessage, res: ServerResponse) => {
    try {
      requireBearer(agent, req);
      const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
      const rawLimit = query.get('limit');
      const rawSkip = query.get('skip');
      if ((rawLimit !== null && !/^[0-9]+$/.test(rawLimit)) || (rawSkip !== null && !/^[0-9]+$/.test(rawSkip))) {
        throw new RequestError(400, 'Invalid pagination');
      }
      const limit = rawLimit === null ? 50 : Number(rawLimit);
      const skip = rawSkip === null ? 0 : Number(rawSkip);
      if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(skip) || skip < 0) {
        throw new RequestError(400, 'Invalid pagination');
      }
      respond(res, 200, answers.list(Math.min(limit, 200), skip));
    } catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { ...error.details, error: error.message });
      else respond(res, 500, { error: 'Could not list captured answers' });
    }
  };
}

export function postApplyProof(store: JobStore, agent: AgentHub) {
  return async (req: IncomingMessage, res: ServerResponse, { id = '' }: { id?: string }) => {
    try {
      requireBearer(agent, req);
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new RequestError(415, 'Expected application/json');
      }
      const body = await readJson(req);
      if (!isObject(body)) throw new RequestError(400, 'Expected a JSON object');
      const isPlaceholder = (value: string) => /^\s*(?:\.\.\.|<[^>]+>)\s*$/.test(value);
      if (typeof body.submittedAt !== 'string' || !body.submittedAt.trim() || isPlaceholder(body.submittedAt)) {
        throw new RequestError(400, 'Apply Proof requires a real submittedAt value');
      }
      if (typeof body.url !== 'string' || !body.url.trim() || isPlaceholder(body.url)) {
        throw new RequestError(400, 'Apply Proof requires a real url');
      }
      if (!isObject(body.fields) || Object.keys(body.fields).length === 0
        || Object.entries(body.fields).some(([key, value]) => isPlaceholder(key) || (typeof value === 'string' && isPlaceholder(value)))) {
        throw new RequestError(400, 'Apply Proof fields must be a non-empty map of real field names to submitted values');
      }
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
      requireBearer(agent, req);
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
      requireBearer(agent, req);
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
      requireBearer(agent, req);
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
