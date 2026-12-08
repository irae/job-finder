import { expect, test } from 'vitest';
import { experienceFact, fmtDate, fmtUtcClock, fmtUtcTimestamp, hostOf, jobName, plural, rateLimitNotice, salaryFact, shortDate, whereText } from '../../../ui/format.ts';
import { icons, type IconName } from '../../../ui/icons.ts';

test('icons provides every approved icon as SVG markup', () => {
  const names: IconName[] = ['inbox', 'unread', 'read', 'star', 'started', 'applied', 'archive', 'restore', 'ext', 'user', 'judgment', 'pipeline', 'runs', 'refresh', 'check', 'x', 'left', 'right'];
  expect(Object.keys(icons).sort()).toEqual([...names].sort());
  expect(icons.check).toBe('<path d="M5 12l5 5L20 7"/>');
});

test('hostOf shows the hostname without www and falls back to the raw text', () => {
  expect(hostOf('https://www.example.com/jobs/1?x=2')).toBe('example.com');
  expect(hostOf('https://boards.example.org/a')).toBe('boards.example.org');
  expect(hostOf('not a url')).toBe('not a url');
});

test('whereText joins arrangement and up to two locations with +N', () => {
  expect(whereText({ remote: true, hybrid: false, locations: ['Berlin', 'Paris'] })).toBe('Remote · Berlin, Paris');
  expect(whereText({ remote: true, hybrid: true, locations: ['A', 'B', 'C', 'D'] })).toBe('Hybrid · A, B +2');
  expect(whereText({ remote: null, hybrid: null, locations: ['Lisbon'] })).toBe('Lisbon');
  expect(whereText({ remote: true, hybrid: null, locations: [] })).toBe('Remote');
  expect(whereText({ remote: null, hybrid: null, locations: [] })).toBe('');
});

test('salaryFact formats ranges, one-sided amounts and extras', () => {
  expect(salaryFact({ min: 95000, max: 135000, currency: 'USD', period: 'year', estimated: true })).toBe('95,000–135,000 USD per year (estimated)');
  expect(salaryFact({ min: 50000, max: null, currency: null, period: null, estimated: false })).toBe('From 50,000');
  expect(salaryFact({ min: null, max: 70000, currency: 'EUR', period: null, estimated: false })).toBe('Up to 70,000 EUR');
  expect(salaryFact({ min: null, max: null, currency: 'EUR', period: null, estimated: false })).toBe('');
});

test('experienceFact formats years bounds', () => {
  expect(experienceFact({ minYearsExp: 3, maxYearsExp: 5 })).toBe('3–5 years');
  expect(experienceFact({ minYearsExp: 3, maxYearsExp: null })).toBe('3+ years');
  expect(experienceFact({ minYearsExp: null, maxYearsExp: 2 })).toBe('Up to 2 years');
  expect(experienceFact({ minYearsExp: null, maxYearsExp: null })).toBe('');
});

test('jobName falls back to the URL for blank titles', () => {
  expect(jobName({ title: ' Engineer ', url: 'https://x.test/1' })).toBe('Engineer');
  expect(jobName({ title: '  ', url: 'https://x.test/1' })).toBe('https://x.test/1');
  expect(jobName({ title: null, url: 'https://x.test/1' })).toBe('https://x.test/1');
});

test('plural only drops the s for exactly one', () => {
  expect(plural(1, 'Job')).toBe('1 Job');
  expect(plural(0, 'Job')).toBe('0 Jobs');
  expect(plural(2, 'Question')).toBe('2 Questions');
});

test('dates are formatted in UTC', () => {
  expect(fmtDate('2026-11-21T23:59:59.000Z')).toBe('Nov 21, 2026');
  expect(fmtDate(null)).toBe('');
  expect(shortDate('2026-01-05T00:30:00.000Z')).toBe('Jan 5');
  expect(shortDate(null)).toBe('');
  expect(fmtUtcTimestamp('2026-11-21T21:04:53.853Z')).toBe('Nov 21, 2026 21:04:53 UTC');
  expect(fmtUtcClock('2026-12-07T12:00:10.000Z')).toBe('12:00:10');
  expect(rateLimitNotice('2026-12-07T12:00:10.000Z', false, 'retry')).toBe('rate limited, retry at 12:00:10');
  expect(rateLimitNotice('2026-12-07T12:00:10.000Z', false, 'continuing')).toBe('rate limited, continuing at 12:00:10');
  expect(rateLimitNotice('2026-12-07T12:00:10.000Z', true, 'retry')).toBe('checking JEV availability');
  expect(fmtUtcTimestamp(null)).toBe('');
});
