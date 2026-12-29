import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { views, type View } from '../jobs/job.ts';
import type { JevErrorKind } from '../judgment/jev.ts';
import { inputDigest, prepareInput, readinessIssues, uniquePromptDigest, type CandidateDocuments, type JobEvidence } from '../judgment/inputs.ts';
import { outletDigest, outletEvidenceMatches, outletRecipe, outletRecipeParts, renderOutlet, type RecipeSource } from '../judgment/outlet.ts';
import { pillsIn } from '../judgment/pills.ts';
import type { Prompt } from '../judgment/prompt.ts';
import { jobEvidenceReader } from './description.ts';
import { savedJudgment, type CompactJudgment, type JevFailure, type PromptJudgment } from './judgments.ts';

export type QuestionFilter = [string, 'yes' | 'no'];
export type InboxScope = { view: View; showAll: boolean; hideDealBreakers: boolean; incomplete: boolean; filters: QuestionFilter[] };
export type InboxSort = 'rating' | 'lastSeen' | 'posted' | 'lastJudged';
type Row = Record<string, string | number | null>;
type SavedRow = { outcome: string; definition: string; evaluated_at: string };

const key = (...parts: (string | number)[]) => parts.join('\0');
const any = (terms: string[]) => terms.length ? `(${terms.join(' OR ')})` : '0';
const mean = (terms: string[]) => terms.length
  ? `CASE WHEN ${terms.map(term => `(${term} IS NOT NULL)`).join(' + ')} > 0
      THEN 100.0 * (0 + ${terms.map(term => `coalesce(${term}, 0)`).join(' + ')}) / (${terms.map(term => `(${term} IS NOT NULL)`).join(' + ')}) END`
  : 'NULL';
const answerless = (prompt: Prompt, state: PromptJudgment['state']): PromptJudgment => ({ prompt, state, answer: null, evaluatedAt: null });

const posted = `(CASE WHEN json_type(data, '$.postedAt') = 'text' THEN json_extract(data, '$.postedAt') END)`;
const sortKeys: Record<InboxSort, string> = {
  rating: 'raw_score', lastSeen: 'last_seen', lastJudged: 'last_judged',
  posted: `CASE WHEN date(substr(${posted}, 1, 10)) = substr(${posted}, 1, 10) THEN strftime('%Y-%m-%dT%H:%M:%fZ', ${posted}) END`,
};

export class Inbox {
  readonly prompts: Prompt[];
  private db: DatabaseSync;
  private upstream: Prompt[];
  private finalPrompt: Prompt | null;
  private candidate: CandidateDocuments;
  private finalReadsOutlet: boolean;
  private triage: string;
  private savedAnswers?: StatementSync;
  private printed = new Map<string, string>();

