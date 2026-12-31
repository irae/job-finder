// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import type { ListedJob } from '../../../src/jobs/job.ts';
import type { PromptJudgment } from '../../../src/store/judgments.ts';
import { judgmentLines, ratingGauges } from '../../../ui/answers.ts';
import JobRow from '../../../ui/JobRow.vue';
import JudgmentDebugTable from '../../../ui/JudgmentDebugTable.vue';
import JudgmentModeSwitch from '../../../ui/JudgmentModeSwitch.vue';
import JudgmentTags from '../../../ui/JudgmentTags.vue';
import RatingGauges from '../../../ui/RatingGauges.vue';
import RatingResult from '../../../ui/RatingResult.vue';
import SingleChoiceResult from '../../../ui/SingleChoiceResult.vue';
import YesNoResult from '../../../ui/YesNoResult.vue';
import { createAppRouter } from '../../../ui/router.ts';

beforeEach(() => localStorage.clear());
afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

const noul = { id: 1, kind: 'noul' as const, instructions: 'Is it remote?', displayName: 'Remote', yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [] };
const blocker = { ...noul, id: 2, instructions: 'Visa offered?', displayName: 'Visa', dealBreaker: true };
const choice = { ...noul, id: 3, kind: 'choice' as const, instructions: 'Which stack?', displayName: 'Stack' };
const rating = (id: number, name: string) => ({
  ...noul, id, kind: 'score' as const, instructions: `Rate ${name} fit`, displayName: name,
  criteria: [0, 1, 2, 3, 4].map(i => ({ id: id * 10 + i, name: `L${i}`, description: '' })),
});
const single = { ...rating(9, 'Solo'), criteria: [{ id: 90, name: 'Only', description: '' }] };
const questions = [noul, blocker, choice, rating(11, 'Seniority'), rating(12, 'Domain'), rating(13, 'Team'), rating(14, 'Pay'), rating(15, 'Growth'), single];
const prompt = { id: 7, title: 'Fit', summary: '', context: '<Job>', questions, archived: false, enabled: true, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-02T00:00:00.000Z' };
const legend = { 0: 'Low', 1: 'Mid', 2: 'High', 3: 'Higher', 4: 'Top' };
const score = (value: number) => ({ type: 'score' as const, score: value, confidence: 0.4, legend, probabilities: { 0: 0.1, 1: 0.1, 2: 0.2, 3: 0.2, 4: 0.4 } });
const allAnswers = {
  1: { type: 'noul', noul: 0.9 }, 2: { type: 'noul', noul: 0.1 },
  3: { type: 'choice', choice: 'Vue', probabilities: { Vue: 0.9, React: 0.1 }, confidence: 0.8 },
  11: score(4), 12: score(3), 13: score(2), 14: score(1), 15: score(0),
  9: { type: 'score', score: 0, confidence: 1, legend: { 0: 'Only' }, probabilities: { 0: 1 } },
};
const judged = (state: PromptJudgment['state'], answers: object = allAnswers, extra: object = {}) => ({
  prompt, state, evaluatedAt: '2026-01-02T03:04:05.000Z', answer: { status: 'Answered' as const, model: 'jev-x', answers }, ...extra,
}) as unknown as PromptJudgment;
const unjudged = { prompt, state: 'Not judged', evaluatedAt: null, answer: null } as unknown as PromptJudgment;

test('JudgmentModeSwitch toggles the shared mode and remembers it in localStorage', async () => {
  const first = mount(JudgmentModeSwitch);
  const second = mount(JudgmentModeSwitch);
  const pressed = (wrapper: typeof first) => wrapper.findAll('button').map(button => button.attributes('aria-pressed'));
  expect(first.findAll('button').map(button => button.text())).toEqual(['Inbox-like', 'Detailed']);
  expect(pressed(first)).toEqual(['true', 'false']);
  await first.find('[data-mode=detailed]').trigger('click');
  expect(pressed(first)).toEqual(['false', 'true']);
  expect(pressed(second)).toEqual(['false', 'true']);
  expect(localStorage.getItem('judgment-mode')).toBe('detailed');

  vi.resetModules();
  const fresh = (await import('../../../ui/JudgmentModeSwitch.vue')).default;
  expect(mount(fresh).findAll('button').map(button => button.attributes('aria-pressed'))).toEqual(['false', 'true']);
});

test('JudgmentModeSwitch offers Debug only where asked, and Debug reads as Detailed elsewhere', async () => {
  const withDebug = mount(JudgmentModeSwitch, { props: { debug: true } });
  const plain = mount(JudgmentModeSwitch);
  await withDebug.find('[data-mode=debug]').trigger('click');
  expect(localStorage.getItem('judgment-mode')).toBe('debug');
  expect(withDebug.findAll('button').map(button => button.attributes('aria-pressed'))).toEqual(['false', 'false', 'true']);
  expect(plain.findAll('button').map(button => button.attributes('aria-pressed'))).toEqual(['false', 'true']);

  vi.resetModules();
  const fresh = (await import('../../../ui/JudgmentModeSwitch.vue')).default;
  expect(mount(fresh, { props: { debug: true } }).find('[data-mode=debug]').attributes('aria-pressed')).toBe('true');
});

const tags = (props: Record<string, unknown>) => mount(JudgmentTags, { props: { finalScore: null, ...props } as never });

test('JudgmentTags groups deal breakers in a crimson strip above the other tags', () => {
  const wrapper = tags({ lines: judgmentLines([judged('Answered')]), finalScore: 90 });
  const strip = wrapper.find('.deal-strip');
  expect(strip.findAll('.tag-db').map(tag => tag.text())).toEqual(['Visadeal breaker']);
  expect(strip.find('.tag-db svg').exists()).toBe(true);
  expect(wrapper.find('.tags .tag-db').exists()).toBe(false);
  expect(wrapper.html().indexOf('deal-strip')).toBeLessThan(wrapper.html().indexOf('class="tags"'));
});

test('JudgmentTags shows answer tags without deriving eligibility from score or deal breakers', () => {
  const wrapper = tags({ lines: judgmentLines([judged('Answered', { ...allAnswers, 2: { type: 'noul', noul: 0.9 } })]), finalScore: 85 });
  const tagTexts = wrapper.findAll('.tags .tag').map(tag => tag.text());
  expect(tagTexts).toEqual(['Remote', 'Visa', 'StackVue', 'SoloOnly']);
  expect(wrapper.find('.elig').exists()).toBe(false);
  expect(tags({ lines: judgmentLines([judged('Answered')]), finalScore: 55 }).find('.elig').exists()).toBe(false);
  expect(tags({ lines: judgmentLines([judged('Answered')]), finalScore: 95 }).find('.elig').exists()).toBe(false);
  expect(wrapper.find('.tag-yes').exists()).toBe(true);
  expect(wrapper.find('.tag-choice').text()).toContain('Stack');
  expect(wrapper.text()).not.toContain('Seniority');
});

test('Apply Blocker pills use negative styling and show the reason on hover', () => {
  const labels = [['job-not-found', 'Not found'], ['job-unavailable', 'Unavailable'], ['candidate-ineligible', 'Ineligible'], ['other', 'Other']];
  for (const [applyBlocker, label] of labels) {
    const pill = tags({ lines: [], applyBlocker, applyBlockerReason: 'Closed to applicants' }).find('.elig');
    expect(pill.text()).toBe(label);
    expect(pill.classes()).toContain('tone-negative');
    expect(pill.attributes('title')).toBe('Closed to applicants');
  }
  expect(tags({ lines: judgmentLines([judged('Answered')]), finalScore: 95 }).find('.elig').exists()).toBe(false);
  const archived = tags({ lines: [], state: 'Unchecked', applyBlocker: 'job-not-found', applyBlockerReason: 'Page returned 404' });
  expect(archived.find('.elig').text()).toBe('Not found');
  expect(archived.find('.elig').attributes('title')).toBe('Page returned 404');
});

test('JudgmentTags dims Stale tags, including deal breakers, dashes them and notes Stale in the tooltip', () => {
  const wrapper = tags({ lines: judgmentLines([judged('Stale')]) });
  const remote = wrapper.findAll('.tags .tag').find(tag => tag.text() === 'Remote')!;
  expect(remote.classes()).toContain('is-stale');
  expect(remote.attributes('title')).toContain('Is it remote?');
  expect(remote.attributes('title')).toContain('Stale');
  expect(remote.attributes('title')).toContain('yes · 0.90');
  const deal = wrapper.find('.deal-strip .tag-db');
  expect(deal.text()).toBe('Visadeal breaker');
  expect(deal.classes()).toContain('is-stale');
  expect(deal.attributes('title')).toContain('Stale');
});

test('JudgmentTags marks a Question missing from a Stale answer as not asked in this version', () => {
  const { 11: _, ...answers } = allAnswers;
  const wrapper = tags({ lines: judgmentLines([judged('Stale', { ...answers, 1: undefined })]) });
  const unasked = wrapper.find('.tag-unasked');
  expect(unasked.text()).toContain('Remote');
  expect(unasked.text()).toContain('not asked in this version');
  expect(unasked.classes()).toContain('is-stale');
});

test('JudgmentTags shows Unchecked and Invalid chips instead of tags', () => {
  const lines = judgmentLines([unjudged]);
  const fetched = tags({ lines, state: 'Unchecked' });
  expect(fetched.find('.state-chip').text()).toBe('Unchecked · no description yet');
  expect(fetched.find('.tags').exists()).toBe(false);
  expect(tags({ lines, state: 'Invalid' }).find('.state-chip').text()).toBe('Invalid · its Job Page has no usable description');
  expect(tags({ lines: [] }).find('.tags').exists()).toBe(false);
});

test('JudgmentTags offers a Click-to-judge button for unjudged Questions only when interactive', async () => {
  const lines = judgmentLines([unjudged]);
  const wrapper = tags({ lines, interactive: true, name: 'Dev' });
  const button = wrapper.find('button.tag-judge');
  expect(button.text()).toBe('Not judged');
  expect(button.attributes('aria-label')).toBe('Not judged: Run Pipeline for Dev');
  await button.trigger('click');
  expect(wrapper.emitted('judge')).toEqual([['missing']]);

  const quiet = tags({ lines });
  expect(quiet.find('button').exists()).toBe(false);
  expect(quiet.find('.tag-muted').text()).toBe('Not judged');
});

test('JudgmentTags counts partly judged Questions and swaps the button for a Judging spinner', () => {
  const partial = judgmentLines([judged('Answered'), { ...unjudged, prompt: { ...prompt, id: 8, questions: [noul, blocker] } } as never]);
  expect(tags({ lines: partial, interactive: true }).find('button.tag-judge').text()).toBe('2 Questions not judged');
  const lone = judgmentLines([judged('Answered'), { ...unjudged, prompt: { ...prompt, id: 8, questions: [noul] } } as never]);
  expect(tags({ lines: lone, interactive: true }).find('button.tag-judge').text()).toBe('1 Question not judged');
  const spinning = tags({ lines: partial, interactive: true, judging: 'missing' });
  expect(spinning.find('button').exists()).toBe(false);
  expect(spinning.find('.tag-muted').text()).toBe('Pipeline…');
  expect(spinning.find('.tag-muted .judge-loader').exists()).toBe(true);
  expect(spinning.find('.tag-muted').attributes('role')).toBe('status');
});

test('RatingGauges draws label, coloured bar and 0-100 value, dimming Stale ones', () => {
  const gauges = ratingGauges(judgmentLines([judged('Answered'), { ...judged('Stale'), prompt: { ...prompt, id: 8, questions: [rating(21, 'Old')] }, answer: { status: 'Answered', model: 'm', answers: { 21: score(1) } } } as never]));
  const wrapper = mount(RatingGauges, { props: { gauges } });
  const rows = wrapper.findAll('.gauge');
  expect(rows[0]!.findAll('span, b').map(el => el.text()).filter(Boolean)).toEqual(['Seniority', '100']);
  expect(rows[0]!.find('i > span').attributes('style')).toContain('width: 100%');
  expect(rows[0]!.find('i > span').attributes('style')).toContain('--level: #db5b0b');
  expect(rows[0]!.attributes('title')).toBe('Seniority: 100/100 · Top');
  expect(rows.at(-1)!.classes()).toContain('is-stale');
});

test('RatingGauges caps at max with a +N note, and shows every Rating when uncapped', () => {
  const gauges = ratingGauges(judgmentLines([judged('Answered')]));
  expect(gauges).toHaveLength(5);
  const capped = mount(RatingGauges, { props: { gauges, max: 4 } });
  expect(capped.findAll('.gauge')).toHaveLength(4);
  expect(capped.find('.gauge-note').text()).toBe('+1 on Job detail');
  expect(mount(RatingGauges, { props: { gauges, max: 4, overflow: 'in Detailed' } }).find('.gauge-note').text()).toBe('+1 in Detailed');
  const all = mount(RatingGauges, { props: { gauges } });
  expect(all.findAll('.gauge')).toHaveLength(5);
  expect(all.find('.gauge-note').exists()).toBe(false);
  expect(mount(RatingGauges, { props: { gauges: [] } }).find('.gauges').exists()).toBe(false);
});

const resultLines = (row: ReturnType<ReturnType<typeof mount>['find']>) => row.findAll('td:last-child > *');
const lastLine = (row: ReturnType<ReturnType<typeof mount>['find']>) => resultLines(row).at(-1)!;

test('JudgmentDebugTable lists Yes / No results with their Deal breaker outcome and ends with the threshold', () => {
  const wrapper = mount(JudgmentDebugTable, { props: { judgments: [judged('Answered')] } });
  expect(wrapper.findAll('thead th').map(th => th.text())).toEqual(['#', 'Question', 'Result, Probability and Levels']);
  const rows = wrapper.findAll('tbody tr');
  expect(rows).toHaveLength(questions.length);
  expect(rows[0]!.find('.n').text()).toBe('01');
  expect(rows[0]!.find('.q b').text()).toBe('Remote');
  expect(rows[0]!.find('.full-q').text()).toBe('Is it remote?');
  expect(rows[0]!.find('.prompt').text()).toBe('Fit · Yes / No');
  expect(resultLines(rows[0]!).map(line => line.text())).toEqual(['Result: yes', 'p 0.90', 'threshold 0.50']);
  expect(rows[0]!.find('.pbar > i').attributes('style')).toContain('left: 50%');
  expect(resultLines(rows[1]!).map(line => line.text())).toEqual(['Result: no', 'Deal breaker: yes', 'p 0.10', 'threshold 0.50']);
  expect(rows[1]!.find('.deal-breaker').classes()).toContain('is-yes');
  expect(rows[1]!.find('.pbar > span').attributes('style')).toContain('width: 10%');
  const passed = mount(JudgmentDebugTable, { props: { judgments: [judged('Answered', { ...allAnswers, 2: { type: 'noul', noul: 0.9 } })] } });
  expect(passed.findAll('tbody tr')[1]!.find('.deal-breaker').text()).toBe('Deal breaker: no');
  expect(passed.findAll('tbody tr')[1]!.find('.deal-breaker').classes()).not.toContain('is-yes');
  expect(wrapper.find('.stale-mark').exists()).toBe(false);
  expect(wrapper.find('.flag').exists()).toBe(false);
  expect(wrapper.find('details').exists()).toBe(false);
});

test('JudgmentDebugTable shows Choice and Rating distributions, ending with confidence or score', () => {
  const wrapper = mount(JudgmentDebugTable, { props: { judgments: [judged('Answered')] } });
  const [, , stack, seniority] = wrapper.findAll('tbody tr');
  expect(stack!.findAll('.dist .p').map(p => p.text())).toEqual(['0.90', '0.10']);
  expect(stack!.find('.dist .pick').exists()).toBe(true);
  expect(stack!.find('.lbl.on').text()).toBe('Vue');
  expect(lastLine(stack!).text()).toBe('confidence 0.80');
  expect(seniority!.findAll('.dist .lv').map(lv => lv.text())).toEqual(['0', '1', '2', '3', '4']);
  expect(seniority!.find('.lbl.on').text()).toBe('Top');
  expect(lastLine(seniority!).text()).toBe('score 4.00 of 0–4 · normalized 1.00 · confidence 0.40');
  expect(lastLine(wrapper.findAll('tbody tr').at(-1)!).text()).toContain('normalized single level');
  expect([YesNoResult, SingleChoiceResult, RatingResult].map(c => wrapper.findAllComponents(c).length)).toEqual([2, 1, 6]);
});

test('JudgmentDebugTable marks the last line of every Stale row and ends with one meta line per Prompt', () => {
  const { 15: _growth, ...withoutGrowth } = allAnswers;
  const wrapper = mount(JudgmentDebugTable, { props: { judgments: [judged('Stale', withoutGrowth), { ...unjudged, prompt: { ...prompt, id: 8, title: 'Other', questions: [noul] } } as never] } });
  const rows = wrapper.findAll('tbody tr');
  const stale = rows.slice(0, questions.length);
  expect(stale.every(row => row.classes().includes('is-stale'))).toBe(true);
  expect(stale.map(row => lastLine(row).find('.stale-mark').text())).toEqual(questions.map(() => '(stale)'));
  expect(lastLine(rows[0]!).text()).toBe('threshold 0.50 (stale)');
  expect(lastLine(rows[1]!).text()).toBe('threshold 0.50 (stale)');
  expect(rows[1]!.find('.deal-breaker').text()).toBe('Deal breaker: yes');
  expect(lastLine(rows[2]!).text()).toBe('confidence 0.80 (stale)');
  expect(lastLine(rows[3]!).text()).toBe('score 4.00 of 0–4 · normalized 1.00 · confidence 0.40 (stale)');
  expect(lastLine(rows[7]!).text()).toBe('not asked in this version (stale)');
  expect(lastLine(rows[7]!).classes()).toContain('missing');
  expect(rows[0]!.find('.stale-mark').attributes('title')).toBe('Stale: answered against an older version');
  const meta = wrapper.findAll('.debug-meta > span').map(span => span.text());
  expect(meta).toEqual(['Fit · Stale · evaluated Jan 2, 2026 03:04:05 UTC · jev-x', 'Other · Not judged']);
  expect(lastLine(rows.at(-1)!).text()).toBe('Not judged');
  expect(rows.at(-1)!.find('.stale-mark').exists()).toBe(false);
});

const listed = (extra: Partial<ListedJob> = {}): ListedJob => ({
  id: 'abc', url: 'https://www.jobs.example.com/p/1', title: 'Staff Engineer', company: 'Acme', lastSeen: '2026-01-01T00:00:00.000Z',
  postedAt: '2026-03-05T00:00:00.000Z', starred: false, read: false, archived: false, applied: null, appliedAt: null, applyBlocker: null, applyBlockerReason: null, applyBlockerAt: null, closed: false, closedReason: null, closedAt: null, descriptionUpdatedAt: null, locations: ['Berlin', 'Lisbon', 'Paris'], remote: false,
  hybrid: true, salary: { min: 90000, max: 120000, currency: 'EUR', period: 'year', estimated: false }, state: null, incomplete: false, stopped: false,
  finalScore: 84, finalScoreStale: false, lastJudged: null, ...extra,
});

async function row(job: ListedJob, judgments: PromptJudgment[], props: Record<string, unknown> = {}) {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  return mount(JobRow, { props: { job, lines: judgmentLines(judgments), view: 'inbox', ...props }, global: { plugins: [router] } });
}

test('JobRow renders the 3-column row with score, title link, meta line, salary and host link', async () => {
  const wrapper = await row(listed({ read: true }), [judged('Answered')]);
  const article = wrapper.find('article.job-row');
  expect(article.classes()).not.toContain('is-unread');
  expect(article.find('.score-num').text()).toBe('Final Score 84');
  expect(article.find('.score-bar > span').attributes('style')).toContain('width: 84%');
  expect(article.find('.unread-dot').exists()).toBe(false);
  expect(article.find('.job-title a').attributes('href')).toBe('/inbox/abc');
  expect(article.findAll('.job-meta > span').map(part => part.text())).toEqual(['Acme', 'Hybrid · Berlin, Lisbon +1', 'Posted Mar 5', 'jobs.example.com  (opens in a new tab)']);
  const link = article.find('a.posting-link');
  expect(link.attributes()).toMatchObject({ href: 'https://www.jobs.example.com/p/1', target: '_blank', rel: 'noreferrer' });
  expect(link.find('svg').exists()).toBe(true);
  expect(article.find('.salary-row').text()).toBe('Salary 90,000–120,000 EUR per year');
  expect(article.findAll('.job-rail > *').length).toBe(2);
});

test('JobRow highlights Unread rows with the dot and a hidden label', async () => {
  const wrapper = await row(listed(), []);
  expect(wrapper.find('.job-row').classes()).toContain('is-unread');
  expect(wrapper.find('.unread-dot').exists()).toBe(true);
  expect(wrapper.find('.job-title').text()).toContain('Unread:');
});

test('JobRow shows fallbacks for a missing title, company, salary, score and location', async () => {
  const wrapper = await row(listed({ title: null, company: null, salary: null, finalScore: null, locations: [], hybrid: null, remote: null, postedAt: null }), []);
  expect(wrapper.find('.job-title a').text()).toBe('Title not given');
  expect(wrapper.find('.job-title a').classes()).toContain('missing');
  expect(wrapper.find('.job-meta .missing').text()).toBe('Company not given');
  expect(wrapper.find('.job-meta').text()).not.toContain('Posted');
  expect(wrapper.find('.salary-row').text()).toBe('Salary Not recorded');
  expect(wrapper.find('.salary-row .missing').exists()).toBe(true);
  expect(wrapper.find('.score').classes()).toContain('none');
  expect(wrapper.find('.score-num').text()).toBe('–');
});

test('JobRow shows a blocker pill in its answer tags with the hover reason', async () => {
  const wrapper = await row(listed({ applyBlocker: 'job-unavailable', applyBlockerReason: 'Applications closed' }), []);
  expect(wrapper.find('.tags .elig').text()).toBe('Unavailable');
  expect(wrapper.find('.tags .elig').attributes('title')).toBe('Applications closed');
});

test('JobRow marks a Closed Job with its close reason next to any Apply Blocker, and still lets it be Starred', async () => {
  const wrapper = await row(listed({ closed: true, closedReason: 'agent:job-closed', applyBlocker: 'job-closed', state: 'Invalid' }), []);
  expect(wrapper.find('.closed-tag').text()).toBe('Closed');
  expect(wrapper.find('.closed-tag').attributes('title')).toBe('Close reason: agent:job-closed');
  expect(wrapper.find('.elig').text()).toBe('Reported closed');
  expect(wrapper.text()).not.toContain('Invalid');
  expect(wrapper.find('button.star').attributes('disabled')).toBeUndefined();
  expect((await row(listed(), [])).find('.closed-tag').exists()).toBe(false);
});

test('JobRow shows the Updated tag only while the Job is Unread and the update is less than 7 days old', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const descriptionUpdatedAt = '2026-03-07T10:00:00.000Z';
  vi.setSystemTime(new Date('2026-03-14T09:59:59.999Z'));
  const recent = await row(listed({ descriptionUpdatedAt }), []);
  expect(recent.find('.updated-tag').exists()).toBe(true);
  await recent.setProps({ job: listed({ descriptionUpdatedAt, read: true }) });
  expect(recent.find('.updated-tag').exists()).toBe(false);
  await recent.setProps({ job: listed({ descriptionUpdatedAt }) });
  expect(recent.find('.updated-tag').exists()).toBe(true);
  vi.setSystemTime(new Date('2026-03-14T10:00:00.000Z'));
  expect((await row(listed({ descriptionUpdatedAt }), [])).find('.updated-tag').exists()).toBe(false);
});

