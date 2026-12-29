import { parse, textLength, toMarkdown } from './markdown.ts';

export interface Extracted { method: string; description: string }

function postings(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(postings);
  if (!value || typeof value !== 'object') return [];
  const node = value as Record<string, unknown>;
  const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
  return [...(types.includes('JobPosting') ? [node] : []), ...postings(node['@graph'])];
}

function markdownUnlessLinks(element: Element) {
  const links = [...element.querySelectorAll('a')].reduce((sum, link) => sum + textLength(link.textContent), 0);
  return links < 0.4 * textLength(element.textContent) ? toMarkdown(element) : null;
}

export function findJobPostings(document: Document) {
  return [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap(script => {
    try { return postings(JSON.parse(script.textContent ?? '')); } catch { return []; }
  });
}

export function extractHtml(html: string): Extracted | null {
  const document = parse(html);
  const postingsFound = findJobPostings(document).filter(posting => typeof posting.description === 'string');
  const structured = postingsFound.length === 1 ? toMarkdown(postingsFound[0]!.description as string) : null;
  for (const element of document.querySelectorAll('script, style, noscript, template, nav, header, footer, aside, form, button, dialog, [role=navigation], [role=banner], [role=contentinfo], [aria-hidden=true]')) element.remove();
  for (const link of document.querySelectorAll('a')) {
    if (/^(apply( now| for this job)?|view all (jobs|openings)|back to (all )?jobs|share( this job)?)$/i.test(link.textContent?.trim() ?? '')) link.remove();
  }
  const best = [...document.body.querySelectorAll('[itemprop=description], [class*=description i], [id*=description i], [data-testid*=description i], [class*=job-details i], [class*=posting-body i]')]
    .map(element => ({ element, length: textLength(element.textContent) }))
    .sort((a, b) => b.length - a.length)[0];
  let semantic: string | null = null;
  for (const selector of ['article', 'main, [role=main]']) {
    const regions = document.body.querySelectorAll(selector);
    if (regions.length === 1) { semantic = markdownUnlessLinks(regions[0]!); break; }
  }
  const candidates: [string, string | null][] = [['json-ld', structured], ['selector', best ? markdownUnlessLinks(best.element) : null], ['semantic', semantic]];
  for (const [method, description] of candidates) {
    if (description && textLength(description) >= 250) return { method, description };
  }
  return null;
}
