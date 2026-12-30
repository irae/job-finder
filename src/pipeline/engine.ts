import type { DatabaseSync } from 'node:sqlite';
import { jobPageFetcher, resolvePostingApi, type PageFetcher } from '../jobpages/fetch.ts';
import { createLivePageEvaluator, type LiveFetchResult, type PageCheck } from '../jobpages/live.ts';
import { usablePageDescription } from '../jobpages/single.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import { prepareDescriptionCheckInput, resolveDescriptionCheck } from '../judgment/description-check.ts';
import { captureInputIdentities, prepareInput, type CandidateDocuments, type JobEvidence } from '../judgment/inputs.ts';
import type { Jev } from '../judgment/jev.ts';
import { outletRecipe, renderOutlet, type OutletSource } from '../judgment/outlet.ts';
import { isDealBreaker } from '../judgment/prompt.ts';
import type { JevWait } from '../judgment/cooldown.ts';
import { intakeDescription, jobDescriptionChecksReader, recordDescriptionCheck, recordDescriptionChecks } from '../store/description.ts';
import type { JobPageStore } from '../store/job-pages.ts';
import type { CommitCall, JudgmentStore, ScoringCapture } from '../store/judgments.ts';
import { discardPipelineProgress, intakeRevision, startPipelineAttempt, updatePipelineAttempt, type PipelineAttemptOutcomes, type PipelineStepOutcome } from '../store/pipeline-attempts.ts';
import type { PipelineSnapshot } from '../store/pipeline.ts';
import type { Prompt } from '../judgment/prompt.ts';
import type { DependencyRef, PipelineStep } from './definition.ts';

export type PipelineOrigin = 'intake' | 'run' | 'preview';
export type PipelineConfigSnapshot = { pipeline: PipelineSnapshot; prompts: Prompt[]; candidate: CandidateDocuments };
export type PipelineAttemptResult =
  | { status: 'finished' | 'stopped' | 'unavailable' | 'superseded' | 'interrupted' }
  | { status: 'error'; reason?: string }
  | { status: 'deferred'; refreshAfter: string };

export type PipelineAttemptOptions = {
  origin: PipelineOrigin;
  signal?: AbortSignal;
  snapshot?: PipelineConfigSnapshot;
  commitCall?: CommitCall;
  onReuse?: (promptId: number) => void;
  onStep?: (stepId: string) => void;
};

type SuspendedAttempt = { revision: number; snapshot: PipelineSnapshot; promptById: Map<number, Prompt>; candidate: CandidateDocuments;
  evidence: JobEvidence; outcomes: PipelineAttemptOutcomes; executionOrder: string[]; startedAt: string; requiredSteps: string[];
  answers: Map<number, OutletSource> };
type AttemptControl = { revision: number; url: string; superseded: AbortController; signal: AbortSignal; cancelled: AbortSignal; jevWaiters: number };
type FetchSlot = { signal: AbortSignal; backend: string | null };
type Lease = AttemptControl & { origin: PipelineOrigin; step: string | null; done: Promise<PipelineAttemptResult> };
type LiveLease = AttemptControl & FetchSlot & { origin: PipelineOrigin | 'refresh'; step: 'fetch-page' | 'page-check' | 'intake-check'; done: Promise<LiveFetchResult> };
type Deferral = { attempt: SuspendedAttempt; origin: PipelineOrigin; refreshAfter: string; timer?: NodeJS.Timeout };

function observe<T>(done: Promise<T>, interruptedResult: T, signal?: AbortSignal): Promise<T> {
  if (!signal) return done;
  if (signal.aborted) return Promise.resolve(interruptedResult);
  let abort!: () => void;
  const interrupted = new Promise<T>(resolve => {
    abort = () => resolve(interruptedResult);
    signal.addEventListener('abort', abort, { once: true });
  });
  return Promise.race([done, interrupted]).finally(() => signal.removeEventListener('abort', abort));
}