test('JobRow dates an updated Description, next to Closed when both apply', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-08T10:00:00.000Z'));
  const wrapper = await row(listed({ descriptionUpdatedAt: '2026-03-07T10:00:00.000Z' }), []);
  expect(wrapper.get('.updated-tag').text()).toBe('Updated Mar 7');
  expect(wrapper.get('.updated-tag time').attributes('datetime')).toBe('2026-03-07T10:00:00.000Z');
  const both = await row(listed({ closed: true, closedReason: 'http-404', descriptionUpdatedAt: '2026-03-07T10:00:00.000Z' }), []);
  expect(both.findAll('.closed-tag, .updated-tag').map(tag => tag.text())).toEqual(['Closed', 'Updated Mar 7']);
  expect((await row(listed(), [])).find('.updated-tag').exists()).toBe(false);
});

test('JobRow shows deal breakers, no eligibility pill and four Rating gauges with a +N note', async () => {
  const wrapper = await row(listed({ finalScore: 95 }), [judged('Answered')]);
  expect(wrapper.find('.deal-strip .tag-db .k').text()).toBe('Visa');
  expect(wrapper.find('.deal-strip .tag-db').text()).toContain('deal breaker');
  expect(wrapper.find('.tags .elig').exists()).toBe(false);
  expect(wrapper.findAll('.job-rail .gauge')).toHaveLength(4);
  expect(wrapper.find('.job-rail .gauge-note').text()).toBe('+1 on Job detail');
});

