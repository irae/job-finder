import { textLength } from './markdown.ts';

export type Facts = Record<string, string[]>;
export interface PageMetadata { posting: Facts; labels: Facts; meta: Facts }

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const usable = (text: string) => textLength(text) > 0 && text !== 'UNAVAILABLE' && !/\{\{|\[\[/.test(text);

export function facts(values: Record<string, unknown>): Facts {
  return Object.fromEntries(Object.entries(values).map(([name, value]): [string, string[]] =>
    [name, [...new Set([value].flat(2).filter(item => typeof item === 'string').map(clean).filter(usable))]],
  ).filter(([, found]) => found.length));
}

export function factsOrNone(read: () => Facts): Facts {
  try { return read(); } catch { return {}; }
}

export function mergeFacts(...sources: Facts[]): Facts {
  return facts(Object.fromEntries([...new Set(sources.flatMap(Object.keys))].map(name => [name, sources.map(source => source[name] ?? [])])));
}

export const place = (...parts: unknown[]) => parts.filter(part => typeof part === 'string' && usable(part)).join(', ');

export function salary({ currency, min, max, period }: { currency?: unknown; min?: unknown; max?: unknown; period?: unknown }) {
  const amounts = [...new Set([min, max].filter(amount => Number(amount) > 0).map(String))].join(' - ');
  return amounts && [currency, amounts, period].filter(Boolean).join(' ');
}

const list = (value: any): any[] => value === undefined || value === null ? [] : [value].flat();
const named = (value: any) => typeof value === 'string' ? value : value?.name;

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

function microdataFacts(document: Document) {
  const scope = document.querySelector('[itemtype$="/JobPosting"]');
  if (!scope) return {};
  const read = (name: string, within: Element = scope) =>
    [...within.querySelectorAll(`[itemprop~="${name}"]`)].map(element => element.getAttribute('content') ?? element.textContent ?? '');
  const locations = [...scope.querySelectorAll('[itemprop~="jobLocation"]')];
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
  ['employmentType', /^(?:(?:employment|job|position|contract|time) type|commitment|schedule)$/i],
  ['salary', /^(?:(?:base |annual )?(?:salary|pay|compensation)(?: range)?)$/i],
];
const labelled = (text: string) => labels.find(([, pattern]) => pattern.test(text.replace(/\s*:$/, '')))?.[0];

function valueAfter(label: Element) {
  const text = clean(label.textContent ?? '');
  for (let element: Element | null = label; element && clean(element.textContent ?? '') === text; element = element.parentElement) {
    for (let node = element.nextSibling; node; node = node.nextSibling) {
      const value = clean(node.textContent ?? '').replace(/^:\s*/, '');
      if (value) return value;
    }
  }
  return '';
}

function labelledFacts(document: Document) {
  const found: Record<string, string[]> = {};
  let candidates = 0;
  for (const element of document.body.querySelectorAll('h2, h3, h4, h5, h6, dt, th, td, strong, b, span, p, div, label, li')) {
    if (element.children.length) continue;
    const text = clean(element.textContent ?? '');
    if (text.length > 150) continue;
    const [, inlineLabel, inlineValue] = /^([^:]{3,30}):\s*(.+)$/.exec(text) ?? [];
    const name = labelled(inlineLabel ?? text);
    if (!name || (!inlineLabel && element.tagName === 'LI')) continue;
    if (++candidates > 200) break;
    if (element.closest('nav, footer, select, form, [role=navigation]')) continue;
    const value = inlineValue ?? valueAfter(element);
    if (value.length <= 120 && !labelled(value)) (found[name] ??= []).push(value);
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

export function pageMetadata(document: Document, ...posting: Facts[]): PageMetadata {
  return { posting: mergeFacts(...posting, factsOrNone(() => microdataFacts(document))), labels: labelledFacts(document), meta: metaFacts(document) };
}
