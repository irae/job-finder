import type { Facts } from '../metadata.ts';

export interface Site {
  via: string;
  api(url: URL, parts: string[]): string | null;
  descriptionHtml(posting: any): string | null;
  facts(posting: any): Facts;
}

export const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
