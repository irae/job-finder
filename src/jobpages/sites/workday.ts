import { facts } from '../metadata.ts';
import type { Site } from './site.ts';

export const workday: Site = {
  via: 'workday',
  api(url, parts) {
    const path = /^[a-z]{2}-[A-Z]{2}$/.test(parts[0] ?? '') ? parts.slice(1) : parts;
    const job = path.indexOf('job');
    if (job < 1 || job === path.length - 1) return null;
    const rest = path.slice(job + 1).map(encodeURIComponent).join('/');
    if (/^[^.]+\.wd\d+\.myworkdayjobs\.com$/.test(url.hostname) && job === 1) {
      return `https://${url.hostname}/wday/cxs/${encodeURIComponent(url.hostname.split('.')[0]!)}/${encodeURIComponent(path[0]!)}/job/${rest}`;
    }
    if (/^wd\d+\.myworkdaysite\.com$/.test(url.hostname) && path[0] === 'recruiting' && job === 3) {
      return `https://${url.hostname}/wday/cxs/${encodeURIComponent(path[1]!)}/${encodeURIComponent(path[2]!)}/job/${rest}`;
    }
    return null;
  },
  classifyClosed(posting) {
    if (!posting || posting.errorCode != null || posting.error != null || posting.widget != null) return null;
    if (posting.jobPostingInfo?.canApply === false) return 'ats-closed';
    return posting.jobPostingInfo == null ? 'ats-empty' : null;
  },
  descriptionHtml: posting => typeof posting?.jobPostingInfo?.jobDescription === 'string' ? posting.jobPostingInfo.jobDescription : null,
  facts: ({ jobPostingInfo: job }) => facts({
    location: [job.location, job.additionalLocations],
    country: job.country?.descriptor,
    workArrangement: job.remoteType,
    employmentType: job.timeType,
    datePosted: job.startDate,
    validThrough: job.endDate,
  }),
};
