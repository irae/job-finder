import type { IncomingMessage } from 'node:http';
import type { JobStore } from '../store/jobs.ts';
import type { InboxScope } from '../store/inbox.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { decodeJobId, encodeJobId } from '../jobs/job-id.ts';
import { views, type AppliedState, type Flags, type ListedJob, type View } from '../jobs/job.ts';
import { isObject, type Prompt } from '../judgment/prompt.ts';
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

type ActiveQuestionFilter = [string, 'yes' | 'no'];

function validQuestionFilters(questionFilters: Settings['questionFilters'], prompts: Prompt[]): ActiveQuestionFilter[] {
  return Object.entries(questionFilters).filter(([key]) => {
    const [promptId, questionId] = key.split(':').map(Number);
    return prompts.some(prompt => prompt.id === promptId && prompt.questions.some(question => question.id === questionId && question.kind === 'noul'));
  }) as ActiveQuestionFilter[];
}

export function getJobDetail(store: JobStore, judgments: JudgmentStore, showAllInArchive: boolean) {
  return json(async (req, { id = '' }: { id?: string }) => {
    const { view, settings: chosen } = settings(query(req));
    const url = decodeJobId(id);
    if (!url) throw new RequestError(404, 'Job not found');
    const inbox = await judgments.inbox(true);
    const { prompts } = inbox;
    const located = inbox.locate(url, { view, showAll: view === 'archived' && showAllInArchive, hideDealBreakers: chosen.hideDealBreakers,
      incomplete: chosen.incomplete, filters: validQuestionFilters(chosen.questionFilters, prompts) }, chosen.sort);
    if (!located) throw new RequestError(404, 'Job not found');
    const listed = { ...store.list(url)[0]!, ...located.triage } satisfies ListedJob;
    const detailJudgments = located.judgments.map(({ promptId, ...judgment }, index) => ({ ...judgment, prompt: prompts[index]! }));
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
      job: store.detail(listed),
      judgments: detailJudgments,
      debug: {
        description: results.source,
        intake: sourceDebug(results.intakeResult),
        page: sourceDebug(results.pageResult),
        jobPage: results.jobPage,
        lastCheck: results.lastCheck,
        finalScore: detailJudgments.find(judgment => judgment.finalScore) ?? null,
        ...(pipelineAttempt ? { pipelineAttempt } : {}),
      },
      previous: located.previous && encodeJobId(located.previous),
      next: located.next && encodeJobId(located.next),
      hidden: located.hidden,
      position: located.position,
      total: located.total,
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
