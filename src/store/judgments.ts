import type { DatabaseSync } from 'node:sqlite';
import type { CandidateStore } from './candidate.ts';
import type { RunCall, RunStore } from './runs.ts';
import { descriptionColumns, jobEvidence, jobEvidenceReader } from './description.ts';
import { evaluate, type Outcome, type SavedAnswer } from '../judgment/evaluate.ts';
import { inputDigest, loadCandidate, prepareInput, readinessIssues, type CandidateDocuments, type JobEvidence, type Unanswered } from '../judgment/inputs.ts';
import { usesPill } from '../judgment/pills.ts';
import { JEV_MODEL, type Jev, type JevInput } from '../judgment/jev.ts';
import { isDealBreaker, resolveAnswer, type Prompt, type PromptDraft } from '../judgment/prompt.ts';
import { resolveJudgmentAnswer } from '../judgment/detailed.ts';
import { renderOutlet } from '../judgment/outlet.ts';
import { prepareDescriptionCheckInput } from '../judgment/description-check.ts';
import { PipelineStore, type PipelineSnapshot } from './pipeline.ts';

export type JobState = 'Unchecked' | 'Invalid' | 'Answered' | 'Stale' | 'Not judged';
export type PromptJudgment = {
  prompt: Prompt;
  state: JobState;
  answer: SavedAnswer | null;
  evaluatedAt: string | null;
  staleRatings?: Record<number, number | null>;
  finalScore?: true;
};
export type OutletProjection = { judgments: PromptJudgment[]; renderOutlet: () => string };
type JudgmentRow = { outcome: string; evaluated_at: string; definition: string };
type HistoryRow = JudgmentRow & { url: string; prompt_id: number; input_digest: string };
export type CompactJudgment = Omit<PromptJudgment, 'prompt'> & { promptId: number };
type JudgmentTarget = { url: string; prompt: PromptDraft };
type Recorded = { outcome: Outcome; reused: boolean; call?: RunCall; retryAfterMs?: number | null };
export type Describe = (judge: (job: JobEvidence) => Promise<Recorded>) => Promise<Pick<Recorded, 'outcome' | 'reused'>>;
export type CommitCall = (call: RunCall, saveAnswer?: () => void) => void;
const noneInUse = 'No Prompts are in use. Bind an ordinary Prompt in Pipeline to build the Outlet.';

export class JudgmentStore {
  private db: DatabaseSync;
  private candidates: CandidateStore;
  private runs: RunStore;
  private pipeline: PipelineStore;
  private pending = new Map<string, { evaluation: Promise<{ outcome: Outcome; call: RunCall }>; consumers: Set<AbortSignal | undefined> }>();
  private descriptionCheckSelection = new AbortController();

  constructor(db: DatabaseSync, candidates: CandidateStore, runs: RunStore, pipeline = new PipelineStore(db)) {
    this.db = db;
    this.candidates = candidates;
    this.runs = runs;
    this.pipeline = pipeline;
  }

  prompts(): Prompt[] {
    return (this.db.prepare('SELECT definition FROM prompts ORDER BY id').all() as { definition: string }[])
      .map(row => JSON.parse(row.definition) as Prompt);
  }

  savePrompt(draft: PromptDraft): Prompt | null {
    const row = this.db.prepare('SELECT definition FROM prompts WHERE id = ?').get(draft.id) as { definition: string } | undefined;
    const previous = row ? JSON.parse(row.definition) as Prompt : null;
    if (previous?.archived && draft.archived) return null;
    const now = new Date().toISOString();
    const content = (prompt: PromptDraft) => JSON.stringify([prompt.title.trim(), prompt.summary, prompt.context, prompt.questions]);
    const source = previous?.archived ? previous : draft;
    const saved: Prompt = {
      ...source, title: source.title.trim(), archived: draft.archived,
      enabled: false,
      created: previous?.created ?? now,
      edited: previous && content(previous) === content(source) ? previous.edited : now,
    };
    if (draft.archived) saved.archivedAt = previous?.archivedAt ?? now;
    else delete saved.archivedAt;
    this.db.prepare(`INSERT INTO prompts (id, definition) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET definition = excluded.definition`).run(saved.id, JSON.stringify(saved));
    return saved;
  }

