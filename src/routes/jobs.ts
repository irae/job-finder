import type { IncomingMessage } from 'node:http';
import type { JobStore } from '../store/jobs.ts';
import type { InboxScope } from '../store/inbox.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import { isConfirmedApplied, isStarted, views, type AppliedState, type Flags, type ListedJob, type View } from '../jobs/job.ts';
import { isObject, resolveAnswer, type Prompt } from '../judgment/prompt.ts';
import { json, readJson, RequestError } from './http.ts';

const sorts = { rating: 'finalScore', lastSeen: 'lastSeen', posted: 'postedAt', lastJudged: 'lastJudged' } as const;
type Sort = keyof typeof sorts;
type Settings = { hideDealBreakers: boolean; incomplete: boolean; sort: Sort; questionFilters: Record<string, 'yes' | 'no'> };

const query = (req: IncomingMessage) => new URL(req.url ?? '', 'http://localhost').searchParams;

function settings(params: URLSearchParams) {
  const view = params.get('view') ?? 'inbox';
  if (!views.includes(view as View)) throw new RequestError(400, 'Unknown view');
  const sort = params.get('sort') ?? 'rating';
  if (!Object.hasOwn(sorts, sort)) throw new RequestError(400, 'Unknown sort');
  let questionFilters: Record<string, 'yes' | 'no'> = {};
  const rawFilters = params.get('questionFilters');
  if (rawFilters) {
    try {
      const parsed: unknown = JSON.parse(rawFilters);
      if (isObject(parsed)) questionFilters = Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, 'yes' | 'no'] =>
        entry[1] === 'yes' || entry[1] === 'no'));
    } catch {}
  }
  return {
    view: view as View,
    settings: { hideDealBreakers: params.get('hideDealBreakers') === 'true', incomplete: params.get('incomplete') === 'true', sort: sort as Sort, questionFilters },
  };
}

async function triage(store: JobStore, judgments: JudgmentStore, includeRatings: boolean) {
  const { prompts, forJob } = await judgments.triageProjections(includeRatings);
  const jobs = store.list().map(job => {
    const { triage, dealBreaker, rawScore, hasStale, hasAnswers, judgments } = forJob(job.url, true);
    const questionAnswers = new Map<string, boolean>();
    for (const prompt of prompts) for (const question of prompt.questions) {
      if (question.kind !== 'noul') continue;
      const answer = judgments.find(judgment => judgment.promptId === prompt.id)?.answer?.answers[question.id];
      if (answer?.type === 'noul') {
        const result = resolveAnswer(answer, question);
        if (result.kind === 'noul') questionAnswers.set(`${prompt.id}:${question.id}`, result.yes);
      }
    }
    return { job: { ...job, ...triage } satisfies ListedJob, dealBreaker, rawScore, hasStale, hasAnswers, questionAnswers, judgments };
  });
  return { jobs, prompts, forJob };
}

type TriageRow = Awaited<ReturnType<typeof triage>>['jobs'][number];

function inView({ job }: TriageRow, view: View) {
  if (job.stopped) return false;
  switch (view) {
    case 'inbox': return !job.archived && job.applied === null && job.state !== 'Invalid';
    case 'unread': return !job.archived && job.applied === null && !job.read && job.state !== 'Invalid';
    case 'starred': return !job.archived && job.starred;
    case 'started': return !job.archived && isStarted(job.applied);
    case 'applied': return !job.archived && isConfirmedApplied(job.applied);
    case 'archived': return job.archived && (job.state !== 'Invalid' || !!job.applyBlocker);
  }
}

type ActiveQuestionFilter = [string, 'yes' | 'no'];

function validQuestionFilters(questionFilters: Settings['questionFilters'], prompts: Prompt[]): ActiveQuestionFilter[] {
  return Object.entries(questionFilters).filter(([key]) => {
    const [promptId, questionId] = key.split(':').map(Number);
    return prompts.some(prompt => prompt.id === promptId && prompt.questions.some(question => question.id === questionId && question.kind === 'noul'));
  }) as ActiveQuestionFilter[];
}

function visible(row: TriageRow, view: View, { hideDealBreakers, incomplete }: Omit<Settings, 'sort' | 'questionFilters'>, showAll: boolean, filters: ActiveQuestionFilter[]) {
  return !row.job.stopped && (showAll || (inView(row, view)
    && (incomplete || (!row.job.incomplete && row.job.state !== 'Invalid') || (view === 'archived' && !!row.job.applyBlocker))
    && !(hideDealBreakers && row.dealBreaker)
    && filters.every(([key, expected]) => row.questionAnswers.get(key) === (expected === 'yes'))));
}

function compare(sort: Sort) {
  const key = sorts[sort];
  return (a: TriageRow, b: TriageRow) => {
    const [x, y] = sort === 'rating' ? [a.rawScore, b.rawScore] : [a.job[key], b.job[key]];
    if (x !== y) return x === null ? 1 : y === null ? -1 : x < y ? 1 : -1;
    return a.job.url === b.job.url ? 0 : a.job.url < b.job.url ? -1 : 1;
  };
}

