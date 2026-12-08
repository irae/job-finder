import type { ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { JevTiming } from '../judgment/cooldown.ts';
import type { Jev } from '../judgment/jev.ts';
import { encodeJobId } from '../jobs/job-id.ts';
import type { PipelineAttemptResult, PipelineConfigSnapshot } from '../pipeline/engine.ts';
import type { Pipeline } from '../pipeline/worker.ts';
import { descriptionCounts } from '../store/description.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import type { RunCall } from '../store/runs.ts';
import type { RunEvent, RunStore, StopReason } from '../store/runs.ts';
import { RequestError } from '../routes/http.ts';
import { canonicalSelection, projectSelection, selectionBuckets, type SelectionCounts } from './selection.ts';

export type ActiveRunSnapshot = {
  id: number;
  promptId: number;
  promptTitle: string;
  selection: string;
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
  waitingRetry: { retryAt: string; probing?: boolean } | null;
  workers: number;
  jobsFinished: number;
  jobsStopped: number;
  jobsError: number;
  jobsDeferred: number;
  jobsSuperseded: number;
  stopReason: StopReason | null;
};

export type RunEstimate = {
  pipelineEnabled: boolean;
  selection: string;
  counts: SelectionCounts;
  matchingJobs: number;
  estimatedCalls: number;
  estimatedInputTokens: number;
  estimatedCostUsd: number;
  issues: string[];
  resumableRun: { id: number; sessionsCount: number; pending: number; stopReason: StopReason | null; workers: number | null } | null;
};

export type QueueSnapshot = {
  descriptionCounts: ReturnType<typeof descriptionCounts>;
  intakeQueueDepth: number;
  deferred: { count: number; earliestRefreshAfter: string | null };
  inFlight: { jobId: string; url: string; title: string | null; origin: string; step: string | null }[];
  jev: { retryAt: string; probing: boolean } | null;
};

export type RunTiming = JevTiming;
type TrackedJob = { url: string; jobId: string; title: string | null; company: string | null };
type Active = {
  run: ActiveRunSnapshot;
  sessionId: number;
  started: number;
  elapsedBefore: number;
  ended?: number;
  stop: AbortController;
  reason: StopReason | null;
  snapshot: PipelineConfigSnapshot;
  pending: TrackedJob[];
  claimed: Set<string>;
  throttleRounds: number;
  consecutiveErrors: number;
};

const messages: Record<StopReason, string> = {
  completed: 'Run completed.',
  user_stopped: 'Stopped by user.',
  server_restarted: 'Server restarted.',
  consecutive_errors: 'Stopped after 10 consecutive Job errors.',
  internal_error: 'Stopped after an internal error.',
  rate_limited: 'Stopped after 10 JEV rate-limit rounds.',
  pipeline_disabled: 'Stopped because the Pipeline was disabled.',
  abandoned: 'Abandoned.',
};

function frame(res: ServerResponse, name: string, data: unknown) {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}

export class RunRunner {
  private active: Active | null = null;
  private task: Promise<void> | undefined;
  private closed = false;
  private streams = new Set<ServerResponse>();
  private now: () => number;
  private db: DatabaseSync;
  private runs: RunStore;
  private judgments: JudgmentStore;
  private jev: Jev;
  private engine: Pipeline['engine'];
  private pipeline: Pipeline;
  private unsubscribe: () => void;

  constructor(db: DatabaseSync, runs: RunStore, judgments: JudgmentStore, jev: Jev, pipeline: Pipeline, timing: RunTiming = {}) {
    this.db = db;
    this.runs = runs;
    this.judgments = judgments;
    this.jev = jev;
    this.pipeline = pipeline;
    this.engine = pipeline.engine;
    this.now = timing.now ?? Date.now;
    const changed = () => {
      const active = this.active;
      if (active) {
        const wait = this.judgments.jevCooldown.state();
        if (active.run.status === 'running') active.run.waitingRetry = wait;
        this.state();
      }
      this.broadcastQueue();
    };
    const unwatchPipeline = pipeline.subscribe(changed);
    const unwatchGate = judgments.jevCooldown.subscribe(event => {
      const active = this.active;
      if (active && event.type === 'answered') active.throttleRounds = 0;
      if (active && event.type === 'throttle') {
        active.throttleRounds++;
        if (active.throttleRounds >= 10) this.requestStop(active, 'rate_limited');
      }
      changed();
    });
    const unwatchConfig = judgments.onPipelineChange(() => {
      if (this.active && !this.judgments.pipelineEnabled()) this.requestStop(this.active, 'pipeline_disabled');
    });
    this.unsubscribe = () => { unwatchPipeline(); unwatchGate(); unwatchConfig(); };
  }

  private selectionOf(input: { all?: boolean; selections?: readonly string[] }) {
    const canonical = canonicalSelection(input);
    if (!canonical) throw new RequestError(400, `Expected selections (${selectionBuckets.join(', ')}) or all`);
    return canonical;
  }

  private workersOf(workers: unknown) {
    if (workers === undefined) return 4;
    if (typeof workers !== 'number' || !Number.isInteger(workers) || workers < 1 || workers > 8) {
      throw new RequestError(400, 'Expected workers from 1 to 8');
    }
    return workers;
  }

  async estimate(input: { all?: boolean; selections?: readonly string[] }) {
    const canonical = this.selectionOf(input);
    const projection = await projectSelection(this.db, this.judgments, canonical);
    const resumable = this.runs.findResumablePipeline(projection.digest, canonical);
    const pending = resumable ? this.runs.pendingPipelineJobs(resumable.id).length : 0;
    const estimate: RunEstimate = {
      pipelineEnabled: projection.pipelineEnabled,
      selection: canonical,
      counts: projection.counts,
      matchingJobs: projection.jobs.length,
      estimatedCalls: projection.estimatedCalls,
      estimatedInputTokens: projection.estimatedInputTokens,
      estimatedCostUsd: projection.estimatedCostUsd,
      issues: projection.pipelineEnabled ? [] : ['The Pipeline is disabled.'],
      resumableRun: resumable && { id: resumable.id, sessionsCount: resumable.sessionsCount, pending, stopReason: resumable.stopReason, workers: resumable.workers },
    };
    return estimate;
  }

  async start(input: { all?: boolean; selections?: readonly string[]; workers?: unknown }) {
    if (this.closed) throw new RequestError(503, 'Runs are shutting down');
    if (this.active) throw new RequestError(409, 'A Pipeline Run is already active');
    const canonical = this.selectionOf(input);
    const workers = this.workersOf(input.workers);
    const projection = await projectSelection(this.db, this.judgments, canonical);
    if (this.active) throw new RequestError(409, 'A Pipeline Run is already active');
    if (!projection.pipelineEnabled || !this.judgments.pipelineEnabled()) throw new RequestError(400, 'The Pipeline is disabled.');
    const resumable = this.runs.findResumablePipeline(projection.digest, canonical);
    if (!resumable && !projection.jobs.length) throw new RequestError(400, 'No matching Jobs for this Run');
    const started = this.now();
    const startedAt = new Date(started).toISOString();
    let begun: ReturnType<RunStore['beginPipelineRun']>;
    try {
      begun = this.runs.beginPipelineRun({
        digest: projection.digest, selection: canonical, snapshot: JSON.stringify(projection.snapshot),
        workers, prompts: projection.snapshot.prompts.length, startedAt, jobs: projection.jobs,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'A Run is already active') throw new RequestError(409, 'A Pipeline Run is already active');
      throw error;
    }
    const pending = this.runs.pendingPipelineJobs(begun.runId).map(job => ({ ...job, jobId: encodeJobId(job.url) }));
    const previous = begun.run;
    const run: ActiveRunSnapshot = {
      id: begun.runId, promptId: 0, promptTitle: 'Pipeline', selection: canonical, status: 'running',
      sessionsCount: begun.sessionNumber, processed: previous.jobsFinished + previous.jobsStopped + previous.jobsError + previous.jobsDeferred + previous.jobsSuperseded,
      total: previous.jobs, answered: previous.answered, reused: previous.reused, failed: previous.failed,
      inputTokens: previous.inputTokens, outputTokens: previous.outputTokens, elapsedMs: previous.elapsedMs,
      waitingRetry: this.judgments.jevCooldown.state(), workers,
      jobsFinished: previous.jobsFinished, jobsStopped: previous.jobsStopped, jobsError: previous.jobsError,
      jobsDeferred: previous.jobsDeferred, jobsSuperseded: previous.jobsSuperseded, stopReason: null,
    };
    const active: Active = {
      run, sessionId: begun.sessionId, started, elapsedBefore: previous.elapsedMs, stop: new AbortController(),
      reason: null, snapshot: projection.snapshot, pending, claimed: new Set(), throttleRounds: 0, consecutiveErrors: 0,
    };
    this.active = active;
    this.state();
    this.log(active, begun.event);
    const task = this.execute(active).finally(() => { if (this.task === task) this.task = undefined; });
    this.task = task;
    return { run: this.snapshot(active), resumed: begun.resumed };
  }

  stop(runId: number, sessionsCount: number) {
    const active = this.active;
    if (!active) throw new RequestError(409, 'No Run is active');
    if (active.run.id !== runId || active.run.sessionsCount !== sessionsCount) {
      throw new RequestError(409, 'The displayed Run session is no longer active');
    }
    if (active.run.status === 'finalization-failed') throw new RequestError(503, 'Restart the server to recover the Run');
    this.requestStop(active, 'user_stopped');
    return { stopping: true, runId };
  }

  private requestStop(active: Active, reason: StopReason) {
    if (active.stop.signal.aborted) return;
    active.reason = reason;
    active.run.status = 'stopping';
    active.run.waitingRetry = null;
    active.stop.abort();
    this.state();
  }

  private claim(active: Active) {
    if (active.reason || active.stop.signal.aborted) return null;
    const available = active.pending.filter(job => !active.claimed.has(job.url));
    if (!available.length) return null;
    const picked = this.engine.pickNext(available.map(job => job.jobId));
    const job = picked ? available.find(item => item.jobId === picked) : undefined;
    if (!job) return null;
    active.claimed.add(job.url);
    return job;
  }

  private async execute(active: Active) {
    const worker = async () => {
      while (!active.stop.signal.aborted && !active.reason) {
        const job = this.claim(active);
        if (!job) {
          if (active.pending.every(item => active.claimed.has(item.url)) || active.pending.length === 0) return;
          await this.engine.waitForChange(active.stop.signal);
          continue;
        }
        const child = new AbortController();
        const abortChild = () => child.abort();
        if (active.stop.signal.aborted) child.abort();
        else active.stop.signal.addEventListener('abort', abortChild, { once: true });
        try {
          const result = await this.engine.runAttempt(job.jobId, {
            origin: 'run', signal: child.signal, snapshot: active.snapshot,
            commitCall: (call, save) => this.onCall(active, job, call, save),
            onReuse: () => this.onReuse(active, job),
          });
          this.finishJob(active, job, result);
        } catch (error) {
          if (!active.stop.signal.aborted) {
            this.finishJob(active, job, { status: 'error', reason: error instanceof Error ? error.message : String(error) });
          } else active.claimed.delete(job.url);
        } finally {
          active.stop.signal.removeEventListener('abort', abortChild);
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: active.run.workers }, () => worker()));
    } catch (error) {
      active.reason ??= 'internal_error';
      console.error('Run failed:', error);
    }
    const reason = active.reason ?? 'completed';
    const now = this.now();
    const at = new Date(now).toISOString();
    active.ended = now;
    let event: RunEvent;
    try {
      event = this.runs.finishSession(active.sessionId, at, reason, messages[reason]);
    } catch (error) {
      console.error('Could not finalize Run:', error);
      try {
        event = this.runs.finishSession(active.sessionId, at, 'internal_error', messages.internal_error);
      } catch (error) {
        console.error('Could not persist Run stop:', error);
        active.run.status = 'finalization-failed';
        active.run.waitingRetry = null;
        active.run.stopReason = 'internal_error';
        this.state();
        return;
      }
    }
    active.run.status = reason === 'completed' ? 'completed' : 'stopped';
    active.run.stopReason = reason;
    active.run.waitingRetry = null;
    this.log(active, event);
    const snapshot = this.snapshot(active, now);
    this.active = null;
    for (const res of this.streams) {
      frame(res, 'end', { active: false, run: snapshot });
      frame(res, 'state', { active: false, run: null });
    }
    this.broadcastQueue();
  }

  private onCall(active: Active, job: TrackedJob, call: RunCall, saveAnswer?: () => void) {
    const at = new Date(this.now()).toISOString();
    const label = this.label(job);
    let event: RunEvent;
    if (call.httpStatus === 429) {
      const wait = this.judgments.jevCooldown.state();
      event = { at, level: 'warn', kind: 'wait', url: job.url, message: `${label}: JEV rate limited${wait ? ` until ${wait.retryAt}` : ''}`,
        meta: { retryAt: wait?.retryAt, probing: wait?.probing, durationMs: call.durationMs } };
      if (!active.stop.signal.aborted) active.run.waitingRetry = wait;
    } else {
      const answered = call.outcome === 'Answered';
      event = { at, level: answered ? 'info' : 'error', kind: answered ? 'ok' : 'err', url: job.url,
        message: `${label}: ${call.outcome}`, meta: { durationMs: call.durationMs, inputTokens: call.inputTokens, outputTokens: call.outputTokens } };
    }
    const delta = this.runs.commitCall(active.sessionId, call, event, saveAnswer);
    active.run.answered += delta.answered;
    active.run.failed += delta.failed;
    active.run.inputTokens += delta.inputTokens;
    active.run.outputTokens += delta.outputTokens;
    this.log(active, event);
  }

  private onReuse(active: Active, job: TrackedJob) {
    const at = new Date(this.now()).toISOString();
    const event = this.runs.recordReuse(active.sessionId, job.url, at);
    active.run.reused++;
    this.log(active, event);
  }

  private finishJob(active: Active, job: TrackedJob, result: PipelineAttemptResult) {
    active.claimed.delete(job.url);
    if (result.status === 'interrupted' || (result.status === 'unavailable' && active.stop.signal.aborted)) return;
    const status = result.status === 'finished' || result.status === 'stopped' || result.status === 'deferred' || result.status === 'superseded'
      ? result.status : 'error';
    const reason = result.status === 'error' ? result.reason : result.status === 'deferred' ? result.refreshAfter : undefined;
    const at = new Date(this.now()).toISOString();
    if (!this.runs.completePipelineJob(active.sessionId, job.url, status, at, reason)) return;
    active.pending = active.pending.filter(item => item.url !== job.url);
    const run = active.run;
    if (status === 'finished') run.jobsFinished++;
    else if (status === 'stopped') run.jobsStopped++;
    else if (status === 'error') run.jobsError++;
    else if (status === 'deferred') run.jobsDeferred++;
    else run.jobsSuperseded++;
    run.processed = run.jobsFinished + run.jobsStopped + run.jobsError + run.jobsDeferred + run.jobsSuperseded;
    if (status === 'error') active.consecutiveErrors++;
    else if (status === 'finished' || status === 'stopped') active.consecutiveErrors = 0;
    const label = this.label(job);
    const detail = status === 'error' ? `: ${reason ?? 'error'}` : status === 'deferred' ? ` until ${reason}` : '';
    const event: RunEvent = { at, level: status === 'error' ? 'error' : 'info', kind: status === 'error' ? 'err' : 'prog', url: job.url,
      message: `${label}: ${status}${detail}` };
    this.runs.recordEvent(run.id, active.sessionId, event);
    this.log(active, event);
    if (active.consecutiveErrors >= 10) this.requestStop(active, 'consecutive_errors');
    if (run.processed % 25 === 0) this.progress(active);
  }

  private label(job: TrackedJob) {
    return [job.title, job.company].filter(Boolean).join(' · ') || job.url;
  }

  private progress(active: Active) {
    const { run, started, elapsedBefore } = active;
    const now = this.now();
    const seconds = (elapsedBefore + Math.max(0, now - started)) / 1000;
    const rate = seconds > 0 ? run.processed / seconds : 0;
    const eta = rate > 0 ? `${Math.ceil((run.total - run.processed) / rate)}s` : '—';
    const event: RunEvent = { at: new Date(now).toISOString(), kind: 'prog', level: 'info',
      message: `${run.processed}/${run.total} · ${run.jobsFinished} finished · ${run.jobsStopped} stopped · ${run.jobsError} error · ${run.answered} answered · ${rate.toFixed(1)}/s · ETA ${eta}` };
    this.runs.recordEvent(run.id, active.sessionId, event);
    this.log(active, event);
  }

  private snapshot({ run, started, elapsedBefore, ended }: Active, now = this.now()): ActiveRunSnapshot {
    return { ...run, elapsedMs: elapsedBefore + Math.max(0, (ended ?? now) - started) };
  }

  private state() {
    if (!this.active) return;
    const run = this.snapshot(this.active);
    for (const res of this.streams) frame(res, 'state', { active: true, run });
  }

  private log(active: Active, event: RunEvent) {
    const run = this.snapshot(active);
    for (const res of this.streams) frame(res, 'log', { event, run });
  }

  private queueFrame(): QueueSnapshot {
    const inspected = this.pipeline.inspect();
    const deferred = this.db.prepare(`SELECT COUNT(*) AS count, MIN(refresh_after) AS earliestRefreshAfter FROM job_page_deferrals`).get() as {
      count: number; earliestRefreshAfter: string | null;
    };
    return {
      descriptionCounts: descriptionCounts(this.db),
      intakeQueueDepth: inspected.intakeQueueDepth,
      deferred: { count: deferred.count, earliestRefreshAfter: deferred.earliestRefreshAfter },
      inFlight: inspected.inFlight.map(job => ({ jobId: job.jobId, url: job.url, title: job.title, origin: job.origin, step: job.step })),
      jev: this.judgments.jevCooldown.state(),
    };
  }

  private broadcastQueue() {
    if (!this.streams.size) return;
    const queue = this.queueFrame();
    for (const res of this.streams) frame(res, 'queue', queue);
  }

  subscribe(res: ServerResponse) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    if (this.closed) {
      frame(res, 'state', { active: false, run: null });
      res.end();
      return;
    }
    this.streams.add(res);
    res.once('close', () => { this.streams.delete(res); });
    frame(res, 'queue', this.queueFrame());
    frame(res, 'state', this.active ? { active: true, run: this.snapshot(this.active) } : { active: false, run: null });
  }

  async idle() {
    while (this.task) await this.task;
  }

  async close() {
    this.closed = true;
    this.unsubscribe();
    if (this.active && this.active.ended === undefined) this.requestStop(this.active, 'user_stopped');
    await this.task;
    for (const res of this.streams) res.end();
    this.streams.clear();
  }
}
