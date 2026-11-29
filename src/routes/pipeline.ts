import { descriptionCheckIssues, finalScoreIssues, isObject } from '../judgment/prompt.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { json, readJson, RequestError } from './http.ts';
import type { DescriptionCounts } from '../store/description.ts';
import type { Pipeline } from '../pipeline/worker.ts';

export function pipelineRoutes(store: JudgmentStore, pipeline: Pick<Pipeline, 'promptChanged'>, counts: () => DescriptionCounts) {
  const selection = () => ({ finalScorePromptId: store.finalScorePromptId(), descriptionCheckPromptId: store.descriptionCheckPromptId() });
  const current = () => ({ ...selection(), descriptionCounts: counts() });
  return {
    get: json(current, 'Could not load the Pipeline'),
    put: json(async req => {
      const body = await readJson(req);
      const keys = ['finalScorePromptId', 'descriptionCheckPromptId'] as const;
      if (!isObject(body) || !keys.some(key => key in body) || Object.keys(body).some(key => !(keys as readonly string[]).includes(key))) {
        throw new RequestError(400, 'Expected finalScorePromptId or descriptionCheckPromptId');
      }
      const previous = selection();
      const next = { ...previous, ...body } as Record<(typeof keys)[number], unknown>;
      for (const key of keys) {
        const id = next[key];
        if (!(key in body) || id === null) continue;
        if (!Number.isSafeInteger(id)) throw new RequestError(400, `Expected ${key} as a saved Prompt ID or null`);
        const prompt = store.prompts().find(prompt => prompt.id === id);
        if (!prompt) throw new RequestError(400, 'Prompt not found. Save it on Judgment first.');
        const issues = key === 'finalScorePromptId'
          ? [...finalScoreIssues(prompt), ...id === next.descriptionCheckPromptId ? ['It is the Description Check Prompt. Deselect it in Pipeline first.'] : []]
          : [...descriptionCheckIssues(prompt), ...id === next.finalScorePromptId ? ['It is the Final Score Prompt. Deselect it in Pipeline first.'] : []];
        if (issues.length) {
          throw new RequestError(400, `This Prompt cannot be the ${key === 'finalScorePromptId' ? 'Final Score' : 'Description Check'} Prompt: ${issues.join(' ')}`);
        }
      }
      if ('finalScorePromptId' in body) store.setFinalScorePromptId(next.finalScorePromptId as number | null);
      if ('descriptionCheckPromptId' in body) {
        const id = next.descriptionCheckPromptId as number | null;
        store.setDescriptionCheckPromptId(id);
        pipeline.promptChanged(previous.descriptionCheckPromptId, id);
      }
      return current();
    }, 'Could not save the Pipeline'),
  };
}
