import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractDescription } from '../../../src/jobpages/extract.ts';
import { toMarkdown } from '../../../src/jobpages/markdown.ts';

const fixture = (name: string) => readFileSync(new URL(`../../fixtures/job-pages/${name}`, import.meta.url));
const page = (name: string, via = 'http', status = 200) => ({
  via, status, contentType: name.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/html', body: fixture(name),
});

const sections = ['## About the role', '**Senior Software Engineer**', '### Responsibilities', '-   Mentor engineers\n    -   Run code reviews', '### Requirements', '2.  Experience with SQL & queues', 'learning budget'];

describe('toMarkdown', () => {
  it('keeps structure, decodes escaped HTML and drops scripts, media and forms', () => {
    expect(toMarkdown('<p>A <em>b</em> &amp; <a href="https://e.example/?a=1&amp;b=2">c</a></p><ul><li>One<ul><li>Two</li></ul></li></ul><script>x()</script><img src=x onerror=alert(1)><form><button>Apply</button></form>'))
      .toBe('A *b* & [c](https://e.example/?a=1&b=2)\n\n-   One\n    -   Two');
    expect(toMarkdown('Intro &lt;p&gt;Fish &amp;amp; chips&lt;/p&gt;')).toBe('Intro\n\nFish & chips');
    expect(toMarkdown('<p> </p><script>only()</script>')).toBeNull();
    expect(toMarkdown('<p>Use the &lt;body&gt; element</p>')).toBe('Use the <body\\> element');
  });
});

