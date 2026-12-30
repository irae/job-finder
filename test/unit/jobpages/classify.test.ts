import { describe, expect, it } from 'vitest';
import { classifyFetchedPage } from '../../../src/jobpages/classify.ts';
import type { FetchedJobPage } from '../../../src/jobpages/fetch.ts';

type Page = Extract<FetchedJobPage, { kind: 'page' }>;
const originalUrl = 'https://acme.example/jobs/123';
const page = (overrides: Partial<Page> = {}): Page => ({
  kind: 'page', via: 'http', status: 200, finalUrl: originalUrl, contentType: 'text/html',
  body: Buffer.from('<p>Work on a small fictional observatory team.</p>'), ...overrides,
});

const atsPage = (via: string, payload: unknown, status = 200) => page({
  via, status, contentType: 'application/json', body: Buffer.from(JSON.stringify(payload)),
});

describe('classifyFetchedPage', () => {
  it.each([404, 410])('closes HTTP %s even if text was extracted', status => {
    expect(classifyFetchedPage(originalUrl, page({ status }), 'Some text'))
      .toEqual({ kind: 'closed', reason: `http-${status}` });
  });

  it('preserves retry instructions when rate limited', () => {
    expect(classifyFetchedPage(originalUrl, { kind: 'rate-limited', status: 429, retryAfter: '120' }))
      .toEqual({ kind: 'deferred', reason: 'http-429', retryAfter: '120' });
    expect(classifyFetchedPage(originalUrl, page({ status: 429 })))
      .toEqual({ kind: 'deferred', reason: 'http-429', retryAfter: null });
  });

  it.each([
    [202, 'http-202-challenge'], [403, 'http-403'], [503, 'http-5xx'], [401, 'http-401'],
    [422, 'http-422'], [302, 'http-302'],
  ])('leaves HTTP %s inconclusive even with extracted text', (status, reason) => {
    expect(classifyFetchedPage(originalUrl, page({ status }), 'Some text'))
      .toEqual({ kind: 'inconclusive', reason });
  });

  it.each([
    [403, '<title>Just a moment...</title>'],
    [503, '<p>Access Denied</p><p>Reference #123</p>'],
    [401, '<noscript>Enable JavaScript and cookies to continue.</noscript>'],
  ])('recognizes a challenge even on HTTP %s', (status, challenge) => {
    expect(classifyFetchedPage(originalUrl, page({ status, body: Buffer.from(challenge) })))
      .toEqual({ kind: 'inconclusive', reason: 'bot-wall' });
  });

  it.each([
    [404, 'closed', 'http-404'], [410, 'closed', 'http-410'],
    [429, 'deferred', 'http-429'], [202, 'inconclusive', 'http-202-challenge'],
  ])('keeps the HTTP %s classification even if the body looks like a challenge', (status, kind, reason) => {
    expect(classifyFetchedPage(originalUrl, page({ status, body: Buffer.from('<title>Just a moment...</title>') })))
      .toMatchObject({ kind, reason });
  });

  it('leaves a network failure or timeout inconclusive when there is no response', () => {
    expect(classifyFetchedPage(originalUrl, null)).toEqual({ kind: 'inconclusive', reason: 'network-error' });
  });

  it.each([
    ['greenhouse', { status: 404, error: 'Job not found' }],
    ['lever', { ok: false, error: 'Document not found' }],
    ['bamboohr', { type: 'not_found', title: 'Resource not found.' }],
  ])('uses the HTTP close reason for a %s API 404', (via, payload) => {
    expect(classifyFetchedPage(originalUrl, atsPage(via, payload, 404))).toEqual({ kind: 'closed', reason: 'http-404' });
  });

  it.each([
    ['lever', { state: 'closed', description: '<p>Old text</p>' }],
    ['lever', { state: 'ARCHIVED', description: '<p>Old text</p>' }],
    ['lever', { ok: false, error: 'Document not found' }],
    ['smartrecruiters', { active: false, jobAd: { sections: { jobDescription: { text: '<p>Old text</p>' } } } }],
    ['workable', { state: 'closed', description: '<p>Old text</p>' }],
    ['workable', { state: 'draft', description: '<p>Old text</p>' }],
    ['bamboohr', { type: 'not_found' }],
    ['dover', { active: false, user_provided_description: '<p>Old text</p>' }],
    ['workday', { jobPostingInfo: { canApply: false, jobDescription: '<p>Old text</p>' } }],
  ])('honors %s closure even in a 200 with extracted text', (via, payload) => {
    expect(classifyFetchedPage(originalUrl, atsPage(via, payload), 'Old text'))
      .toEqual({ kind: 'closed', reason: 'ats-closed' });
  });

  it.each([
    ['greenhouse', { status: 404, error: 'Job not found' }],
    ['greenhouse', { content: '' }],
    ['lever', { description: '', lists: [] }],
    ['smartrecruiters', { jobAd: { sections: {} } }],
    ['oracle', { items: [], count: 0, hasMore: false }],
    ['oracle', { items: [{ ExternalDescriptionStr: null, ExternalResponsibilitiesStr: ' ' }] }],
    ['workable', { description: '' }],
    ['bamboohr', { result: { jobOpening: null } }],
    ['dover', { user_provided_description: ' ' }],
    ['workday', { jobPostingInfo: null }],
  ])('recognizes the empty %s posting payload', (via, payload) => {
    expect(classifyFetchedPage(originalUrl, atsPage(via, payload))).toEqual({ kind: 'closed', reason: 'ats-empty' });
  });

  it('closes a Workday API response only for HTTP 403 with the exact JSON error code S22', () => {
    expect(classifyFetchedPage(originalUrl, atsPage('workday', { errorCode: 'S22' }, 403)))
      .toEqual({ kind: 'closed', reason: 'ats-closed' });
  });

  it.each([
    ['smartrecruiters', { httpCode: 400, code: 'ILLEGAL_ARGUMENT', message: 'Company identifiers do not match' }, 400, 'http-400'],
    ['workday', { errorCode: 's22' }, 403, 'http-403'],
    ['workday', { errorCode: 'S22 ' }, 403, 'http-403'],
    ['workday', { errorCode: 'S22' }, 422, 'http-422'],
    ['workday', { errorCode: 'S22' }, 200, 'unextractable'],
    ['http', { errorCode: 'S22' }, 403, 'http-403'],
    ['greenhouse', { errorCode: 'S22' }, 403, 'http-403'],
    ['workday', { widget: 'redirect', url: '/External/job/Remote/Senior-Engineer_R1' }, 200, 'unextractable'],
    ['workday', { error: 'Temporary backend failure' }, 200, 'unextractable'],
    ['greenhouse', { error: 'Temporary backend failure' }, 200, 'unextractable'],
  ])('does not close on inconclusive %s payloads', (via, payload, status, reason) => {
    expect(classifyFetchedPage(originalUrl, atsPage(via, payload, status))).toEqual({ kind: 'inconclusive', reason });
  });

  it('does not close on the string S22 in a non-JSON Workday 403 response', () => {
    const body = Buffer.from('<p>Workday error S22</p>');
    expect(classifyFetchedPage(originalUrl, page({ via: 'workday', status: 403, body })))
      .toEqual({ kind: 'inconclusive', reason: 'http-403' });
  });

  it.each(['<html>Temporary proxy error</html>', 'null', '[]'])('leaves a malformed ATS posting inconclusive: %s', body => {
    expect(classifyFetchedPage(originalUrl, page({ via: 'oracle', body: Buffer.from(body) }), 'Some text').kind)
      .toBe('inconclusive');
  });

  it.each(['https://apply.workable.com/oops', 'https://apply.workable.com/acme/?not_found=true'])('closes a Workable API response redirected to %s', finalUrl => {
    expect(classifyFetchedPage(originalUrl, page({ via: 'workable', finalUrl, body: Buffer.from('<title>Workable</title>') })))
      .toEqual({ kind: 'closed', reason: 'ats-closed' });
  });

  it('does not treat a challenge as Workable closure evidence', () => {
    const body = Buffer.from('<p>Verify you are human</p>');
    expect(classifyFetchedPage(originalUrl, page({ via: 'workable', finalUrl: 'https://apply.workable.com/oops', body })))
      .toEqual({ kind: 'inconclusive', reason: 'bot-wall' });
  });

  it.each([
    ['greenhouse', { content: '<p>Current description</p>' }],
    ['lever', { description: '', lists: [{ content: '<li>Current requirements</li>' }] }],
    ['smartrecruiters', { active: true, jobAd: { sections: { jobDescription: { text: '<p>Current description</p>' } } } }],
    ['oracle', { items: [{ ExternalQualificationsStr: '<p>Current qualifications</p>' }] }],
    ['workable', { state: 'published', description: '<p>Current description</p>' }],
    ['workable', { state: 'unrecognized', description: '<p>Current description</p>' }],
    ['bamboohr', { result: { jobOpening: { description: '<p>Current description</p>' } } }],
    ['dover', { active: true, user_provided_description: '<p>Current description</p>' }],
    ['workday', { jobPostingInfo: { jobDescription: '<p>Current description</p>' } }],
  ])('accepts a live %s posting with extracted text', (via, payload) => {
    expect(classifyFetchedPage(originalUrl, atsPage(via, payload), 'Current description')).toEqual({ kind: 'open' });
  });

  it.each([
    [originalUrl, 'https://acme.example/careers'],
    ['https://acme.example/jobs/123', 'https://acme.example/careers?position=1234#job/9123'],
    ['https://acme.example/jobs/123', 'https://acme.example/careers?position=123&rr_message=job_not_found'],
    ['https://acme.example/jobs/123', 'https://acme.example/careers?gh_jid=123&rr_message=job_not_found'],
    ['https://acme.example/en-us/careers/positions/123', 'https://acme.example/en_US/careers/SearchJobs'],
    [originalUrl, 'https://acme.example/'],
    [originalUrl, 'https://jobs.ashbyhq.com/acme'],
    ['https://ats.example/acme/jobs/11111111-1111-1111-1111-111111111111', 'https://ats.example/acme/jobs?rr_message=job_not_found'],
    ['https://job-boards.eu.greenhouse.io/acme/jobs/9999', 'https://job-boards.eu.greenhouse.io/acme?error=true'],
    [originalUrl, 'https://support.example/jobs/JobNotFound'],
  ])('closes a redirect from %s to the non-posting destination %s even with extracted text', (from, finalUrl) => {
    expect(classifyFetchedPage(from, page({ finalUrl }), 'Current openings '.repeat(40)))
      .toEqual({ kind: 'closed', reason: 'redirect-to-careers' });
  });

  it.each([
    ['https://acme.example/jobs/9999?gh_jid=9999', 'https://acme.example/jobs/?gh_jid=9999'],
    ['https://acme.example/careers/positions/9999?gh_jid=9999', 'https://acme.example/en-gb/careers/positions/9999?gh_jid=9999'],
    ['http://acme.example/jobs/123', 'https://www.acme.example/jobs/123/?utm_medium=web'],
    ['https://acme.example/jobs/123', 'https://acme.example/careers?position=123'],
    ['https://acme.example/jobs/123', 'https://acme.example/careers#%2Fposting%2F123'],
    ['https://acme.example/jobs/123', 'https://acme.example/careers#posting-123'],
    ['https://acme.example/careers?postingid=123', 'https://jobs.acme.example/?opening=123'],
    ['https://acme.example/company/careers/#engineer', 'https://jobs.acme.example/'],
    [originalUrl, 'https://acme.example/careers/specialist'],
  ])('keeps a live redirect from %s to %s open', (from, finalUrl) => {
    expect(classifyFetchedPage(from, page({ finalUrl }), 'Current description')).toEqual({ kind: 'open' });
  });

  it('keeps a redirect to a shorter path with a single JobPosting open', () => {
    const body = Buffer.from('<script type="application/ld+json">{"@graph":[{"@type":["Thing","JobPosting"]}]}</script>');
    expect(classifyFetchedPage(originalUrl, page({ finalUrl: 'https://acme.example/careers', body }), 'Live description'))
      .toEqual({ kind: 'open' });
  });

  it.each(['https://acme.example/jobs-maintenance', 'https://acme.example/sign-in', 'https://login.acme.example/'])(
    'leaves a maintenance or authentication redirect to %s inconclusive', finalUrl => {
      expect(classifyFetchedPage(originalUrl, page({ finalUrl }), 'This job was closed.').kind).toBe('inconclusive');
    },
  );

  it('does not mistake an invalid URL for a careers redirect', () => {
    expect(classifyFetchedPage(originalUrl, page({ finalUrl: 'not a URL' }), 'Live description')).toEqual({ kind: 'open' });
  });

  it.each([
    '<title>Position Closed</title><p>Sorry, this position is no longer accepting applications.</p>',
    '<main><h1>Sorry, this job has expired</h1><p>View other openings</p></main>',
    '<main><h1>Job not found</h1></main>',
    '<main><p>The job listing was recently taken down and is no longer available for applications.</p></main>',
    '<main><p>Sorry, we couldn&rsquo;t find this job.</p></main>',
    '<main><p>This position has been <em>filled</em>.</p></main>',
  ])('closes a short page with clear job-specific notice: %s', html => {
    expect(classifyFetchedPage(originalUrl, page({ body: Buffer.from(html) })))
      .toEqual({ kind: 'closed', reason: 'closed-page-pattern' });
    expect(classifyFetchedPage(originalUrl, page({ body: Buffer.from(html) }), 'Short extracted text'))
      .toEqual({ kind: 'closed', reason: 'closed-page-pattern' });
  });

  it('keeps a JobPosting open even if its page mentions another filled position', () => {
    const body = Buffer.from('<script type="application/ld+json">{"@type":"JobPosting"}</script><p>This job has been filled.</p>');
    expect(classifyFetchedPage(originalUrl, page({ body }), 'Develop closed-loop controls. Apply until the position is filled.'))
      .toEqual({ kind: 'open' });
  });

  it.each([
    '<p>Applications are accepted until the position is filled.</p>',
    '<p>This position is closed to agency candidates.</p>',
    '<p>We are no longer accepting applications for our summer program. Apply for the fall program here.</p>',
    '<script>const message = "Job not found";</script><p>Short posting</p>',
    '<p>Page not found</p>',
  ])('does not treat ambiguous or non-visible text as a closure: %s', html => {
    expect(classifyFetchedPage(originalUrl, page({ body: Buffer.from(html) }), 'Short posting')).toEqual({ kind: 'open' });
  });

  it('does not apply a stub-page pattern to a long unextractable page', () => {
    const body = Buffer.from(`<h1>Job not found</h1><p>${'Lengthy unrelated text. '.repeat(150)}</p>`);
    expect(classifyFetchedPage(originalUrl, page({ body }))).toEqual({ kind: 'inconclusive', reason: 'unextractable' });
  });

  it.each([
    '<title>Just a moment...</title><script src="https://challenges.cloudflare.com/example"></script>',
    '<script>window.gokuProps={}; window.awsWafCookieDomainList=[];</script>',
    '<p>Access Denied</p><p>Reference #123</p>',
    '<p>Verify you are human</p>',
    '<noscript>Enable JavaScript and cookies to continue.</noscript>',
  ])('lets a challenge take precedence over a redirect or a closed-page notice: %s', challenge => {
    const body = Buffer.from(`${challenge}<p>Job not found</p>`);
    expect(classifyFetchedPage(originalUrl, page({ body }))).toEqual({ kind: 'inconclusive', reason: 'bot-wall' });
    expect(classifyFetchedPage(originalUrl, page({ body, finalUrl: 'https://acme.example/careers' }), 'Temporary stub'))
      .toEqual({ kind: 'inconclusive', reason: 'bot-wall' });
  });

  it('does not confuse an ordinary form captcha with a challenge', () => {
    const body = Buffer.from('<div id="root"></div><script src="https://www.google.com/recaptcha/api.js"></script>');
    expect(classifyFetchedPage(originalUrl, page({ body }))).toEqual({ kind: 'inconclusive', reason: 'unextractable' });
    expect(classifyFetchedPage(originalUrl, page({ body }), 'Live description')).toEqual({ kind: 'open' });
    expect(classifyFetchedPage(originalUrl, page({ body, finalUrl: 'https://acme.example/careers' })))
      .toEqual({ kind: 'inconclusive', reason: 'unextractable' });
  });

  it('leaves a redirect to a loading-only JS shell inconclusive', () => {
    const body = Buffer.from('<div id="app"><p>Loading…</p></div><script src="/app.js"></script>');
    expect(classifyFetchedPage(originalUrl, page({ body, finalUrl: 'https://acme.example/careers' })))
      .toEqual({ kind: 'inconclusive', reason: 'unextractable' });
  });

  it.each([
    { body: Buffer.from('\u0000'.repeat(20) + 'Job not found') },
    { contentType: 'image/jpeg' },
    { contentType: 'application/json', body: Buffer.from('{"message":"Job not found"}') },
  ])('does not treat an unsupported body as a redirect to careers', overrides => {
    expect(classifyFetchedPage(originalUrl, page({ ...overrides, finalUrl: 'https://acme.example/careers' })).kind)
      .toBe('inconclusive');
  });

  it('requires extracted text to call an otherwise ordinary page open', () => {
    expect(classifyFetchedPage(originalUrl, page(), 'Work on a small fictional observatory team.')).toEqual({ kind: 'open' });
    expect(classifyFetchedPage(originalUrl, page(), ' \n ')).toEqual({ kind: 'inconclusive', reason: 'unextractable' });
  });
});
