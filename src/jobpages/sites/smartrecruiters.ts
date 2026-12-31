import { facts, salary } from '../metadata.ts';
import { escape, isPosting, type Site } from './site.ts';

export const smartrecruiters: Site = {
  via: 'smartrecruiters',
  api(url, parts) {
    const id = url.hostname === 'jobs.smartrecruiters.com' && parts.length >= 2 ? /^(\d+)(-|$)/.exec(parts[1]!)?.[1] : null;
    return id ? `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(parts[0]!)}/postings/${id}` : null;
  },
  classifyClosed(posting) {
    if (!posting || posting.code != null || posting.error != null) return null;
    if (posting.active === false) return 'ats-closed';
    if (posting.jobAd != null && !isPosting(posting.jobAd)) return null;
    const sections = posting.jobAd?.sections;
    return sections == null || (isPosting(sections) && Object.keys(sections).length === 0) ? 'ats-empty' : null;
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
  facts: posting => facts({
    location: posting.location?.fullLocation,
    workArrangement: [posting.location?.remote && 'Remote', posting.location?.hybrid && 'Hybrid'],
    employmentType: posting.typeOfEmployment?.label,
    salary: salary(posting.compensation ?? {}),
    department: posting.department?.label,
    datePosted: posting.releasedDate,
  }),
};
