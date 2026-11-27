import type { ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { inputDigest, prepareInput, readinessIssues, uniquePromptDigest, type CandidateDocuments } from '../judgment/inputs.ts';
import { JEV_MODEL, type Jev } from '../judgment/jev.ts';
import type { Prompt } from '../judgment/prompt.ts';
import { usesPill } from '../judgment/pills.ts';
import { RequestError } from '../routes/http.ts';
import { eligibleForJudgment } from '../store/description.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import type { CandidateStore } from '../store/candidate.ts';
import type { RunEvent, RunSelection, RunStore, StopReason } from '../store/runs.ts';

export type ActiveRunSnapshot = {
  id: number;
  promptId: number;
  promptTitle: string;
  selection: RunSelection;
  status: 'running' | 'stopping' | 'stopped' | 'completed' | 'finalization-failed';
  sessionsCount: number;
  processed: number;
  total: number;
  answered: number;
  reused: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  elapsedMs: number;
  waitingRetry: { retryAt: string } | null;
};

export type RunTiming = { now?: () => number; sleep?: (ms: number, signal: AbortSignal) => Promise<void> };
type RunJob = ReturnType<typeof eligibleForJudgment>['jobs'][number];
type Active = { run: ActiveRunSnapshot; sessionId: number; started: number; elapsedBefore: number; ended?: number; stop: AbortController };

function frame(res: ServerResponse, name: string, data: unknown) {
  res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}

export class RunRunner {
  private active: Active | null = null;
  private task: Promise<void> | undefined;
  private closed = false;
  private streams = new Map<ServerResponse, { timer: NodeJS.Timeout; startKey?: string } | undefined>();
  private now: () => number;
  private sleep: NonNullable<RunTiming['sleep']>;

  private db: DatabaseSync;
  private runs: RunStore;
  private judgments: JudgmentStore;
  private candidates: CandidateStore;
  private jev: Jev;

  constructor(db: DatabaseSync, runs: RunStore, judgments: JudgmentStore, candidates: CandidateStore, jev: Jev, timing: RunTiming = {}) {
    this.db = db;
    this.runs = runs;
    this.judgments = judgments;
    this.candidates = candidates;
    this.jev = jev;
    this.now = timing.now ?? Date.now;
    this.sleep = timing.sleep ?? (async (ms, signal) => {
      while (ms > 2_147_483_647) {
        await setTimeout(2_147_483_647, undefined, { signal });
        ms -= 2_147_483_647;
      }
      await setTimeout(ms, undefined, { signal });
    });
  }

  private async plan(promptId: unknown, selection: unknown) {
    if (typeof promptId !== 'number' || !Number.isSafeInteger(promptId) ||
      (selection !== 'not-judged' && selection !== 'stale' && selection !== 'all')) {
      throw new RequestError(400, 'Expected a saved Prompt ID and a selection (not-judged, stale, or all)');
    }
    const prompt = this.judgments.prompts().find(prompt => prompt.id === promptId);
    if (!prompt) throw new RequestError(404, 'Prompt not found');
    if (prompt.archived) throw new RequestError(400, 'Archived Prompts cannot be used in a Run');
    const outlet = usesPill(prompt.context, '<Outlet>');
    const upstream = outlet ? this.judgments.inUse().filter(other => other.id !== prompt.id) : [];
    const candidate = await this.judgments.candidate([prompt, ...upstream]);
    const issues = [
      ...!outlet && !usesPill(prompt.context, '<Job>') ? ['Insert the Job or Outlet pill.'] : [],
      ...outlet && !upstream.length ? ['Put at least one Prompt In use (Use in Inbox) to run the Outlet pill.'] : [],
      ...readinessIssues(prompt, candidate),
    ];
    const promptDigest = uniquePromptDigest(prompt, candidate);
    const previous = this.runs.findUnfinished(promptId, promptDigest);
    const processed = new Set(previous ? this.runs.processedUrls(previous.id) : []);
    const { jobs: eligible, notFetched, invalid } = eligibleForJudgment(this.db);
    const project = outlet ? this.judgments.outletProjections(upstream, candidate) : null;
    const jobs: RunJob[] = project ? eligible.flatMap(job => {
      const projection = project(job.url, job);
      return projection.judgments.some(item => item.state === 'Not judged') ? [] : [{ ...job, outlet: projection.renderOutlet() }];
    }) : eligible;
    const skippedMissingInUse = eligible.length - jobs.length;
    const latest = this.db.prepare(`SELECT input_digest FROM judgments WHERE url = ? AND prompt_id = ?
      AND json_extract(outcome, '$.status') = 'Answered' ORDER BY id DESC LIMIT 1`);
    const queue = issues.length ? [] : jobs.filter(job => {
      if (processed.has(job.url)) return false;
      if (selection === 'all') return true;
      const row = latest.get(job.url, promptId) as { input_digest: string } | undefined;
      if (selection === 'not-judged') return !row;
      if (!row) return false;
      const input = prepareInput(prompt, job, candidate);
      return !('status' in input) && row.input_digest !== inputDigest(prompt, input);
    });
    const scope: RunSelection = selection;
    return { prompt, selection: scope, promptDigest, candidate, previous, queue, issues,
      eligibleJobs: jobs.length, notFetched, invalid, skippedMissingInUse };
  }

  async estimate(promptId: unknown, selection: unknown) {
    const plan = await this.plan(promptId, selection);
    const { avg } = this.db.prepare(`SELECT AVG(input_tokens) AS avg FROM judgments WHERE prompt_id = ?
      AND json_extract(outcome, '$.status') = 'Answered'`).get(plan.prompt.id) as { avg: number | null };
    const avgInputTokens = avg ?? 3000;
    const matchingJobs = plan.queue.length;
    const estimatedInputTokens = avgInputTokens * matchingJobs;
    const { previous, eligibleJobs, notFetched, invalid, skippedMissingInUse, issues } = plan;
    return { promptId: plan.prompt.id, promptTitle: plan.prompt.title, selection: plan.selection, eligibleJobs, matchingJobs,
      notFetched, invalid, skippedMissingInUse, avgInputTokens, estimatedInputTokens, estimatedCostUsd: estimatedInputTokens * 0.042 / 1_000_000,
      issues, resumableRun: previous && { id: previous.id, sessionsCount: previous.sessionsCount,
        processed: previous.answered + previous.reused + previous.failed, stopReason: previous.stopReason } };
  }

  async start(promptId: unknown, selection: unknown, startKey?: string) {
    this.startable(startKey);
    const { prompt, queue, previous, issues, promptDigest, candidate, notFetched, invalid, selection: scope } = await this.plan(promptId, selection);
    const waiting = this.startable(startKey);
    if (issues.length) throw new RequestError(400, issues.join(' '));
    if (!queue.length) throw new RequestError(400, 'No matching Jobs for this Run');
    const started = this.now();
    const processed = previous ? previous.answered + previous.reused + previous.failed : 0;
    const total = processed + queue.length;
    const startedAt = new Date(started).toISOString();
    const { runId, sessionId, sessionNumber, resumed, event } = this.runs.startSession({
      promptId: prompt.id, promptTitle: prompt.title, promptDigest, promptSnapshot: JSON.stringify(prompt),
      profilePath: candidate.profile ? this.candidates.selectedProfile() : null,
      model: JEV_MODEL, selection: scope, startedAt, jobs: total, notFetched, invalid,
    });
    const run: ActiveRunSnapshot = {
      id: runId, promptId: prompt.id, promptTitle: prompt.title, selection: scope, status: 'running',
      sessionsCount: sessionNumber, processed, total, answered: previous?.answered ?? 0, reused: previous?.reused ?? 0,
      failed: previous?.failed ?? 0, inputTokens: previous?.inputTokens ?? 0, outputTokens: previous?.outputTokens ?? 0,
      elapsedMs: previous?.elapsedMs ?? 0, waitingRetry: null,
    };
    const active = this.active = { run, sessionId, started, elapsedBefore: run.elapsedMs, stop: new AbortController() };
    for (const [res, wait] of this.streams) {
      if (res === waiting || wait?.startKey === undefined) this.attach(res);
    }
    this.state();
    this.log(active, event);
    this.task = this.execute(active, prompt, candidate, queue);
    return { run: { ...run }, resumed };
  }

  private startable(startKey?: string) {
    if (this.closed) throw new RequestError(503, 'Runs are shutting down');
    const waiting = startKey === undefined ? undefined
      : [...this.streams].find(([res, wait]) => wait?.startKey === startKey && !res.destroyed)?.[0];
    if (startKey !== undefined && !waiting) throw new RequestError(503, 'The waiting Run stream is no longer connected');
    if (this.active) {
      if (waiting) {
        this.attach(waiting);
        frame(waiting, 'state', { active: true, run: this.snapshot(this.active) });
      }
      throw new RequestError(409, 'Parallel runs are disabled for now');
    }
    return waiting;
  }

  stop(runId: number, sessionsCount: number) {
    const active = this.active;
    if (!active) throw new RequestError(409, 'No Run is active');
    if (active.run.id !== runId || active.run.sessionsCount !== sessionsCount) {
      throw new RequestError(409, 'The displayed Run session is no longer active');
    }
    if (active.run.status === 'finalization-failed') throw new RequestError(503, 'Restart the server to recover the Run');
    this.requestStop(active);
    return { stopping: true, runId };
  }

  private requestStop(active: Active) {
    if (!active.stop.signal.aborted) {
      active.run.status = 'stopping';
      active.run.waitingRetry = null;
      active.stop.abort();
      this.state();
    }
  }

  private async execute(active: Active, prompt: Prompt, candidate: CandidateDocuments, queue: RunJob[]) {
    const { run, sessionId, stop } = active;
    let reason: StopReason = 'completed';
    let message = 'Run completed.';
    const outlet = usesPill(prompt.context, '<Outlet>');
    try {
      await setImmediate();
      let consecutiveErrors = 0;
      let reusedBurst = false;
      for (const job of queue) {
        const { url, title, company } = job;
        await setImmediate();
        if (stop.signal.aborted) break;
        const label = [title, company].filter(Boolean).join(' · ') || url;
        const upstream = outlet ? this.judgments.inUse().filter(other => other.id !== prompt.id) : [];
        const projection = upstream.length ? this.judgments.outletProjections(upstream, candidate, url)(url, job) : null;
        if (outlet && (!projection || projection.judgments.some(item => !item.answer))) {
          const event = this.runs.skipJob(sessionId, url, new Date(this.now()).toISOString(), `${label}: skipped because Outlet has no complete set of In use Judgments.`);
          run.total--;
          this.log(active, event);
          continue;
        }
        const input = prepareInput(prompt, projection ? { ...job, outlet: projection.renderOutlet() } : job, candidate);
        let retries = 0;
        for (;;) {
          let delay: number | undefined;
          const result = await this.judgments.record({ url, prompt }, input, this.jev, {
            stop: stop.signal,
            beforeCall: () => {
              if (reusedBurst) this.progress(active);
              reusedBurst = false;
            },
            commitCall: (call, saveAnswer) => {
              const now = this.now();
              const at = new Date(now).toISOString();
              let event: RunEvent;
              if (call.httpStatus === 429) {
                const requested = call.retryAfterMs == null ? NaN : Math.max(1000, call.retryAfterMs);
                delay = Number.isFinite(new Date(now + requested).getTime()) ? requested
                  : ([2000, 4000, 8000, 16_000, 30_000][retries++] ?? 60_000);
                const retryAt = new Date(now + delay).toISOString();
                event = { at, level: 'warn', kind: 'wait', url, message: `${label}: HTTP 429, retry in ${delay / 1000}s`,
                  meta: { delayMs: delay, retryAt, durationMs: call.durationMs } };
                if (!stop.signal.aborted) run.waitingRetry = { retryAt };
              } else {
                const answered = call.outcome === 'Answered';
                const { durationMs, inputTokens, outputTokens } = call;
                const tokens = answered ? ` · ${inputTokens ?? '—'} in / ${outputTokens ?? '—'} out` : '';
                event = { at, level: answered ? 'info' : 'error', kind: answered ? 'ok' : 'err', url,
                  message: `${label}: ${call.outcome} · ${durationMs} ms${tokens}`, meta: { durationMs, inputTokens, outputTokens } };
              }
              const delta = this.runs.commitCall(sessionId, call, event, saveAnswer);
              run.answered += delta.answered;
              run.failed += delta.failed;
              run.processed += delta.answered + delta.failed;
              run.inputTokens += delta.inputTokens;
              run.outputTokens += delta.outputTokens;
              consecutiveErrors = delta.answered ? 0 : consecutiveErrors + delta.failed;
              this.log(active, event);
            },
          });
          if (delay === undefined || stop.signal.aborted) {
            if (result.reused) {
              this.runs.recordReuse(sessionId, url, new Date(this.now()).toISOString());
              run.reused++;
              run.processed++;
              reusedBurst = true;
            }
            if (delay === undefined && (result.reused || result.call) && run.processed % 25 === 0) {
              this.progress(active);
              reusedBurst = false;
            }
            break;
          }
          try { await this.sleep(delay, stop.signal); }
          catch (error) { if (!stop.signal.aborted) throw error; }
          if (stop.signal.aborted) break;
          run.waitingRetry = null;
          this.state();
        }
        if (consecutiveErrors >= 10) {
          reason = 'consecutive_errors';
          message = 'Stopped after 10 consecutive JEV errors.';
          break;
        }
      }
      if (reusedBurst) this.progress(active);
      if (stop.signal.aborted) {
        reason = 'user_stopped';
        message = 'Stopped by user.';
      }
    } catch (error) {
      reason = 'internal_error';
      message = 'Stopped after an internal error.';
      console.error('Run failed:', error);
    }
    const now = this.now();
    const at = new Date(now).toISOString();
    active.ended = now;
    let event: RunEvent;
    try {
      event = this.runs.finishSession(sessionId, at, reason, message);
    } catch (error) {
      console.error('Could not finalize Run:', error);
      reason = 'internal_error';
      message = 'Stopped after a finalization error.';
      try {
        event = this.runs.finishSession(sessionId, at, reason, message);
      } catch (error) {
        console.error('Could not persist Run stop:', error);
        run.status = 'finalization-failed';
        run.waitingRetry = null;
        this.state();
        return;
      }
    }
    this.log(active, event);
    run.status = reason === 'completed' ? 'completed' : 'stopped';
    run.waitingRetry = null;
    const snapshot = this.snapshot(active, now);
    this.active = null;
    for (const [res, wait] of this.streams) {
      if (wait) continue;
      this.streams.delete(res);
      frame(res, 'end', { active: false, run: snapshot });
      res.end();
    }
  }

  private progress(active: Active) {
    const { run, started, elapsedBefore } = active;
    const now = this.now();
    const seconds = (elapsedBefore + Math.max(0, now - started)) / 1000;
    const rate = seconds > 0 ? run.processed / seconds : 0;
    const eta = rate > 0 ? `${Math.ceil((run.total - run.processed) / rate)}s` : '—';
    const event: RunEvent = { at: new Date(now).toISOString(), kind: 'prog', level: 'info',
      message: `${run.processed}/${run.total} · ${run.answered} answered · ${run.reused} reused · ${run.failed} failed · ${rate.toFixed(1)}/s · ETA ${eta}` };
    this.runs.recordEvent(run.id, active.sessionId, event);
    this.log(active, event);
  }

  private snapshot({ run, started, elapsedBefore, ended }: Active, now = this.now()): ActiveRunSnapshot {
    return { ...run, elapsedMs: elapsedBefore + Math.max(0, (ended ?? now) - started) };
  }

  private state() {
    if (!this.active) return;
    const run = this.snapshot(this.active);
    for (const [res, wait] of this.streams) if (!wait) frame(res, 'state', { active: true, run });
  }

  private log(active: Active, event: RunEvent) {
    const run = this.snapshot(active);
    for (const [res, wait] of this.streams) if (!wait) frame(res, 'log', { event, run });
  }

  private attach(res: ServerResponse) {
    clearTimeout(this.streams.get(res)?.timer);
    this.streams.set(res, undefined);
  }

  subscribe(res: ServerResponse, { wait, startKey }: { wait: boolean; startKey?: string }) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const idle = () => {
      this.streams.delete(res);
      frame(res, 'state', { active: false, run: null });
      res.end();
    };
    if (this.closed || (!this.active && !wait)) return idle();
    res.once('close', () => {
      clearTimeout(this.streams.get(res)?.timer);
      this.streams.delete(res);
    });
    if (this.active && startKey === undefined) {
      this.attach(res);
      frame(res, 'state', { active: true, run: this.snapshot(this.active) });
    } else {
      this.streams.set(res, { timer: globalThis.setTimeout(idle, 30_000), startKey });
      res.write(': waiting\n\n');
    }
  }

  async close() {
    this.closed = true;
    for (const [res, wait] of this.streams) {
      clearTimeout(wait?.timer);
      res.end();
    }
    this.streams.clear();
    if (this.active && this.active.ended === undefined) this.requestStop(this.active);
    await this.task;
  }
}
