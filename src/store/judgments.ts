import type { DatabaseSync } from 'node:sqlite';
import type { CandidateStore } from './candidate.ts';
import type { RunCall, RunStore } from './runs.ts';
import { descriptionColumns, jobEvidence, jobEvidenceReader } from './description.ts';
import { evaluate, type Outcome, type RateLimited, type SavedAnswer } from '../judgment/evaluate.ts';
import { JevCooldown, type JevWait } from '../judgment/cooldown.ts';
import { answerSortFacts, captureInputIdentities, inputDigest, loadCandidate, prepareInput, readinessIssues, sha256, uniquePromptDigest, type CandidateDocuments, type CapturedInputIdentities, type JobEvidence, type Unanswered } from '../judgment/inputs.ts';
import { renderJobMetadata } from '../judgment/job-metadata.ts';
import { pillsIn, usesPill } from '../judgment/pills.ts';
import { JEV_MODEL, type Jev, type JevErrorKind, type JevInput } from '../judgment/jev.ts';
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
  lastFailure?: JevFailure;
};
export type JevFailure = { failedAt: string; errorKind: JevErrorKind; httpStatus: number | null; reason: string };
export type OutletProjection = { judgments: PromptJudgment[]; renderOutlet: () => string };
type JudgmentRow = { outcome: string; evaluated_at: string; definition: string };
type HistoryRow = JudgmentRow & { url: string; prompt_id: number; input_digest: string };
export type CompactJudgment = Omit<PromptJudgment, 'prompt'> & { promptId: number };
type JudgmentTarget = { url: string; prompt: PromptDraft };
type Recorded = { outcome: Outcome; reused: boolean; call?: RunCall; lastFailure?: JevFailure };
export type Describe = (judge: (job: JobEvidence) => Promise<Recorded>) => Promise<Recorded>;
const rateLimited = (wait: JevWait): RateLimited => ({ status: 'Rate limited', reason: 'JEV rate limited.', ...wait });
const storedFailureReason = (reason: string) => {
  const clean = reason.replace(/\s+/g, ' ').trim();
  return clean.length > 0 && clean.length <= 200 && !/\b(bearer|api[_-]?key|authorization)\b/i.test(clean)
    ? clean : 'JEV could not judge this input.';
};
export type CommitCall = (call: RunCall, saveAnswer?: () => void) => void;
export type ScoringCapture = { identities: CapturedInputIdentities; baseJudgmentId?: number | null };
const noneInUse = 'No Prompts are in use. Bind an ordinary Prompt in Pipeline to build the Outlet.';

export class JudgmentStore {
  private db: DatabaseSync;
  private candidates: CandidateStore;
  private runs: RunStore;
  private pipeline: PipelineStore;
  private pending = new Map<string, { evaluation: Promise<Recorded>; consumers: Set<AbortSignal | undefined> }>();
  private descriptionCheckSelection = new AbortController();
  private pipelineWatchers = new Set<() => void>();
  readonly jevCooldown: JevCooldown;

  constructor(db: DatabaseSync, candidates: CandidateStore, runs: RunStore, pipeline = new PipelineStore(db),
    jevCooldown = new JevCooldown(),
  ) {
    this.db = db;
    this.candidates = candidates;
    this.runs = runs;
    this.pipeline = pipeline;
    this.jevCooldown = jevCooldown;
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
    for (const watcher of this.pipelineWatchers) watcher();
    return { previous, current };
  }