  constructor(db: DatabaseSync, upstream: Prompt[], finalPrompt: Prompt | null, candidate: CandidateDocuments, ratings: boolean) {
    this.db = db;
    this.upstream = upstream;
    this.finalPrompt = finalPrompt;
    this.candidate = candidate;
    this.prompts = finalPrompt ? [...upstream, finalPrompt] : upstream;
    this.finalReadsOutlet = !!finalPrompt && pillsIn(finalPrompt.context).has('<Outlet>');
    const final = upstream.length;
    const current = this.prompts.map((prompt, i) => {
      if (readinessIssues(prompt, candidate).length) return '0';
      const used = pillsIn(prompt.context);
      const outlet = !used.has('<Outlet>') ? `f${i}.outlet_digest IS NULL` : i === final ? '1' : `f${i}.outlet_digest IS '${outletDigest('')}'`;
      return `(f${i}.unique_prompt_digest IS '${uniquePromptDigest(prompt, candidate)}'
        AND f${i}.description_digest IS ${used.has('<Job>') ? 'jobs.description_digest' : 'NULL'}
        AND f${i}.job_metadata_digest IS ${used.has('<JobMetadata>') ? 'jobs.job_metadata_digest' : 'NULL'} AND ${outlet})`;
    });
    const path = (id: number) => `'$."${id}"'`;
    const has = (i: number) => `(state IS NULL AND facts${i})`;
    const ordinary = upstream.map((_, i) => i);
    const ratingTerms = (i: number, gated: boolean) => this.prompts[i]!.questions.filter(question => question.kind === 'score')
      .map(question => gated ? `CASE WHEN ${has(i)} THEN ratings${i} ->> ${path(question.id)} END` : `ratings${i} ->> ${path(question.id)}`);
    const dealBreakers = ordinary.flatMap(i => {
      const questions = upstream[i]!.questions.filter(question => question.kind === 'noul' && question.dealBreaker);
      return questions.length ? [`(${has(i)} AND ${any(questions.map(question =>
        `coalesce(noul${i} ->> ${path(question.id)} < ${question.threshold}, 0)`))})`] : [];
    });
    const hasFinal = finalPrompt ? has(final) : '0';
    const ids = this.prompts.map(prompt => prompt.id).join(', ');
    this.triage = `WITH base AS NOT MATERIALIZED (
      SELECT jobs.url, jobs.starred, jobs.read, jobs.archived, jobs.applied, jobs.apply_blocker, jobs.closed, jobs.last_seen, jobs.data,
        jobs.first_seen, jobs.title, jobs.company, attempt.outcomes AS attempt_outcomes, attempt.required_steps AS attempt_required_steps,
        CASE WHEN jobs.description_digest IS NOT NULL THEN NULL WHEN jobs.page_check = 'failed' THEN 'Invalid' ELSE 'Unchecked' END AS state,
        coalesce(attempt.stopped, 0) AS stopped,
        attempt.intake_revision IS jobs.intake_revision AND EXISTS (SELECT 1 FROM json_each(attempt.required_steps) step
          WHERE json_extract(attempt.outcomes, '$."' || step.value || '".status') IS NOT 'finished') AS attempt_unfinished,
        attempt.url IS NULL OR (attempt.intake_revision = jobs.intake_revision
          AND json_extract(attempt.outcomes, '$."' || (attempt.required_steps ->> '$[#-1]') || '".status') IS 'finished') AS final_produced,
        ${this.prompts.map((_, i) => `f${i}.url IS NOT NULL AS facts${i}, ${current[i]} AS current${i},
          f${i}.noul_probabilities AS noul${i}, f${i}.normalized_ratings AS ratings${i}, f${i}.answer_digest AS digest${i},`).join('\n')}
        ${finalPrompt ? `f${final}.outlet_digest` : 'NULL'} AS outlet_digest, ${finalPrompt ? `f${final}.outlet_recipe` : 'NULL'} AS outlet_recipe,
        ${ratings && ids ? `(SELECT max(last_judged_at) FROM judgment_facts judged WHERE judged.url = jobs.url AND judged.prompt_id IN (${ids}))` : 'NULL'} AS last_judged
      FROM jobs LEFT JOIN pipeline_attempts attempt ON attempt.url = jobs.url
      ${this.prompts.map((prompt, i) => `LEFT JOIN judgment_facts f${i} ON f${i}.url = jobs.url AND f${i}.prompt_id = ${prompt.id}`).join('\n')}
    ), triage AS NOT MATERIALIZED (
      SELECT base.*,
        ${any(ordinary.map(i => `NOT ${has(i)}`))} OR (state IS NULL AND attempt_unfinished) AS incomplete,
        ${any(dealBreakers)} AS deal_breaker,
        ${any(ordinary.map(has))} AS has_answers,
        ${hasFinal} AS has_final,
        ${any(ordinary.map(i => `(${has(i)} AND NOT current${i})`))}
          OR (${hasFinal} AND NOT ${finalPrompt ? `current${final}` : '1'}) OR (NOT ${hasFinal} AND ${any(ordinary.map(has))}) AS stale_sure,
        ${ratings ? `CASE WHEN NOT final_produced THEN NULL WHEN ${hasFinal} THEN ${finalPrompt ? mean(ratingTerms(final, false)) : 'NULL'}
          ELSE ${mean(ordinary.flatMap(i => ratingTerms(i, true)))} END` : 'NULL'} AS raw_score
      FROM base
    )`;
  }

  private filter([filterKey, expected]: QuestionFilter) {
    const [promptId, questionId] = filterKey.split(':').map(Number);
    const i = this.prompts.findIndex(prompt => prompt.id === promptId);
    const question = this.prompts[i]!.questions.find(item => item.id === questionId)!;
    return `coalesce(state IS NULL AND facts${i} AND noul${i} ->> '$."${questionId}"' ${expected === 'yes' ? '>=' : '<'} ${question.threshold}, 0)`;
  }

  private inView(view: View) {
    switch (view) {
      case 'inbox': return `NOT stopped AND NOT archived AND NOT closed AND applied IS NULL AND state IS NOT 'Invalid'`;
      case 'unread': return `NOT stopped AND NOT archived AND NOT closed AND applied IS NULL AND NOT read AND state IS NOT 'Invalid'`;
      case 'starred': return 'NOT stopped AND NOT archived AND starred';
      case 'started': return `NOT stopped AND NOT archived AND applied IN ('apply-clicked', 'agent-acknowledged')`;
      case 'applied': return `NOT stopped AND NOT archived AND applied IN ('user-confirmed', 'agent-confirmed')`;
      case 'archived': return `NOT stopped AND archived AND (state IS NOT 'Invalid' OR closed OR apply_blocker IS NOT NULL)`;
    }
  }

