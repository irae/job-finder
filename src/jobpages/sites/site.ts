import type { Facts } from '../metadata.ts';

export type AtsCloseReason = 'ats-closed' | 'ats-empty';

export type Posting = Record<string, any>;

export function isPosting(value: unknown): value is Posting {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export const isBlank = (value: unknown) => value == null || (typeof value === 'string' && !value.trim());

export interface Site {
  via: string;
  api(url: URL, parts: string[]): string | null;
  descriptionHtml(posting: any): string | null;
  classifyClosed(posting: Posting | null, finalUrl: URL | null): AtsCloseReason | null;
  facts(posting: any): Facts;
}

export const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
