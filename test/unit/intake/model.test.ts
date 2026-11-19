import { describe, expect, it } from 'vitest';
import { canonical, isJobSubmission } from '../../../src/intake/model.ts';

describe('Job submissions', () => {
  it('accepts exact HTTP posting URLs and optional text fields', () => {
    expect(isJobSubmission({ url: 'https://example.com/a?x=1', title: 'Engineer' })).toBe(true);
    expect(isJobSubmission({ url: '\u00a0https://example.com/a\u00a0' })).toBe(true);
    expect(isJobSubmission({ url: 'file:///tmp/job' })).toBe(false);
    expect(isJobSubmission({ url: 'https://example.com', title: 3 })).toBe(false);
    expect(isJobSubmission({})).toBe(false);
  });

  it('treats object key order as unchanged Job data', () => {
    expect(canonical({ url: 'https://example.com', extra: { a: 1, b: 2 } })).toBe(canonical({ extra: { b: 2, a: 1 }, url: 'https://example.com' }));
  });
});
