import { facts, list, named } from '../metadata.ts';
import { isBlank, type Site } from './site.ts';

export const greenhouse: Site = {
  via: 'greenhouse',
  api(url, parts) {
    if (!['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(url.hostname) || parts[1] !== 'jobs' || !/^\d+$/.test(parts[2] ?? '')) return null;
    return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(parts[0]!)}/jobs/${parts[2]}`;
  },
  classifyClosed(posting) {
    if (!posting) return null;
    if (posting.status === 404 || (typeof posting.error === 'string' && /^job not found[.!]?$/i.test(posting.error))) return 'ats-empty';
    return posting.error == null && posting.status == null && isBlank(posting.content) ? 'ats-empty' : null;
  },
  descriptionHtml: posting => typeof posting?.content === 'string' ? posting.content : null,
  facts(posting) {
    const custom = (name: RegExp) => list(posting.metadata).filter(field => name.test(field.name)).map(field => field.value);
    return facts({
      location: posting.location?.name,
      office: list(posting.offices).map(named),
      workArrangement: custom(/^(?:(?:location|workplace) type|work arrangement)$/i),
      employmentType: custom(/^(?:employment|time) type$/i),
      department: list(posting.departments).map(named),
      datePosted: posting.first_published,
      validThrough: posting.application_deadline,
    });
  },
};