  pipelineConfig(): PipelineSnapshot { return this.pipeline.read(); }

  pipelineEnabled(): boolean { return this.pipeline.isEnabled(); }

  savePipeline(yaml: string, bindings: unknown): { previous: PipelineSnapshot; current: PipelineSnapshot } {
    const previous = this.pipeline.read();
    const current = this.pipeline.save(yaml, bindings, this.prompts());
    if (previous.descriptionCheckPromptId !== current.descriptionCheckPromptId) {
      this.descriptionCheckSelection.abort();
      this.descriptionCheckSelection = new AbortController();
    }
    return { previous, current };
  }

  promptRole(id: number) { return this.pipeline.roleOf(id); }

  finalScorePromptId() { return this.pipeline.finalScorePromptId(); }

  finalScorePrompt() { return this.promptById(this.finalScorePromptId()); }

  descriptionCheckPromptId() { return this.pipeline.descriptionCheckPromptId(); }

  descriptionCheckSelectionSignal() { return this.descriptionCheckSelection.signal; }

  descriptionCheckPrompt() { return this.promptById(this.descriptionCheckPromptId()); }

  private promptById(id: number | null): Prompt | null {
    return id === null ? null : this.prompts().find(prompt => prompt.id === id) ?? null;
  }

  inUse() {
    const ids = new Set(this.pipeline.inUsePromptIds());
    return this.prompts().filter(prompt => ids.has(prompt.id) && !prompt.archived);
  }

  async candidate(prompts?: PromptDraft[]): Promise<CandidateDocuments> {
    const profile = () => this.candidates.inUse('profile')?.markdown ?? '';
    const preferences = () => this.candidates.inUse('preferences')?.markdown ?? '';
    return prompts ? loadCandidate(prompts, { profile: async () => profile(), preferences: async () => preferences() })
      : { profile: profile(), preferences: preferences() };
  }

  evidence(url: string) { return jobEvidenceReader(this.db)(url); }

  private answeredStatement() {
    return this.db.prepare(`SELECT outcome, evaluated_at, definition FROM judgments
      WHERE url = ? AND prompt_id = ? AND input_digest = ? AND json_extract(outcome, '$.status') = 'Answered'
      ORDER BY id DESC LIMIT 1`);
  }

  async runPreview(target: JudgmentTarget, job: JobEvidence | Describe, candidate: CandidateDocuments, jev: Jev): Promise<{ outcome: Outcome; reused: boolean }> {
    const startedAt = new Date().toISOString();
    const calls: RunCall[] = [];
    const describe: Describe = typeof job === 'function' ? job : judge => judge(job);
    const { outcome, reused } = await describe(async evidence => {
      const recorded = await this.record(target, prepareInput(target.prompt, evidence, candidate), jev);
      if (recorded.call) calls.push(recorded.call);
      return recorded;
    });
    this.runs.record({
      kind: 'preview', scope: 'One Job', startedAt, endedAt: new Date().toISOString(), jobs: 1, prompts: 1,
      promptId: target.prompt.id, promptTitle: target.prompt.title, model: calls.at(-1)?.model ?? undefined,
      answered: outcome.status === 'Answered' && !reused ? 1 : 0, reused: reused ? 1 : 0, failed: outcome.status === 'Failed' ? 1 : 0,
      unchecked: outcome.status === 'Unchecked' ? 1 : 0, invalid: outcome.status === 'Invalid' ? 1 : 0,
    }, calls);
    return { outcome, reused };
  }

