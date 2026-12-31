import { textLength, toMarkdown } from './markdown.ts';
import { facts, factsOrNone } from './metadata.ts';
import { escape } from './sites/site.ts';

type Json = Record<string, unknown>;

function* jsonObjects(text: string) {
  let budget = 20 * text.length;
  for (let start = text.indexOf('{'); start >= 0 && budget > 0; start = text.indexOf('{', start + 1)) {
    if (!/^\{\s*"/.test(text.slice(start, start + 50))) continue;
    let depth = 0, end = start;
    for (let quoted = false; end < text.length; end++) {
      const char = text[end];
      if (quoted) { if (char === '\\') end++; else if (char === '"') quoted = false; }
      else if (char === '"') quoted = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) break;
    }
    budget -= end - start;
    try { yield JSON.parse(text.slice(start, end + 1)) as Json; start = end; } catch { continue; }
  }
}

function nextStream(scripts: string[]) {
  const stream = Buffer.from(scripts.flatMap(script => script.split('self.__next_f.push(').slice(1)).map(call => {
    const start = /^\s*\[\s*1\s*,\s*(?=")/.exec(call)?.[0].length;
    if (start === undefined) return '';
    let end = start + 1;
    while (end < call.length && call[end] !== '"') end += call[end] === '\\' ? 2 : 1;
    try { return JSON.parse(call.slice(start, end + 1)) as string; } catch { return ''; }
  }).join(''));
  const bytes = stream.toString('latin1');
  const texts = new Map<string, string>();
  const header = /([0-9a-f]{1,8}):T([0-9a-f]{1,8}),/g;
  let rest = '';
  let read = 0;
  for (let match = header.exec(bytes); match; match = header.exec(bytes)) {
    if (match.index !== read && bytes[match.index - 1] !== '\n') continue;
    const start = match.index + match[0].length;
    rest += stream.toString('utf8', read, match.index);
    read = header.lastIndex = start + parseInt(match[2]!, 16);
    texts.set(match[1]!, stream.toString('utf8', start, read));
  }
  rest += stream.toString('utf8', read);
  let budget = Math.max(4 * stream.length, 1_000_000);
  return rest.replace(/"\$([0-9a-f]{1,8})"/g, (reference, id) => {
    const text = texts.get(id);
    return text !== undefined && (budget -= text.length) >= 0 ? JSON.stringify(text) : reference;
  });
}

function* objects(root: unknown): Generator<Json> {
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (!Array.isArray(value)) yield value as Json;
    for (const child of Object.values(value)) pending.push(child);
  }
}

const introFields = ['introduction', 'jobdescriptionheader'];
const bodyFields = ['jobdescription', 'descriptionhtml', 'description', 'content'];
const closingFields = ['responsibilities', 'requirements', 'qualifications', 'benefits', 'conclusion', 'jobdescriptionfooter'];

const normalized = (node: Json) => new Map(Object.entries(node).map(([key, value]) => [key.toLowerCase().replace(/[^a-z]/g, ''), value]));

function postingHtml(node: Json) {
  const fields = normalized({ ...node, ...node.jobPostingContent as Json | undefined });
  if (![...fields.keys()].some(key => /location|office|workplace|department|employmenttype/.test(key))) return null;
  const details = (node.custom_fields as { details?: unknown } | undefined)?.details;
  const parts = node.description as { company?: unknown; role?: unknown } | undefined;
  if (node.name && Array.isArray(details)) {
    const html = details.filter(detail => typeof detail?.value === 'string' && detail.value.trim())
      .map(detail => `${typeof detail.name === 'string' ? `<h3>${escape(detail.name)}</h3>` : ''}${detail.value}`).join('');
    if (html) return html;
  }
  if (node.name && typeof parts?.role === 'string') return `${typeof parts.company === 'string' ? parts.company : ''}${parts.role}`;
  if (!['title', 'jobtitle', 'jobname', 'jobrolename'].some(key => fields.get(key))) return null;
  const html = (key: string) => typeof fields.get(key) === 'string' ? fields.get(key) as string : '';
  const body = bodyFields.map(html).find(text => text.trim());
  return body ? [...introFields.map(html), body, ...closingFields.map(html)].join('') : null;
}

function postingFacts(node: Json) {
  const fields = normalized(node);
  const read = (...keys: string[]) => keys.flatMap(key => fields.get(key)).map(value => {
    const names = value && typeof value === 'object' ? normalized(value as Json) : null;
    return names ? ['name', 'localizedname', 'formattedaddress', 'label'].map(key => names.get(key)).find(Boolean) : value;
  });
  return facts({
    location: read('location', 'locations', 'jobpostlocation', 'postinglocations', 'worklocations'),
    workArrangement: read('workplacetype', 'workarrangement'),
    employmentType: read('employmenttype', 'jobtype'),
    salary: read('salary', 'salaryrange', 'compensation'),
    department: read('department', 'departments'),
  });
}

export function embeddedPosting(document: Document) {
  const scripts = [...document.querySelectorAll('script:not([type="application/ld+json"])')].map(script => script.textContent ?? '');
  const texts = [
    ...[...document.querySelectorAll('[data-page]')].map(element => element.getAttribute('data-page') ?? ''),
    ...scripts.filter(script => !script.includes('self.__next_f')),
    nextStream(scripts),
  ].filter(text => /description|content|details/i.test(text));
  const found = new Map<string, Json>();
  for (const text of texts) for (const root of jsonObjects(text)) for (const node of objects(root)) {
    const html = postingHtml(node);
    const description = html && textLength(html) >= 250 ? toMarkdown(html) : null;
    if (!description || textLength(description) < 250 || found.has(description)) continue;
    if (found.size) return null;
    found.set(description, node);
  }
  for (const [description, node] of found) return { description, facts: factsOrNone(() => postingFacts(node)) };
  return null;
}
