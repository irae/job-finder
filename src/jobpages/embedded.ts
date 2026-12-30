import { escape } from './sites/site.ts';
import { textLength } from './markdown.ts';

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

function postingHtml(node: Node) {
  const details = (node.custom_fields as { details?: unknown } | undefined)?.details;
  if (Array.isArray(details)) {
    return details.filter(detail => typeof detail?.value === 'string' && detail.value.trim())
      .map(detail => `<h3>${escape(String(detail.name))}</h3>${detail.value}`).join('');
  }
  const fields = new Map(Object.entries({ ...node, ...node.jobPostingContent as Node | undefined }).map(([key, value]) => [key.toLowerCase().replace(/[^a-z]/g, ''), value]));
  const has = (keys: string[]) => keys.some(key => fields.get(key));
  if (!has(['title', 'jobtitle', 'jobname', 'jobrolename']) || ![...fields.keys()].some(key => /location|office|workplace|department/.test(key))) return null;
  const html = (key: string) => typeof fields.get(key) === 'string' ? fields.get(key) as string : '';
  const body = main.map(html).find(text => text.trim());
  return body ? [...before.map(html), body, ...after.map(html)].join('') : null;
}

export function embeddedPosting(document: Document) {
  const scripts = [...document.querySelectorAll('script:not([type="application/ld+json"])')].map(script => script.textContent ?? '');
  const texts = [
    ...[...document.querySelectorAll('[data-page]')].map(element => element.getAttribute('data-page') ?? ''),
    ...scripts.filter(script => !script.includes('self.__next_f')),
    nextStream(scripts),
  ].filter(text => /description|content|details/i.test(text));
  const found = new Set<string>();
  for (const text of texts) for (const root of jsonObjects(text)) for (const node of objects(root)) {
    const html = postingHtml(node);
    if (html && textLength(html) >= 250) found.add(html);
  }
  return found.size === 1 ? [...found][0]! : null;
}