describe('extractDescription', () => {
  it.each([
    ['greenhouse.json', 'greenhouse'],
    ['workday.json', 'workday'],
    ['workable.json', 'workable'],
    ['bamboohr.json', 'bamboohr'],
    ['oracle.json', 'oracle'],
    ['dover.json', 'dover'],
  ])('reads the posting field of %s', (name, via) => {
    const result = extractDescription(page(name, via));
    expect(result?.method).toBe(via);
    for (const section of sections) expect(result?.description).toContain(section);
    expect(result?.description).not.toMatch(/Other job|Internal only|First Name|Why us/);
  });

  it('labels Workable requirements and benefits and keeps Oracle corporate copy last', () => {
    expect(extractDescription(page('workable.json', 'workable'))!.description).toMatch(/### Responsibilities[\s\S]*### Requirements\n\n1\.  5\+ years[\s\S]*### Benefits\n\nWe offer/);
    expect(extractDescription(page('oracle.json', 'oracle'))!.description).toMatch(/learning budget\.\n\nExample Co is an equal opportunity employer\.$/);
  });

  it('joins Lever description, lists, salary and closing in order', () => {
    const { description } = extractDescription(page('lever.json', 'lever'))!;
    expect(description).not.toContain('plain');
    const order = ['About the role', '### Responsibilities', '-   Mentor engineers', '### Requirements', 'Salary range', 'learning budget'].map(part => description.indexOf(part));
    expect(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1]!))).toBe(true);
  });

  it('keeps SmartRecruiters text sections in order and skips empty and non-text ones', () => {
    const { description } = extractDescription(page('smartrecruiters.json', 'smartrecruiters'))!;
    expect(description.startsWith('## Company Description')).toBe(true);
    expect(description.indexOf('## Qualifications')).toBeGreaterThan(description.indexOf('## Job Description'));
    expect(description).not.toMatch(/Additional Information|video\.example/);
  });

  it.each([
    ['json-ld.html', 'json-ld'],
    ['selector.html', 'selector'],
    ['semantic.html', 'semantic'],
    ['summary-json-ld.html', 'selector'],
  ])('extracts %s with %s and leaves site chrome out', (name, method) => {
    const result = extractDescription(page(name));
    expect(result?.method).toBe(method);
    for (const section of sections) expect(result?.description).toContain(section);
    expect(result?.description).not.toMatch(/All jobs|Submit application|Privacy|Related jobs|track|Apply|View All/i);
  });

  it('returns the whole posting when only its pay section carries a description class', () => {
    const { description } = extractDescription(page('nested-fragment.html'))!;
    for (const part of ['Example Co delivers parcels', ...sections, 'How we take care of you', '$100,000 - $140,000 USD', 'welcomes applications']) expect(description).toContain(part);
    expect(description).not.toMatch(/All jobs|Privacy|track/);
  });

  it.each(['embedded-data-page.html', 'embedded-next-data.html', 'embedded-script.html', 'embedded-stream.html'])('reads the posting that %s only carries as app data', name => {
    const result = extractDescription(page(name));
    expect(result?.method).toBe('embedded');
    for (const section of sections) expect(result?.description).toContain(section);
    expect(result?.description).not.toMatch(/All jobs|Privacy|track|delivers parcels|Another opening|cookies|error occurred|\{\{|&lt;/);
  });

  it('reads a JSON-LD posting with raw line breaks inside its strings', () => {
    const body = Buffer.from(fixture('json-ld.html').toString('utf8').replace('&lt;h3&gt;Responsibilities', '\r\n\t&lt;h3&gt;Responsibilities'));
    const result = extractDescription({ via: 'http', status: 200, contentType: 'text/html', body });
    expect(result?.method).toBe('json-ld');
    for (const section of sections) expect(result?.description).toContain(section);
  });

  it('returns the structured facts, sidebar facts and meta tags of a page next to its description', () => {
    expect(extractDescription(page('json-ld.html'))!.metadata).toEqual({
      posting: {
        location: ['Toronto, ON, Canada', 'Remote - USA'], applicantLocation: ['Canada', 'United States'], workArrangement: ['TELECOMMUTE'],
        employmentType: ['FULL_TIME'], salary: ['USD 190000 - 260000 YEAR'], datePosted: ['2026-01-05'], validThrough: ['2026-03-05'],
      },
      labels: { location: ['Canada only'], workArrangement: ['Remote'], employmentType: ['Full time'], salary: ['$190K – $260K'] },
      meta: { title: ['Senior Software Engineer'], 'og:title': ['Senior Software Engineer @ Example Co'], description: ['Remote in Canada & the USA'] },
    });
  });

  it('reads microdata and inline labels, and leaves unrendered templates out', () => {
    expect(extractDescription(page('selector.html'))!.metadata).toEqual({
      posting: { location: ['Lisbon, PT'], employmentType: ['Full-time'], datePosted: ['2026-11-06'] },
      labels: { location: ['Lisbon, Portugal'], workArrangement: ['Hybrid'] },
      meta: { title: ['Senior Software Engineer'] },
    });
  });

  it.each([
    ['greenhouse', { location: ['Remote - Canada'], office: ['Toronto'], workArrangement: ['Remote'], employmentType: ['Full-time'], department: ['Engineering'], datePosted: ['2026-10-15T13:38:29-04:00'] }],
    ['lever', { location: ['Graz', 'Vienna'], country: ['AT'], workArrangement: ['hybrid'], employmentType: ['Full-time'], salary: ['EUR 100000 - 150000 per-year-salary'], department: ['Engineering', 'Platform'] }],
    ['workday', { location: ['US-Remote', 'CA-Remote'], country: ['United States of America'], workArrangement: ['Remote'], employmentType: ['Full time'], datePosted: ['2026-11-20'], validThrough: ['2026-12-31'] }],
    ['workable', { location: ['Austin, Texas, United States', 'Canada'], workArrangement: ['remote'], employmentType: ['full'], department: ['Engineering'], datePosted: ['2026-10-06T00:00:00.000Z'] }],
    ['bamboohr', { location: ['Canada'], workArrangement: ['Remote'], employmentType: ['Full-Time'], salary: ['$125,000 - $150,000'], department: ['Engineering'], datePosted: ['2026-07-06'] }],
    ['oracle', { location: ['LISBON, Portugal', 'PORTO, Portugal'], workArrangement: ['Remote'], employmentType: ['Full time'], datePosted: ['2026-06-26T17:02:19+00:00'] }],
    ['smartrecruiters', { location: ['Arlington, VA, United States'], workArrangement: ['Remote'], employmentType: ['Full-time'], salary: ['USD 165000 - 200000 YEARLY'], department: ['Engineering'], datePosted: ['2026-10-12T18:12:44.170Z'] }],
    ['dover', { location: ['United Kingdom', 'Ireland'], workArrangement: ['REMOTE'], employmentType: ['FULL_TIME'], salary: ['GBP 90000 - 120000 YEARLY'] }],
  ])('returns the facts of a %s posting', (via, posting) => {
    expect(extractDescription(page(`${via}.json`, via))!.metadata).toEqual({ posting, labels: {}, meta: {} });
  });

  it('keeps only the start of a meta tag that repeats the whole posting', () => {
    const html = fixture('semantic.html').toString('utf8').replace('</title>', `</title><meta property="og:description" content="${'Deliver parcels. '.repeat(200)}">`);
    const { metadata } = extractDescription({ via: 'http', status: 200, contentType: 'text/html', body: Buffer.from(html) })!;
    expect(metadata.meta['og:description']![0]).toMatch(/^Deliver parcels\. Deliver/);
    expect(metadata.meta['og:description']![0]!.length).toBeLessThanOrEqual(500);
  });

  it('keeps the description when a fact has an unexpected shape', () => {
    const html = fixture('json-ld.html').toString('utf8').replace('"jobLocation": [', '"jobLocation": [null, ');
    const broken = extractDescription({ via: 'http', status: 200, contentType: 'text/html', body: Buffer.from(html) })!;
    expect(broken.description).toContain('## About the role');
    expect(broken.metadata.posting).toEqual({});
    expect(broken.metadata.labels.location).toEqual(['Canada only']);
    const posting = { ...JSON.parse(fixture('greenhouse.json').toString('utf8')), offices: 'Toronto' };
    const api = extractDescription({ via: 'greenhouse', status: 200, contentType: 'application/json', body: Buffer.from(JSON.stringify(posting)) })!;
    expect(api.description).toContain('## About the role');
    expect(api.metadata.posting).toEqual({});
  });

  it('returns the facts an app data posting carries', () => {
    expect(extractDescription(page('embedded-data-page.html'))!.metadata.posting).toEqual({ location: ['Remote'], employmentType: ['Full-time'], salary: ['$150K - $180K'] });
    expect(extractDescription(page('embedded-next-data.html'))!.metadata.posting).toEqual({ location: ['Remote'] });
    expect(extractDescription(page('embedded-script.html'))!.metadata.posting).toEqual({ location: ['Springfield'], workArrangement: ['Remote'], employmentType: ['Full-time'], department: ['Engineering'] });
    expect(extractDescription(page('embedded-stream.html'))!.metadata.posting).toEqual({ location: ['Remote'], department: ['Engineering'] });
    const visible = extractDescription(page('embedded-parts.html'))!;
    expect(visible.method).toBe('semantic');
    expect(visible.metadata.posting).toEqual({ location: ['Remote (Canada)', 'Remote (Toronto, ON, CA)'], employmentType: ['SALARIED_FT'], department: ['Engineering'] });
  });

  it('finds nothing when a site posting has unexpected shapes instead of throwing', () => {
    const body = Buffer.from(JSON.stringify({ jobAd: { sections: { jobDescription: { title: 5, text: '<p>Real text</p>' } } } }));
    expect(extractDescription({ via: 'smartrecruiters', status: 200, contentType: 'application/json', body })).toBeNull();
  });

  it('finds the description when optional html, head and body tags are omitted', () => {
    const html = fixture('selector.html').toString('utf8');
    const section = html.slice(html.indexOf('<section'), html.indexOf('</section>') + 10);
    for (const variant of [html.replace(/<\/?(html|head|body)>/g, ''), html.replace(/<\/?body>/g, ''), `<!doctype html>${section}`, `<!doctype html><body>${section}`, `<!-- <body> --><!doctype html>${section}`]) {
      expect(extractDescription({ via: 'http', status: 200, contentType: 'text/html', body: Buffer.from(variant) })?.method).toBe('selector');
    }
  });

  it('never takes the whole page when the body itself carries a description class', () => {
    const html = fixture('selector.html').toString('utf8').replace('<body>', '<body class="job-details"><p>Unrelated company news that is not part of the posting.</p>');
    const result = extractDescription({ via: 'http', status: 200, contentType: 'text/html', body: Buffer.from(html) });
    expect(result?.method).toBe('selector');
    expect(result?.description).not.toContain('Unrelated company news');
  });

  it('finds nothing in a doctype-only HTML body instead of throwing', () => {
    expect(extractDescription({ via: 'http', status: 200, contentType: 'text/html', body: Buffer.from('<!doctype html>') })).toBeNull();
  });

  it('finds nothing in JavaScript shells, job lists, redirect envelopes, error pages and broken API bodies', () => {
    expect(extractDescription(page('shell.html'))).toBeNull();
    expect(extractDescription(page('job-list.html'))).toBeNull();
    expect(extractDescription(page('landing.html'))).toBeNull();
    expect(extractDescription(page('workday-redirect.json'))).toBeNull();
    expect(extractDescription(page('json-ld.html', 'http', 404))).toBeNull();
    expect(extractDescription({ ...page('greenhouse.json', 'greenhouse'), body: Buffer.from('<html>oops') })).toBeNull();
  });
});
