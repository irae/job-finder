import { describe, expect, it } from 'vitest';
import { parseBatch } from '../../../src/intake/parse.ts';

describe('parseBatch', () => {
  it('retains exact item JSON and respects the last duplicate jobs property', () => {
    const batch = parseBatch(' \n {"source":"example","jobs":[{"url":"https://example.com/old"}],"jobs":[ { "url": "https://example.com/new", "nested": [1, {"x": "]"}] } ]}');
    expect(batch.jobs).toEqual([{ url: 'https://example.com/new', nested: [1, { x: ']' }] }]);
    expect(batch.rawJobs).toEqual(['{ "url": "https://example.com/new", "nested": [1, {"x": "]"}] }']);
  });

  it('rejects malformed requests', () => {
    expect(() => parseBatch('{')).toThrow('Invalid JSON');
    expect(() => parseBatch('{"source":"Bad/Source","jobs":[{}]}')).toThrow('Expected source');
    expect(() => parseBatch('{"source":"ok","jobs":[]}')).toThrow('Expected source');
  });
});
