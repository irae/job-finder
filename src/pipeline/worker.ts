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
import { intakeRevision, startPipelineAttempt, updatePipelineAttempt, type PipelineAttemptOutcomes, type PipelineStepOutcome } from '../store/pipeline-attempts.ts';
import type { PipelineStore } from '../store/pipeline.ts';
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
  const waiters = new Map<string, (() => void)[]>();

  const schedule = (jobId: string, until: string) => {
    clearTimeout(deferred.get(jobId));
    deferred.set(jobId, setTimeout(() => { deferred.delete(jobId); enqueue(jobId); }, Math.min(Date.parse(until) - Date.now(), 2_147_483_647)));
  };
  const clearDeferrals = () => { for (const timer of deferred.values()) clearTimeout(timer); deferred.clear(); };

  const processJob = async (jobId: string, signal: AbortSignal) => {
    const url = decodeJobId(jobId);
    if (!url) return;
    const revision = intakeRevision(db, url);
    const snapshot = configStore?.read() ?? judgments.pipelineConfig();
    if (revision === null || !snapshot.enabled || signal.aborted) return;
    const promptById = new Map(judgments.prompts().map(prompt => [prompt.id, prompt]));
    const boundIds = [snapshot.descriptionCheckPromptId, ...Object.values(snapshot.bindings.steps).flatMap(value => typeof value === 'number' ? [value] : Array.isArray(value) ? value : []), snapshot.finalScorePromptId]
      .filter((id): id is number => id !== null);
    const prompts = boundIds.map(id => promptById.get(id)).filter((prompt): prompt is NonNullable<typeof prompt> => !!prompt);
    const candidate = await judgments.candidate(prompts) as CandidateDocuments;
    const initial = read(url);
    if (!initial || intakeRevision(db, url) !== revision) return;
    let evidence: JobEvidence = { description: initial.description, intake: initial.intake };
    const outcomes = startPipelineAttempt(db, url, revision, snapshot.definition.order,
      [...snapshot.definition.scoringStepIds, snapshot.definition.finalScoreId]);
    const current = () => !signal.aborted && intakeRevision(db, url) === revision;
    const save = (terminal = false, completed = false) => { if (current()) updatePipelineAttempt(db, url, revision, outcomes, terminal, completed); };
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
    const executionOrder: string[] = [];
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
      if (retryAt && Date.parse(retryAt) > Date.now()) { schedule(jobId, retryAt); return false; }
      let fetched;
      try {
        fetched = (retryAt ? null : pages.get(url)) ?? await fetchAndSaveJobPage(pages, fetchPage, url, signal, undefined, current);
      } catch (error) {
        if (signal.aborted) return false;
        throw error;
      }
      if (!current()) return false;
      if (!fetched) return false;
      if ('kind' in fetched && fetched.kind === 'deferred') { schedule(jobId, fetched.refreshAfter); return false; }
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
        queued.sort((a, b) => {
          const readyJoin = (id: string) => snapshot.definition.byId[id]!.requiresOneOf.length > 0 && readiness(snapshot.definition.byId[id]!) === 'ready';
          return Number(readyJoin(b)) - Number(readyJoin(a));
        });
        let progressed = false;
        for (const id of queued) {
          const step = snapshot.definition.byId[id]!;
          const state = readiness(step);
          if (state === 'wait') continue;
          progressed = true;
          if (state === 'skip') {
            outcomes[id] = { status: 'skipped' };
            executionOrder.push(id);
            save();
            continue;
          }
          if (!current()) break;
          runningStep = id;
          if (step.type === 'fetch-page') {
            const ok = await fetch();
            if (!current()) break;
            if (!ok && pages.refreshAfter(url)) { save(); return; }
            outcomes[id] = { status: 'finished', result: ok };
          } else if (step.type === 'description-check') {
            if (step.source === 'intake') {
              const text = intakeDescription(evidence.intake);
              const checked = await check(snapshot.descriptionCheckPromptId, text);
              if (!current()) break;
              recordDescriptionCheck(db, url, 'intake', checked.passed ? 'passed' : 'failed');
              outcomes[id] = { status: checked.stopped && step.stopIfDealBreakers ? 'stopped' : 'finished', result: checked.passed };
              if (text && !checked.passed) evidence = { ...evidence, description: { state: 'Unchecked', text: null } };
              if (checked.passed && text) evidence = { ...evidence, description: { state: null, text } };
              if (checked.stopped && step.stopIfDealBreakers) { terminalize('stopped'); return; }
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
              if (checked.stopped && step.stopIfDealBreakers) { terminalize('stopped'); return; }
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
            if (stopped) { terminalize('stopped'); return; }
            if (failed.length) { terminalize('error'); return; }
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
        if (!progressed) {
          terminalize('error', 'no ready step');
          return;
        }
      }
      if (!current()) return;
      logAttempt();
    } catch (error) {
      if (!current()) return;
      const reason = error instanceof Error ? error.message : String(error);
      terminalize('error', reason);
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
      try { await processJob(jobId, stop.signal); }
      catch (error) { if (!stop.signal.aborted) console.error('Pipeline failed:', error); }
      finally {
        active = undefined;
        for (const resolve of waiters.get(jobId) ?? []) resolve();
        waiters.delete(jobId);
      }
    }
  };
  const enqueue = (jobId: string) => {
    if (closed || !isEnabled()) return;
    queue.enqueue(jobId);
    task ??= drain().catch(error => console.error('Pipeline queue failed:', error)).finally(() => { task = undefined; });
  };
  return {
    enqueue,
    async runOne(jobId: string) {
      if (closed || !isEnabled()) return false;
      const alreadyActive = active?.jobId === jobId;
      const completion = new Promise<void>(resolve => {
        const listeners = waiters.get(jobId) ?? [];
        listeners.push(resolve);
        waiters.set(jobId, listeners);
      });
      if (!alreadyActive) enqueue(jobId);
      await completion;
      return true;
    },
    async idle() { while (task) await task; },
    async close() { closed = true; clearDeferrals(); active?.stop.abort(); await task; for (const listeners of waiters.values()) for (const resolve of listeners) resolve(); waiters.clear(); },
  };
}

export type Pipeline = ReturnType<typeof startPipeline>;
