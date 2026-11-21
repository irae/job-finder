import { isObject } from '../judgment/prompt.ts';
import type { ProfileStore } from '../store/profile.ts';
import { json, readJson, RequestError } from './http.ts';

export function profileRoutes(store: ProfileStore) {
  return {
    get: json(() => store.refresh(), 'Profile request failed'),
    select: json(async req => {
      const body = await readJson(req);
      const state = store.select(isObject(body) ? body.path : undefined);
      if (!state) throw new RequestError(400, 'Choose a Markdown file in the Profile folder');
      return state;
    }, 'Profile request failed'),
  };
}
