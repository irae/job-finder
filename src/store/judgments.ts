import type { DatabaseSync } from 'node:sqlite';
import type { ProfileStore } from './profile.ts';
import type { RunCall, RunStore } from './runs.ts';
import { jobDescription, jobDescriptionReader, type JobDescription } from './description.ts';
import { evaluate, inputDigest, prepare, type Outcome, type SavedAnswer } from '../judgment/evaluate.ts';
import { JEV_MODEL, type Jev, type JevInput } from '../judgment/jev.ts';
import { isDealBreaker, promptIssue, resolveAnswer, type Prompt, type PromptDraft } from '../judgment/prompt.ts';

export type JobState = 'Not fetched' | 'Invalid' | 'Answered' | 'Stale' | 'Not judged';
export type PromptJudgment = {
  prompt: Prompt;
  state: JobState;
  answer: SavedAnswer | null;
  evaluatedAt: string | null;
  staleRatings?: Record<number, number | null>;
};
type JudgmentRow = { outcome: string; evaluated_at: string; definition: string };
type HistoryRow = JudgmentRow & { url: string; prompt_id: number; input_digest: string };
export type CompactJudgment = Omit<PromptJudgment, 'prompt'> & { promptId: number };
type JudgmentTarget = { url: string; prompt: PromptDraft };
type Recorded = { outcome: Outcome; reused: boolean; call?: RunCall };
type CommitCall = (call: RunCall, saveAnswer?: () => void) => void;

export class JudgmentStore {
  private db: DatabaseSync;
  private profiles: ProfileStore;
  private runs: RunStore;
  private pending = new Map<string, Promise<{ outcome: Outcome; call: RunCall }>>();

