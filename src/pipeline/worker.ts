import type { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { jobPageFetcher, type PageFetcher } from '../jobpages/fetch.ts';
import { fetchAndSaveJobPage, usablePageDescription } from '../jobpages/single.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import { checkDescription, resolveDescriptionCheck } from '../judgment/description-check.ts';
import { prepareInput, type CandidateDocuments, type JobEvidence } from '../judgment/inputs.ts';
import type { Jev } from '../judgment/jev.ts';
import { isDealBreaker } from '../judgment/prompt.ts';
import { jevRateLimitBackoff, waitForRetry } from '../judgment/retry.ts';
import { intakeDescription, jobDescriptionChecksReader, recordDescriptionCheck } from '../store/description.ts';
import type { JobPageStore } from '../store/job-pages.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { discardPipelineProgress, intakeRevision, startPipelineAttempt, updatePipelineAttempt, type PipelineAttemptOutcomes, type PipelineStepOutcome } from '../store/pipeline-attempts.ts';
import type { PipelineSnapshot, PipelineStore } from '../store/pipeline.ts';
import type { Prompt } from '../judgment/prompt.ts';
import { inProcessPipelineQueue, type PipelineQueue } from './queue.ts';
import type { DependencyRef, PipelineStep } from './definition.ts';

export function startPipeline(db: DatabaseSync, pages: JobPageStore, judgments: JudgmentStore, jev: Jev,
  queue: PipelineQueue = inProcessPipelineQueue(), fetchPage: PageFetcher = jobPageFetcher(), configStore?: PipelineStore,
) {
  const isEnabled = () => configStore ? configStore.isEnabled() : judgments.pipelineEnabled();
  const read = jobDescriptionChecksReader(db);
  let task: Promise<void> | undefined;
  let active: { jobId: string; stop: AbortController } | undefined;
  let closed = false;
  const deferred = new Map<string, NodeJS.Timeout>();
  type SuspendedAttempt = { revision: number; snapshot: PipelineSnapshot; promptById: Map<number, Prompt>; candidate: CandidateDocuments;
    evidence: JobEvidence; outcomes: PipelineAttemptOutcomes; executionOrder: string[]; startedAt: string; requiredSteps: string[] };
  const suspended = new Map<string, SuspendedAttempt>();
  const waiters = new Map<string, ((result: 'terminal' | 'pending' | 'interrupted') => void)[]>();
  db.prepare('DELETE FROM pipeline_progress').run();

  const schedule = (jobId: string, until: string) => {
    clearTimeout(deferred.get(jobId));
    deferred.set(jobId, setTimeout(() => { deferred.delete(jobId); enqueue(jobId, true); }, Math.max(0, Math.min(Date.parse(until) - Date.now(), 2_147_483_647))));
  };
  const clearDeferrals = () => { for (const timer of deferred.values()) clearTimeout(timer); deferred.clear(); };

  const processJob = async (jobId: string, signal: AbortSignal): Promise<'terminal' | 'pending' | 'interrupted'> => {
    const url = decodeJobId(jobId);
    if (!url) return 'interrupted';
    let prior = suspended.get(jobId);
    const revision = prior?.revision ?? intakeRevision(db, url);
    if (revision === null || signal.aborted) return 'interrupted';
    const current = () => !signal.aborted && intakeRevision(db, url) === revision;
    if (prior && !current()) { suspended.delete(jobId); discardPipelineProgress(db, url); return 'interrupted'; }
    const initial = prior ? null : read(url);
    if (!prior && (!initial || !current())) return 'interrupted';
    const snapshot = prior?.snapshot ?? (configStore?.read() ?? judgments.pipelineConfig());
    if (!prior && !snapshot.enabled) return 'interrupted';
    const promptById = prior?.promptById ?? new Map(judgments.prompts().map(prompt => [prompt.id, prompt]));
    const candidate = prior?.candidate ?? await (async () => {
      const boundIds = [snapshot.descriptionCheckPromptId, ...Object.values(snapshot.bindings.steps).flatMap(value => typeof value === 'number' ? [value] : Array.isArray(value) ? value : []), snapshot.finalScorePromptId]
        .filter((id): id is number => id !== null);
      const prompts = boundIds.map(id => promptById.get(id)).filter((prompt): prompt is NonNullable<typeof prompt> => !!prompt);
      return await judgments.candidate(prompts) as CandidateDocuments;
    })();
    if (!current()) return 'interrupted';
    const started = prior ? null : startPipelineAttempt(db, url, revision, snapshot.definition.order,
      [...snapshot.definition.scoringStepIds, snapshot.definition.finalScoreId]);
    let evidence: JobEvidence = prior?.evidence ?? { description: initial!.description, intake: initial!.intake };
    const outcomes = prior?.outcomes ?? started!.outcomes;
    const startedAt = prior?.startedAt ?? started!.startedAt;
    const requiredSteps = prior?.requiredSteps ?? [...snapshot.definition.scoringStepIds, snapshot.definition.finalScoreId];
    const save = (terminal = false, completed = false) => { if (current()) updatePipelineAttempt(db, url, revision, outcomes, terminal, completed, startedAt, requiredSteps); };
    const executionOrder = prior?.executionOrder ?? [];
    suspended.delete(jobId);
    const promptFor = (id: number | null) => id === null ? null : promptById.get(id) ?? null;
    const dependenciesMatch = (ref: DependencyRef, outcome: PipelineStepOutcome | undefined) => outcome?.status === 'finished'
      && (ref.result === undefined || outcome.result === ref.result);
    const readiness = (step: PipelineStep): 'ready' | 'wait' | 'skip' => {
      const refs = [...step.requires, ...step.requiresOneOf];
      if (refs.some(ref => outcomes[ref.step]?.status === 'error' || outcomes[ref.step]?.status === 'stopped')) return 'skip';
      const allDone = step.requires.every(ref => outcomes[ref.step]?.status !== 'queued');
      const allMatch = step.requires.every(ref => dependenciesMatch(ref, outcomes[ref.step]));
      const anyReady = !step.requiresOneOf.length || step.requiresOneOf.some(ref => dependenciesMatch(ref, outcomes[ref.step]));
      const anyDone = step.requiresOneOf.every(ref => outcomes[ref.step]?.status !== 'queued');
      if (allDone && !allMatch) return 'skip';
      if (anyDone && !anyReady) return 'skip';
      if (allMatch && anyReady) return 'ready';
      return 'wait';
    };
    let runningStep: string | null = null;
    const mark = (id: string, outcome: PipelineStepOutcome) => {
      outcomes[id] = outcome;
      if (!executionOrder.includes(id)) executionOrder.push(id);
    };
    const logAttempt = (reason?: string) => {
      const line = executionOrder.map(id => `${id}=${outcomes[id]?.status}`).join(' ');
      console.info(`[Pipeline] ${url}: ${line}${reason ? ` · ${reason}` : ''}`);
    };
    const terminalize = (status: 'error' | 'stopped', reason?: string) => {
      if (runningStep && outcomes[runningStep]?.status === 'queued') outcomes[runningStep] = { status, ...(reason ? { reason } : {}) };
      for (const id of snapshot.definition.order) if (outcomes[id]?.status === 'queued') outcomes[id] = { status: 'skipped' };
      for (const id of snapshot.definition.order) if (outcomes[id]?.status !== 'queued' && !executionOrder.includes(id)) executionOrder.push(id);
      save(true);
      logAttempt(reason);
      return status;
    };
    const check = async (promptId: number | null, text: string | null): Promise<{ passed: boolean; stopped: boolean }> => {
      if (!text?.trim()) return { passed: false, stopped: false };
      const prompt = promptFor(promptId);
      if (!prompt) throw new Error('Description Check Prompt is not bound.');
      const answer = await checkDescription(judgments, jev, { url, prompt, intake: evidence.intake, text }, signal, current);
      if (!current()) return { passed: false, stopped: false };
      if (!answer) throw new Error('Description Check failed operationally.');
      const question = prompt.questions[0]!;
      return { passed: resolveDescriptionCheck(prompt, answer) === 'passed', stopped: isDealBreaker(question, answer.answers[question.id]) };
    };
    const fetch = async () => {
      const retryAt = pages.refreshAfter(url);
      if (retryAt && Date.parse(retryAt) > Date.now()) return { deferred: retryAt } as const;
      let fetched;
      try {
        fetched = (retryAt ? null : pages.get(url)) ?? await fetchAndSaveJobPage(pages, fetchPage, url, signal, undefined, current);
      } catch (error) {
        if (signal.aborted) return false;
        throw error;
      }
      if (!current()) return false;
      if (!fetched) return false;
      if ('kind' in fetched && fetched.kind === 'deferred') return { deferred: fetched.refreshAfter } as const;
      const page = pages.get(url);
      if (!page || page.status < 200 || page.status >= 300) {
        recordDescriptionCheck(db, url, 'page', 'failed');
        return false;
      }
      return true;
    };
    const runPrompt = async (prompt: NonNullable<ReturnType<typeof promptFor>>, job: JobEvidence, docs: CandidateDocuments) => {
      const input = prepareInput(prompt, job, docs);
      if ('status' in input) throw new Error(input.reason);
      const retryDelay = jevRateLimitBackoff();
      while (current()) {
        const recorded = await judgments.record({ url, prompt }, input, jev, { stop: signal });
        if (recorded.outcome.status === 'Answered') return { reused: recorded.reused, answer: recorded.outcome };
        if (recorded.retryAfterMs === undefined) throw new Error(recorded.outcome.reason);
        await waitForRetry(retryDelay(recorded.retryAfterMs), signal);
      }
      throw new Error('Pipeline attempt was interrupted.');
    };

    try {
      while (current()) {
        const queued = snapshot.definition.order.filter(id => outcomes[id]?.status === 'queued');
        if (!queued.length) { save(true, true); break; }
        const ready = queued.filter(id => readiness(snapshot.definition.byId[id]!) !== 'wait');
        if (!ready.length) { terminalize('error', 'no ready step'); return 'terminal'; }
        ready.sort((a, b) => {
          const readyJoin = (id: string) => {
            const step = snapshot.definition.byId[id]!;
            return step.requiresOneOf.length > 0 && readiness(step) === 'ready'
              && step.requiresOneOf.some(ref => outcomes[ref.step]?.status === 'queued'
                && readiness(snapshot.definition.byId[ref.step]!) === 'ready')
              && step.requiresOneOf.some(ref => dependenciesMatch(ref, outcomes[ref.step]));
          };
          return Number(readyJoin(b)) - Number(readyJoin(a));
        });
        const id = ready[0]!;
        const step = snapshot.definition.byId[id]!;
        const state = readiness(step);
        if (state === 'skip') {
          outcomes[id] = { status: 'skipped' };
          executionOrder.push(id);
          save();
          continue;
        }
        if (!current()) break;
        runningStep = id;
        if (step.type === 'fetch-page') {
          const fetched = await fetch();
          if (!current()) { save(); return 'interrupted'; }
          if (typeof fetched === 'object') {
            suspended.set(jobId, { revision, snapshot, promptById, candidate, evidence, outcomes, executionOrder, startedAt, requiredSteps });
            save();
            schedule(jobId, fetched.deferred);
            return 'pending';
          }
          outcomes[id] = { status: 'finished', result: fetched };
        } else if (step.type === 'description-check') {
          if (step.source === 'intake') {
            const text = intakeDescription(evidence.intake);
            const checked = await check(snapshot.descriptionCheckPromptId, text);
            if (!current()) break;
            recordDescriptionCheck(db, url, 'intake', checked.passed ? 'passed' : 'failed');
            outcomes[id] = { status: checked.stopped && step.stopIfDealBreakers ? 'stopped' : 'finished', result: checked.passed };
            if (text && !checked.passed) evidence = { ...evidence, description: { state: 'Unchecked', text: null } };
            if (checked.passed && text) evidence = { ...evidence, description: { state: null, text } };
            if (checked.stopped && step.stopIfDealBreakers) { terminalize('stopped'); return 'terminal'; }
          } else {
            const page = pages.get(url);
            const text = page ? usablePageDescription(page) : null;
            const checked = await check(snapshot.descriptionCheckPromptId, text);
            if (!current()) break;
            if (page && !text) recordDescriptionCheck(db, url, 'page', 'failed');
            else if (text) recordDescriptionCheck(db, url, 'page', checked.passed ? 'passed' : 'failed');
            outcomes[id] = { status: checked.stopped && step.stopIfDealBreakers ? 'stopped' : 'finished', result: checked.passed };
            if (checked.passed && text) evidence = { ...evidence, description: { state: null, text } };
            else if (!checked.passed) evidence = { ...evidence, description: { state: 'Invalid', text: null } };
            if (checked.stopped && step.stopIfDealBreakers) { terminalize('stopped'); return 'terminal'; }
          }
        } else if (step.type === 'prompt' || step.type === 'prompt-array') {
          const raw = snapshot.bindings.steps[id];
          const ids = step.type === 'prompt' ? (typeof raw === 'number' ? [raw] : []) : (Array.isArray(raw) ? raw : []);
          const settled = await Promise.all(ids.map(async promptId => {
            const prompt = promptFor(promptId);
            if (!prompt) return { promptId, status: 'error' as const, reason: 'Bound Prompt is unavailable.' };
            try {
              const { reused, answer } = await runPrompt(prompt, evidence, candidate);
              return { promptId, status: 'finished' as const, reused, answer };
            } catch (error) { return { promptId, status: 'error' as const, reason: error instanceof Error ? error.message : String(error) }; }
          }));
          if (!current()) break;
          const failed = settled.filter(item => item.status === 'error');
          const stopped = step.stopIfDealBreakers && settled.some(item => item.status === 'finished' && item.answer
            && item.answer.answers && promptFor(item.promptId)?.questions.some(question => isDealBreaker(question, item.answer!.answers[question.id])));
          outcomes[id] = { status: stopped ? 'stopped' : failed.length ? 'error' : 'finished', members: settled.map(item => item.status === 'finished'
            ? { promptId: item.promptId, status: 'finished', reused: item.reused,
              result: !!item.answer && !!promptFor(item.promptId)?.questions.some(question => isDealBreaker(question, item.answer!.answers[question.id])) }
            : { promptId: item.promptId, status: 'error', reason: item.reason }), ...(failed.length ? { reason: failed.map(item => item.reason).join('; ') } : {}) };
          save();
          if (stopped) { terminalize('stopped'); return 'terminal'; }
          if (failed.length) { terminalize('error'); return 'terminal'; }
        } else {
          const finalPrompt = promptFor(snapshot.finalScorePromptId);
          if (!finalPrompt) throw new Error('Final Score Prompt is not bound.');
          const scoring = snapshot.definition.scoringStepIds.flatMap(stepId => {
            const value = snapshot.bindings.steps[stepId];
            const ids = typeof value === 'number' ? [value] : Array.isArray(value) ? value : [];
            return ids.map(promptFor).filter((prompt): prompt is NonNullable<typeof prompt> => !!prompt);
          }).sort((a, b) => a.id - b.id);
          const projection = judgments.outletProjections(scoring, candidate, url)(url, evidence);
          if (projection.judgments.some(item => item.state !== 'Answered')) throw new Error('Required scoring Judgments are not available for Final Score.');
          const finalEvidence = { ...evidence, outlet: projection.renderOutlet() };
          await runPrompt(finalPrompt, finalEvidence, candidate);
          if (!current()) break;
          outcomes[id] = { status: 'finished' };
        }
        runningStep = null;
        if (!executionOrder.includes(id)) executionOrder.push(id);
        save();
      }
      if (!current()) return 'interrupted';
      logAttempt();
      return 'terminal';
    } catch (error) {
      if (!current()) return 'interrupted';
      const reason = error instanceof Error ? error.message : String(error);
      terminalize('error', reason);
      return 'terminal';
    }
  };

  const drain = async () => {
    while (!closed) {
      await setImmediate();
      if (closed) return;
      const jobId = queue.consume();
      if (jobId === undefined) return;
      const stop = new AbortController();
      active = { jobId, stop };
      let result: 'terminal' | 'pending' | 'interrupted' = 'interrupted';
      try { result = await processJob(jobId, stop.signal); }
      catch (error) { if (!stop.signal.aborted) console.error('Pipeline failed:', error); }
      finally {
        active = undefined;
        for (const resolve of waiters.get(jobId) ?? []) resolve(result);
        waiters.delete(jobId);
      }
    }
  };
  const enqueue = (jobId: string, resume = false) => {
    if (closed) return;
    if (!resume) {
      clearTimeout(deferred.get(jobId));
      deferred.delete(jobId);
      const previous = suspended.get(jobId);
      if (previous) discardPipelineProgress(db, decodeJobId(jobId) ?? '', previous.revision);
      suspended.delete(jobId);
    }
    if (!resume && !isEnabled()) return;
    queue.enqueue(jobId);
    task ??= drain().catch(error => console.error('Pipeline queue failed:', error)).finally(() => { task = undefined; });
  };
  return {
    enqueue,
    async runOne(jobId: string) {
      if (closed) return false;
      if (suspended.has(jobId)) return 'pending' as const;
      if (!isEnabled()) return false;
      const alreadyActive = active?.jobId === jobId;
      const completion = new Promise<'terminal' | 'pending' | 'interrupted'>(resolve => {
        const listeners = waiters.get(jobId) ?? [];
        listeners.push(resolve);
        waiters.set(jobId, listeners);
      });
      if (!alreadyActive) enqueue(jobId);
      return completion;
    },
    async idle() { while (task) await task; },
    async close() { closed = true; clearDeferrals(); active?.stop.abort(); await task; suspended.clear(); for (const listeners of waiters.values()) for (const resolve of listeners) resolve('interrupted'); waiters.clear(); },
  };
}

export type Pipeline = ReturnType<typeof startPipeline>;