  async freshOutlet(url: string, job: JobEvidence, candidate: CandidateDocuments,
    judge: (prompt: Prompt) => Promise<Outcome>): Promise<{ outlet: string } | Unanswered> {
    const upstream = this.inUse();
    if (!upstream.length) return { status: 'Not judged', reason: noneInUse };
    for (const prompt of upstream) {
      const outcome = await judge(prompt);
      if (outcome.status !== 'Answered') {
        return { status: 'Not judged', reason: `In use Prompt "${prompt.title}" is ${outcome.status}: ${outcome.reason}` };
      }
    }
    const { judgments, renderOutlet } = this.outletProjections(upstream, candidate, url)(url, job);
    return judgments.every(item => item.state === 'Answered') ? { outlet: renderOutlet() }
      : { status: 'Not judged', reason: 'In use Prompts changed while judging. Run it again.' };
  }

  previewAnswer(target: JudgmentTarget, job: JobEvidence, candidate: CandidateDocuments) {
    if (usesPill(target.prompt.context, '<Outlet>')) {
      const upstream = this.inUse();
      const { judgments, renderOutlet } = this.outletProjections(upstream, candidate, target.url)(target.url, job);
      if (!upstream.length || judgments.some(item => item.state !== 'Answered')) return null;
      job = { ...job, outlet: renderOutlet() };
    }
    const input = prepareInput(target.prompt, job, candidate);
    if ('status' in input) return null;
    return this.savedAnswer(target, input, inputDigest(target.prompt, input));
  }

  descriptionCheckJudgment(url: string, intake: JobEvidence['intake'], text: string | null): PromptJudgment | null {
    const prompt = this.descriptionCheckPrompt();
    if (!prompt || text === null) return null;
    const input = prepareDescriptionCheckInput(prompt, intake, text);
    if ('status' in input) return null;
    const answer = this.savedAnswer({ url, prompt }, input, inputDigest(prompt, input));
    if (!answer || answer.status !== 'Answered') return null;
    const { model, answers, evaluatedAt } = answer;
    return { prompt, state: 'Answered', answer: { status: 'Answered', model, answers }, evaluatedAt };
  }

  private savedAnswer({ url, prompt }: JudgmentTarget, input: JevInput, digest: string): Outcome | null {
    const row = this.answeredStatement().get(url, prompt.id, digest) as JudgmentRow | undefined;
    return row ? { ...input, ...JSON.parse(row.outcome) as SavedAnswer, evaluatedAt: row.evaluated_at } : null;
  }

  private saveAnswer({ url, prompt }: JudgmentTarget, digest: string, answer: SavedAnswer,
    inputTokens: number | null, outputTokens: number | null, evaluatedAt: string) {
    this.db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at, input_tokens, output_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(url, prompt.id, JSON.stringify(prompt), digest,
      JSON.stringify(answer), evaluatedAt, inputTokens, outputTokens);
  }

