import { describe, expect, test } from 'vitest';
import type { Prompt, Question } from '../../../src/judgment/prompt.ts';
import {
  boundOrdinaryPromptIds,
  boundPromptRole,
  DEFAULT_PIPELINE_YAML,
  missingPipelineBindings,
  normalizeBindings,
  parsePipelineYaml,
  validatePipelineBindings,
} from '../../../src/pipeline/definition.ts';

const prefix = `
  fetch-page:
    type: fetch-page
  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires:
      - { step: fetch-page, result: true }
  intake-check:
    type: description-check
    source: intake
    input: prompt
    requires-one-of:
      - { step: fetch-page, result: false }
      - { step: page-check, result: false }
`;

const yesNo: Question = { id: 1, kind: 'noul', instructions: 'Remote?', yes: '', no: '', dealBreaker: false, threshold: 0.7, criteria: [] };
const rating: Question = {
  id: 2, kind: 'score', instructions: 'Fit?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
  criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }],
};
const makePrompt = (id: number, overrides: Partial<Prompt> = {}): Prompt => ({
  id, title: `Prompt ${id}`, summary: '', context: '<Job>', questions: [yesNo],
  archived: false, enabled: false, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('parsePipelineYaml', () => {
  test('returns validation errors for prototype-named dependencies and YAML conversion failures', () => {
    const inheritedName = DEFAULT_PIPELINE_YAML.replace('requires:\n      - scoring', 'requires:\n      - constructor');
    expect(parsePipelineYaml(inheritedName)).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('unknown step "constructor"')]) });
    expect(parsePipelineYaml('steps: [!<tag:yaml.org,2002:js/undefined> x]')).toMatchObject({ ok: false, errors: expect.any(Array) });
  });

  test('parses the default YAML into a normalized graph with topological order', () => {
    const parsed = parsePipelineYaml(DEFAULT_PIPELINE_YAML);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.definition.intakeCheckId).toBe('intake-check');
    expect(parsed.definition.fetchPageId).toBe('fetch-page');
    expect(parsed.definition.pageCheckId).toBe('page-check');
    expect(parsed.definition.scoringStepIds).toEqual(['scoring']);
    expect(parsed.definition.finalScoreId).toBe('final-score');
    expect(parsed.definition.order).toEqual(['fetch-page', 'page-check', 'intake-check', 'scoring', 'final-score']);
    expect(parsed.definition.byId['scoring']).toEqual({
      id: 'scoring', type: 'prompt-array', input: 'prompt-list', stopIfDealBreakers: false,
      requires: [], requiresOneOf: [{ step: 'intake-check', result: true }, { step: 'page-check', result: true }],
    });
  });

  test('reordering step declarations produces the same dependency graph and topological order', () => {
    const reordered = `
steps:
  final-score:
    type: final-score
    input: prompt
    requires: [scoring]
  scoring:
    type: prompt-array
    input: prompt-list
    requires-one-of:
      - { step: page-check, result: true }
      - { step: intake-check, result: true }
  intake-check:
    type: description-check
    source: intake
    input: prompt
    requires-one-of:
      - { step: fetch-page, result: false }
      - { step: page-check, result: false }
  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires:
      - { step: fetch-page, result: true }
  fetch-page:
    type: fetch-page
`;
    const parsed = parsePipelineYaml(reordered);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.definition.order).toEqual(['fetch-page', 'page-check', 'intake-check', 'scoring', 'final-score']);
  });

  test('supports multiple scoring branches, prompt and prompt-array steps, and stop-if-deal-breakers', () => {
    const yaml = `
steps:
${prefix}
  gate:
    type: prompt
    input: prompt
    stop-if-deal-breakers: true
    requires-one-of:
      - { step: intake-check, result: true }
      - { step: page-check, result: true }
  branch-a:
    type: prompt
    input: prompt
    requires: [gate]
  branch-b:
    type: prompt-array
    input: prompt-list
    stop-if-deal-breakers: true
    requires: [gate]
  final:
    type: final-score
    input: prompt
    requires: [branch-a, branch-b]
`;
    const parsed = parsePipelineYaml(yaml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.definition.scoringStepIds).toEqual(['gate', 'branch-a', 'branch-b']);
    expect(parsed.definition.byId['gate']).toMatchObject({ type: 'prompt', input: 'prompt', stopIfDealBreakers: true });
    expect(parsed.definition.byId['branch-a']).toMatchObject({ type: 'prompt', input: 'prompt', stopIfDealBreakers: false });
    expect(parsed.definition.byId['branch-b']).toMatchObject({ type: 'prompt-array', input: 'prompt-list', stopIfDealBreakers: true });
    expect(parsed.definition.finalScoreId).toBe('final');
  });

  test('rejects duplicate step IDs, unknown references, self-dependencies, and cycles', () => {
    const duplicate = `
steps:
${prefix}
  scoring:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  scoring:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [scoring]
`;
    const dupRes = parsePipelineYaml(duplicate);
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) expect(dupRes.errors.join(' ')).toMatch(/unique|duplicate/i);

    const unknown = `
steps:
${prefix}
  scoring:
    type: prompt
    input: prompt
    requires: [ghost]
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [scoring]
`;
    const unkRes = parsePipelineYaml(unknown);
    expect(unkRes.ok).toBe(false);
    if (!unkRes.ok) expect(unkRes.errors.join(' ')).toContain('unknown step "ghost"');

    const cycle = `
steps:
${prefix}
  a:
    type: prompt
    input: prompt
    requires: [b]
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  b:
    type: prompt
    input: prompt
    requires: [a]
  final-score:
    type: final-score
    input: prompt
    requires: [b]
`;
    const cycRes = parsePipelineYaml(cycle);
    expect(cycRes.ok).toBe(false);
    if (!cycRes.ok) expect(cycRes.errors.join(' ')).toMatch(/cycle/i);
  });

  test('rejects forbidden declarations, embedded Prompt IDs, wrong input types, and non-boolean stop flags', () => {
    const badKeys = `
steps:
${prefix}
  scoring:
    type: prompt
    input: prompt-list
    prompt-id: 5
    first: true
    runs-if: always
    stop-if-deal-breakers: "yes"
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    stop-if-deal-breakers: true
    requires: [scoring]
`;
    const res = parsePipelineYaml(badKeys);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const joined = res.errors.join('\n');
      expect(joined).toContain('do not put Prompt IDs in YAML');
      expect(joined).toContain('"first" is not supported');
      expect(joined).toContain('"runs-if" is not supported');
      expect(joined).toContain('"prompt" step requires input: prompt');
      expect(joined).toContain('"stop-if-deal-breakers" must be true or false');
      expect(joined).toContain('unsupported key "stop-if-deal-breakers" for type "final-score"');
    }
  });

  test('rejects type-incorrect result conditions', () => {
    const onPrompt = `
steps:
${prefix}
  a:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  b:
    type: prompt
    input: prompt
    requires: [{ step: a, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [b]
`;
    const res = parsePipelineYaml(onPrompt);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.join(' ')).toContain('cannot check "result" on "a"');

    const badType = `
steps:
${prefix}
  scoring:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: "yes" }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [scoring]
`;
    const badRes = parsePipelineYaml(badType);
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) expect(badRes.errors.join(' ')).toContain('must be a boolean');
  });

  test('validates the Description Check and Fetch fallback wiring', () => {
    const wrongFetch = `
steps:
  intake-check:
    type: description-check
    source: intake
    input: prompt
  fetch-page:
    type: fetch-page
    requires: [intake-check]
  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires: [fetch-page]
  scoring:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [scoring]
`;
    const res = parsePipelineYaml(wrongFetch);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.join('\n')).toContain('Fetch step "fetch-page" is the entry step');
      expect(res.errors.join('\n')).toContain('Intake Description Check "intake-check" must fall back');
      expect(res.errors.join('\n')).toContain('Job Page Description Check "page-check" must require only { step: "fetch-page", result: true }');
    }
  });

  test('enforces scoring gating on passed Description Check and rejects unsatisfiable or bypassed gates', () => {
    const ungated = `
steps:
${prefix}
  scoring:
    type: prompt
    input: prompt
    requires: [intake-check]
  final-score:
    type: final-score
    input: prompt
    requires: [scoring]
`;
    const ungatedRes = parsePipelineYaml(ungated);
    expect(ungatedRes.ok).toBe(false);
    if (!ungatedRes.ok) expect(ungatedRes.errors.join('\n')).toContain('must be gated on a passed Description Check');

    const onlyIntake = `
steps:
${prefix}
  scoring:
    type: prompt
    input: prompt
    requires: [{ step: intake-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [scoring]
`;
    const onlyIntakeRes = parsePipelineYaml(onlyIntake);
    expect(onlyIntakeRes.ok).toBe(false);
    if (!onlyIntakeRes.ok) expect(onlyIntakeRes.errors.join('\n')).toContain('not reachable when Job Page Description Check passes');

    const impossibleBoth = `
steps:
${prefix}
  scoring:
    type: prompt
    input: prompt
    requires: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [scoring]
`;
    const impRes = parsePipelineYaml(impossibleBoth);
    expect(impRes.ok).toBe(false);
    if (!impRes.ok) expect(impRes.errors.join('\n')).toContain('not reachable');
  });

  test('requires Final Score to wait for every ordinary scoring step and rejects any-of bypasses', () => {
    const directAnyOf = `
steps:
${prefix}
  a:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  b:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires-one-of: [a, b]
`;
    const directRes = parsePipelineYaml(directAnyOf);
    expect(directRes.ok).toBe(false);
    if (!directRes.ok) expect(directRes.errors.join('\n')).toContain('must wait for successful completion of every ordinary scoring step');

    const transitiveAnyOf = `
steps:
${prefix}
  a:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  b:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  join:
    type: prompt
    input: prompt
    requires-one-of: [a, b]
  final-score:
    type: final-score
    input: prompt
    requires: [join]
`;
    const transRes = parsePipelineYaml(transitiveAnyOf);
    expect(transRes.ok).toBe(false);
    if (!transRes.ok) expect(transRes.errors.join('\n')).toContain('"a" can be bypassed');

    const dangling = `
steps:
${prefix}
  a:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  dangling:
    type: prompt
    input: prompt
    requires-one-of: [{ step: intake-check, result: true }, { step: page-check, result: true }]
  final-score:
    type: final-score
    input: prompt
    requires: [a]
`;
    const dangRes = parsePipelineYaml(dangling);
    expect(dangRes.ok).toBe(false);
    if (!dangRes.ok) expect(dangRes.errors.join('\n')).toContain('"dangling" can be bypassed');
  });
});

