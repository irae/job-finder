import { facts, place } from '../metadata.ts';
import { isPosting, type Site } from './site.ts';

export const bamboohr: Site = {
  via: 'bamboohr',
  api(url, parts) {
    if (!/^[a-z0-9-]+\.bamboohr\.com$/i.test(url.hostname) || parts[0] !== 'careers' || !/^\d+$/.test(parts[1] ?? '')) return null;
    return `https://${url.hostname}/careers/${parts[1]}/detail`;
  },
  classifyClosed(posting) {
    if (!posting) return null;
    if (posting.type === 'not_found') return 'ats-closed';
    if (posting.type != null || posting.error != null) return null;
    return posting.result == null || (isPosting(posting.result) && posting.result.jobOpening == null) ? 'ats-empty' : null;
  },
  descriptionHtml: posting => typeof posting?.result?.jobOpening?.description === 'string' ? posting.result.jobOpening.description : null,
  facts({ result: { jobOpening: job } }) {
    return facts({
      location: [place(job.location?.city, job.location?.state, job.location?.addressCountry), place(job.atsLocation?.city, job.atsLocation?.state, job.atsLocation?.country)],
      workArrangement: job.locationType === '1' ? 'Remote' : null,
      employmentType: job.employmentStatusLabel,
      salary: job.compensation,
      department: job.departmentLabel,
      datePosted: job.datePosted,
    });
  },
};
