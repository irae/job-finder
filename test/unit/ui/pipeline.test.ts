// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { DEFAULT_PIPELINE_YAML, parsePipelineYaml } from '../../../src/pipeline/definition.ts';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const rating = {
  id: 1, kind: 'score' as const, instructions: 'Overall?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
  criteria: [{ id: 1, name: 'Poor', description: '' }, { id: 2, name: 'Great', description: '' }],
};
const yesNo = {
  id: 2, kind: 'noul' as const, instructions: 'Complete description?', yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [],
};
const base = { summary: '', archived: false, enabled: false, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-01T00:00:00.000Z' };
const check = { ...base, id: 20, title: 'Real posting', context: '<Job> <JobMetadata>', questions: [yesNo] };
const fit = { ...base, id: 30, title: 'Fit', context: '<Job> <Profile>', questions: [yesNo] };
const pay = { ...base, id: 31, title: 'Pay', context: '<Job>', questions: [rating] };
const final = { ...base, id: 10, title: 'Final', context: '<Outlet>', questions: [rating] };
const archived = { ...base, id: 12, title: 'Archived', context: '<Outlet>', questions: [rating], archived: true };

const defaultDef = (() => {
  const parsed = parsePipelineYaml(DEFAULT_PIPELINE_YAML);
  if (!parsed.ok) throw new Error('default YAML invalid');
  return parsed.definition;
})();

function pipelinePayload(overrides: Record<string, unknown> = {}) {
  return {
    yaml: DEFAULT_PIPELINE_YAML,
    bindings: { descriptionCheck: 20, finalScore: 10, steps: { scoring: [30] } },
    definition: defaultDef,
    enabled: true,
    missingBindings: [],
    finalScorePromptId: 10,
    descriptionCheckPromptId: 20,
    inUsePromptIds: [30],
    descriptionCounts: { passedFromIntake: 3, passedFromJobPage: 2, invalid: 1, unchecked: 0 },
    ...overrides,
  };
}

test('renders the dependency flowchart, YAML editor, pickers, and Description Check counts under Tuning', async () => {
  stubFetch({ '/api/prompts': [check, fit, pay, final, archived], '/api/pipeline': pipelinePayload() });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.find('h1').text()).toBe('Pipeline');
  const current = wrapper.get('nav a[aria-current="page"]');
  expect(current.text()).toBe('Pipeline');
  expect(current.attributes('href')).toBe('/pipeline');

  const nodes = wrapper.findAll('.pl-node').map(node => node.attributes('data-step-id'));
  expect(nodes).toEqual(['fetch-page', 'page-check', 'intake-check', 'scoring', 'final-score']);
  expect(wrapper.get('.pl-node[data-step-id="scoring"]').text()).toContain('any of');
  expect(wrapper.get('.pl-node[data-step-id="scoring"]').text()).toContain('Fit');
  const edgeLabels = wrapper.findAll('.pl-edge-label-text').map(el => el.text());
  expect(edgeLabels).toEqual(['true', 'false', 'false', 'true', 'true']);

  expect(wrapper.get<HTMLSelectElement>('select[aria-label="Description Check Prompt"]').element.value).toBe('20');
  expect(wrapper.get<HTMLSelectElement>('select[aria-label="Final Score Prompt"]').element.value).toBe('10');
  const checkboxes = wrapper.findAll<HTMLInputElement>('[data-binding-step="scoring"] input[type="checkbox"]');
  expect(checkboxes.map(box => box.element.checked)).toEqual([false, true, false]);

  expect(wrapper.findAll('.description-counts li').map(item => item.text())).toEqual([
    '3 passed from Intake', '2 passed from Job Page', '1 Invalid', '0 Unchecked',
  ]);
});

