import type { IntakeBatch } from './model.ts';

function valueEnd(text: string, start: number): number {
  let depth = 0, string = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (string) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') string = false;
    } else if (char === '"') string = true;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') {
      if (depth === 0) return i;
      depth--;
    } else if (char === ',' && depth === 0) return i;
  }
  return text.length;
}

function rawJobs(text: string): string[] {
  let i = text.indexOf('{') + 1;
  let result: string[] = [];
  while (i < text.length) {
    while (/[\s,]/.test(text[i] ?? '')) i++;
    if (text[i] === '}') break;
    const end = valueEnd(text, i);
    let quote = i + 1, escaped = false;
    while (quote < end) {
      if (!escaped && text[quote] === '"') break;
      if (!escaped && text[quote] === '\\') escaped = true; else escaped = false;
      quote++;
    }
    const key = JSON.parse(text.slice(i, quote + 1));
    let start = quote + 1;
    while (/[\s:]/.test(text[start] ?? '')) start++;
    if (key === 'jobs' && text[start] === '[') {
      const items: string[] = [];
      i = start + 1;
      while (true) {
        while (/[\s,]/.test(text[i] ?? '')) i++;
        if (text[i] === ']') break;
        const itemEnd = valueEnd(text, i);
        items.push(text.slice(i, itemEnd).trimEnd());
        i = itemEnd;
      }
      result = items;
    }
    i = end;
  }
  return result;
}

export function parseBatch(text: string): IntakeBatch {
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new Error('Invalid JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected source and a non-empty jobs array');
  const { source, jobs } = body as Record<string, unknown>;
  if (typeof source !== 'string' || !/^[a-z0-9-]+$/.test(source) || !Array.isArray(jobs) || jobs.length === 0) throw new Error('Expected source and a non-empty jobs array');
  return { source, jobs, rawJobs: rawJobs(text) };
}
