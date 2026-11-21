import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';

const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced', emDelimiter: '*' });

export function parse(html: string) {
  return parseHTML(`<!doctype html><html><head></head><body>${html.replace(/<!doctype[^>]*>|<\/?(html|head|body)(\s[^>]*)?>/gi, '')}</body></html>`).document;
}

export function toMarkdown(source: string | Element) {
  const node = typeof source === 'string' ? parse(/&lt;\/?[a-z]/i.test(source) && !/<[a-z]/i.test(source) ? parse(`<div>${source}</div>`).body.textContent ?? '' : source).body : source;
  for (const element of node.querySelectorAll('script, style, noscript, template, link, meta, img, picture, video, audio, iframe, object, embed, svg, canvas, form, input, button, select, textarea')) element.remove();
  const markdown = turndown.turndown(node as unknown as HTMLElement)
    .replace(/ /g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return markdown || null;
}

export function textLength(markdown: string | null) {
  return markdown ? markdown.replace(/[#*_`>\-\[\]()\\]|\s+/g, '').length : 0;
}
