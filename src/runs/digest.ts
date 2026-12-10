import { createHash } from 'node:crypto';
import { JEV_MODEL } from '../judgment/jev.ts';
import { uniquePromptDigest, type CandidateDocuments } from '../judgment/inputs.ts';
import type { Prompt } from '../judgment/prompt.ts';
import type { PipelineStep } from '../pipeline/definition.ts';
import type { PipelineSnapshot } from '../store/pipeline.ts';

const digest = (material: unknown) => createHash('sha256').update(JSON.stringify(material)).digest('hex');

function stepMaterial(step: PipelineStep) {
  return {
    id: step.id,
    type: step.type,
    ...('source' in step ? { source: step.source } : {}),
    ...('input' in step ? { input: step.input } : {}),
    ...('stopIfDealBreakers' in step ? { stopIfDealBreakers: step.stopIfDealBreakers } : {}),
    requires: step.requires,
    requiresOneOf: step.requiresOneOf,
  };
}

export function pipelineDigest(pipeline: PipelineSnapshot, prompts: Prompt[], candidate: CandidateDocuments) {
  const byId = new Map(prompts.map(prompt => [prompt.id, prompt]));
  const ordered = [pipeline.descriptionCheckPromptId, ...pipeline.inUsePromptIds, pipeline.finalScorePromptId];
  const seen = new Set<number>();
  const bound = [];
  for (const id of ordered) {
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const prompt = byId.get(id);
    bound.push(prompt ? {
      id,
      uniquePromptDigest: uniquePromptDigest(prompt, candidate),
      flags: prompt.questions.map(question => ({ id: question.id, threshold: question.threshold, dealBreaker: question.dealBreaker })),
    } : { id, missing: true });
  }
  return digest({
    steps: pipeline.definition.steps.map(stepMaterial),
    bindings: pipeline.bindings,
    prompts: bound,
    judge: JEV_MODEL,
    profile: candidate.profile,
    preferences: candidate.preferences,
  });
}
