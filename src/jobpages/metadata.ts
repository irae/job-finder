import { textLength } from './markdown.ts';

export type Facts = Record<string, string[]>;
export interface PageMetadata { posting: Facts; labels: Facts; meta: Facts }

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const usable = (text: string) => textLength(text) > 0 && text !== 'UNAVAILABLE' && !/\{\{|\[\[/.test(text);

export function facts(...sources: Record<string, unknown>[]): Facts {
  return Object.fromEntries([...new Set(sources.flatMap(Object.keys))].map((name): [string, string[]] =>
    [name, [...new Set(sources.flatMap(source => [source[name]].flat(2)).filter(item => typeof item === 'string').map(clean).filter(usable))]],
  ).filter(([, found]) => found.length));
}

export function factsOrNone(read: () => Facts): Facts {
  try { return read(); } catch { return {}; }
}

export const place = (...parts: unknown[]) => parts.filter(part => typeof part === 'string' && usable(part)).join(', ');

export function salary({ currency, min, max, period }: { currency?: unknown; min?: unknown; max?: unknown; period?: unknown }) {
  const amounts = [...new Set([min, max].filter(amount => ['number', 'string'].includes(typeof amount) && Number(amount) > 0).map(String))].join(' - ');
  return amounts && [currency, amounts, period].filter(part => typeof part === 'string' && part).join(' ');
}

export const list = (value: any): any[] => [value].flat().filter(item => item !== undefined && item !== null);
export const named = (value: any) => typeof value === 'string' ? value : value?.name;

export function jobPostingFacts(posting: any) {
  return facts({
    location: list(posting.jobLocation).map(({ name, address }) => typeof address === 'string' ? address
      : place(address?.addressLocality, address?.addressRegion, named(address?.addressCountry)) || name),
    applicantLocation: list(posting.applicantLocationRequirements).map(named),
    workArrangement: posting.jobLocationType,
    employmentType: posting.employmentType,
    salary: list(posting.baseSalary).map(({ currency, value, unitText }) => typeof value === 'object' && value
      ? salary({ currency, min: value.minValue ?? value.value, max: value.maxValue, period: value.unitText ?? unitText })
      : salary({ currency, min: value, period: unitText })),
    datePosted: posting.datePosted,
    validThrough: posting.validThrough,
  });
}

function microdataFacts(scope: Element) {
  const read = (name: string, within = scope) =>
    [...within.querySelectorAll(`[itemprop~="${name}"]`)].map(element => element.getAttribute('content') ?? element.textContent ?? '');
  const locations = [...scope.querySelectorAll('[itemprop~="jobLocation"]')].slice(0, 20);
  return facts({
    location: locations.map(location => place(read('addressLocality', location)[0], read('addressRegion', location)[0], read('addressCountry', location)[0])
      || (location.getAttribute('content') ?? location.textContent)),
    workArrangement: read('jobLocationType'),
    employmentType: read('employmentType'),
    datePosted: read('datePosted'),
    validThrough: read('validThrough'),
  });
}

const labels: [string, RegExp][] = [
  ['location', /^(?:(?:job|office|work|primary) )?locations?$/i],
  ['workArrangement', /^(?:(?:work|working|workplace|location|remote) (?:arrangement|model|type|setting|status|policy)|workplace)$/i],
  ['employmentType', /^(?:(?:employment|job|position|contract|time) type|commitment)$/i],
  ['salary', /^(?:base |annual )?(?:(?:salary|compensation)(?: range)?|pay range)$/i],
];
const labelled = (text: string) => labels.find(([, pattern]) => pattern.test(text.replace(/\s*:$/, '')))?.[0];

function valueAfter(label: Element) {
  const text = clean(label.textContent ?? '');
  for (let element: Element | null = label; element && clean(element.textContent ?? '') === text; element = element.parentElement) {
    for (let node = element.nextSibling; node; node = node.nextSibling) {
      if (node.nodeType !== 1 && node.nodeType !== 3) continue;
      const value = clean(node.textContent ?? '').replace(/^:\s*/, '');
      if (value) return value;
    }
  }
  return '';
}

function labelledFacts(document: Document) {
  const found: Record<string, string> = {};
  let candidates = 0;
  for (const element of document.body.querySelectorAll('h2, h3, h4, h5, h6, dt, th, td, strong, b, span, p, div, label, li')) {
    if (element.children.length) continue;
    const text = clean(element.textContent ?? '');
    if (text.length > 150) continue;
    const [, inlineLabel, inlineValue] = /^([^:]{3,30}):\s*(.+)$/.exec(text) ?? [];
    const name = labelled(inlineLabel ?? text);
    if (!name || (!inlineLabel && element.tagName === 'LI')) continue;
    if (++candidates > 200) break;
    if (found[name] || element.closest('nav, footer, select, form, a, [role=navigation]')) continue;
    const header = element.closest('header, [role=banner]');
    if (header && !header.closest('main, article')) continue;
    const value = inlineValue ?? valueAfter(element);
    if (value.length <= 120 && usable(value) && !labelled(value) && (name !== 'salary' || /\d/.test(value))) found[name] = value;
  }
  return facts(found);
}

function metaFacts(document: Document) {
  const read = (name: string) => document.querySelector(`meta[name="${name}"], meta[property="${name}"]`)?.getAttribute('content')?.slice(0, 500);
  return facts({
    title: document.querySelector('title')?.textContent,
    description: read('description'),
    'og:title': read('og:title'),
    'og:description': read('og:description'),
  });
}

export function pageMetadata(document: Document) {
  const scopes = [...document.querySelectorAll('[itemtype$="/JobPosting"]')];
  return {
    labels: labelledFacts(document),
    meta: metaFacts(document),
    microdata: scopes.length > 20 ? [] : scopes.map(scope => ({ scope, facts: microdataFacts(scope) })),
  };
}
