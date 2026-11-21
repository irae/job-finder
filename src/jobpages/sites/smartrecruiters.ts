import { escape, type Site } from './site.ts';

export const smartrecruiters: Site = {
  via: 'smartrecruiters',
  api(url, parts) {
    const id = url.hostname === 'jobs.smartrecruiters.com' && parts.length >= 2 ? /^(\d+)(-|$)/.exec(parts[1]!)?.[1] : null;
    return id ? `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(parts[0]!)}/postings/${id}` : null;
  },
  descriptionHtml(posting) {
    const sections = posting?.jobAd?.sections;
    if (!sections) return null;
    const html = ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation']
      .map(key => sections[key])
      .filter(section => typeof section?.text === 'string' && section.text.trim())
      .map(section => `${section.title ? `<h2>${escape(section.title)}</h2>` : ''}${section.text}`)
      .join('');
    return html || null;
  },
};