  onPipelineChange(listener: () => void) {
    this.pipelineWatchers.add(listener);
    return () => { this.pipelineWatchers.delete(listener); };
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

  latestJudgmentId(url: string, promptId: number): number | null {
    const row = this.db.prepare('SELECT MAX(id) AS id FROM judgments WHERE url = ? AND prompt_id = ?').get(url, promptId) as { id: number | null };
    return row.id;
  }

  async runPreview(target: JudgmentTarget, job: JobEvidence | Describe, candidate: CandidateDocuments, jev: Jev,
    { replace = false }: { replace?: boolean } = {},
  ) {
    const startedAt = new Date().toISOString();
    const calls: RunCall[] = [];
    const describe: Describe = typeof job === 'function' ? job : judge => judge(job);
    const baseJudgmentId = replace ? this.latestJudgmentId(target.url, target.prompt.id) : undefined;
    const recorded = await describe(async evidence => {
      const scoring = replace ? { identities: captureInputIdentities(target.prompt, evidence, candidate), baseJudgmentId } : undefined;
      const result = await this.record(target, prepareInput(target.prompt, evidence, candidate), jev, { scoring });
      if (result.call) calls.push(result.call);
      return result;
    });
    const { outcome, reused } = recorded;
    this.runs.record({
      kind: 'preview', scope: 'One Job', startedAt, endedAt: new Date().toISOString(), jobs: 1, prompts: 1,
      promptId: target.prompt.id, promptTitle: target.prompt.title, model: calls.at(-1)?.model ?? undefined,
      answered: outcome.status === 'Answered' && !reused ? 1 : 0, reused: reused ? 1 : 0, failed: outcome.status === 'Failed' ? 1 : 0,
      unchecked: outcome.status === 'Unchecked' ? 1 : 0, invalid: outcome.status === 'Invalid' ? 1 : 0,
    }, calls);
    return { outcome, reused, ...(recorded.lastFailure ? { lastFailure: recorded.lastFailure } : {}) };
  }

  async freshOutlet(url: string, job: JobEvidence, candidate: CandidateDocuments,
    judge: (prompt: Prompt) => Promise<Outcome>): Promise<{ outlet: string } | Unanswered | RateLimited> {
    const upstream = this.inUse();
    if (!upstream.length) return { status: 'Not judged', reason: noneInUse };
    for (const prompt of upstream) {
      const outcome = await judge(prompt);
      if (outcome.status === 'Rate limited') return outcome;
      if (outcome.status !== 'Answered') {
        return { status: 'Not judged', reason: `In use Prompt "${prompt.title}" is ${outcome.status}: ${outcome.reason}` };
      }
    }
    const { judgments, renderOutlet } = this.outletProjections(upstream, candidate, url)(url, job);
    return judgments.every(item => item.state === 'Answered') ? { outlet: renderOutlet() }
      : { status: 'Not judged', reason: 'In use Prompts changed while judging. Run it again.' };
  }

  previewAnswer(target: JudgmentTarget, job: JobEvidence, candidate: CandidateDocuments) {
    const empty = { outcome: null, lastFailure: null };
    if (usesPill(target.prompt.context, '<Outlet>')) {
      const upstream = this.inUse();
      const { judgments, renderOutlet } = this.outletProjections(upstream, candidate, target.url)(target.url, job);
      if (!upstream.length || judgments.some(item => item.state !== 'Answered')) return empty;
      job = { ...job, outlet: renderOutlet() };
    }
    const input = prepareInput(target.prompt, job, candidate);
    if ('status' in input) return empty;
    const digest = inputDigest(target.prompt, input);
    return { outcome: this.savedAnswer(target, input, digest), lastFailure: this.readFailure(target.url, target.prompt.id, digest) };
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

  descriptionCheckFailure(url: string, intake: JobEvidence['intake'], text: string | null): JevFailure | null {
    const prompt = this.descriptionCheckPrompt();
    if (!prompt || text === null) return null;
    const input = prepareDescriptionCheckInput(prompt, intake, text);
    return 'status' in input ? null : this.readFailure(url, prompt.id, inputDigest(prompt, input));
  }

  private readFailure(url: string, promptId: number, digest: string): JevFailure | null {
    const row = this.db.prepare(`SELECT failed_at, error_kind, http_status, reason FROM jev_failures
      WHERE url = ? AND prompt_id = ? AND input_digest = ?`).get(url, promptId, digest) as
      { failed_at: string; error_kind: JevErrorKind; http_status: number | null; reason: string } | undefined;
    return row ? { failedAt: row.failed_at, errorKind: row.error_kind, httpStatus: row.http_status, reason: row.reason } : null;
  }

  private savedAnswer({ url, prompt }: JudgmentTarget, input: JevInput, digest: string): Outcome | null {
    const row = this.answeredStatement().get(url, prompt.id, digest) as JudgmentRow | undefined;
    return row ? { ...input, ...JSON.parse(row.outcome) as SavedAnswer, evaluatedAt: row.evaluated_at } : null;
  }

  private currentApplicability(url: string, promptId: number) {
    const promptRow = this.db.prepare('SELECT definition FROM prompts WHERE id = ?').get(promptId) as { definition: string } | undefined;
    if (!promptRow) return null;
    const prompt = JSON.parse(promptRow.definition) as Prompt;
    if (prompt.archived) return null;
    const used = pillsIn(prompt.context);
    const candidate: CandidateDocuments = {
      profile: used.has('<Profile>') ? this.candidates.inUse('profile')?.markdown ?? '' : '',
      preferences: used.has('<CandidatePreferences>') ? this.candidates.inUse('preferences')?.markdown ?? '' : '',
    };
    if (readinessIssues(prompt, candidate).length) return null;
    const job = this.evidence(url);
    if (!job || job.description.text === null) return null;
    let outlet: string | undefined;
    if (used.has('<Outlet>')) {
      const upstream = this.inUse();
      if (!upstream.length) return null;
      const upstreamCandidate: CandidateDocuments = {
        profile: upstream.some(item => usesPill(item.context, '<Profile>')) ? this.candidates.inUse('profile')?.markdown ?? '' : '',
        preferences: upstream.some(item => usesPill(item.context, '<CandidatePreferences>')) ? this.candidates.inUse('preferences')?.markdown ?? '' : '',
      };
      const projection = this.outletProjections(upstream, upstreamCandidate, url)(url, job);
      if (projection.judgments.some(item => !item.answer)) return null;
      outlet = projection.renderOutlet();
    }
    const prepared = prepareInput(prompt, outlet === undefined ? job : { ...job, outlet }, candidate);
    return {
      uniquePromptDigest: uniquePromptDigest(prompt, candidate),
      descriptionDigest: used.has('<Job>') ? sha256(job.description.text) : null,
      jobMetadataDigest: used.has('<JobMetadata>') ? sha256(renderJobMetadata(job.intake)) : null,
      outletDigest: used.has('<Outlet>') ? sha256(outlet ?? '') : null,
      usesJob: used.has('<Job>'),
      usesMetadata: used.has('<JobMetadata>'),
      usesOutlet: used.has('<Outlet>'),
      inputDigest: 'status' in prepared ? null : inputDigest(prompt, prepared),
    };
  }

  private shouldSaveScoring(url: string, promptId: number, digest: string, scoring: ScoringCapture, baseJudgmentId: number | null) {
    type FactRow = {
      judgment_id: number; input_digest: string; unique_prompt_digest: string | null;
      description_digest: string | null; job_metadata_digest: string | null; outlet_digest: string | null;
    };
    const existing = this.db.prepare(`SELECT judgment_id, input_digest, unique_prompt_digest, description_digest, job_metadata_digest, outlet_digest
      FROM judgment_facts WHERE url = ? AND prompt_id = ?`).get(url, promptId) as FactRow | undefined;
    const latestId = this.latestJudgmentId(url, promptId);
    const current = this.currentApplicability(url, promptId);
    const matches = (facts: { uniquePromptDigest: string | null; descriptionDigest: string | null; jobMetadataDigest: string | null; outletDigest: string | null }) =>
      !!current
      && facts.uniquePromptDigest === current.uniquePromptDigest
      && (!current.usesJob || facts.descriptionDigest === current.descriptionDigest)
      && (!current.usesMetadata || facts.jobMetadataDigest === current.jobMetadataDigest)
      && (!current.usesOutlet || facts.outletDigest === current.outletDigest);
    const incomingApplicable = matches(scoring.identities);
    const existingApplicable = existing
      ? matches({
        uniquePromptDigest: existing.unique_prompt_digest,
        descriptionDigest: existing.description_digest,
        jobMetadataDigest: existing.job_metadata_digest,
        outletDigest: existing.outlet_digest,
      })
      : latestId !== null && current?.inputDigest !== null && current !== null
        && this.db.prepare('SELECT 1 FROM judgments WHERE id = ? AND input_digest = ?').get(latestId, current.inputDigest) !== undefined;
    const existingChanged = latestId !== null && latestId !== baseJudgmentId;
    if (!incomingApplicable && (existingApplicable || existingChanged)) return false;
    if (existing && existing.input_digest === digest) return false;
    return true;
  }

  private saveAnswer({ url, prompt }: JudgmentTarget, digest: string, answer: SavedAnswer,
    inputTokens: number | null, outputTokens: number | null, evaluatedAt: string, scoring?: ScoringCapture) {
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at, input_tokens, output_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(url, prompt.id, JSON.stringify(prompt), digest,
      JSON.stringify(answer), evaluatedAt, inputTokens, outputTokens);
    if (!scoring) return;
    const judgmentId = Number(lastInsertRowid);
    const { noulProbabilities, normalizedRatings } = answerSortFacts(prompt, answer);
    this.db.prepare(`INSERT INTO judgment_facts (
        url, prompt_id, judgment_id, input_digest, unique_prompt_digest,
        description_digest, job_metadata_digest, outlet_digest, evaluated_at,
        noul_probabilities, normalized_ratings
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (url, prompt_id) DO UPDATE SET
        judgment_id = excluded.judgment_id,
        input_digest = excluded.input_digest,
        unique_prompt_digest = excluded.unique_prompt_digest,
        description_digest = excluded.description_digest,
        job_metadata_digest = excluded.job_metadata_digest,
        outlet_digest = excluded.outlet_digest,
        evaluated_at = excluded.evaluated_at,
        noul_probabilities = excluded.noul_probabilities,
        normalized_ratings = excluded.normalized_ratings`)
      .run(
        url, prompt.id, judgmentId, digest, scoring.identities.uniquePromptDigest,
        scoring.identities.descriptionDigest, scoring.identities.jobMetadataDigest, scoring.identities.outletDigest,
        evaluatedAt,
        noulProbabilities ? JSON.stringify(noulProbabilities) : null,
        normalizedRatings ? JSON.stringify(normalizedRatings) : null,
      );
    this.db.prepare('DELETE FROM judgments WHERE url = ? AND prompt_id = ? AND id != ?').run(url, prompt.id, judgmentId);
  }

  async record(target: JudgmentTarget, input: ReturnType<typeof prepareInput>, jev: Jev,
    { commitCall, stop, beforeCall, discardOnAbort, throttleScope, scoring }: {
      commitCall?: CommitCall; stop?: AbortSignal; beforeCall?: () => void; discardOnAbort?: AbortSignal; throttleScope?: string;
      scoring?: ScoringCapture;
    } = {},
  ): Promise<Recorded> {
    if ('status' in input) return { outcome: input, reused: false };
    const digest = inputDigest(target.prompt, input);
    const cached = this.savedAnswer(target, input, digest);
    if (cached) return { outcome: cached, reused: true };

    if (stop?.aborted || discardOnAbort?.aborted) return { outcome: { status: 'Not judged', reason: 'JEV call cancelled.' }, reused: false };

    const key = JSON.stringify([target.url, target.prompt.id, digest, Boolean(scoring)]);
    const pending = this.pending.get(key);
    if (pending) {
      pending.consumers.add(discardOnAbort);
      const joined = await pending.evaluation;
      if (joined.outcome.status === 'Answered') return { outcome: joined.outcome, reused: true };
      return commitCall && joined.call && joined.outcome.status !== 'Rate limited' && !stop?.aborted
        ? this.record(target, input, jev, { commitCall, stop, beforeCall, discardOnAbort, throttleScope, scoring })
        : { outcome: joined.outcome, reused: false, ...(joined.lastFailure ? { lastFailure: joined.lastFailure } : {}) };
    }
    const blocked = this.jevCooldown.blocked();
    if (blocked) return { outcome: rateLimited(blocked), reused: false };
    beforeCall?.();
    if (stop?.aborted || discardOnAbort?.aborted) return { outcome: { status: 'Not judged', reason: 'JEV call cancelled.' }, reused: false };
    const receipt = this.jevCooldown.admit();
    if (typeof receipt !== 'function') return { outcome: rateLimited(receipt), reused: false };
    const started = this.jevCooldown.now();
    const baseJudgmentId = scoring ? (scoring.baseJudgmentId !== undefined ? scoring.baseJudgmentId : this.latestJudgmentId(target.url, target.prompt.id)) : null;
    const consumers = new Set([discardOnAbort]);
    const evaluation = evaluate(jev, input).then((result): Recorded => {
      const ended = this.jevCooldown.now();
      const evaluatedAt = new Date(ended).toISOString();
      const answered = 'answer' in result;
      const cancelled = !!stop?.aborted || ![...consumers].some(signal => !signal?.aborted);
      const wait = receipt({ ...result, answered, cancelled });
      const call: RunCall = {
        url: target.url, promptId: target.prompt.id, promptTitle: target.prompt.title, evaluatedAt,
        durationMs: Math.max(0, ended - started), model: answered ? result.answer.model : JEV_MODEL, inputDigest: digest,
        httpStatus: result.httpStatus, errorKind: result.errorKind, requestBytes: result.requestBytes, retryAfterMs: result.retryAfterMs,
        inputTokens: 'answer' in result ? result.inputTokens : null, outputTokens: 'answer' in result ? result.outputTokens : null,
        outcome: 'answer' in result ? 'Answered' : result.reason,
      };
      if (!('answer' in result)) {
        if (result.httpStatus === 429) {
          if (commitCall) commitCall(call);
          else if (throttleScope) this.runs.record({
            kind: 'single', scope: throttleScope, startedAt: new Date(started).toISOString(), endedAt: evaluatedAt, jobs: 1, prompts: 1,
            promptId: target.prompt.id, promptTitle: target.prompt.title, answered: 0, reused: 0, failed: 0, unchecked: 0, invalid: 0,
          }, [call]);
          return { outcome: rateLimited(wait!), call, reused: false };
        }
        console.error(`[JEV] Evaluation failed: ${result.errorKind ?? 'configuration'}${result.httpStatus === null ? '' : ` (HTTP ${result.httpStatus})`}`);
        const reason = storedFailureReason(result.reason);
        let lastFailure: JevFailure | undefined;
        if (result.errorKind && !cancelled) {
          lastFailure = { failedAt: evaluatedAt, errorKind: result.errorKind, httpStatus: result.httpStatus, reason };
          this.db.prepare(`INSERT INTO jev_failures (url, prompt_id, input_digest, failed_at, error_kind, http_status, reason)
            VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (url, prompt_id, input_digest) DO UPDATE SET
            failed_at = excluded.failed_at, error_kind = excluded.error_kind, http_status = excluded.http_status, reason = excluded.reason`)
            .run(target.url, target.prompt.id, digest, evaluatedAt, result.errorKind, result.httpStatus, reason);
        }
        commitCall?.(call);
        return { outcome: { status: 'Failed', reason }, call, reused: false, ...(lastFailure ? { lastFailure } : {}) };
      }
      const { answer, inputTokens, outputTokens } = result;
      const save = () => {
        if (scoring && !this.shouldSaveScoring(target.url, target.prompt.id, digest, scoring, baseJudgmentId)) return;
        this.saveAnswer(target, digest, answer, inputTokens, outputTokens, evaluatedAt, scoring);
        this.db.prepare('DELETE FROM jev_failures WHERE url = ? AND prompt_id = ? AND input_digest = ?').run(target.url, target.prompt.id, digest);
      };
      const wanted = [...consumers].some(signal => !signal?.aborted);
      if (commitCall) commitCall(call, wanted ? save : undefined);
      else if (wanted) {
        this.db.exec('BEGIN IMMEDIATE');
        try { save(); this.db.exec('COMMIT'); }
        catch (error) { this.db.exec('ROLLBACK'); throw error; }
      }
      return { outcome: { ...input, ...answer, evaluatedAt }, call, reused: false };
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, { evaluation, consumers });
    return evaluation;
  }

  async starredBatch(jobs: string[], prompts: Prompt[], jev: Jev, { scope = 'Starred', evidence: readEvidence = jobEvidenceReader(this.db), describe, replace = false }: {
    scope?: string; evidence?: (url: string) => JobEvidence | null | undefined;
    describe?: (url: string, job: JobEvidence) => Describe;
    replace?: boolean;
  } = {}) {
    const startedAt = new Date().toISOString();
    const calls: RunCall[] = [];
    const results: { url: string; promptId: number; outcome: Outcome; reused: boolean; lastFailure?: JevFailure }[] = [];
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
    let rateLimit: RateLimited | undefined;
    const noteLimit = (url: string, promptId: number, outcome: RateLimited, callsBefore: number) => {
      rateLimit = outcome;
      if (calls.length > callsBefore && calls.at(-1)?.httpStatus === 429) results.push({ url, promptId, outcome, reused: false });
    };
    batch: for (const url of jobs) {
      if (!ready.length) break;
      const job = readEvidence(url);
      if (!job) throw new Error(`Batch Job not found: ${url}`);
      if (describe) {
        const prompt = ready[0]!;
        const callsBefore = calls.length;
        const recorded = await describe(url, job)(async evidence => {
          const result = await this.record({ url, prompt }, prepareInput(prompt, evidence, candidate), jev);
          if (result.call) calls.push(result.call);
          return result;
        });
        const { outcome, reused } = recorded;
        if (outcome.status === 'Rate limited') { noteLimit(url, prompt.id, outcome, callsBefore); break; }
        results.push({ url, promptId: prompt.id, outcome, reused, ...(recorded.lastFailure ? { lastFailure: recorded.lastFailure } : {}) });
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
        const scoring = replace ? { identities: captureInputIdentities(prompt, evidence, candidate) } : undefined;
        const recorded = await this.record({ url, prompt }, prepareInput(prompt, evidence, candidate), jev, { scoring });
        if (recorded.call) calls.push(recorded.call);
        judged.set(prompt.id, recorded);
        return recorded;
      };
      for (const prompt of ready) {
        const callsBefore = calls.length;
        let evidence = job;
        if (usesPill(prompt.context, '<Outlet>') && !job.description.state) {
          const fresh = await this.freshOutlet(url, job, candidate, async item => (await judge(item)).outcome);
          if (!('outlet' in fresh)) {
            if (fresh.status === 'Rate limited') { noteLimit(url, prompt.id, fresh, callsBefore); break batch; }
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
        const recorded = await judge(prompt, evidence);
        const { outcome, reused } = recorded;
        if (outcome.status === 'Rate limited') { noteLimit(url, prompt.id, outcome, callsBefore); break batch; }
        results.push({ url, promptId: prompt.id, outcome, reused, ...(recorded.lastFailure ? { lastFailure: recorded.lastFailure } : {}) });
        if (outcome.status === 'Answered') report[reused ? 'reused' : 'answered']++;
        else {
          report.failed++;
          report.failures.push({ url, promptId: prompt.id, reason: 'reason' in outcome ? outcome.reason : 'Unknown failure.' });
        }
      }
    }
    const singlePrompt = prompts.length === 1 ? { promptId: prompts[0]!.id, promptTitle: prompts[0]!.title } : {};
    this.runs.record({ kind: 'batch', scope, startedAt, endedAt: new Date().toISOString(), ...singlePrompt, ...report }, calls);
    return { ...report, results, ...(rateLimit ? { rateLimit, unattempted: jobs.length * ready.length - results.length } : {}) };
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
      const scoring = { identities: captureInputIdentities(prompt, evidence, candidate) };
      const result = await this.record({ url, prompt }, input, jev, { scoring });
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

  judgmentHistory(prompts: Prompt[], onlyUrl?: string) {
    const history = new Map<string, Map<number, Map<string, HistoryRow>>>();
    const latestDates = new Map<string, string>();
    const failures = new Map<string, JevFailure>();
    if (prompts.length) {
      const ids = JSON.stringify(prompts.map(prompt => prompt.id));
      const scope = onlyUrl === undefined ? '' : 'AND url = ?';
      const params = onlyUrl === undefined ? [ids] : [ids, onlyUrl];
      const rows = this.db.prepare(`SELECT url, prompt_id, input_digest, outcome, evaluated_at, definition FROM judgments
        WHERE prompt_id IN (SELECT value FROM json_each(?)) AND json_extract(outcome, '$.status') = 'Answered' ${scope} ORDER BY id DESC`);
      for (const row of rows.iterate(...params) as Iterable<HistoryRow>) {
        let byPrompt = history.get(row.url);
        if (!byPrompt) history.set(row.url, byPrompt = new Map());
        let byDigest = byPrompt.get(row.prompt_id);
        if (!byDigest) byPrompt.set(row.prompt_id, byDigest = new Map());
        if (!byDigest.has(row.input_digest)) byDigest.set(row.input_digest, row);
        const latestDate = latestDates.get(row.url);
        if (!latestDate || row.evaluated_at > latestDate) latestDates.set(row.url, row.evaluated_at);
      }
      const failRows = this.db.prepare(`SELECT url, prompt_id, input_digest, failed_at, error_kind, http_status, reason FROM jev_failures
        WHERE prompt_id IN (SELECT value FROM json_each(?)) ${scope}`);
      for (const row of failRows.iterate(...params) as Iterable<{ url: string; prompt_id: number; input_digest: string; failed_at: string; error_kind: JevErrorKind; http_status: number | null; reason: string }>) {
        failures.set(`${row.url}\0${row.prompt_id}\0${row.input_digest}`, {
          failedAt: row.failed_at, errorKind: row.error_kind, httpStatus: row.http_status, reason: row.reason,
        });
      }
    }

    const project = (url: string, prompt: Prompt, job: JobEvidence, candidate: CandidateDocuments) => {
      const input = job.description.state ? null : prepareInput(prompt, job, candidate);
      const digest = input && !('status' in input) ? inputDigest(prompt, input) : null;
      const lastFailure = digest ? failures.get(`${url}\0${prompt.id}\0${digest}`) : undefined;
      const withFailure = (judgment: PromptJudgment): PromptJudgment => lastFailure ? { ...judgment, lastFailure } : judgment;
      const versions = history.get(url)?.get(prompt.id);
      const newest = versions?.values().next().value;
      if (job.description.state || !newest) {
        return {
          judgment: withFailure({ prompt, state: job.description.state ?? 'Not judged', answer: null, evaluatedAt: null }),
          newerVersion: false,
        };
      }
      const current = digest ? versions?.get(digest) : undefined;
      const row = current ?? newest;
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
      return { judgment: withFailure(judgment), newerVersion: row !== newest };
    };
    return {
      project, latestDates,
      projectJudgment: (...args: Parameters<typeof project>) => project(...args).judgment,
      hasAnswer: (url: string, promptId: number, digest: string) => history.get(url)?.get(promptId)?.has(digest) ?? false,
    };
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
