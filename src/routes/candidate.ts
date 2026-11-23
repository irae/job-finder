import { isObject } from '../judgment/prompt.ts';
import type { CandidateStore } from '../store/candidate.ts';
import { json, readJson, RequestError } from './http.ts';

export function candidateRoutes(store: CandidateStore) {
  return {
    profile: json(() => store.profileState(), 'Profile request failed'),
    select: json(async req => {
      const body = await readJson(req);
      const state = await store.select(isObject(body) ? body.path : undefined);
      if (!state) throw new RequestError(400, 'Choose a Markdown file in the Profile folder');
      return state;
    }, 'Profile request failed'),
    preferences: json(() => store.preferencesState(), 'Candidate Preferences request failed'),
    selectPreferences: json(async req => {
      const body = await readJson(req);
      const state = await store.selectPreferences(isObject(body) ? body.path : undefined);
      if (!state) throw new RequestError(400, 'Choose a Markdown file in the Profile folder');
      return state;
    }, 'Candidate Preferences request failed'),
    refresh: json(() => store.refresh(), 'Candidate refresh failed'),
  };
}