  async record(target: JudgmentTarget, input: ReturnType<typeof prepareInput>, jev: Jev,
    { commitCall, stop, beforeCall, discardOnAbort }: {
      commitCall?: CommitCall; stop?: AbortSignal; beforeCall?: () => void; discardOnAbort?: AbortSignal;
    } = {},
  ): Promise<Recorded> {
    if ('status' in input) return { outcome: input, reused: false };
    const digest = inputDigest(target.prompt, input);
    const cached = this.savedAnswer(target, input, digest);
    if (cached) return { outcome: cached, reused: true };

    const key = JSON.stringify([target.url, target.prompt.id, digest]);
    const pending = this.pending.get(key);
    if (pending) {
      pending.consumers.add(discardOnAbort);
      const { outcome, call } = await pending.evaluation;
      if (outcome.status === 'Answered') return { outcome, reused: true };
      return commitCall && !stop?.aborted ? this.record(target, input, jev, { commitCall, stop, beforeCall, discardOnAbort })
        : { outcome, reused: false, retryAfterMs: call.httpStatus === 429 ? (call.retryAfterMs ?? null) : undefined };
    }
    beforeCall?.();
    const started = Date.now();
    const consumers = new Set([discardOnAbort]);
    const evaluation = evaluate(jev, input).then((result): { outcome: Outcome; call: RunCall } => {
      const evaluatedAt = new Date().toISOString();
      const call: RunCall = {
        url: target.url, promptId: target.prompt.id, promptTitle: target.prompt.title, evaluatedAt,
        durationMs: Date.now() - started, model: 'answer' in result ? result.answer.model : JEV_MODEL, inputDigest: digest,
        httpStatus: result.httpStatus, errorKind: result.errorKind, requestBytes: result.requestBytes, retryAfterMs: result.retryAfterMs,
        inputTokens: 'answer' in result ? result.inputTokens : null, outputTokens: 'answer' in result ? result.outputTokens : null,
        outcome: 'answer' in result ? 'Answered' : result.reason,
      };
      if (!('answer' in result)) {
        if (result.httpStatus !== 429) {
          console.error(`[JEV] Evaluation failed: ${result.errorKind ?? 'configuration'}${result.httpStatus === null ? '' : ` (HTTP ${result.httpStatus})`}`);
        }
        commitCall?.(call);
        return { outcome: { status: 'Failed', reason: result.reason }, call };
      }
      const { answer, inputTokens, outputTokens } = result;
      const save = () => this.saveAnswer(target, digest, answer, inputTokens, outputTokens, evaluatedAt);
      const wanted = [...consumers].some(signal => !signal?.aborted);
      if (commitCall) commitCall(call, wanted ? save : undefined);
      else if (wanted) save();
      return { outcome: { ...input, ...answer, evaluatedAt }, call };
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, { evaluation, consumers });
    const { outcome, call } = await evaluation;
    return { outcome, call, reused: false, retryAfterMs: call.httpStatus === 429 ? (call.retryAfterMs ?? null) : undefined };
  }

  async starredBatch(jobs: string[], prompts: Prompt[], jev: Jev, { scope = 'Starred', evidence: readEvidence = jobEvidenceReader(this.db), describe }: {
    scope?: string; evidence?: (url: string) => JobEvidence | null | undefined;
    describe?: (url: string, job: JobEvidence) => Describe;
  } = {}) {
    const startedAt = new Date().toISOString();
    const calls: RunCall[] = [];
    const results: { url: string; promptId: number; outcome: Outcome; reused: boolean }[] = [];
    const upstream = this.inUse();
    const candidate = await this.candidate([...prompts, ...upstream]);
    const problems: { promptId: number; reason: string }[] = [];
    const ready = prompts.filter(prompt => {
      const [reason] = usesPill(prompt.context, '<Outlet>') && !upstream.length ? [noneInUse] : readinessIssues(prompt, candidate);
      if (reason) problems.push({ promptId: prompt.id, reason });
      return !reason;
    });
    const report = { jobs: jobs.length, prompts: prompts.length, answered: 0, reused: 0, failed: 0, skipped: 0, unchecked: 0, invalid: 0,
      failures: [] as { url: string; promptId: number; reason: string }[], problems };
    for (const url of jobs) {
      if (!ready.length) break;
      const job = readEvidence(url);
      if (!job) throw new Error(`Batch Job not found: ${url}`);
      if (describe) {
        const prompt = ready[0]!;
        const { outcome, reused } = await describe(url, job)(async evidence => {
          const recorded = await this.record({ url, prompt }, prepareInput(prompt, evidence, candidate), jev);
          if (recorded.call) calls.push(recorded.call);
          return recorded;
        });
        results.push({ url, promptId: prompt.id, outcome, reused });
        if (outcome.status === 'Answered') report[reused ? 'reused' : 'answered']++;
        else if (outcome.status === 'Not judged') report.skipped++;
        else {
          report.failed++;
          report.failures.push({ url, promptId: prompt.id, reason: 'reason' in outcome ? outcome.reason : 'Unknown failure.' });
        }
        continue;
      }
      const judged = new Map<number, Recorded>();
      const judge = async (prompt: Prompt, evidence = job) => {
        const known = judged.get(prompt.id);
        if (known) return known;
        const recorded = await this.record({ url, prompt }, prepareInput(prompt, evidence, candidate), jev);
        if (recorded.call) calls.push(recorded.call);
        judged.set(prompt.id, recorded);
        return recorded;
      };
      for (const prompt of ready) {
        let evidence = job;
        if (usesPill(prompt.context, '<Outlet>') && !job.description.state) {
          const fresh = await this.freshOutlet(url, job, candidate, async item => (await judge(item)).outcome);
          if (!('outlet' in fresh)) {
            results.push({ url, promptId: prompt.id, outcome: fresh, reused: false });
            report.failed++;
            report.failures.push({ url, promptId: prompt.id, reason: fresh.reason });
            continue;
          }
          evidence = { ...job, outlet: fresh.outlet };
        }
        const input = prepareInput(prompt, evidence, candidate);
        if ('status' in input) {
          results.push({ url, promptId: prompt.id, outcome: input, reused: false });
          if (input.status === 'Unchecked') report.unchecked++;
          else if (input.status === 'Invalid') report.invalid++;
          continue;
        }
        const { outcome, reused } = await judge(prompt, evidence);
        results.push({ url, promptId: prompt.id, outcome, reused });
        if (outcome.status === 'Answered') report[reused ? 'reused' : 'answered']++;
        else {
          report.failed++;
          report.failures.push({ url, promptId: prompt.id, reason: 'reason' in outcome ? outcome.reason : 'Unknown failure.' });
        }
      }
    }
    const singlePrompt = prompts.length === 1 ? { promptId: prompts[0]!.id, promptTitle: prompts[0]!.title } : {};
    this.runs.record({ kind: 'batch', scope, startedAt, endedAt: new Date().toISOString(), ...singlePrompt, ...report }, calls);
    return { ...report, results };
  }

  async runSingle(url: string, job: JobEvidence, mode: 'missing' | 'stale', jev: Jev) {
    const startedAt = new Date().toISOString();
    const upstream = this.inUse();
    const finalPrompt = this.finalScorePrompt();
    const candidate = await this.candidate(finalPrompt ? [...upstream, finalPrompt] : upstream);
    const initial = this.outletProjections(upstream, candidate, url)(url, job);
    const problems: { promptId: number; reason: string }[] = [];
    const calls: RunCall[] = [];
    const failures: { url: string; promptId: number; reason: string }[] = [];
    let evaluated = 0;
    let reused = 0;
    let attempted = 0;
    const run = async (prompt: Prompt, evidence: JobEvidence) => {
      const input = prepareInput(prompt, evidence, candidate);
      if ('status' in input) {
        problems.push({ promptId: prompt.id, reason: input.reason });
        return;
      }
      attempted++;
      const result = await this.record({ url, prompt }, input, jev);
      if (result.call) calls.push(result.call);
      if (result.outcome.status !== 'Answered') failures.push({ url, promptId: prompt.id, reason: result.outcome.reason });
      else if (result.reused) reused++;
      else evaluated++;
    };
    const upstreamJob = { ...job, outlet: '' };
    for (const { prompt, state } of initial.judgments) {
      if (state === (mode === 'missing' ? 'Not judged' : 'Stale')) await run(prompt, upstreamJob);
    }
    if (finalPrompt) {
      const { projectJudgment } = this.judgmentHistory([...upstream, finalPrompt], url);
      const current = this.outletProjector(upstream, candidate, projectJudgment)(url, job);
      if (current.judgments.every(item => item.answer)) {
        const evidence = { ...job, outlet: current.renderOutlet() };
        const { state } = projectJudgment(url, finalPrompt, evidence, candidate);
        if (state === 'Not judged' || state === 'Stale') await run(finalPrompt, evidence);
      }
    }
    if (attempted) this.runs.record({
      kind: 'single', scope: `Single Job (${mode})`, startedAt, endedAt: new Date().toISOString(),
      jobs: 1, prompts: attempted, answered: evaluated, reused, failed: failures.length, unchecked: 0, invalid: 0,
    }, calls);
    return { evaluated, reused, failures, problems, ...(!finalPrompt && mode === 'stale' ? { missingFinalScorePrompt: true } : {}) };
  }

  private judgmentHistory(prompts: Prompt[], onlyUrl?: string) {
    const history = new Map<string, Map<number, Map<string, HistoryRow>>>();
    const latestDates = new Map<string, string>();
    if (prompts.length) {
      const rows = this.db.prepare(`SELECT url, prompt_id, input_digest, outcome, evaluated_at, definition FROM judgments
        WHERE prompt_id IN (SELECT value FROM json_each(?)) ${onlyUrl === undefined ? '' : 'AND url = ?'} ORDER BY id DESC`);
      const ids = JSON.stringify(prompts.map(prompt => prompt.id));
      for (const row of rows.iterate(ids, ...(onlyUrl === undefined ? [] : [onlyUrl])) as Iterable<HistoryRow>) {
        let byPrompt = history.get(row.url);
        if (!byPrompt) history.set(row.url, byPrompt = new Map());
        let byDigest = byPrompt.get(row.prompt_id);
        if (!byDigest) byPrompt.set(row.prompt_id, byDigest = new Map());
        if (!byDigest.has(row.input_digest)) byDigest.set(row.input_digest, row);
        const latestDate = latestDates.get(row.url);
        if (!latestDate || row.evaluated_at > latestDate) latestDates.set(row.url, row.evaluated_at);
      }
    }

    const projectJudgment = (url: string, prompt: Prompt, job: JobEvidence, candidate: CandidateDocuments): PromptJudgment => {
      const versions = history.get(url)?.get(prompt.id);
      if (job.description.state || !versions) {
        return { prompt, state: job.description.state ?? 'Not judged', answer: null, evaluatedAt: null };
      }
      const input = prepareInput(prompt, job, candidate);
      const current = 'status' in input ? undefined : versions.get(inputDigest(prompt, input));
      const row = current ?? versions.values().next().value!;
      const answer = JSON.parse(row.outcome) as SavedAnswer;
      const judgment: PromptJudgment = { prompt, state: current ? 'Answered' : 'Stale', answer, evaluatedAt: row.evaluated_at };
      if (!current) {
        const original = JSON.parse(row.definition) as Prompt;
        const staleRatings = Object.fromEntries(original.questions.flatMap(question => {
          const raw = answer.answers[question.id];
          if (raw?.type !== 'score' || question.kind !== 'score') return [];
          const result = resolveAnswer(raw, question);
          return result.kind === 'score' ? [[question.id, result.normalized]] : [];
        }));
        if (Object.keys(staleRatings).length) judgment.staleRatings = staleRatings;
      }
      return judgment;
    };
    return { projectJudgment, latestDates };
  }

  outletProjections(prompts: Prompt[], candidate: CandidateDocuments, onlyUrl?: string): (url: string, job: JobEvidence) => OutletProjection {
    return this.outletProjector(prompts, candidate, this.judgmentHistory(prompts, onlyUrl).projectJudgment);
  }

  private outletProjector(prompts: Prompt[], candidate: CandidateDocuments, projectJudgment: ReturnType<JudgmentStore['judgmentHistory']>['projectJudgment']) {
    return (url: string, job: JobEvidence): OutletProjection => {
      const upstreamJob = { ...job, outlet: '' };
      const judgments = prompts.map(prompt => projectJudgment(url, prompt, upstreamJob, candidate));
      return { judgments, renderOutlet: () => renderOutlet(judgments) };
    };
  }

  private async judgmentProjections(includeRatings: boolean, onlyUrl?: string) {
    const upstream = this.inUse();
    const finalPrompt = includeRatings ? this.finalScorePrompt() : null;
    const prompts = finalPrompt ? [...upstream, finalPrompt] : upstream;
    const candidate = await this.candidate(prompts);
    const { projectJudgment, latestDates } = this.judgmentHistory(prompts, onlyUrl);
    const projectOutlet = this.outletProjector(upstream, candidate, projectJudgment);
    const attemptRows = this.db.prepare(`SELECT attempts.url, attempts.intake_revision AS intakeRevision, jobs.intake_revision AS currentRevision,
      attempts.required_steps AS requiredSteps, attempts.outcomes, attempts.stopped
      FROM pipeline_attempts attempts JOIN jobs ON jobs.url = attempts.url`).all() as { url: string; intakeRevision: number; currentRevision: number; requiredSteps: string; outcomes: string; stopped: number }[];
    const attempts = new Map(attemptRows.map(row => [row.url, {
      requiredSteps: JSON.parse(row.requiredSteps) as string[],
      outcomes: JSON.parse(row.outcomes) as Record<string, { status: string }>,
      stopped: row.stopped === 1,
      fresh: row.intakeRevision === row.currentRevision,
    }]));
    const project = (url: string, job: JobEvidence, includeAnswers: boolean) => {
      const outlet = projectOutlet(url, job);
      const { judgments: inUse } = outlet;
      const attempt = attempts.get(url);
      const incomplete = inUse.some(item => !item.answer) || (job.description.state === null && !!attempt?.fresh
        && attempt.requiredSteps.some(id => attempt.outcomes[id]?.status !== 'finished'));
      const dealBreaker = inUse.some(({ prompt, answer }) => answer && prompt.questions.some(question => isDealBreaker(question, answer.answers[question.id])));
      const final = finalPrompt ? projectJudgment(url, finalPrompt, { ...job, outlet: outlet.renderOutlet() }, candidate) : null;
      if (final) final.finalScore = true;
      const finalStepId = attempt?.requiredSteps.at(-1);
      const finalProduced = !attempt || (attempt.fresh && attempt.outcomes[finalStepId ?? '']?.status === 'finished');
      const ratings = !includeRatings || !finalProduced ? [] : (final?.answer ? [final] : inUse).flatMap(judgment => judgment.prompt.questions.flatMap(question => {
        if (question.kind !== 'score') return [];
        const resolved = resolveJudgmentAnswer(judgment, question)?.result;
        return resolved?.kind === 'score' && resolved.normalized !== null ? [resolved.normalized] : [];
      }));
      const rawScore = ratings.length ? 100 * ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length : null;
      const finalScoreStale = final?.answer ? final.state === 'Stale' : inUse.some(item => item.answer !== null);
      const projected = final ? [...inUse, final] : inUse;
      const judgments: CompactJudgment[] = includeAnswers ? projected.map(({ prompt, ...judgment }) => ({ ...judgment, promptId: prompt.id })) : [];
      const triage = {
        state: job.description.state, incomplete, finalScore: rawScore === null ? null : Math.round(rawScore),
        finalScoreStale, lastJudged: latestDates.get(url) ?? null, stopped: attempt?.stopped ?? false,
      };
      return { triage, judgments, dealBreaker, rawScore, hasStale: finalScoreStale || inUse.some(item => item.state === 'Stale'),
        hasAnswers: inUse.some(item => item.answer !== null) };
    };
    return { prompts, candidate, project };
  }

  async triageProjections(includeRatings: boolean, onlyUrl?: string) {
    const { prompts, project } = await this.judgmentProjections(includeRatings, onlyUrl);
    const evidence = new Map<string, JobEvidence>();
    const rows = this.db.prepare(`SELECT jobs.url, ${descriptionColumns} FROM jobs
      LEFT JOIN job_pages ON job_pages.url = jobs.url ${onlyUrl === undefined ? '' : 'WHERE jobs.url = ?'}`);
    for (const { url, ...row } of rows.iterate(...(onlyUrl === undefined ? [] : [onlyUrl])) as Iterable<{ url: string } & Parameters<typeof jobEvidence>[0]>) {
      evidence.set(url, jobEvidence(row));
    }
    return {
      prompts,
      forJob: (url: string, includeAnswers = false) =>
        project(url, evidence.get(url) ?? { description: { state: 'Unchecked', text: null }, intake: null }, includeAnswers),
    };
  }
}