  private visible({ view, showAll, hideDealBreakers, incomplete, filters }: InboxScope) {
    if (showAll) return 'NOT stopped';
    return [
      this.inView(view),
      ...incomplete ? [] : [`((NOT incomplete AND state IS NOT 'Invalid') OR closed${view === 'archived' ? ' OR apply_blocker IS NOT NULL' : ''})`],
      ...hideDealBreakers ? ['NOT deal_breaker'] : [],
      ...filters.map(filter => this.filter(filter)),
    ].map(term => `(${term})`).join(' AND ');
  }

  counts(scopes: Record<View, InboxScope>) {
    const row = this.db.prepare(`${this.triage} SELECT ${views.map(view => `count(*) FILTER (WHERE ${this.visible(scopes[view])}) AS ${view}`).join(', ')}
      FROM triage`).get() as Record<View, number>;
    return Object.fromEntries(views.map(view => [view, row[view]])) as Record<View, number>;
  }

  list(scope: InboxScope, sort: InboxSort, limit: number, offset: number) {
    const visible = this.visible(scope);
    const inbox = this.inView('inbox');
    const totals = this.db.prepare(`${this.triage} SELECT
        count(*) FILTER (WHERE ${visible}) AS total,
        count(*) FILTER (WHERE ${visible} AND stale_sure) AS resultStale,
        count(*) FILTER (WHERE ${visible} AND NOT has_answers) AS resultNotScored,
        count(*) FILTER (WHERE ${inbox}) AS inboxTotal,
        count(*) FILTER (WHERE ${inbox} AND NOT read) AS inboxUnread,
        count(*) FILTER (WHERE ${inbox} AND stale_sure) AS inboxStale,
        count(*) FILTER (WHERE ${inbox} AND NOT has_answers) AS inboxNotScored
      FROM triage`).get() as Record<'total' | 'resultStale' | 'resultNotScored' | 'inboxTotal' | 'inboxUnread' | 'inboxStale' | 'inboxNotScored', number>;
    let { resultStale, inboxStale } = totals;
    if (this.finalReadsOutlet) {
      const columns = this.upstream.map((_, i) => `facts${i}, current${i}, digest${i}, noul${i}`).join(', ');
      const unsure = this.db.prepare(`${this.triage} SELECT url, state, outlet_digest, outlet_recipe, ${columns ? `${columns},` : ''}
          ${visible} AS listed, ${inbox} AS inbox
        FROM triage WHERE NOT stale_sure AND has_final AND (${visible} OR ${inbox})`).all() as Row[];
      for (const row of unsure) {
        if (this.outletMatches(row, () => renderOutlet(this.upstreamJudgments(row, this.answers([row.url as string], this.upstream))))) continue;
        resultStale += row.listed as number;
        inboxStale += row.inbox as number;
      }
    }
    const order = sortKeys[sort];
    const page = this.db.prepare(`${this.triage} SELECT * FROM triage WHERE ${visible}
      ORDER BY ${order} IS NULL, ${order} DESC, url LIMIT ? OFFSET ?`).all(limit, offset) as Row[];
    return {
      rows: this.hydrate(page),
      total: totals.total,
      inbox: { total: totals.inboxTotal, unread: totals.inboxUnread, stale: inboxStale, notScored: totals.inboxNotScored },
      result: { stale: resultStale, notScored: totals.resultNotScored },
    };
  }

  rows(urls: string[]) {
    const rows = this.db.prepare(`${this.triage} SELECT * FROM triage WHERE url IN (SELECT value FROM json_each(?)) ORDER BY url`)
      .all(JSON.stringify(urls)) as Row[];
    return this.hydrate(rows);
  }

  group(name: 'not-run' | 'incomplete' | 'stopped' | 'deal-breakers' | 'best' | 'lower', limit: number) {
    const inbox = this.inView('inbox');
    const [where, order] = {
      'not-run': [`NOT archived AND NOT stopped AND NOT EXISTS (SELECT 1 FROM json_each(attempt_outcomes) outcome
        WHERE outcome.value ->> '$.status' IS NOT 'queued')`, 'url'],
      incomplete: ['NOT archived AND NOT stopped AND incomplete', 'url'],
      stopped: ['stopped', 'url'],
      'deal-breakers': [`${inbox} AND deal_breaker`, 'url'],
      best: [`${inbox} AND raw_score IS NOT NULL`, 'raw_score DESC, url'],
      lower: [`${inbox} AND raw_score IS NOT NULL`, 'raw_score, url'],
    }[name];
    return (this.db.prepare(`${this.triage} SELECT url FROM triage WHERE ${where} ORDER BY ${order} LIMIT ?`).all(limit) as { url: string }[])
      .map(row => row.url);
  }

