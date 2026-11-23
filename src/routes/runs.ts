import type { RunStore } from '../store/runs.ts';
import type { RunRunner } from '../runs/runner.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isObject } from '../judgment/prompt.ts';
import { json, readJson, RequestError } from './http.ts';

export const getRuns = (runs: RunStore) => json(() => runs.list(), 'Could not read Runs');

export function estimateRun(runner: RunRunner) {
  return json((_req, _params, _context, query: Record<string, unknown>) => {
    const id = query.promptId;
    return runner.estimate(typeof id === 'string' && /^-?\d+$/.test(id) ? Number(id) : null, query.selection);
  }, 'Could not estimate Run');
}

export const startRun = (runner: RunRunner) => json(async req => {
  const body = await readJson(req);
  const key = req.headers['x-run-start-key'];
  return runner.start(isObject(body) ? body.promptId : null, isObject(body) ? body.selection : null,
    typeof key === 'string' ? key : undefined);
}, 'Could not start Run', { status: 202 });

export const stopRun = (runner: RunRunner) => json(async req => {
  const body = await readJson(req);
  if (!isObject(body) || typeof body.runId !== 'number' || !Number.isSafeInteger(body.runId)
    || typeof body.sessionsCount !== 'number' || !Number.isSafeInteger(body.sessionsCount)) {
    throw new RequestError(400, 'Expected a Run ID and session number');
  }
  return runner.stop(body.runId, body.sessionsCount);
}, 'Could not stop Run', { status: 202 });

export const streamRuns = (runner: RunRunner) => (_req: IncomingMessage, res: ServerResponse,
  _params: unknown, _context: unknown, query: Record<string, unknown>,
) => runner.subscribe(res, { wait: query.wait === 'true',
  startKey: query.wait === 'true' && typeof query.startKey === 'string' ? query.startKey : undefined });
