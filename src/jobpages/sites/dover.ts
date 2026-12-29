import { isBlank, type Site } from './site.ts';

export const dover: Site = {
  via: 'dover',
  api(url, parts) {
    if (url.hostname !== 'app.dover.com' || parts[0] !== 'apply' || !/^[0-9a-f-]{36}$/i.test(parts[2] ?? '')) return null;
    return `https://app.dover.com/api/v1/inbound/application-portal-job/${parts[2]}`;
  },
  classifyClosed(posting) {
    if (!posting || posting.error != null || posting.detail != null) return null;
    if (posting.active === false) return 'ats-closed';
    return isBlank(posting.user_provided_description) ? 'ats-empty' : null;
  },
  descriptionHtml: posting => typeof posting?.user_provided_description === 'string' ? posting.user_provided_description : null,
};
