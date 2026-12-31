import { facts, list } from '../metadata.ts';
import { isBlank, isPosting, type Site } from './site.ts';

const descriptionFields = ['ExternalDescriptionStr', 'ExternalResponsibilitiesStr', 'ExternalQualificationsStr', 'CorporateDescriptionStr', 'OrganizationDescriptionStr'];

export const oracle: Site = {
  via: 'oracle',
  api(url, parts) {
    const site = parts.indexOf('sites');
    if (!url.hostname.endsWith('.oraclecloud.com') || parts[0] !== 'hcmUI' || site < 0 || parts[site + 2] !== 'job' || !/^[A-Za-z0-9_-]+$/.test(parts[site + 3] ?? '') || !/^[A-Za-z0-9_-]+$/.test(parts[site + 1] ?? '')) return null;
    return `https://${url.hostname}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${parts[site + 3]}%22,siteNumber=${parts[site + 1]}`;
  },
  classifyClosed(posting) {
    if (!posting || posting.error != null) return null;
    if (posting.items == null) return posting.count === 0 ? 'ats-empty' : null;
    if (!Array.isArray(posting.items)) return null;
    if (!posting.items.length) return 'ats-empty';
    const item = posting.items[0];
    return posting.items.length === 1 && isPosting(item) && descriptionFields.every(key => isBlank(item[key])) ? 'ats-empty' : null;
  },
  descriptionHtml(posting) {
    const item = posting?.items?.[0];
    const html = descriptionFields
      .map(key => item?.[key]).filter(value => typeof value === 'string' && value.trim()).join('');
    return html || null;
  },
  facts({ items: [item] }) {
    return facts({
      location: [item.PrimaryLocation, list(item.secondaryLocations).map(location => location.Name)],
      workArrangement: item.WorkplaceType,
      employmentType: item.JobSchedule,
      datePosted: item.ExternalPostedStartDate,
      validThrough: item.ExternalPostedEndDate,
    });
  },
};