test('JobRow quiet triage buttons emit star, read and archive, and swap to Starred, Mark unread and Restore', async () => {
  const wrapper = await row(listed(), []);
  const buttons = wrapper.findAll('.job-actions button');
  expect(buttons.map(button => button.text())).toEqual(['Star', 'Mark read', 'Archive']);
  expect(buttons.every(button => button.find('svg').exists())).toBe(true);
  for (const button of buttons) await button.trigger('click');
  wrapper.find('a.posting-link').element.addEventListener('click', event => event.preventDefault());
  await wrapper.find('a.posting-link').trigger('click');
  for (const name of ['star', 'read', 'archive', 'posting']) expect(wrapper.emitted(name)).toHaveLength(1);

  const flipped = await row(listed({ starred: true, read: true, archived: true }), []);
  expect(flipped.findAll('.job-actions button').map(button => button.text())).toEqual(['Starred', 'Mark unread', 'Restore']);
  expect(flipped.find('.job-actions .star').attributes('aria-pressed')).toBe('true');
  await flipped.find('.job-actions button:last-child').trigger('click');
  expect(flipped.emitted('restore')).toHaveLength(1);
});

test('JobRow disables Star on an Invalid Job and shows its state chip', async () => {
  const wrapper = await row(listed({ state: 'Invalid', finalScore: null }), [unjudged]);
  expect(wrapper.find('.job-actions .star').attributes('disabled')).toBeDefined();
  expect(wrapper.find('.state-chip').text()).toContain('Invalid');
});

