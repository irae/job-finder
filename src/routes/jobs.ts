import type { IncomingMessage } from 'node:http';
import { views, type Flags, type JobStore, type View } from '../store/jobs.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import type { ListedJob } from '../jobs/job.ts';
import { isObject } from '../judgment/prompt.ts';
import { json, readJson, RequestError } from './http.ts';

const sorts = { rating: 'finalScore', lastSeen: 'lastSeen', posted: 'postedAt', lastJudged: 'lastJudged' } as const;
type Sort = keyof typeof sorts;
type Settings = { hideDealBreakers: boolean; incomplete: boolean; sort: Sort };

const query = (req: IncomingMessage) => new URL(req.url ?? '', 'http://localhost').searchParams;

function settings(params: URLSearchParams) {
  const view = params.get('view') ?? 'inbox';
  if (!views.includes(view as View)) throw new RequestError(400, 'Unknown view');
  const sort = params.get('sort') ?? 'rating';
  if (!(sort in sorts)) throw new RequestError(400, 'Unknown sort');
  return {
    view: view as View,
    settings: { hideDealBreakers: params.get('hideDealBreakers') === 'true', incomplete: params.get('incomplete') === 'true', sort: sort as Sort },
  };
}

function triage(store: JobStore, judgments: JudgmentStore, showAllInArchive: boolean) {
  const read = judgments.reader();
  const jobs = store.list().map(job => {
    const { state, dealBreaker, incomplete, finalScore, finalScoreStale, lastJudged, judgments } = read(job.url);
    return { job: { ...job, state, incomplete, finalScore, finalScoreStale, lastJudged, judgments } satisfies ListedJob & { judgments: unknown }, dealBreaker };
  });
  return (view: View, { hideDealBreakers, incomplete, sort }: Settings) => {
    const showAll = view === 'archived' && showAllInArchive;
    const key = sorts[sort];
    const members = jobs
      .filter(({ job }) => showAll || ({
        inbox: !job.archived, unread: !job.archived && !job.read, starred: !job.archived && job.starred, archived: job.archived,
      }[view] && (view === 'starred' || job.state !== 'Invalid')))
      .sort((a, b) => {
        const [x, y] = [a.job[key], b.job[key]];
        if (x !== y) return x === null ? 1 : y === null ? -1 : x < y ? 1 : -1;
        return a.job.url < b.job.url ? -1 : 1;
      });
    const shown = ({ job, dealBreaker }: typeof jobs[number]) =>
      showAll || ((incomplete || !job.incomplete) && !(hideDealBreakers && dealBreaker));
    return { members: members.map(member => ({ ...member.job, shown: shown(member) })), jobs: members.filter(shown).map(member => member.job) };
  };
}

export function getJobDetail(store: JobStore, judgments: JudgmentStore, showAllInArchive: boolean) {
  return json(req => {
    const params = query(req);
    const id = params.get('id');
    const { view, settings: chosen } = settings(params);
    const url = id ? decodeJobId(id) : null;
    const detail = url ? store.detail(url) : null;
    if (!detail) throw new RequestError(404, 'Job not found');
    const { members } = triage(store, judgments, showAllInArchive)(view, chosen);
    const index = members.findIndex(job => job.url === url);
    const { state, incomplete, finalScore, finalScoreStale, lastJudged, judgments: judgment } = judgments.reader()(detail.url);
    return {
      job: { ...detail, state, incomplete, finalScore, finalScoreStale, lastJudged },
      judgments: judgment,
      previous: index === -1 ? null : members.slice(0, index).reverse().find(job => job.shown)?.id ?? null,
      next: index === -1 ? null : members.slice(index + 1).find(job => job.shown)?.id ?? null,
      hidden: !members[index]?.shown,
    };
  }, 'Could not load Job');
}

export function getJobs(store: JobStore, judgments: JudgmentStore, showAllInArchive: boolean) {
  return json(req => {
    const { view, settings: chosen } = settings(query(req));
    return { jobs: triage(store, judgments, showAllInArchive)(view, chosen).jobs };
  }, 'Could not load Jobs');
}

export function getJobCounts(store: JobStore, judgments: JudgmentStore, showAllInArchive: boolean) {
  return json(req => {
    const params = query(req);
    const on = (toggle: string) => new Set(params.get(toggle)?.split(','));
    const [hideDealBreakers, incomplete] = [on('hideDealBreakers'), on('incomplete')];
    const list = triage(store, judgments, showAllInArchive);
    return Object.fromEntries(views.map(view => [view,
      list(view, { hideDealBreakers: hideDealBreakers.has(view), incomplete: incomplete.has(view), sort: 'rating' }).jobs.length]));
  }, 'Could not count Jobs');
}

export function putFlags(store: JobStore) {
  return json(async req => {
    const body = await readJson(req);
    if (!isObject(body) || typeof body.id !== 'string') throw new RequestError(400, 'Expected a Job id');
    const flags: Partial<Flags> = {};
    for (const flag of ['starred', 'read', 'archived'] as const) {
      if (body[flag] === undefined) continue;
      if (typeof body[flag] !== 'boolean') throw new RequestError(400, `Expected ${flag} to be true or false`);
      flags[flag] = body[flag];
    }
    const result = store.setFlags(decodeJobId(body.id), flags);
    if (result === 'not-found') throw new RequestError(404, 'Job not found');
    if (result === 'invalid') throw new RequestError(409, 'An Invalid Job cannot be Starred');
    return { id: body.id, ...result };
  }, 'Could not update Job');
}