describe('pipeline bindings and validation', () => {
  const parsed = parsePipelineYaml(DEFAULT_PIPELINE_YAML);
  if (!parsed.ok) throw new Error('default YAML must be valid');
  const def = parsed.definition;

  const check = makePrompt(1, { title: 'Check', context: '<Job> <JobMetadata>', questions: [yesNo] });
  const score1 = makePrompt(5, { title: 'Fit', context: '<Job>', questions: [yesNo] });
  const score2 = makePrompt(3, { title: 'Pay', context: '<Job>', questions: [rating] });
  const final = makePrompt(10, { title: 'Final', context: '<Outlet>', questions: [rating] });
  const archived = makePrompt(11, { title: 'Old', archived: true });
  const bothPills = makePrompt(12, { title: 'Mixed', context: '<Job> <Outlet>' });
  const prompts = [check, score2, score1, final, archived, bothPills];

  test('normalizes bindings, reports missing bindings, and computes sorted ordinary Prompt IDs', () => {
    const norm = normalizeBindings(def, { descriptionCheck: 1, finalScore: null, steps: { scoring: [5, 3] } });
    expect(norm.ok).toBe(true);
    if (!norm.ok) return;
    expect(boundOrdinaryPromptIds(def, norm.bindings)).toEqual([3, 5]);
    expect(missingPipelineBindings(def, norm.bindings)).toEqual([
      { kind: 'final-score', stepId: 'final-score', label: 'Final Score Prompt' },
    ]);
    expect(boundPromptRole(def, norm.bindings, 1)).toEqual({ role: 'description-check' });
    expect(boundPromptRole(def, norm.bindings, 3)).toEqual({ role: 'ordinary', stepId: 'scoring' });
    expect(boundPromptRole(def, norm.bindings, 99)).toBeNull();
    expect(validatePipelineBindings(def, norm.bindings, prompts)).toEqual([]);
  });

  test('rejects duplicate ordinary bindings, cross-role reuse, and ineligible Prompts', () => {
    const dup = normalizeBindings(def, { descriptionCheck: 1, finalScore: 10, steps: { scoring: [3, 3] } });
    expect(dup.ok).toBe(true);
    if (dup.ok) expect(validatePipelineBindings(def, dup.bindings, prompts).join('\n')).toContain('already bound to step "scoring"');

    const cross = normalizeBindings(def, { descriptionCheck: 1, finalScore: 10, steps: { scoring: [1, 10] } });
    expect(cross.ok).toBe(true);
    if (cross.ok) {
      const errs = validatePipelineBindings(def, cross.bindings, prompts).join('\n');
      expect(errs).toContain('already bound to Description Check');
      expect(errs).toContain('already bound to Final Score');
    }

    const bad = normalizeBindings(def, { descriptionCheck: 11, finalScore: 5, steps: { scoring: [12, 999] } });
    expect(bad.ok).toBe(true);
    if (bad.ok) {
      const errs = validatePipelineBindings(def, bad.bindings, prompts).join('\n');
      expect(errs).toContain('Restore the Prompt.');
      expect(errs).toContain('Insert the Outlet pill.');
      expect(errs).toContain('Remove the Outlet pill to use in the Pipeline.');
      expect(errs).toContain('Prompt #999 not found');
    }
  });
});
