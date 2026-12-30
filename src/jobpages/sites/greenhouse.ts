import { facts } from '../metadata.ts';
import type { Site } from './site.ts';

export const greenhouse: Site = {
  via: 'greenhouse',
  api(url, parts) {
    if (!['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(url.hostname) || parts[1] !== 'jobs' || !/^\d+$/.test(parts[2] ?? '')) return null;
    return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(parts[0]!)}/jobs/${parts[2]}`;
  },
  descriptionHtml: posting => typeof posting?.content === 'string' ? posting.content : null,
  facts(posting) {
    const custom = (name: RegExp) => (posting.metadata ?? []).filter((field: any) => name.test(field.name)).map((field: any) => field.value);
    return facts({
      location: posting.location?.name,
      office: posting.offices?.map((office: any) => office.name),
      workArrangement: custom(/^(?:(?:location|workplace) type|work arrangement)$/i),
      employmentType: custom(/^(?:employment|time) type$/i),
      department: posting.departments?.map((department: any) => department.name),
      datePosted: posting.first_published,
      validThrough: posting.application_deadline,
    });
  },
};
