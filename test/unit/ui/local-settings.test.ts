// @vitest-environment happy-dom
import { beforeEach, expect, test } from 'vitest';
import { loadSetting, saveSetting } from '../../../ui/local-settings.ts';

beforeEach(() => localStorage.clear());

test('returns the fallback for a missing section', () => {
  expect(loadSetting('jobs-inbox', { sort: 'rating' })).toEqual({ sort: 'rating' });
});

test('stores objects as JSON and strings as they are', () => {
  saveSetting('jobs-inbox', { sort: 'posted' });
  saveSetting('judgment-mode', 'detailed');
  expect(localStorage.getItem('jobs-inbox')).toBe('{"sort":"posted"}');
  expect(localStorage.getItem('judgment-mode')).toBe('detailed');
  expect(loadSetting('jobs-inbox', {})).toEqual({ sort: 'posted' });
  expect(loadSetting('judgment-mode', 'inbox')).toBe('detailed');
});
