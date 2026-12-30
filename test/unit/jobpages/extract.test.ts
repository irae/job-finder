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