export function createPipelineEngine(db: DatabaseSync, pages: JobPageStore, judgments: JudgmentStore, jev: Jev,
  fetchPage: PageFetcher = jobPageFetcher(), resumeIntake?: (jobId: string) => void,
  { giveUpAfterHours = 48, now = () => new Date() }: { giveUpAfterHours?: number; now?: () => Date } = {},
) {
  const read = jobDescriptionChecksReader(db);
  const leases = new Map<string, Lease>();
  const liveLeases = new Map<string, LiveLease>();
  const evaluateLivePage = createLivePageEvaluator(db, pages, giveUpAfterHours, now);
  const liveInterrupted: LiveFetchResult = { outcome: 'interrupted', descriptionChanged: false };
  const deferred = new Map<string, Deferral>();
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of listeners) listener(); };
  const shutdown = new AbortController();
  const closed = () => shutdown.signal.aborted;
  db.prepare('DELETE FROM pipeline_progress').run();

  const intakeState = db.prepare('SELECT intake_fetch_pending AS pending, closed FROM jobs WHERE url = ?');
  const state = (url: string) => intakeState.get(url) as { pending: number; closed: number } | undefined;
  const fetchTargetBackend = (url: string, cachedFinalUrl?: string) => new URL(resolvePostingApi(url, cachedFinalUrl)?.url ?? url).hostname;
  const occupied = new Map<string, number>();
  const reserve = (lease: FetchSlot, backend: string) => {
    const count = occupied.get(backend) ?? 0;
    if (count >= 3) return false;
    occupied.set(backend, count + 1);
    lease.backend = backend;
    return true;
  };
  const release = (lease: FetchSlot) => {
    if (!lease.backend) return;
    const count = occupied.get(lease.backend)!;
    if (count === 1) occupied.delete(lease.backend);
    else occupied.set(lease.backend, count - 1);
    lease.backend = null;
    changed();
  };
  const waitForChange = (signal?: AbortSignal) => new Promise<void>(resolve => {
    if (closed() || signal?.aborted) { resolve(); return; }
    const wake = () => {
      listeners.delete(wake);
      signal?.removeEventListener('abort', wake);
      resolve();
    };
    listeners.add(wake);
    signal?.addEventListener('abort', wake, { once: true });
  });
  const awaitSlot = async (lease: FetchSlot, backend: string) => {
    if (lease.backend === backend) return;
    release(lease);
    while (!lease.signal.aborted) {
      if (reserve(lease, backend)) { changed(); return; }
      await waitForChange(lease.signal);
    }
  };
  const pickNext = (jobIds: Iterable<string>, live = false) => {
    let pick: string | undefined;
    let lowest = 3;
    for (const jobId of jobIds) {
      const active = live ? liveLeases.get(jobId) : leases.get(jobId);
      if ((active && !active.signal.aborted) || deferred.has(jobId)) return jobId;
      const url = decodeJobId(jobId);
      const backend = live && url ? fetchTargetBackend(url, pages.get(url)?.finalUrl) : null;
      const count = backend ? occupied.get(backend) ?? 0 : 0;
      if (count === 0) return jobId;
      if (count < lowest) { pick = jobId; lowest = count; }
    }
    return pick;
  };

  const isEnabled = () => judgments.pipelineEnabled();
  const snapshotConfig = async (pipeline: PipelineSnapshot, allDocuments: boolean): Promise<PipelineConfigSnapshot> => {
    const ids = new Set([pipeline.descriptionCheckPromptId, pipeline.finalScorePromptId, ...pipeline.inUsePromptIds]);
    const prompts = judgments.prompts().filter(prompt => ids.has(prompt.id));
    return { pipeline, prompts, candidate: await judgments.candidate(allDocuments ? undefined : prompts) };
  };

  const cancelDeferral = (jobId: string, url: string) => {
    const pending = deferred.get(jobId);
    if (!pending) return;
    clearTimeout(pending.timer);
    deferred.delete(jobId);
    discardPipelineProgress(db, url, pending.attempt.revision);
    changed();
  };
  const supersede = (jobId: string) => {
    const url = decodeJobId(jobId);
    if (!url) return;
    const revision = intakeRevision(db, url);
    const lease = leases.get(jobId);
    if (lease && lease.revision !== revision) lease.superseded.abort();
    const live = liveLeases.get(jobId);
    if (live && live.revision !== revision) live.superseded.abort();
    const pending = deferred.get(jobId);
    if (pending && pending.attempt.revision !== revision) cancelDeferral(jobId, url);
  };
  const suspend = (jobId: string, origin: PipelineOrigin, refreshAfter: string, attempt: SuspendedAttempt) => {
    const pending: Deferral = { attempt, origin, refreshAfter };
    deferred.set(jobId, pending);
    const arm = () => {
      pending.timer = setTimeout(() => {
        if (closed() || deferred.get(jobId) !== pending) return;
        if (Date.parse(refreshAfter) > now().getTime()) { arm(); return; }
        pending.timer = undefined;
        if (origin === 'intake' && resumeIntake) resumeIntake(jobId);
        else void acquire(jobId, { origin });
      }, Math.max(0, Math.min(Date.parse(refreshAfter) - now().getTime(), 2_147_483_647)));
    };
    arm();
  };

  const runJudgment = async (lease: AttemptControl, options: Pick<PipelineAttemptOptions, 'commitCall' | 'onReuse'> & { origin: PipelineOrigin | 'refresh' },
    prompt: Prompt, input: ReturnType<typeof prepareInput>, scoring?: ScoringCapture, onCall?: () => void,
  ) => {
    const { url, signal } = lease;
    const current = () => !signal.aborted && intakeRevision(db, url) === lease.revision;
    if ('status' in input) throw new Error(input.reason);
    while (current()) {
      const recorded = await judgments.record({ url, prompt }, input, onCall ? value => { onCall(); return jev(value); } : jev, {
        stop: signal, discardOnAbort: scoring ? signal : lease.cancelled, commitCall: options.commitCall, scoring,
        throttleScope: options.origin === 'refresh' ? 'Refresh Run' : `${options.origin === 'intake' ? 'Intake' : options.origin === 'run' ? 'Deferred' : 'Preview'} Pipeline`,
      });
      if (recorded.outcome.status === 'Answered') {
        if (recorded.reused && current()) options.onReuse?.(prompt.id);
        return { reused: recorded.reused, answer: recorded.outcome, answerDigest: recorded.answerDigest ?? null };
      }
      if (recorded.outcome.status !== 'Rate limited') throw new Error(recorded.outcome.reason);
      if (!current()) break;
      lease.jevWaiters++;
      changed();
      try { await judgments.jevCooldown.wait(signal); }
      finally { lease.jevWaiters--; changed(); }
    }
    throw new Error('Pipeline attempt was interrupted.');
  };

  async function runLive(jobId: string, url: string, revision: number, origin: LiveLease['origin'], stop: AbortSignal | undefined,
    candidate: CandidateDocuments, check: (lease: AttemptControl, text: string) => Promise<PageCheck>,
    checkIntake?: (lease: AttemptControl, text: string | null) => Promise<PageCheck>,
  ): Promise<LiveFetchResult> {
    if (closed() || stop?.aborted || intakeRevision(db, url) !== revision) return liveInterrupted;
    const active = liveLeases.get(jobId);
    if (active) {
      const shared = active.revision === revision && !active.signal.aborted;
      const result = await observe(active.done, liveInterrupted, stop);
      if (shared && !active.signal.aborted) return result;
      return runLive(jobId, url, revision, origin, stop, candidate, check, checkIntake);
    }
    const superseded = new AbortController();
    const cancelled = stop ? AbortSignal.any([stop, shutdown.signal]) : shutdown.signal;
    const signal = AbortSignal.any([cancelled, superseded.signal]);
    const current = () => !signal.aborted && intakeRevision(db, url) === revision;
    const done = Promise.resolve().then(() => evaluateLivePage(url, async cachedFinalUrl => {
      await awaitSlot(lease, fetchTargetBackend(url, cachedFinalUrl));
      try {
        signal.throwIfAborted();
        return await fetchPage(url, signal, cachedFinalUrl);
      } finally { release(lease); }
    }, current, candidate, text => {
      lease.step = 'page-check';
      if (origin === 'refresh') changed();
      return check(lease, text);
    }, checkIntake && (text => {
      lease.step = 'intake-check';
      changed();
      return checkIntake(lease, text);
    }))).finally(() => {
      liveLeases.delete(jobId);
      if (origin === 'refresh') changed();
    });
    const lease: LiveLease = { url, revision, origin, step: 'fetch-page', superseded, cancelled, signal, backend: null, jevWaiters: 0, done };
    liveLeases.set(jobId, lease);
    if (origin === 'refresh') changed();
    return observe(done, liveInterrupted, stop);
  }

  const refreshJob = async (jobId: string, stop?: AbortSignal, onJevCall?: () => void): Promise<LiveFetchResult> => {
    if (closed() || stop?.aborted) return liveInterrupted;
    const url = decodeJobId(jobId);
    const revision = url ? intakeRevision(db, url) : null;
    if (!url || revision === null) return { outcome: 'unavailable', descriptionChanged: false };
    const prompt = judgments.descriptionCheckPrompt();
    const job = read(url)!;
    const candidate = await judgments.candidate();
    const { enabled, definition } = judgments.pipelineConfig();
    const check = (stepId: string) => async (lease: AttemptControl, text: string | null): Promise<PageCheck> => {
      if (!text) return { passed: false, stopped: false };
      if (!prompt) throw new Error('Description Check Prompt is not bound.');
      const { answer } = await runJudgment(lease, { origin: 'refresh' }, prompt,
        prepareDescriptionCheckInput(prompt, job.intake, text), undefined, onJevCall);
      const step = definition.byId[stepId]!;
      const question = prompt.questions[0]!;
      return { passed: resolveDescriptionCheck(prompt, answer) === 'passed',
        stopped: enabled && 'stopIfDealBreakers' in step && step.stopIfDealBreakers && isDealBreaker(question, answer.answers[question.id]) };
    };
    const result = await runLive(jobId, url, revision, 'refresh', stop, candidate, check(definition.pageCheckId), check(definition.intakeCheckId));
    if (result.ended && intakeRevision(db, url) === revision) {
      cancelDeferral(jobId, url);
      if (result.ended === 'Stopped') {
        const outcomes: PipelineAttemptOutcomes = Object.fromEntries(definition.order.map(id => [id, { status: 'skipped' }]));
        outcomes[definition.fetchPageId] = { status: 'finished', result: !!result.checked };
        if (result.checked) outcomes[definition.pageCheckId] = { status: result.checked.stopped ? 'stopped' : 'finished', result: false };
        if (result.intakeChecked) outcomes[definition.intakeCheckId] = { status: 'stopped', result: false };
        updatePipelineAttempt(db, url, revision, outcomes, true, false, now().toISOString(), [...definition.scoringStepIds, definition.finalScoreId]);
      }
    }
    const scoring = leases.get(jobId);
    if ((result.descriptionChanged || result.intakeChecked?.passed) && scoring?.origin === 'preview') scoring.superseded.abort();
    return result;
  };

  const execute = async (jobId: string, lease: Lease, options: PipelineAttemptOptions,
    prior?: SuspendedAttempt): Promise<PipelineAttemptResult> => {
    const { url, revision, signal } = lease;
    const current = () => !signal.aborted && intakeRevision(db, url) === revision;
    const interruption = (): PipelineAttemptResult => ({ status: intakeRevision(db, url) === revision ? 'interrupted' : 'superseded' });
    if (!current()) return interruption();
    const initial = read(url);
    if (!initial) return { status: 'unavailable' };
    const snapshot = prior?.snapshot ?? options.snapshot?.pipeline ?? judgments.pipelineConfig();
    if (!snapshot.enabled) return { status: 'unavailable' };
    const intake = state(url);
    const cached = pages.get(url);
    const intakeFetch = lease.origin === 'intake' && intake?.pending === 1;
    if (!intakeFetch && intake?.closed === 1) return { status: 'unavailable' };
    const live = intakeFetch || (!cached && initial.description.state !== null);
    const config = prior ? undefined : options.snapshot ?? await snapshotConfig(snapshot, live);
    const promptById = prior?.promptById ?? new Map(config!.prompts.map(prompt => [prompt.id, prompt]));
    const candidate = prior?.candidate ?? config!.candidate;
    const answers = prior?.answers ?? new Map<number, OutletSource>();
    if (!current()) return interruption();
    const started = prior ? null : startPipelineAttempt(db, url, revision, snapshot.definition.order,
      [...snapshot.definition.scoringStepIds, snapshot.definition.finalScoreId]);
    let evidence: JobEvidence = prior?.evidence ?? { description: initial.description, intake: initial.intake };
    const outcomes = prior?.outcomes ?? started!.outcomes;
    const startedAt = prior?.startedAt ?? started!.startedAt;
    const requiredSteps = prior?.requiredSteps ?? [...snapshot.definition.scoringStepIds, snapshot.definition.finalScoreId];
    const save = (terminal = false, completed = false) => { if (current()) updatePipelineAttempt(db, url, revision, outcomes, terminal, completed, startedAt, requiredSteps); };
    const executionOrder = prior?.executionOrder ?? [];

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
      return reason ? { status, reason } : { status };
    };
    const check = async (promptId: number | null, text: string | null): Promise<PageCheck> => {
      if (!text?.trim()) return { passed: false, stopped: false };
      const prompt = promptFor(promptId);
      if (!prompt) throw new Error('Description Check Prompt is not bound.');
      const { answer } = await runJudgment(lease, options, prompt, prepareDescriptionCheckInput(prompt, evidence.intake, text));
      const question = prompt.questions[0]!;
      return { passed: resolveDescriptionCheck(prompt, answer) === 'passed', stopped: isDealBreaker(question, answer.answers[question.id]) };
    };
    const intakeText = initial.passedIntake ?? intakeDescription(evidence.intake);
    const checkPage = async (text: string | null): Promise<PageCheck> => {
      const { pageCheckId, intakeCheckId, byId } = snapshot.definition;
      const checked = await check(snapshot.descriptionCheckPromptId, text);
      const step = byId[pageCheckId]!;
      const stops = checked.stopped && 'stopIfDealBreakers' in step && step.stopIfDealBreakers;
      return { ...checked, intakeDue: !checked.passed && !stops && intakeText !== null && outcomes[intakeCheckId]?.status === 'queued' };
    };
    let liveResult: LiveFetchResult | undefined;
    let pageFile: string | undefined;
    let pageRejected = false;
    const cachedText = cached && (initial.pageCheck !== null || initial.intakeCheck !== 'passed') ? usablePageDescription(cached) : null;
    const descriptionStillApplies = () => state(url)?.closed === 0 && read(url)?.description.text === evidence.description.text;

    try {
      while (current()) {
        const queued = snapshot.definition.order.filter(id => outcomes[id]?.status === 'queued');
        if (!queued.length) { save(true, true); logAttempt(); return { status: 'finished' }; }
        const ready = queued.filter(id => readiness(snapshot.definition.byId[id]!) !== 'wait');
        if (!ready.length) return terminalize('error', 'no ready step');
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
        if (readiness(step) === 'skip') {
          outcomes[id] = { status: 'skipped' };
          executionOrder.push(id);
          save();
          continue;
        }
        if (!current()) break;
        runningStep = id;
        if (lease.step !== id) {
          lease.step = id;
          changed();
          options.onStep?.(id);
        }
        if (step.type === 'fetch-page') {
          if (!live) {
            outcomes[id] = { status: 'finished', result: cachedText !== null };
          } else {
            const pageId = snapshot.definition.pageCheckId;
            liveResult = await runLive(jobId, url, revision, lease.origin, signal, candidate, async (_live, text) => {
              outcomes[id] = { status: 'finished', result: true };
              if (!executionOrder.includes(id)) executionOrder.push(id);
              runningStep = pageId;
              lease.step = pageId;
              save();
              changed();
              options.onStep?.(pageId);
              return checkPage(text);
            });
            if (!current() || liveResult.outcome === 'interrupted') return interruption();
            if (liveResult.outcome === 'deferred') {
              const refreshAfter = liveResult.refreshAfter!;
              save();
              suspend(jobId, lease.origin, refreshAfter, { revision, snapshot, promptById, candidate, evidence, outcomes, executionOrder, startedAt, requiredSteps, answers });
              return { status: 'deferred', refreshAfter };
            }
            if (liveResult.checkError) return terminalize('error', liveResult.checkError);
            if (liveResult.outcome === 'skipped-final') return { status: 'finished' };
            if (liveResult.outcome === 'closed' || (evidence.description.state === null && !liveResult.descriptionChanged)) {
              if (liveResult.outcome === 'closed' && evidence.description.state !== null) {
                outcomes[id] = { status: 'finished', reason: liveResult.reason };
                for (const stepId of snapshot.definition.order) if (outcomes[stepId]?.status === 'queued') outcomes[stepId] = { status: 'skipped' };
                save(true);
              }
              return { status: 'finished' };
            }
            if (liveResult.outcome === 'inconclusive' && state(url)?.closed === 1) return { status: 'finished' };
            outcomes[id] = { status: 'finished', result: !!liveResult.checked };
          }
          pageFile = pages.get(url)?.rawFile;
        } else if (step.type === 'description-check') {
          const checked = step.source === 'intake' ? await check(snapshot.descriptionCheckPromptId, intakeText)
            : liveResult?.checked ?? await checkPage(cachedText);
          if (!current()) break;
          if (!liveResult?.descriptionChanged && (state(url)?.closed === 1 || (!liveResult?.checked && pages.get(url)?.rawFile !== cached?.rawFile))) {
            return { status: 'superseded' };
          }
          if (step.source === 'intake') {
            const pageFailed = pages.get(url)?.rawFile === pageFile && (pageRejected || (!checked.passed && !!liveResult?.gaveUp));
            recordDescriptionChecks(db, url, {
              ...(initial.passedIntake && checked.passed ? {} : { intake: checked.passed ? 'passed' : 'failed' }),
              ...(pageFailed ? { page: 'failed' } : {}),
            });
          } else if (checked.intakeDue) pageRejected = true;
          else if (!liveResult) recordDescriptionCheck(db, url, 'page', checked.passed ? 'passed' : 'failed');
          evidence = { ...evidence, description: read(url)!.description };
          outcomes[id] = { status: checked.stopped && step.stopIfDealBreakers ? 'stopped' : 'finished', result: checked.passed };
          if (checked.stopped && step.stopIfDealBreakers) return terminalize('stopped');
        } else if (step.type === 'prompt' || step.type === 'prompt-array') {
          const raw = snapshot.bindings.steps[id];
          const ids = step.type === 'prompt' ? (typeof raw === 'number' ? [raw] : []) : (Array.isArray(raw) ? raw : []);
          const settled = await Promise.all(ids.map(async promptId => {
            const prompt = promptFor(promptId);
            if (!prompt) return { promptId, status: 'error' as const, reason: 'Bound Prompt is unavailable.' };
            try {
              const { reused, answer, answerDigest } = await runJudgment(lease, options, prompt, prepareInput(prompt, evidence, candidate), {
                identities: captureInputIdentities(prompt, evidence, candidate),
              });
              if (answer.status === 'Answered') {
                const { model, answers: values, evaluatedAt } = answer;
                answers.set(prompt.id, { judgment: { prompt, state: 'Answered', answer: { status: 'Answered', model, answers: values }, evaluatedAt }, answerDigest });
              }
              return { promptId, status: 'finished' as const, reused, answer };
            } catch (error) { return { promptId, status: 'error' as const, reason: error instanceof Error ? error.message : String(error) }; }
          }));
          if (!current()) break;
          if (!descriptionStillApplies()) return { status: 'superseded' };
          const failed = settled.filter(item => item.status === 'error');
          const stopped = step.stopIfDealBreakers && settled.some(item => item.status === 'finished' && item.answer
            && item.answer.answers && promptFor(item.promptId)?.questions.some(question => isDealBreaker(question, item.answer!.answers[question.id])));
          outcomes[id] = { status: stopped ? 'stopped' : failed.length ? 'error' : 'finished', members: settled.map(item => item.status === 'finished'
            ? { promptId: item.promptId, status: 'finished', reused: item.reused,
              result: !!item.answer && !!promptFor(item.promptId)?.questions.some(question => isDealBreaker(question, item.answer!.answers[question.id])) }
            : { promptId: item.promptId, status: 'error', reason: item.reason }), ...(failed.length ? { reason: failed.map(item => item.reason).join('; ') } : {}) };
          save();
          if (stopped) return terminalize('stopped');
          if (failed.length) return terminalize('error', outcomes[id].reason);
        } else {
          const finalPrompt = promptFor(snapshot.finalScorePromptId);
          if (!finalPrompt) throw new Error('Final Score Prompt is not bound.');
          const scoring = snapshot.definition.scoringStepIds.flatMap(stepId => {
            const value = snapshot.bindings.steps[stepId];
            const ids = typeof value === 'number' ? [value] : Array.isArray(value) ? value : [];
            return ids.map(promptFor).filter((prompt): prompt is NonNullable<typeof prompt> => !!prompt);
          }).sort((a, b) => a.id - b.id);
          const upstream = scoring.map(prompt => answers.get(prompt.id));
          if (upstream.some(item => !item)) throw new Error('Required scoring Judgments are not available for Final Score.');
          const sources = upstream as OutletSource[];
          let rendered: string | undefined;
          const outlet = { recipe: outletRecipe(sources), render: () => rendered ??= renderOutlet(sources.map(item => item.judgment)) };
          if (judgments.reuseRetainedFinalScore({ url, prompt: finalPrompt }, evidence, candidate, outlet)) {
            if (current()) options.onReuse?.(finalPrompt.id);
          } else {
            const finalEvidence = { ...evidence, outlet: outlet.render(), outletRecipe: outlet.recipe };
            await runJudgment(lease, options, finalPrompt, prepareInput(finalPrompt, finalEvidence, candidate), {
              identities: captureInputIdentities(finalPrompt, finalEvidence, candidate),
            });
          }
          if (!current()) break;
          if (!descriptionStillApplies()) return { status: 'superseded' };
          outcomes[id] = { status: 'finished' };
        }
        runningStep = null;
        if (!executionOrder.includes(id)) executionOrder.push(id);
        save();
      }
      return interruption();
    } catch (error) {
      if (!current()) return interruption();
      const reason = error instanceof Error ? error.message : String(error);
      return terminalize('error', reason);
    }
  };

  async function acquire(jobId: string, options: PipelineAttemptOptions): Promise<PipelineAttemptResult> {
    if (closed() || options.signal?.aborted) return { status: 'interrupted' };
    const url = decodeJobId(jobId);
    const revision = url ? intakeRevision(db, url) : null;
    if (!url || revision === null) return { status: 'unavailable' };
    supersede(jobId);
    const active = leases.get(jobId);
    if (active) {
      const needsIntakeFetch = options.origin === 'intake' && active.origin !== 'intake' && state(url)?.pending === 1;
      if (active.revision === revision && !active.signal.aborted && !needsIntakeFetch) {
        return observe<PipelineAttemptResult>(active.done, { status: 'interrupted' }, options.signal);
      }
      await observe<PipelineAttemptResult>(active.done, { status: 'interrupted' }, options.signal);
      if (closed() || options.signal?.aborted) return { status: 'interrupted' };
      if (intakeRevision(db, url) !== revision) return { status: 'superseded' };
      return acquire(jobId, options);
    }
    const pending = deferred.get(jobId);
    if (pending && pending.refreshAfter > now().toISOString()) {
      return { status: 'deferred', refreshAfter: pending.refreshAfter };
    }
    if (!pending && !(options.snapshot?.pipeline.enabled ?? isEnabled())) return { status: 'unavailable' };
    clearTimeout(pending?.timer);
    deferred.delete(jobId);
    const superseded = new AbortController();
    const cancelled = options.signal ? AbortSignal.any([shutdown.signal, options.signal]) : shutdown.signal;
    const signal = AbortSignal.any([superseded.signal, cancelled]);
    const done: Promise<PipelineAttemptResult> = Promise.resolve()
      .then(async () => {
        let result: PipelineAttemptResult | undefined;
        try {
          result = await execute(jobId, lease, options, pending?.attempt);
          return result;
        } finally {
          if (result?.status !== 'deferred') discardPipelineProgress(db, url, revision);
        }
      }).catch(error => {
        if (intakeRevision(db, url) !== revision) return { status: 'superseded' } as const;
        if (signal.aborted) return { status: 'interrupted' } as const;
        console.error('Pipeline failed:', error);
        return { status: 'error', reason: error instanceof Error ? error.message : String(error) } as const;
      }).finally(() => {
        leases.delete(jobId);
        changed();
      });
    const lease: Lease = { revision, url, origin: pending?.origin ?? options.origin, step: null, done, superseded, signal, cancelled, jevWaiters: 0 };
    leases.set(jobId, lease);
    changed();
    return observe<PipelineAttemptResult>(done, { status: 'interrupted' }, options.signal);
  }

  return {
    isEnabled,
    refreshJob,
    snapshotConfig: () => snapshotConfig(judgments.pipelineConfig(), true),
    runAttempt: (jobId: string, options: PipelineAttemptOptions) => acquire(jobId, options),
    async preview(jobId: string): Promise<PipelineAttemptResult | { status: 'jev-wait'; wait: JevWait }> {
      const url = decodeJobId(jobId);
      const revision = url ? intakeRevision(db, url) : null;
      const active = leases.get(jobId);
      const done = active && revision !== null && active.revision === revision && !active.signal.aborted
        ? active.done
        : acquire(jobId, { origin: 'preview' });
      let check!: () => void;
      const delayed = new Promise<{ status: 'jev-wait'; wait: JevWait }>(resolve => {
        check = () => {
          const lease = leases.get(jobId);
          const wait = judgments.jevCooldown.state();
          if (wait && lease?.jevWaiters && !lease.signal.aborted) resolve({ status: 'jev-wait', wait });
        };
        listeners.add(check);
        check();
      });
      try { return await Promise.race([done, delayed]); }
      finally { listeners.delete(check); }
    },
    supersede,
    pickNext,
    waitForChange,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    inspect() {
      const title = db.prepare('SELECT title FROM jobs WHERE url = ?');
      return {
        inFlight: [...leases, ...[...liveLeases].filter(([, lease]) => lease.origin === 'refresh' && !lease.signal.aborted)]
          .map(([jobId, { url, origin, step }]) => ({ jobId, url, origin, step,
          title: (title.get(url) as { title: string | null } | undefined)?.title ?? null })),
        deferred: [...deferred].map(([jobId, { origin, refreshAfter }]) => ({ jobId, origin, refreshAfter })),
      };
    },
    async close() {
      shutdown.abort();
      for (const [jobId] of deferred) cancelDeferral(jobId, decodeJobId(jobId)!);
      changed();
      await Promise.all([...leases.values(), ...liveLeases.values()].map(lease => lease.done));
    },
  };
}

export type PipelineEngine = ReturnType<typeof createPipelineEngine>;
