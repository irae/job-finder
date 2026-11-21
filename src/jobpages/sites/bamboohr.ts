import type { Site } from './site.ts';

export const bamboohr: Site = {
  via: 'bamboohr',
  api(url, parts) {
    if (!/^[a-z0-9-]+\.bamboohr\.com$/i.test(url.hostname) || parts[0] !== 'careers' || !/^\d+$/.test(parts[1] ?? '')) return null;
    return `https://${url.hostname}/careers/${parts[1]}/detail`;
  },
  descriptionHtml: posting => typeof posting?.result?.jobOpening?.description === 'string' ? posting.result.jobOpening.description : null,
};
