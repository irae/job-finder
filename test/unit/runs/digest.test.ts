import { expect, test } from 'vitest';
import { inputDigest, prepareInput, type CandidateDocuments } from '../../../src/judgment/inputs.ts';
import type { Prompt } from '../../../src/judgment/prompt.ts';
import { DEFAULT_PIPELINE_YAML, parsePipelineYaml, type PipelineBindings } from '../../../src/pipeline/definition.ts';
import type { PipelineSnapshot } from '../../../src/store/pipeline.ts';
import { pipelineDigest } from '../../../src/runs/digest.ts';

const candidate: CandidateDocuments = { profile: 'Engineer', preferences: 'Remote' };
const prompt = (id: number, context: string, threshold = 0.5, dealBreaker = false): Prompt => ({
  id, title: `Prompt ${id}`, summary: '', context, archived: false, enabled: true, created: '', edited: '',
  questions: [{ id: id * 10, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold, dealBreaker, criteria: [] }],
});
const prompts = [prompt(1, '<Job>'), prompt(2, '<Job>'), prompt(3, '<Outlet>')];

function snapshot(yaml: string, bindings: PipelineBindings, bound = prompts): PipelineSnapshot {
  const parsed = parsePipelineYaml(yaml);
  if (!parsed.ok) throw new Error(parsed.errors.join(' '));
  return {
    yaml, definition: parsed.definition, bindings, enabled: true, missingBindings: [], updatedAt: '',
    descriptionCheckPromptId: bindings.descriptionCheck, finalScorePromptId: bindings.finalScore,
    inUsePromptIds: [2],
  };
}

const bindings: PipelineBindings = { descriptionCheck: 1, finalScore: 3, steps: { scoring: [2] } };

test('pipeline digest covers normalized YAML, bindings, prompt digests, candidate documents, the judge, and threshold flags', () => {
  const base = snapshot(DEFAULT_PIPELINE_YAML, bindings);
  const original = pipelineDigest(base, prompts, candidate);
  expect(original).toMatch(/^[0-9a-f]{64}$/);
  expect(pipelineDigest(base, prompts, candidate)).toBe(original);

  const stopped = DEFAULT_PIPELINE_YAML.replace('type: prompt-array\n    input: prompt-list', 'type: prompt-array\n    input: prompt-list\n    stop-if-deal-breakers: true');
  expect(pipelineDigest(snapshot(stopped, bindings), prompts, candidate)).not.toBe(original);
  expect(pipelineDigest(snapshot(DEFAULT_PIPELINE_YAML, { ...bindings, steps: { scoring: [4] } }), prompts, candidate)).not.toBe(original);
  expect(pipelineDigest(base, prompts, { ...candidate, preferences: 'Office' })).not.toBe(original);
  expect(pipelineDigest(base, prompts, { ...candidate, profile: 'Designer' })).not.toBe(original);

  const flagged = prompts.map(item => item.id === 2 ? prompt(2, '<Job>', 0.8, true) : item);
  expect(pipelineDigest(base, flagged, candidate)).not.toBe(original);
  const input = prepareInput(prompts[1]!, { description: { state: null, text: 'Role' }, intake: null }, candidate);
  if ('status' in input) throw new Error(input.reason);
  expect(inputDigest(flagged[1]!, input)).toBe(inputDigest(prompts[1]!, input));
});