  constructor(db: DatabaseSync, profiles: ProfileStore, runs: RunStore) {
    this.db = db;
    this.profiles = profiles;
    this.runs = runs;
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
      enabled: !draft.archived && !previous?.archived && draft.enabled,
      created: previous?.created ?? now,
      edited: previous && content(previous) === content(source) ? previous.edited : now,
    };
    if (draft.archived) saved.archivedAt = previous?.archivedAt ?? now;
    else delete saved.archivedAt;
    this.db.prepare(`INSERT INTO prompts (id, definition) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET definition = excluded.definition`).run(saved.id, JSON.stringify(saved));
    return saved;
  }

  inUse() { return this.prompts().filter(prompt => prompt.enabled && !prompt.archived); }

  profile(prompts: PromptDraft[]) {
    if (!prompts.some(prompt => prompt.context.includes('<Profile>'))) return '';
    return this.profiles.selected()?.content ?? '';
  }

  description(url: string) { return jobDescriptionReader(this.db)(url); }

  private answeredStatement() {
    return this.db.prepare(`SELECT outcome, evaluated_at, definition FROM judgments
      WHERE url = ? AND prompt_id = ? AND input_digest = ? AND json_extract(outcome, '$.status') = 'Answered'
      ORDER BY id DESC LIMIT 1`);
  }

  async runPreview(target: JudgmentTarget, description: JobDescription, jev: Jev): Promise<{ outcome: Outcome; reused: boolean }> {
    const startedAt = new Date().toISOString();
    const input = prepare(target.prompt, description, this.profile([target.prompt]));
    const { outcome, reused, call } = await this.record(target, input, jev);
    this.runs.record({
      kind: 'preview', scope: 'One Job', startedAt, endedAt: new Date().toISOString(), jobs: 1, prompts: 1,
      promptId: target.prompt.id, promptTitle: target.prompt.title, model: call?.model ?? undefined,
      answered: outcome.status === 'Answered' && !reused ? 1 : 0, reused: reused ? 1 : 0, failed: outcome.status === 'Failed' ? 1 : 0,
      notFetched: outcome.status === 'Not fetched' ? 1 : 0, invalid: outcome.status === 'Invalid' ? 1 : 0,
    }, call ? [call] : []);
    return { outcome, reused };
  }

  previewAnswer(target: JudgmentTarget, description: JobDescription) {
    const input = prepare(target.prompt, description, this.profile([target.prompt]));
    if ('status' in input) return null;
    return this.savedAnswer(target, input, inputDigest(target.prompt, input));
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

  async record(target: JudgmentTarget, input: ReturnType<typeof prepare>, jev: Jev,
    { commitCall, stop, beforeCall }: { commitCall?: CommitCall; stop?: AbortSignal; beforeCall?: () => void } = {},
  ): Promise<Recorded> {
    if ('status' in input) return { outcome: input, reused: false };
    const digest = inputDigest(target.prompt, input);
    const cached = this.savedAnswer(target, input, digest);
    if (cached) return { outcome: cached, reused: true };

    const key = JSON.stringify([target.url, target.prompt.id, digest]);
    const pending = this.pending.get(key);
    if (pending) {
      const { outcome } = await pending;
      if (outcome.status === 'Answered') return { outcome, reused: true };
      return commitCall && !stop?.aborted ? this.record(target, input, jev, { commitCall, stop, beforeCall }) : { outcome, reused: false };
    }
    beforeCall?.();
    const started = Date.now();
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
        console.error(`JEV call failed for ${target.url} with Prompt ${target.prompt.id}: ${result.reason}`);
        commitCall?.(call);
        return { outcome: { status: 'Failed', reason: result.reason }, call };
      }
      const { answer, inputTokens, outputTokens } = result;
      const save = () => this.saveAnswer(target, digest, answer, inputTokens, outputTokens, evaluatedAt);
      if (commitCall) commitCall(call, save);
      else save();
      return { outcome: { ...input, ...answer, evaluatedAt }, call };
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, evaluation);
    return { ...await evaluation, reused: false };
  }

  async starredBatch(jobs: string[], prompts: Prompt[], jev: Jev) {
    const startedAt = new Date().toISOString();
    const calls: RunCall[] = [];
    const results: { url: string; promptId: number; outcome: Outcome; reused: boolean }[] = [];
    const readDescription = jobDescriptionReader(this.db);
    const profile = this.profile(prompts);
    const problems: { promptId: number; reason: string }[] = [];
    const ready = prompts.filter(prompt => {
      const reason = promptIssue(prompt) || (prompt.context.includes('<Profile>') && !profile.trim() ? 'Missing Profile content.' : '');
      if (reason) problems.push({ promptId: prompt.id, reason });
      return !reason;
    });
    const report = { jobs: jobs.length, prompts: prompts.length, answered: 0, reused: 0, failed: 0, notFetched: 0, invalid: 0,
      failures: [] as { url: string; promptId: number; reason: string }[], problems };
    for (const url of jobs) {
      const description = readDescription(url)!;
      for (const prompt of ready) {
        const input = prepare(prompt, description, profile);
        if ('status' in input) {
          results.push({ url, promptId: prompt.id, outcome: input, reused: false });
          if (input.status === 'Not fetched') report.notFetched++;
          else if (input.status === 'Invalid') report.invalid++;
          continue;
        }
        const { outcome, reused, call } = await this.record({ url, prompt }, input, jev);
        if (call) calls.push(call);
        results.push({ url, promptId: prompt.id, outcome, reused });
        if (outcome.status === 'Answered') report[reused ? 'reused' : 'answered']++;
        else {
          report.failed++;
          report.failures.push({ url, promptId: prompt.id, reason: 'reason' in outcome ? outcome.reason : 'Unknown failure.' });
        }
      }
    }
    const singlePrompt = prompts.length === 1 ? { promptId: prompts[0]!.id, promptTitle: prompts[0]!.title } : {};
    this.runs.record({ kind: 'batch', scope: 'Starred', startedAt, endedAt: new Date().toISOString(), ...singlePrompt, ...report }, calls);
    return { ...report, results };
  }

  async runSingle(url: string, description: JobDescription, mode: 'missing' | 'stale', jev: Jev) {
    const startedAt = new Date().toISOString();
    const { prompts, forJob } = this.triageProjections(false, url);
    const { judgments } = forJob(url, true);
    const profile = this.profile(prompts);
    const targets = prompts.flatMap((prompt, index) => {
      if (judgments[index].state !== (mode === 'missing' ? 'Not judged' : 'Stale')) return [];
      const input = prepare(prompt, description, profile);
      return 'status' in input ? [] : [{ prompt, input }];
    });
    if (!targets.length) return null;

    const calls: RunCall[] = [];
    const failures: { url: string; promptId: number; reason: string }[] = [];
    let evaluated = 0;
    let reused = 0;
    for (const { prompt, input } of targets) {
      const result = await this.record({ url, prompt }, input, jev);
      if (result.call) calls.push(result.call);
      if (result.outcome.status !== 'Answered') failures.push({ url, promptId: prompt.id, reason: result.outcome.reason });
      else if (result.reused) reused++;
      else evaluated++;
    }
    this.runs.record({
      kind: 'single', scope: `Single Job (${mode})`, startedAt, endedAt: new Date().toISOString(),
      jobs: 1, prompts: targets.length, answered: evaluated, reused, failed: failures.length, notFetched: 0, invalid: 0,
    }, calls);
    return { evaluated, reused, failures };
  }

  triageProjections(includeRatings: boolean, onlyUrl?: string) {
    const prompts = this.inUse();
    const profile = this.profile(prompts);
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

    const project = (url: string, description: JobDescription, includeAnswers: boolean) => {
      let dealBreaker = false;
      let incomplete = false;
      let finalScoreStale = false;
      let total = 0;
      let ratings = 0;
      const judgments: CompactJudgment[] = [];
      const byPrompt = history.get(url);
      for (const prompt of prompts) {
        let state: JobState = description.state ?? 'Not judged';
        let answer: SavedAnswer | null = null;
        let evaluatedAt: string | null = null;
        const staleRatings: Record<number, number | null> = {};
        const versions = byPrompt?.get(prompt.id);
        if (!description.state && versions) {
          const input = prepare(prompt, description, profile);
          const current = 'status' in input ? undefined : versions.get(inputDigest(prompt, input));
          const row = current ?? versions.values().next().value!;
          state = current ? 'Answered' : 'Stale';
          const saved = JSON.parse(row.outcome) as SavedAnswer;
          answer = saved;
          evaluatedAt = row.evaluated_at;
          if (current) dealBreaker ||= prompt.questions.some(question => isDealBreaker(question, saved.answers[question.id]));
          const original = !includeRatings ? null : current ? prompt : JSON.parse(row.definition) as Prompt;
          for (const question of prompt.questions) {
            const raw = answer.answers[question.id];
            if (raw?.type !== 'score' || question.kind !== 'score') continue;
            const scale = original?.questions.find(item => item.id === question.id);
            if (scale?.kind !== 'score') continue;
            const result = resolveAnswer(raw, scale);
            if (result.kind !== 'score') continue;
            if (includeAnswers && state === 'Stale') staleRatings[question.id] = result.normalized;
            if (result.normalized === null) continue;
            total += result.normalized;
            ratings++;
            finalScoreStale ||= state === 'Stale';
          }
        }
        incomplete ||= state !== 'Answered' && state !== 'Stale';
        if (includeAnswers) judgments.push({
          promptId: prompt.id, state, answer, evaluatedAt,
          ...(Object.keys(staleRatings).length ? { staleRatings } : {}),
        });
      }
      const rawScore = ratings ? 100 * total / ratings : null;
      const triage = {
        state: description.state, incomplete, finalScore: rawScore === null ? null : Math.round(rawScore),
        finalScoreStale, lastJudged: latestDates.get(url) ?? null,
      };
      return { triage, judgments, dealBreaker, rawScore };
    };
    const descriptions = new Map<string, JobDescription>();
    const pages = this.db.prepare(`SELECT url, description, status FROM job_pages ${onlyUrl === undefined ? '' : 'WHERE url = ?'}`);
    for (const page of pages.iterate(...(onlyUrl === undefined ? [] : [onlyUrl])) as Iterable<{ url: string; description: string | null; status: number }>) {
      descriptions.set(page.url, jobDescription(page));
    }
    return {
      prompts,
      forJob: (url: string, includeAnswers = false) =>
        project(url, descriptions.get(url) ?? { state: 'Not fetched', text: null }, includeAnswers),
    };
  }
}