test('JobRow turns a Stale score into a refresh button and a spinner while judging', async () => {
  const stale = listed({ finalScoreStale: true });
  const wrapper = await row(stale, [judged('Stale')]);
  const refresh = wrapper.find('button.score-refresh');
  expect(refresh.classes()).toContain('is-stale');
  expect(refresh.attributes('aria-label')).toBe('Run Pipeline to refresh Stale score 84 for Staff Engineer');
  expect(refresh.find('.score-label').text()).toBe('stale');
  await refresh.trigger('click');
  expect(wrapper.emitted('judge')).toEqual([['stale']]);

  const spinning = await row(stale, [judged('Stale')], { judging: 'stale' });
  expect(spinning.find('button.score-refresh').exists()).toBe(false);
  expect(spinning.find('.score-judging').text()).toBe('Pipeline…');
  expect(spinning.find('.score-judging .judge-loader').exists()).toBe(true);
});

test('JobRow refreshes Stale answers even without a Final Score', async () => {
  const noScore = listed({ finalScore: null });
  const stale = judged('Stale', { 1: allAnswers[1] }, { prompt: { ...prompt, questions: [noul] } });
  const wrapper = await row(noScore, [stale]);
  const refresh = wrapper.get('button.score-refresh');
  expect(refresh.attributes('aria-label')).toBe('Run Pipeline to refresh Stale answers for Staff Engineer');
  expect(refresh.get('.score-num').text()).toBe('–');
  expect(refresh.get('.score-label').text()).toBe('stale');
  await refresh.trigger('click');
  expect(wrapper.emitted('judge')).toEqual([['stale']]);
  await wrapper.setProps({ judging: 'stale' });
  expect(wrapper.find('button.score-refresh').exists()).toBe(false);
  expect(wrapper.get('[role="status"]').text()).toBe('Pipeline…');
});

test('JobRow Not judged tag emits judge missing and shows Judging… while in flight', async () => {
  const wrapper = await row(listed({ finalScore: null }), [unjudged]);
  await wrapper.find('button.tag-judge').trigger('click');
  expect(wrapper.emitted('judge')).toEqual([['missing']]);
  const spinning = await row(listed({ finalScore: null }), [unjudged], { judging: 'missing' });
  expect(spinning.find('.tags .tag-muted').text()).toBe('Pipeline…');
});

test('JobRow static mode has no title link, triage buttons or click-to-judge, and notes extra gauges in Detailed', async () => {
  const wrapper = await row(listed({ finalScoreStale: true }), [judged('Stale'), { ...unjudged, prompt: { ...prompt, id: 8 } } as never], { static: true });
  expect(wrapper.find('.job-title a').exists()).toBe(false);
  expect(wrapper.find('.job-title').text()).toContain('Staff Engineer');
  expect(wrapper.find('.job-actions').exists()).toBe(false);
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.find('.score').classes()).toContain('is-stale');
  expect(wrapper.find('.gauge-note').text()).toBe('+1 in Detailed');
  expect(wrapper.find('a.posting-link').exists()).toBe(true);
});
