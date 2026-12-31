import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractDescription } from '../../../src/jobpages/extract.ts';
import { toMarkdown } from '../../../src/jobpages/markdown.ts';

const fixture = (name: string) => readFileSync(new URL(`../../fixtures/job-pages/${name}`, import.meta.url));
const page = (name: string, via = 'http', status = 200) => ({
  via, status, contentType: name.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/html', body: fixture(name),
});

const sections = ['## About the role', '**Senior Software Engineer**', '### Responsibilities', '-   Mentor engineers\n    -   Run code reviews', '### Requirements', '2.  Experience with SQL & queues', 'learning budget'];

const extractHtmlText = (html: string) => extractDescription({ via: 'http', status: 200, contentType: 'text/html', body: Buffer.from(html) });
const after = (name: string, tag: string, html: string) => fixture(name).toString('utf8').replace(tag, tag + html);
const aboutCompany = '<p>Example Co started with one van and a map. People here like quiet mornings, long routes and good coffee.</p>'.repeat(30);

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

  it('skips a malformed fact and keeps the others', () => {
    const html = fixture('json-ld.html').toString('utf8').replace('"jobLocation": [', '"jobLocation": [null, ');
    const broken = extractHtmlText(html)!;
    expect(broken.description).toContain('## About the role');
    expect(broken.metadata.posting).toMatchObject({ location: ['Toronto, ON, Canada', 'Remote - USA'], applicantLocation: ['Canada', 'United States'] });
    const api = (via: string, change: object) => extractDescription({ via, status: 200, contentType: 'application/json',
      body: Buffer.from(JSON.stringify({ ...JSON.parse(fixture(`${via}.json`).toString('utf8')), ...change })) })!;
    expect(api('greenhouse', { offices: 5 }).metadata.posting).toMatchObject({ location: ['Remote - Canada'], department: ['Engineering'] });
    expect(api('smartrecruiters', { compensation: { min: true, max: 90000, currency: { code: 'USD' }, period: 'YEARLY' } }).metadata.posting.salary).toEqual(['90000 YEARLY']);
    expect(api('lever', { categories: { allLocations: [], location: 'Vienna' } }).metadata.posting.location).toEqual(['Vienna']);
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

  it.each([
    ['company text', aboutCompany],
    ['company text that uses posting words', aboutCompany + '<p>Our responsibilities, requirements, qualifications and experience shape every route.</p>'],
    ['a long list of related jobs', Array.from({ length: 40 }, (_, i) => `<div><a href="/jobs/${i}">Another opening in delivery ${i}</a><p>Engineering, remote</p></div>`).join('')],
    ['a very long page', aboutCompany.repeat(20)],
  ])('keeps the marked posting when %s stands beside it', (_, beside) => {
    for (const [name, tag, method] of [['selector.html', '</section>', 'selector'], ['semantic.html', '</main>', 'semantic']] as const) {
      const result = extractHtmlText(after(name, tag, `<div>${beside}</div>`));
      expect(result?.method).toBe(method);
      for (const section of sections) expect(result?.description).toContain(section);
      expect(result?.description).not.toMatch(/one van|Another opening/);
    }
  });

  it('returns the whole marked posting when a pay note inside it carries the description class', () => {
    const note = `<div class="description"><p>${'The final offer depends on skills, experience and other requirements. '.repeat(6)}</p></div>`;
    const html = `<main><h1>Route Planner</h1>${aboutCompany.slice(0, 2200)}</p>${note}</main>`;
    const result = extractHtmlText(html);
    expect(result?.method).toBe('semantic');
    expect(result?.description).toMatch(/Route Planner[\s\S]*one van[\s\S]*final offer/);
  });

  it('prefers a visible posting with a posting heading over a short JSON-LD text that the page does not show', () => {
    const description = `<p>${'Benefits include a learning budget and flexible hours. '.repeat(6)}</p>`;
    const script = `</title><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description, jobLocationType: 'TELECOMMUTE' })}</script>`;
    const result = extractHtmlText(fixture('semantic.html').toString('utf8').replace('</title>', script));
    expect(result?.method).toBe('semantic');
    expect(result?.metadata.posting.workArrangement).toEqual(['TELECOMMUTE']);
    const values = `<title>Job</title><article>${['Our values', 'Teams', 'Offices'].map(name => `<h2>${name}</h2>${aboutCompany.slice(0, 1090)}</p>`).join('')}</article>`;
    expect(extractHtmlText(values.replace('</title>', script))?.method).toBe('json-ld');
  });

  it('keeps a visible posting that mentions template braces when app data holds another job', () => {
    const other = { title: 'Depot Manager', location: 'Germany', description: `<p>${'Sell parcels in Germany. '.repeat(20)}</p>` };
    const html = after('selector.html', '</section>', `<script>var DATA = ${JSON.stringify(other)};</script>`).replace('Mentor engineers', 'Mentor engineers in {{title}} templates');
    const result = extractHtmlText(html);
    expect(result?.method).toBe('selector');
    expect(result?.metadata.posting.location).toEqual(['Lisbon, PT']);
  });

  it('reads the rendered label after an unrendered one', () => {
    const side = '<aside><p>Location: {{location}}</p><p>Location: Lisbon, Portugal</p></aside>';
    expect(extractHtmlText(after('semantic.html', '</main>', side))!.metadata.labels).toEqual({ location: ['Lisbon, Portugal'] });
  });

  it('reads stream chunks followed by other code in the same script', () => {
    const html = fixture('embedded-stream.html').toString('utf8').replace(/\]\)(;?)<\/script>/g, '])$1;window.track("a)")</script>');
    expect(html).toContain('window.track');
    expect(extractHtmlText(html)?.method).toBe('embedded');
  });

  it('keeps a JSON-LD posting with its own sections when the page adds much more around it', () => {
    const posting = `<p><strong>Requirements:</strong></p><ul>${'<li>Experience with routes, depots and parcels in a small team.</li>'.repeat(8)}</ul>`;
    const html = `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: posting })}</script><main>${posting}<h2>Responsibilities at similar jobs</h2>${aboutCompany}</main>`;
    expect(extractHtmlText(html)?.method).toBe('json-ld');
    expect(extractHtmlText(html)?.description).not.toContain('one van');
  });

  it('prefers the visible posting over a JSON-LD fragment of it', () => {
    const fragment = 'We offer remote work across the region and a learning budget. ' + 'The benefits guide lists every allowance in detail for each region. '.repeat(4);
    const long = '<p>The delivery team plans routes, answers depots and looks after what it ships, one short step at a time.</p>'.repeat(12);
    const html = fixture('semantic.html').toString('utf8').replace('<h3>Responsibilities', `${long}<h3>Responsibilities`)
      .replace('<p>We offer remote work across the region and a learning budget.</p>', `<p>${fragment}</p>`)
      .replace('</title>', `</title><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: `<p>${fragment}</p>`, jobLocationType: 'TELECOMMUTE' })}</script>`);
    const result = extractHtmlText(html);
    expect(result?.method).toBe('semantic');
    for (const section of sections) expect(result?.description).toContain(section);
    expect(result?.metadata.posting.workArrangement).toEqual(['TELECOMMUTE']);
  });

  it('ignores app data about another job when the posting is visible', () => {
    const other = { title: 'Depot Manager', location: 'Germany', description: `<p>${'Sell parcels in Germany. '.repeat(120)}</p>` };
    const culture = { custom_fields: { details: [{ name: 'Culture', value: other.description }] } };
    for (const data of [other, culture]) {
      const result = extractHtmlText(after('selector.html', '</section>', `<script>var DATA = ${JSON.stringify(data)};</script>`));
      expect(result?.method).toBe('selector');
      expect(result?.metadata.posting.location).toEqual(['Lisbon, PT']);
    }
    expect(extractHtmlText(`<main></main><script>var DATA = ${JSON.stringify(culture)};</script>`)).toBeNull();
  });

  it('leaves out facts of other jobs and of the site header', () => {
    const cards = ['Germany', 'United Kingdom'].map(place => `<div><h3>Location</h3><p>${place}</p><h3>Salary</h3><p>$1</p></div>`).join('');
    const html = after('json-ld.html', '</aside>', `<section>${cards}</section>`)
      .replace('<nav>', '<h2>Location</h2><p>Berlin office selector</p><nav>');
    expect(extractHtmlText(html)!.metadata.labels).toMatchObject({ location: ['Canada only'], salary: ['$190K – $260K'] });
    const microdata = '<div itemscope itemtype="https://schema.org/JobPosting"><span itemprop="employmentType">Contract</span></div>';
    expect(extractHtmlText(fixture('semantic.html').toString('utf8').replace('<main>', `${microdata}<main>`))!.metadata.posting).toEqual({});
  });

  it('skips framework comments and values without an amount between a label and its fact', () => {
    const side = '<aside><h2>Location</h2><!--v-if--><p>Remote, Canada</p><h2>Pay range</h2><p>See the benefits guide</p><h2>Schedule</h2><p>Social on Thursdays</p></aside>';
    expect(extractHtmlText(after('semantic.html', '</main>', side))!.metadata.labels).toEqual({ location: ['Remote, Canada'] });
  });

  it('reads a page whose stream scripts are malformed, repeated or look like chunk headers', () => {
    for (const script of ['self.__next_f.push([1, window.DATA])', 'self.__next_f.push([1,"a"]);self.__next_f.push([1,"b"]);', `self.__next_f.push([1,"x"])${' '.repeat(100_000)}!`]) {
      expect(extractHtmlText(after('semantic.html', '</main>', `<script>${script}</script>`))?.method).toBe('semantic');
    }
    const decoy = `<script>self.__next_f.push(${JSON.stringify([1, '2:"foo a:Tffff, bar"\n'])})</script>`;
    expect(extractHtmlText(fixture('embedded-stream.html').toString('utf8').replace('<script>self.__next_f.push([1', `${decoy}<script>self.__next_f.push([1`))?.method).toBe('embedded');
  });

  it('bounds the work of stream references that repeat a long text', () => {
    const stream = `0:T186a0,${'description '.repeat(8334).slice(0, 100_000)}\n1:[${'"$0",'.repeat(6000)}0]`;
    const started = performance.now();
    expect(extractHtmlText(after('semantic.html', '</main>', `<script>self.__next_f.push(${JSON.stringify([1, stream])})</script>`))?.method).toBe('semantic');
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('ignores short app data entries padded with markup and unnamed sections', () => {
    const decoy = { title: 'Other', location: 'NY', description: `<div class="${'x'.repeat(300)}">Short</div>` };
    expect(extractHtmlText(after('embedded-data-page.html', '<div data-page', '').replace('<footer>', `<script>var DECOY = ${JSON.stringify(decoy)};</script><footer>`))?.method).toBe('embedded');
    expect(extractHtmlText(fixture('embedded-script.html').toString('utf8').replace('"name": "Description", ', ''))?.description).toMatch(/^## About the role/);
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