export function getJobDetail(store: JobStore, judgments: JudgmentStore, showAllInArchive: boolean) {
  return json(async (req, { id = '' }: { id?: string }) => {
    const { view, settings: chosen } = settings(query(req));
    const url = decodeJobId(id);
    if (!url) throw new RequestError(404, 'Job not found');
    const { jobs, prompts } = await triage(store, judgments, true);
    const target = jobs.find(({ job }) => job.url === url);
    if (!target) throw new RequestError(404, 'Job not found');
    const showAll = view === 'archived' && showAllInArchive;
    let previous: TriageRow | undefined;
    let next: TriageRow | undefined;
    const order = compare(chosen.sort);
    const hasNeighbors = showAll || inView(target, view);
    const filters = validQuestionFilters(chosen.questionFilters, prompts);
    const hidden = !visible(target, view, chosen, showAll, filters);
    let total = 0;
    let before = 0;
    for (const row of jobs) {
      if (!visible(row, view, chosen, showAll, filters)) continue;
      total++;
      if (!hasNeighbors) continue;
      const relative = order(row, target);
      if (relative < 0) {
        before++;
        if (!previous || order(previous, row) < 0) previous = row;
      }
      if (relative > 0 && (!next || order(row, next) < 0)) next = row;
    }
    const detailJudgments = target.judgments.map(({ promptId, ...judgment }, index) => ({ ...judgment, prompt: prompts[index]! }));
    const results = store.descriptionResults(url)!;
    const pipelineAttempt = store.pipelineAttempt(url);
    const sourceDebug = ({ result, text }: typeof results.intakeResult) => {
      const failure = judgments.descriptionCheckFailure(url, results.intake, text);
      return {
        result,
        judgment: judgments.descriptionCheckJudgment(url, results.intake, text),
        ...(failure ? { failure } : {}),
      };
    };
    return {
      job: store.detail(target.job),
      judgments: detailJudgments,
      debug: {
        description: results.source,
        intake: sourceDebug(results.intakeResult),
        page: sourceDebug(results.pageResult),
        jobPage: results.jobPage,
        finalScore: detailJudgments.find(judgment => judgment.finalScore) ?? null,
        ...(pipelineAttempt ? { pipelineAttempt } : {}),
      },
      previous: previous?.job.id ?? null,
      next: next?.job.id ?? null,
      hidden,
      position: hidden ? null : before + 1,
      total,
    };
  }, 'Could not load Job');
}

function pageParam(params: URLSearchParams, key: string, fallback: number, min: number) {
  const raw = params.get(key);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min) {
    throw new RequestError(400, `Invalid ${key}`);
  }
  return value;
}

export function getJobs(store: JobStore, judgments: JudgmentStore, showAllInArchive: boolean) {
  return json(async req => {
    const params = query(req);
    const { view, settings: chosen } = settings(params);
    const limit = pageParam(params, 'limit', 50, 1);
    const offset = pageParam(params, 'offset', 0, 0);
    const inbox = await judgments.inbox(true);
    const { prompts } = inbox;
    const listed = inbox.list({ view, showAll: view === 'archived' && showAllInArchive, hideDealBreakers: chosen.hideDealBreakers,
      incomplete: chosen.incomplete, filters: validQuestionFilters(chosen.questionFilters, prompts) }, chosen.sort, limit, offset);
    const stored = new Map(store.listed(listed.rows.map(row => row.url)).map(job => [job.url, job]));
    const next = offset + listed.rows.length;
    const hasMore = next < listed.total;
    return {
      jobs: listed.rows.map(({ url, triage, judgments }) => ({ ...{ ...stored.get(url)!, ...triage } satisfies ListedJob, judgments })),
      total: listed.total,
      hasMore,
      nextOffset: hasMore ? next : null,
      inbox: listed.inbox,
      result: listed.result,
      ...(prompts.length ? { prompts } : {}),
    };
  }, 'Could not load Jobs');
}

export function getJobCounts(judgments: JudgmentStore, showAllInArchive: boolean) {
  return json(async req => {
    const params = query(req);
    const on = (toggle: string) => new Set(params.get(toggle)?.split(','));
    const [hideDealBreakers, incomplete] = [on('hideDealBreakers'), on('incomplete')];
    const questionFilters = settings(params).settings.questionFilters;
    const inbox = await judgments.inbox(false);
    const filters = validQuestionFilters(questionFilters, inbox.prompts);
    return inbox.counts(Object.fromEntries(views.map(view => [view, {
      view, showAll: view === 'archived' && showAllInArchive, hideDealBreakers: hideDealBreakers.has(view), incomplete: incomplete.has(view), filters,
    }])) as Record<View, InboxScope>);
  }, 'Could not count Jobs');
}

export function putFlags(store: JobStore) {
  return json(async (req, { id = '' }: { id?: string }) => {
    const body = await readJson(req);
    if (!isObject(body)) throw new RequestError(400, 'Expected flags');
    if (Object.hasOwn(body, 'id')) throw new RequestError(400, 'Put the Job id in the path');
    const flags: Partial<Flags> = {};
    for (const flag of ['starred', 'read', 'archived', 'applied'] as const) {
      if (body[flag] === undefined) continue;
      if (flag === 'applied') {
        if (body.applied !== null && body.applied !== 'user-confirmed') throw new RequestError(400, 'Expected applied to be user-confirmed or null');
        flags.applied = body.applied as AppliedState;
        continue;
      }
      if (typeof body[flag] !== 'boolean') throw new RequestError(400, `Expected ${flag} to be true or false`);
      flags[flag] = body[flag];
    }
    const result = store.setFlags(decodeJobId(id), flags);
    if (result === 'not-found') throw new RequestError(404, 'Job not found');
    if (result === 'invalid') throw new RequestError(409, 'An Invalid Job cannot be Starred');
    return { id, ...result };
  }, 'Could not update Job');
}
