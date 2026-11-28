import { isObject } from '../judgment/prompt.ts';
import { isCandidateKind, type CandidateStore } from '../store/candidate.ts';
import { json, readJson, RequestError } from './http.ts';

const failure = 'Candidate document request failed';

async function body(req: Parameters<typeof readJson>[0]) {
  const value = await readJson(req);
  return isObject(value) ? value : {};
}

export function candidateRoutes(store: CandidateStore) {
  return {
    list: json(req => {
      const kind = new URL(req.url ?? '', 'http://x').searchParams.get('kind');
      if (!isCandidateKind(kind)) throw new RequestError(400, 'Expected kind=profile or kind=preferences');
      return { documents: store.list(kind) };
    }, failure),
    create: json(async req => {
      const { kind, title, markdown } = await body(req);
      if (!isCandidateKind(kind)) throw new RequestError(400, 'Expected kind profile or preferences');
      return store.create(kind, title, markdown);
    }, failure, { status: 201 }),
    save: json(async (req, { id = '' }: { id?: string }) => {
      const { title, markdown, lastSavedDate } = await body(req);
      return store.save(Number(id), title, markdown, lastSavedDate);
    }, failure),
    use: json(async (req, { id = '' }: { id?: string }) => {
      await readJson(req);
      return store.use(Number(id));
    }, failure),
    archive: json(async (req, { id = '' }: { id?: string }) => {
      await readJson(req);
      return store.archive(Number(id));
    }, failure),
    restore: json(async (req, { id = '' }: { id?: string }) => {
      await readJson(req);
      return store.restore(Number(id));
    }, failure),
  };
}
