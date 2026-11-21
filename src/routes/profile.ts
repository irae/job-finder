import { isObject } from '../judgment/prompt.ts';
import type { ProfileStore } from '../store/profile.ts';
import { json as route, readJson, RequestError } from './http.ts';

export function profileRoutes(store: ProfileStore) {
  const json = <T extends unknown[]>(handler: Parameters<typeof route<T>>[0]) => route(handler, 'Profile request failed');
  return {
    get: json(() => store.refresh()),
    select: json(async req => {
      const body = await readJson(req);
      const state = store.select(isObject(body) ? body.path : undefined);
      if (!state) throw new RequestError(400, 'Choose a Markdown file in the Profile folder');
      return state;
    }),
  };
}