  selection() {
    const final = this.upstream.length;
    const prompts = this.prompts.map((_, i) => `facts${i}, current${i}, digest${i}, noul${i}`).join(', ');
    const rows = this.db.prepare(`${this.triage} SELECT url, title, company, state, stopped, outlet_digest, outlet_recipe, ${prompts ? `${prompts},` : ''}
        NOT EXISTS (SELECT 1 FROM json_each(attempt_outcomes) outcome WHERE outcome.value ->> '$.status' IS NOT 'queued') AS untouched,
        EXISTS (SELECT 1 FROM json_each(attempt_required_steps) step
          WHERE json_extract(attempt_outcomes, '$."' || step.value || '".status') = 'error') AS required_error,
        attempt_outcomes IS NOT NULL AS attempted
      FROM triage WHERE NOT archived AND NOT closed AND applied IS NULL ORDER BY first_seen DESC, url`).all() as Row[];
    const answered = (row: Row, i: number) => row.state === null && !!row[`facts${i}`];
    const current = (row: Row, i: number) => answered(row, i) && !!row[`current${i}`];
    const unsure = this.finalReadsOutlet ? rows.filter(row => current(row, final)) : [];
    const outletStale = new Set<Row>();
    for (let start = 0; start < unsure.length; start += 500) {
      const chunk = unsure.slice(start, start + 500);
      let answers: Map<string, SavedRow> | undefined;
      for (const row of chunk) {
        const render = () => renderOutlet(this.upstreamJudgments(row, answers ??= this.answers(chunk.map(item => item.url as string), this.upstream)));
        if (!this.outletMatches(row, render)) outletStale.add(row);
      }
    }
    return rows.map(row => ({
      url: row.url as string, title: row.title as string | null, company: row.company as string | null,
      state: row.state as 'Unchecked' | 'Invalid' | null, stopped: !!row.stopped,
      untouched: !!row.untouched, attempted: !!row.attempted, requiredError: !!row.required_error,
      upstream: this.upstream.map((_, i) => ({ answered: answered(row, i), current: current(row, i) })),
      final: this.finalPrompt ? { answered: answered(row, final), current: current(row, final) && !outletStale.has(row) } : null,
    }));
  }

  locate(url: string, scope: InboxScope, sort: InboxSort) {
    const visible = this.visible(scope);
    const order = sortKeys[sort];
    const row = this.db.prepare(`${this.triage}, placed AS (
        SELECT triage.*, ${visible} AS shown, ${scope.showAll ? '1' : this.inView(scope.view)} AS in_view,
          lag(url) OVER placement AS previous_url, lead(url) OVER placement AS next_url, row_number() OVER placement AS position,
          count(*) FILTER (WHERE ${visible}) OVER () AS total
        FROM triage WHERE ${visible} OR url = ?
        WINDOW placement AS (ORDER BY ${order} IS NULL, ${order} DESC, url)
      ) SELECT * FROM placed WHERE url = ?`).get(url, url) as Row | undefined;
    if (!row) return null;
    const hidden = !row.shown;
    return {
      ...this.hydrate([row])[0]!,
      previous: row.in_view ? row.previous_url as string | null : null,
      next: row.in_view ? row.next_url as string | null : null,
      hidden,
      position: hidden ? null : row.position as number,
      total: row.total as number,
    };
  }

  private answers(urls: string[], prompts: Prompt[]) {
    const answers = new Map<string, SavedRow>();
    if (!urls.length || !prompts.length) return answers;
    this.savedAnswers ??= this.db.prepare(`SELECT facts.url, facts.prompt_id, judgments.outcome, judgments.definition, judgments.evaluated_at
      FROM judgment_facts facts JOIN judgments ON judgments.id = facts.judgment_id
      WHERE facts.url IN (SELECT value FROM json_each(?)) AND facts.prompt_id IN (SELECT value FROM json_each(?))`);
    const rows = this.savedAnswers.iterate(JSON.stringify(urls), JSON.stringify(prompts.map(prompt => prompt.id))) as Iterable<SavedRow & { url: string; prompt_id: number }>;
    for (const { url, prompt_id, ...row } of rows) answers.set(key(url, prompt_id), row);
    return answers;
  }

