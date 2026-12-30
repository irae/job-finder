import type { FetchedJobPage } from './fetch.ts';
import { findJobPostings } from './html.ts';
import { parse, textLength } from './markdown.ts';
import { sites } from './sites/index.ts';
import { isPosting, type AtsCloseReason, type Posting } from './sites/site.ts';

export type JobPageClassification =
  | { kind: 'open' }
  | { kind: 'closed'; reason: 'http-404' | 'http-410' | AtsCloseReason | 'redirect-to-careers' | 'closed-page-pattern' }
  | { kind: 'deferred'; reason: 'http-429'; retryAfter: string | null }
  | { kind: 'inconclusive'; reason: string };

function postingObject(body: string): Posting | null {
  try {
    const json: unknown = JSON.parse(body);
    return isPosting(json) ? json : null;
  } catch { return null; }
}

const botWall = /\bcf-browser-verification\b|challenges\.cloudflare\.com|__cf_chl|<title>\s*(?:just a moment|attention required![^<]*cloudflare)|\b(?:awsWafCookieDomainList|gokuProps|_incapsula_resource|_pxhd|px-captcha)\b|(?:\bawswaf\.com|captcha\.datadome\.co)\b/i;
const challengeText = /\b(?:enable javascript|verify (?:that )?you are human|unusual traffic)\b|\baccess denied\b.*\breference\s*#/i;
const closedNotice = [
  /\b(?:no longer accepting (?:applications|candidates|submissions)|not currently accepting (?:applications|candidates))(?=[.!\n]|$)/i,
  /(?:^|[.!?\n]\s*)(?:sorry,?\s+)?(?:(?:this|that|the) )?(?:job(?: posting| listing)?|position|role|opening|posting|listing|requisition) (?:you(?: are|'re) looking for )?(?:(?:is |has been |has |was recently )?(?:closed|filled|expired|not found|removed|taken down)|(?:is )?no longer (?:available|active|open|exists)|does not exist|could(?: not|n't) be found)(?=[.!\n]|$)/i,
  /\bwe could(?: not|n't) find (?:that|this|the) (?:job|position|role|opening|posting)(?=[.!\n]|$)/i,
  /\b(?:this|that|the) (?:job(?: listing| posting)?|position|role|opening|posting|listing) (?:is not currently active|(?:was recently taken down and )?is no longer available for applications)(?=[.!\n]|$)/i,
];

function pathParts(url: URL) {
  return url.pathname.toLowerCase().split('/').filter(Boolean).filter((part, index) => index !== 0 || !/^(?:[a-z]{2}[-_][a-z]{2}|en|es|fr|de|it|pt|ja|nl|sv|zh)$/.test(part));
}

function isCareersIndex(url: URL, path: string[]) {
  const joined = path.join('/');
  if (!joined || /^(?:(?:company|about)\/careers|careers\/(?:search|searchjobs|jobs)|careers|jobs?|openings|open-positions|open-roles|positions|opportunities|vacancies|search|searchjobs|job-search)$/.test(joined)) return true;
  return (path.length === 1 && /^(?:jobs\.ashbyhq\.com|job-boards(?:\.eu)?\.greenhouse\.io|boards\.greenhouse\.io|jobs(?:\.eu)?\.lever\.co|apply\.workable\.com)$/.test(url.hostname))
    || (url.hostname === 'ats.rippling.com' && path.length === 2 && path[1] === 'jobs');
}

function queryJobIds(url: URL) {
  return [...url.searchParams].filter(([name, value]) => !!value.trim() && /^(?:gh_jid|jid|jobid|job_id|reqid|req_id|ashby_jid|postingid)$/i.test(name))
    .map(([, value]) => value.trim().toLowerCase());
}

function explicitClose(url: URL, path: string[]) {
  const query = url.searchParams;
  return /^(?:jobnotfound|job-not-found|not-found|404|expired|closed|private-typeform)$/.test(path.at(-1) ?? '')
    || query.get('rr_message') === 'job_not_found' || query.get('not_found') === 'true' || query.get('invalid') === '1'
    || query.get('expired') === 'true' || query.get('closed') === 'true';
}

function redirectsToCareers(original: URL, final: URL, jobPostings: number) {
  const from = pathParts(original), to = pathParts(final);
  const originalIds = queryJobIds(original);
  const postingPath = !isCareersIndex(original, from)
    && (from.length >= 2 || (from[0]?.length >= 20 && /(?:[-_][\da-f]{6,}|\d{4,})$/.test(from[0])));
  if (!originalIds.length && !postingPath) return false;
  if (explicitClose(final, to) && !explicitClose(original, from)) return true;
  if (queryJobIds(final).length) return false;
  if (postingPath) originalIds.push(from.at(-1)!);
  const finalParts = [...final.searchParams, ...new URLSearchParams(final.hash.slice(1))].flat()
    .flatMap(part => part.toLowerCase().split(/[^\p{L}\p{N}_-]+/u));
  if (originalIds.some(id => finalParts.includes(id)
    || (/^\d+$/.test(id) && finalParts.some(part => part.split(/[-_]/).includes(id))))) return false;
  if (final.searchParams.get('error') === 'true' && to.length < from.length) return true;
  const changedHost = original.hostname.replace(/^www\./, '') !== final.hostname.replace(/^www\./, '');
  return jobPostings !== 1 && isCareersIndex(final, to) && (to.length < from.length || changedHost);
}

export function classifyFetchedPage(originalUrl: string, response: FetchedJobPage | null, extracted?: string | null): JobPageClassification {
  if (!response) return { kind: 'inconclusive', reason: 'network-error' };
  if (response.kind === 'rate-limited' || response.status === 429) {
    return { kind: 'deferred', reason: 'http-429', retryAfter: response.kind === 'rate-limited' ? response.retryAfter : null };
  }
  const { status } = response;
  if (status === 404 || status === 410) return { kind: 'closed', reason: `http-${status}` };
  if (status === 202) return { kind: 'inconclusive', reason: 'http-202-challenge' };
  const body = response.body.toString('utf8');
  if (status === 403 && response.via === 'workday' && postingObject(body)?.errorCode === 'S22') {
    return { kind: 'closed', reason: 'ats-closed' };
  }
  const unsuccessful = status < 200 || status >= 300;
  const fallback = extracted?.trim() ? { kind: 'open' } as const : { kind: 'inconclusive', reason: 'unextractable' } as const;
  const final = URL.parse(response.finalUrl);
  const short = textLength(extracted ?? null) < 400;
  const contentType = response.contentType?.split(';', 1)[0]?.trim().toLowerCase();
  const site = sites.find(site => site.via === response.via);
  const isText = !contentType || contentType.startsWith('text/') || contentType === 'application/xhtml+xml';
  const markup = isText && !/^\s*[{[]/.test(body) && (body.match(/[\u0000\ufffd]/g)?.length ?? 0) <= body.length * 0.05;
  if ((unsuccessful || short) && markup && botWall.test(body)) return { kind: 'inconclusive', reason: 'bot-wall' };
  const original = URL.parse(originalUrl);
  const redirected = !unsuccessful && !site && original && final && original.href !== final.href;
  if (redirected && /\bmaintenance\b/i.test(final.pathname)) return { kind: 'inconclusive', reason: 'maintenance' };
  if (redirected && (/\b(?:login|signin|sign-in|sso|auth|error|500|503|unavailable)\b/i.test(final.pathname)
    || /^(?:auth|login|sso)\./i.test(final.hostname))) return { kind: 'inconclusive', reason: 'blocked-redirect' };

  const posting = site && !unsuccessful ? postingObject(body) : null;
  const document = markup && (unsuccessful || (status === 200 && !posting && (short || redirected))) ? parse(body) : null;
  const jobPostings = document && !unsuccessful ? findJobPostings(document).length : 0;
  const title = document?.querySelector('title')?.textContent?.trim() ?? '';
  const noscript = document ? [...document.querySelectorAll('noscript')].map(node => node.textContent).join(' ') : '';
  for (const element of document?.querySelectorAll('script, style, noscript, template, title, [hidden], [aria-hidden=true]') ?? []) element.remove();
  const visible = document?.body.innerText.replace(/[^\S\n]+/g, ' ').replace(/[‘’]/g, "'").replace(/ *\n+ */g, '\n').trim() ?? '';
  if (document && (unsuccessful || (short && visible.length <= 2500)) && challengeText.test(`${title} ${visible.replace(/\n/g, ' ')} ${noscript}`)) {
    return { kind: 'inconclusive', reason: 'bot-wall' };
  }
  if (unsuccessful) return { kind: 'inconclusive', reason: status >= 500 && status < 600 ? 'http-5xx' : `http-${status}` };
  if (site) {
    const reason = status === 200 && (posting || markup) ? site.classifyClosed(posting, final) : null;
    if (reason) return { kind: 'closed', reason };
    return posting ? fallback : { kind: 'inconclusive', reason: 'invalid-ats-payload' };
  }
  if (!markup) return { kind: 'inconclusive', reason: 'unsupported-body' };
  if (!document) return fallback;
  if (!extracted?.trim() && /^(?:loading[.\s…]*)?$/i.test(visible) && document.querySelector('#root, #app, #__next, #__nuxt')) return fallback;
  if (redirected && redirectsToCareers(original, final, jobPostings)) return { kind: 'closed', reason: 'redirect-to-careers' };
  if (short && jobPostings === 0 && visible.length <= 2500 && (
    closedNotice.some(pattern => pattern.test(`${title}\n${visible}`))
    || (visible.length < 1000 && /^(?:404(?:\b|$)|page not found\b)/i.test(title))
  )) return { kind: 'closed', reason: 'closed-page-pattern' };
  return fallback;
}
