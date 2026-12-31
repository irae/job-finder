import { facts, list, place } from '../metadata.ts';
import type { Site } from './site.ts';

export const workable: Site = {
  via: 'workable',
  api(url, parts) {
    if (url.hostname !== 'apply.workable.com' || parts[0] === 'j' || parts[1] !== 'j' || !/^[0-9A-F]+$/i.test(parts[2] ?? '')) return null;
    return `https://apply.workable.com/api/v2/accounts/${encodeURIComponent(parts[0]!)}/jobs/${parts[2]}`;
  },
  descriptionHtml(posting) {
    if (typeof posting?.description !== 'string') return null;
    return [
      posting.description,
      typeof posting.requirements === 'string' && posting.requirements.trim() ? `<h3>Requirements</h3>${posting.requirements}` : '',
      typeof posting.benefits === 'string' && posting.benefits.trim() ? `<h3>Benefits</h3>${posting.benefits}` : '',
    ].join('');
  },
  facts: posting => facts({
    location: list(posting.locations).map(location => place(location.city, location.region, location.country)),
    workArrangement: posting.workplace,
    employmentType: posting.type,
    department: posting.department,
    datePosted: posting.published,
  }),
};