  private upstreamJudgments(row: Row, answers: Map<string, SavedRow>) {
    return this.upstream.map((prompt, i): PromptJudgment => {
      if (row.state !== null) return answerless(prompt, row.state as 'Unchecked' | 'Invalid');
      const saved = row[`facts${i}`] ? answers.get(key(row.url!, prompt.id)) : undefined;
      return saved ? savedJudgment(prompt, saved, !!row[`current${i}`]) : answerless(prompt, 'Not judged');
    });
  }

  outlet(url: string) {
    const row = this.db.prepare(`${this.triage} SELECT * FROM triage WHERE url = ?`).get(url) as Row | undefined;
    if (!row) return null;
    const judgments = this.upstreamJudgments(row, this.answers([url], this.upstream));
    return { judgments, renderOutlet: () => renderOutlet(judgments), recipe: () => outletRecipe(this.recipeSources(row)) };
  }

  private recipeSources(row: Row) {
    return this.upstream.map((prompt, i): RecipeSource => {
      const answered = row.state === null && !!row[`facts${i}`];
      return {
        judgment: { prompt, state: answered ? row[`current${i}`] ? 'Answered' : 'Stale' : row.state as 'Unchecked' | 'Invalid' | null ?? 'Not judged' },
        answerDigest: answered ? row[`digest${i}`] as string : null,
        noul: () => JSON.parse(row[`noul${i}`] as string | null ?? 'null') as Record<number, number> | null,
      };
    });
  }

  private outletMatches(row: Row, render: () => string) {
    return outletEvidenceMatches({ outletDigest: row.outlet_digest as string | null, outletRecipe: row.outlet_recipe as string | null },
      { recipe: outletRecipeParts(this.recipeSources(row), this.printed), render });
  }

  private hydrate(rows: Row[]) {
    const urls = rows.map(row => row.url as string);
    const answers = this.answers(urls, this.prompts);
    const failures = new Map<string, JevFailure>();
    if (urls.length && this.prompts.length) {
      const failed = this.db.prepare(`SELECT url, prompt_id, input_digest, failed_at, error_kind, http_status, reason FROM jev_failures
        WHERE url IN (SELECT value FROM json_each(?)) AND prompt_id IN (SELECT value FROM json_each(?))`)
        .iterate(JSON.stringify(urls), JSON.stringify(this.prompts.map(prompt => prompt.id))) as Iterable<{
          url: string; prompt_id: number; input_digest: string; failed_at: string; error_kind: JevErrorKind; http_status: number | null; reason: string;
        }>;
      for (const row of failed) {
        failures.set(key(row.url, row.prompt_id, row.input_digest),
          { failedAt: row.failed_at, errorKind: row.error_kind, httpStatus: row.http_status, reason: row.reason });
      }
    }
    const evidence = jobEvidenceReader(this.db);
    return rows.map(row => {
      const url = row.url as string;
      const job = evidence(url)!;
      const withFailure = (judgment: PromptJudgment, input: JobEvidence): PromptJudgment => {
        const prepared = job.description.state ? null : prepareInput(judgment.prompt, input, this.candidate);
        const lastFailure = prepared && !('status' in prepared) ? failures.get(key(url, judgment.prompt.id, inputDigest(judgment.prompt, prepared))) : undefined;
        return lastFailure ? { ...judgment, lastFailure } : judgment;
      };
      const inUse = this.upstreamJudgments(row, answers).map(judgment => withFailure(judgment, { ...job, outlet: '' }));
      const judgments = [...inUse];
      let finalScoreStale = !!row.has_answers;
      if (this.finalPrompt) {
        const outlet = renderOutlet(inUse);
        const saved = row.has_final ? answers.get(key(url, this.finalPrompt.id)) : undefined;
        const current = !!saved && !!row[`current${this.upstream.length}`] && (!this.finalReadsOutlet || this.outletMatches(row, () => outlet));
        const final = withFailure(saved ? savedJudgment(this.finalPrompt, saved, current) : answerless(this.finalPrompt, row.state as 'Unchecked' | 'Invalid' | null ?? 'Not judged'),
          { ...job, outlet });
        final.finalScore = true;
        judgments.push(final);
        if (saved) finalScoreStale = !current;
      }
      const rawScore = row.raw_score as number | null;
      return {
        url,
        triage: {
          state: row.state as 'Unchecked' | 'Invalid' | null, incomplete: !!row.incomplete, finalScore: rawScore === null ? null : Math.round(rawScore),
          finalScoreStale, lastJudged: row.last_judged as string | null, stopped: !!row.stopped,
        },
        judgments: judgments.map(({ prompt, ...judgment }): CompactJudgment => ({ ...judgment, promptId: prompt.id })),
      };
    });
  }
}
