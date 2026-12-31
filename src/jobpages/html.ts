import { embeddedPosting } from './embedded.ts';
import { parse, textLength, toMarkdown } from './markdown.ts';
import { facts, factsOrNone, jobPostingFacts, pageMetadata, type PageMetadata } from './metadata.ts';

export interface Extracted { method: string; description: string; metadata: PageMetadata }

function postings(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(postings);
  if (!value || typeof value !== 'object') return [];
  const node = value as Record<string, unknown>;
  const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
  return [...(types.includes('JobPosting') ? [node] : []), ...postings(node['@graph'])];
}

function proseLengths(body: Element) {
  const prose = new Map<Node, number>();
  for (const element of [body, ...body.querySelectorAll('*')].reverse()) {
    prose.set(element, element.tagName === 'A' ? 0 : [...element.childNodes].reduce((sum, node) =>
      sum + (node.nodeType === 3 ? textLength(node.textContent) : prose.get(node) ?? 0), 0));
  }
  return prose;
}

export function findJobPostings(document: Document) {
  return [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => {
    try { return postings(JSON.parse((script.textContent ?? '').replace(/[\x00-\x1f]/g, ' '))); } catch { return []; }
  });
}

function contentCore(body: Element, prose: Map<Node, number>) {
  let core = body;
  for (;;) {
    const largest = [...core.children].reduce<Element | null>((best, child) => !best || prose.get(child)! > prose.get(best)! ? child : best, null);
    if (!largest || prose.get(largest)! < 0.7 * prose.get(core)! || /^(p|ul|ol|table)$/i.test(largest.tagName)) return core;
    core = largest;
  }
}

const postingWords = [/responsib|responsab/i, /requir|requis/i, /qualif/i, /experi[eê]n/i];
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const headings = (markdown: string) => markdown.match(/^(?:#{1,6} .+|\*\*.{1,80}\*\*:?)$/gm) ?? [];
const hasPostingHeading = (markdown: string) => headings(markdown).some(heading => postingWords.some(word => word.test(heading)));
const hasSections = (markdown: string) => headings(markdown).length >= 3 || hasPostingHeading(markdown);
const isUnrendered = (markdown: string) => /^#+ .*\{\{/m.test(markdown) || (markdown.includes('{{') && !hasSections(markdown));
const contains = (whole: string, part: string) => plain(whole).includes(plain(part).slice(0, 200));

export function extractHtml(html: string): Extracted | null {
  const document = parse(html);
  const postingsFound = findJobPostings(document).filter(posting => typeof posting.description === 'string');
  const structured = postingsFound.length === 1 ? toMarkdown(postingsFound[0]!.description as string) : null;
  const appData = embeddedPosting(document);
  for (const element of document.querySelectorAll('script, style, noscript, template')) element.remove();
  const { labels, meta, microdata } = pageMetadata(document);
  for (const element of document.querySelectorAll('nav, header, footer, aside, form, button, dialog, [role=navigation], [role=banner], [role=contentinfo], [aria-hidden=true]')) element.remove();
  for (const link of document.querySelectorAll('a')) {
    if (/^(apply( now| for this job)?|view all (jobs|openings)|back to (all )?jobs|share( this job)?)$/i.test(link.textContent?.trim() ?? '')) link.remove();
  }
  const best = [...document.body.querySelectorAll('[itemprop=description], [class*=description i], [id*=description i], [data-testid*=description i], [class*=job-details i], [class*=posting-body i]')]
    .map(element => ({ element, length: textLength(element.textContent) }))
    .sort((a, b) => b.length - a.length)[0];
  let semantic: Element | null = null;
  for (const selector of ['article', 'main, [role=main]']) {
    const regions = document.body.querySelectorAll(selector);
    if (regions.length === 1) { semantic = regions[0]!; break; }
  }
  const prose = proseLengths(document.body);
  const read = (element: Element | null | undefined) =>
    element && prose.get(element)! > 0.6 * textLength(element.textContent) ? toMarkdown(element) : null;
  const core = contentCore(document.body, prose);
  const readPosting = (element: Element | null, words: number) => element && prose.get(element)! < 40_000
    && postingWords.filter(word => word.test(element.textContent ?? '')).length >= words ? read(element) : null;
  const corePosting = readPosting(core, 3);
  const semanticPosting = readPosting(semantic, 2);
  const isFragment = (part: string, of: string | null) =>
    of && textLength(part) < Math.min(1000, 0.4 * textLength(of)) && !hasSections(part) && contains(of, part);
  const visible = [
    { method: 'selector', description: read(best?.element), element: best?.element },
    { method: 'semantic', description: read(semantic), element: semantic },
    { method: 'core', description: corePosting, element: core },
  ].flatMap(({ method, description, element }) =>
    description && textLength(description) >= 250 && !isFragment(description, corePosting) && !isFragment(description, semanticPosting)
      && !(appData && isUnrendered(description)) ? [{ method, description, element }] : []);
  const shown = visible[0]?.description;
  const structuredIsFragment = structured && shown && (contains(shown, structured) ? isFragment(structured, shown)
    : textLength(structured) < Math.min(1000, textLength(shown)) && !hasSections(structured) && hasPostingHeading(shown));
  const chosen = structured && textLength(structured) >= 250 && !structuredIsFragment ? { method: 'json-ld', description: structured, element: null }
    : visible[0] ?? (appData && { method: 'embedded', description: appData.description, element: null });
  if (!chosen) return null;
  const { method, description, element } = chosen;
  const scopes = element ? microdata.filter(({ scope }) => scope.contains(element) || element.contains(scope)) : microdata;
  return { method, description, metadata: { posting: facts(
    postingsFound.length === 1 ? factsOrNone(() => jobPostingFacts(postingsFound[0])) : {},
    appData && contains(description, appData.description) ? appData.facts : {},
    scopes.length === 1 ? scopes[0]!.facts : {},
  ), labels, meta } };
}
