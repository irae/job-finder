import { embeddedPosting } from './embedded.ts';
import { parse, textLength, toMarkdown } from './markdown.ts';
import { factsOrNone, jobPostingFacts, pageMetadata, type PageMetadata } from './metadata.ts';

export interface Extracted { method: string; description: string; metadata: PageMetadata }

function postings(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(postings);
  if (!value || typeof value !== 'object') return [];
  const node = value as Record<string, unknown>;
  const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
  return [...(types.includes('JobPosting') ? [node] : []), ...postings(node['@graph'])];
}

function proseLength(element: Element) {
  const links = [...element.querySelectorAll('a')].reduce((sum, link) => sum + textLength(link.textContent), 0);
  return textLength(element.textContent) - links;
}

function markdownUnlessLinks(element: Element) {
  return proseLength(element) > 0.6 * textLength(element.textContent) ? toMarkdown(element) : null;
}

function contentCore(body: Element) {
  const prose = new Map<Node, number>();
  for (const element of [body, ...body.querySelectorAll('*')].reverse()) {
    prose.set(element, element.tagName === 'A' ? 0 : [...element.childNodes].reduce((sum, node) =>
      sum + (node.nodeType === 3 ? textLength(node.textContent) : prose.get(node) ?? 0), 0));
  }
  let core = body;
  for (;;) {
    const largest = [...core.children].reduce<Element | null>((best, child) => !best || prose.get(child)! > prose.get(best)! ? child : best, null);
    if (!largest || prose.get(largest)! < 0.7 * prose.get(core)! || /^(p|ul|ol|table)$/i.test(largest.tagName)) return core;
    core = largest;
  }
}

const postingWords = [/responsib|responsab/i, /requir|requis/i, /qualif/i, /experi[eê]n/i];
const readsLikePosting = (element: Element) => proseLength(element) < 40_000 && postingWords.filter(word => word.test(element.textContent ?? '')).length >= 3;

export function extractHtml(html: string): Extracted | null {
  const document = parse(html);
  const postingsFound = [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => {
    try { return postings(JSON.parse((script.textContent ?? '').replace(/[\x00-\x1f]/g, ' '))); } catch { return []; }
  }).filter(posting => typeof posting.description === 'string');
  const structured = postingsFound.length === 1 ? toMarkdown(postingsFound[0]!.description as string) : null;
  const appData = embeddedPosting(document);
  const embedded = appData ? toMarkdown(appData.html) : null;
  for (const element of document.querySelectorAll('script, style, noscript, template')) element.remove();
  const metadata = pageMetadata(document, postingsFound.length === 1 ? factsOrNone(() => jobPostingFacts(postingsFound[0])) : {}, appData?.facts ?? {});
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
  const core = contentCore(document.body);
  const wholeLength = Math.max(proseLength(core), textLength(embedded));
  const wholePosting = (element: Element | null | undefined) =>
    element && proseLength(element) >= 0.4 * wholeLength ? markdownUnlessLinks(element) : null;
  const candidates: [string, string | null][] = [['json-ld', structured], ['selector', wholePosting(best?.element)], ['semantic', wholePosting(semantic)],
    ['embedded', embedded], ['core', readsLikePosting(core) ? markdownUnlessLinks(core) : null]];
  for (const [method, description] of candidates) {
    if (description && textLength(description) >= 250) return { method, description, metadata };
  }
  return null;
}
