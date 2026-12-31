import { extractHtml, type Extracted } from './html.ts';
import { textLength, toMarkdown } from './markdown.ts';
import { factsOrNone } from './metadata.ts';
import { sites } from './sites/index.ts';
import { isJson, isSuccess, type FetchedPage } from '../store/job-pages.ts';

function extract(page: Pick<FetchedPage, 'via' | 'status' | 'contentType' | 'body'>): Extracted | null {
  if (!isSuccess(page.status)) return null;
  const text = Buffer.from(page.body).toString('utf8');
  const site = sites.find(site => site.via === page.via);
  if (site) {
    const posting = JSON.parse(text);
    const html = site.descriptionHtml(posting);
    const description = html ? toMarkdown(html) : null;
    return description && textLength(description) > 0 ? { method: site.via, description, metadata: { posting: factsOrNone(() => site.facts(posting)), labels: {}, meta: {} } } : null;
  }
  if (isJson(page.contentType) || /^\s*[{[]/.test(text)) return null;
  return extractHtml(text);
}

export function extractDescription(page: Pick<FetchedPage, 'via' | 'status' | 'contentType' | 'body'>): Extracted | null {
  try { return extract(page); } catch { return null; }
}