test('edits YAML to add a single prompt step with stop-if-deal-breakers, binds Prompts, saves, and handles server errors', async () => {
  const customYaml = `steps:
  intake-check:
    type: description-check
    source: intake
    input: prompt
    requires-one-of:
      - { step: fetch-page, result: false }
      - { step: page-check, result: false }
  fetch-page:
    type: fetch-page
  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires:
      - step: fetch-page
        result: true
  gate:
    type: prompt
    input: prompt
    stop-if-deal-breakers: true
    requires-one-of:
      - step: intake-check
        result: true
      - step: page-check
        result: true
  details:
    type: prompt-array
    input: prompt-list
    requires:
      - gate
  final-score:
    type: final-score
    input: prompt
    requires:
      - details
`;
  let failSave = false;
  const calls = stubFetch({
    '/api/prompts': [check, fit, pay, final],
    '/api/status': { environment: 'local', promptsInUse: 2, profileInUse: null, totalJobs: 0, pipelineEnabled: true, pipelineMissingBindings: [] },
    '/api/pipeline': (init?: RequestInit) => {
      if (!init?.body) return pipelinePayload();
      if (failSave) return new Response(JSON.stringify({ error: 'Invalid graph', errors: ['Invalid graph'] }), { status: 400 });
      const body = JSON.parse(init.body as string) as { yaml: string; bindings: { descriptionCheck: number | null; finalScore: number | null; steps: Record<string, number | number[] | null> } };
      return pipelinePayload({ yaml: body.yaml, bindings: body.bindings, enabled: true, missingBindings: [] });
    },
  });
  const { wrapper } = await mountApp('/pipeline');
  await wrapper.get('textarea[aria-label="Pipeline YAML"]').setValue(customYaml);
  await flushPromises();

  expect(wrapper.find('[data-binding-step="gate"] select').exists()).toBe(true);
  expect(wrapper.find('[data-binding-step="details"] input[type="checkbox"]').exists()).toBe(true);
  expect(wrapper.get('.pl-node[data-step-id="gate"]').text()).toContain('Stops on Deal breaker');

  await wrapper.get<HTMLSelectElement>('select[aria-label="Prompt for gate"]').setValue('30');
  const detailBoxes = wrapper.findAll<HTMLInputElement>('[data-binding-step="details"] input[type="checkbox"]');
  expect(detailBoxes[1]!.element.disabled).toBe(true);
  await detailBoxes[2]!.setValue(true);

  failSave = true;
  await wrapper.findAll('button').find(btn => btn.text() === 'Save Pipeline')!.trigger('click');
  await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toContain('Invalid graph');

  failSave = false;
  await wrapper.findAll('button').find(btn => btn.text() === 'Save Pipeline')!.trigger('click');
  await flushPromises();
  const put = calls.filter(call => call.url === '/api/pipeline' && call.init?.method === 'PUT').at(-1)!;
  expect(JSON.parse(put.init!.body as string)).toEqual({
    yaml: customYaml,
    bindings: { descriptionCheck: 20, finalScore: 10, steps: { gate: 30, details: [31] } },
  });
  expect(wrapper.get('.toast').text()).toContain('Pipeline saved and enabled.');
});

test('highlights missing bindings and links to Judgment when no Prompts are eligible', async () => {
  stubFetch({
    '/api/prompts': [archived],
    '/api/pipeline': pipelinePayload({
      bindings: { descriptionCheck: null, finalScore: null, steps: { scoring: [] } },
      enabled: false,
      missingBindings: [
        { kind: 'description-check', label: 'Description Check Prompt', stepIds: ['intake-check', 'page-check'] },
        { kind: 'step', stepId: 'scoring', input: 'prompt-list', label: 'scoring' },
        { kind: 'final-score', stepId: 'final-score', label: 'Final Score Prompt' },
      ],
      finalScorePromptId: null,
      descriptionCheckPromptId: null,
      inUsePromptIds: [],
    }),
  });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.get('.pl-badge').text()).toContain('Disabled');
  expect(wrapper.findAll('.pl-binding-group.is-missing')).toHaveLength(3);
  expect(wrapper.findAll('.pl-node.is-missing')).toHaveLength(4);
  expect(wrapper.get('#description-check-empty a').attributes('href')).toBe('/judgment');
  expect(wrapper.get('#final-score-empty a').attributes('href')).toBe('/judgment');
});

test('shows a connection error when loading fails and retries', async () => {
  let available = false;
  const calls = stubFetch({
    '/api/prompts': () => available ? [check, fit, final] : Promise.reject(new TypeError('Failed to fetch')),
    '/api/pipeline': () => available ? pipelinePayload() : Promise.reject(new TypeError('Failed to fetch')),
  });
  const { wrapper } = await mountApp('/pipeline');
  expect(wrapper.get('[role="alert"]').text()).toContain('Couldn’t load Pipeline.');
  expect(wrapper.find('textarea').exists()).toBe(false);
  available = true;
  await wrapper.findAll('button').find(button => button.text() === 'Try again')!.trigger('click');
  await flushPromises();
  expect(wrapper.find('textarea[aria-label="Pipeline YAML"]').exists()).toBe(true);
  expect(calls.filter(call => call.url === '/api/pipeline')).toHaveLength(2);
});
