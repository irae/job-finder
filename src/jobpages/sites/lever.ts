import { facts, salary } from '../metadata.ts';
import { escape, isBlank, type Site } from './site.ts';

export const lever: Site = {
  via: 'lever',
  api(url, parts) {
    if (!['jobs.lever.co', 'jobs.eu.lever.co'].includes(url.hostname) || parts.length < 2 || !/^[0-9a-f-]{36}$/i.test(parts[1]!)) return null;
    const api = url.hostname === 'jobs.lever.co' ? 'api.lever.co' : 'api.eu.lever.co';
    return `https://${api}/v0/postings/${encodeURIComponent(parts[0]!)}/${parts[1]}`;
  },
  classifyClosed(posting) {
    if (!posting) return null;
    if (typeof posting.state === 'string' && ['closed', 'archived'].includes(posting.state.toLowerCase())) return 'ats-closed';
    if (posting.ok === false) return posting.error == null || posting.error === 'Document not found' ? 'ats-closed' : null;
    const noLists = posting.lists == null || (Array.isArray(posting.lists) && posting.lists.length === 0);
    return posting.error == null && noLists && [posting.description, posting.salaryDescription, posting.additional].every(isBlank) ? 'ats-empty' : null;
  },
  descriptionHtml(posting) {
    if (typeof posting?.description !== 'string') return null;
    const lists = Array.isArray(posting.lists) ? posting.lists : [];
    return [
      posting.description,
      ...lists.map((list: any) => `<h3>${escape(String(list?.text ?? ''))}</h3><ul>${list?.content ?? ''}</ul>`),
      typeof posting.salaryDescription === 'string' ? posting.salaryDescription : '',
      typeof posting.additional === 'string' ? posting.additional : '',
    ].join('');
  },
  facts: posting => facts({
    location: [posting.categories?.allLocations, posting.categories?.location],
    country: posting.country,
    workArrangement: posting.workplaceType,
    employmentType: posting.categories?.commitment,
    salary: salary({ ...posting.salaryRange, period: posting.salaryRange?.interval }),
    department: [posting.categories?.department, posting.categories?.team],
  }),
};
