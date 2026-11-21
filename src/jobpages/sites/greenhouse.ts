import type { Site } from './site.ts';

export const greenhouse: Site = {
  via: 'greenhouse',
  api(url, parts) {
    if (!['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(url.hostname) || parts[1] !== 'jobs' || !/^\d+$/.test(parts[2] ?? '')) return null;
    return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(parts[0]!)}/jobs/${parts[2]}`;
  },
  descriptionHtml: posting => typeof posting?.content === 'string' ? posting.content : null,
};
