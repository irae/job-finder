import type { RunStore } from '../store/runs.ts';
import type { RunRunner } from '../runs/runner.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isObject } from '../judgment/prompt.ts';
import { json, readJson, RequestError } from './http.ts';

export const getRuns = (runs: RunStore) => json(() => runs.list(), 'Could not read Runs');

export function estimateRun(runner: RunRunner) {
  return json((_req, _params, _context, query: Record<string, unknown>) => runner.estimate({
    all: query.all === 'true' || query.all === '1',
    selections: typeof query.selections === 'string' ? query.selections.split(',').filter(Boolean) : [],
  }), 'Could not estimate Run');
}

export const estimateRefreshRun = (runner: RunRunner) => json((_req, _params, _context, query: Record<string, unknown>) => {
  const integer = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return runner.estimateRefresh({
    scope: query.scope, skipCheckedWithinDays: integer(query.skipCheckedWithinDays), workers: integer(query.workers),
  });
}, 'Could not estimate Refresh Run');

export const startRun = (runner: RunRunner) => json(async req => {
  const body = await readJson(req);
  if (!isObject(body)) throw new RequestError(400, 'Expected a Pipeline Run selection');
  const selections = Array.isArray(body.selections) ? body.selections.filter((item): item is string => typeof item === 'string') : undefined;
  return runner.start({ all: body.all === true, selections, workers: body.workers });
}, 'Could not start Run', { status: 202 });

export const startRefreshRun = (runner: RunRunner) => json(async req => {
  const body = await readJson(req);
  if (!isObject(body)) throw new RequestError(400, 'Expected Refresh Run options');
  return runner.startRefresh(body);
}, 'Could not start Refresh Run', { status: 202 });

export const stopRun = (runner: RunRunner) => json(async req => {
  const body = await readJson(req);
  if (!isObject(body) || typeof body.runId !== 'number' || !Number.isSafeInteger(body.runId)
    || typeof body.sessionsCount !== 'number' || !Number.isSafeInteger(body.sessionsCount)) {
    throw new RequestError(400, 'Expected a Run ID and session number');
  }
  return runner.stop(body.runId, body.sessionsCount);
}, 'Could not stop Run', { status: 202 });

export const streamRuns = (runner: RunRunner) => (_req: IncomingMessage, res: ServerResponse) => runner.subscribe(res);
