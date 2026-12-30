import { textLength } from './markdown.ts';
import { facts, factsOrNone } from './metadata.ts';
import { escape } from './sites/site.ts';

type Node = Record<string, unknown>;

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
    try { yield JSON.parse(text.slice(start, end + 1)) as Node; start = end; } catch { continue; }
  }
}

function nextStream(scripts: string[]) {
  const stream = Buffer.from(scripts.map(script => {
    const chunk = /^\s*self\.__next_f\.push\((\[1,[\s\S]*\])\)\s*;?\s*$/.exec(script);
    return chunk ? JSON.parse(chunk[1]!)[1] : '';
  }).join(''));
  const texts = new Map<string, string>();
  let rest = '';
  let read = 0;
  for (const match of stream.toString('latin1').matchAll(/([0-9a-f]+):T([0-9a-f]+),/g)) {
    if (match.index < read) continue;
    const start = match.index + match[0].length;
    rest += stream.toString('utf8', read, match.index);
    read = start + parseInt(match[2]!, 16);
    texts.set(match[1]!, stream.toString('utf8', start, read));
  }
  rest += stream.toString('utf8', read);
  return rest.replace(/"\$([0-9a-f]+)"/g, (reference, id) => texts.has(id) ? JSON.stringify(texts.get(id)) : reference);
}

function* objects(value: unknown): Generator<Node> {
  if (!value || typeof value !== 'object') return;
  if (!Array.isArray(value)) yield value as Node;
  for (const child of Object.values(value)) yield* objects(child);
}

const before = ['introduction', 'jobdescriptionheader'];
const main = ['jobdescription', 'descriptionhtml', 'description', 'content'];
const after = ['responsibilities', 'requirements', 'qualifications', 'benefits', 'conclusion', 'jobdescriptionfooter'];

const normalized = (node: Node) => new Map(Object.entries(node).map(([key, value]) => [key.toLowerCase().replace(/[^a-z]/g, ''), value]));

function postingHtml(node: Node) {
  const details = (node.custom_fields as { details?: unknown } | undefined)?.details;
  if (Array.isArray(details)) {
    return details.filter(detail => typeof detail?.value === 'string' && detail.value.trim())
      .map(detail => `<h3>${escape(String(detail.name))}</h3>${detail.value}`).join('');
  }
  const parts = node.description as { company?: unknown; role?: unknown } | undefined;
  if (typeof parts?.role === 'string') return `${typeof parts.company === 'string' ? parts.company : ''}${parts.role}`;
  const fields = normalized({ ...node, ...node.jobPostingContent as Node | undefined });
  if (!['title', 'jobtitle', 'jobname', 'jobrolename'].some(key => fields.get(key))) return null;
  if (![...fields.keys()].some(key => /location|office|workplace|department/.test(key))) return null;
  const html = (key: string) => typeof fields.get(key) === 'string' ? fields.get(key) as string : '';
  const body = main.map(html).find(text => text.trim());
  return body ? [...before.map(html), body, ...after.map(html)].join('') : null;
}

function postingFacts(node: Node) {
  const fields = normalized(node);
  const read = (...keys: string[]) => keys.flatMap(key => fields.get(key)).map(value => {
    const names = value && typeof value === 'object' ? normalized(value as Node) : null;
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
  const found = new Map<string, Node>();
  for (const text of texts) for (const root of jsonObjects(text)) for (const node of objects(root)) {
    const html = postingHtml(node);
    if (html && textLength(html) >= 250 && !found.has(html)) found.set(html, node);
  }
  if (found.size !== 1) return null;
  const [[html, node]] = [...found] as [[string, Node]];
  return { html, facts: factsOrNone(() => postingFacts(node)) };
}
