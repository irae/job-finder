import { finalScoreIssues, isObject } from '../judgment/prompt.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { json, readJson, RequestError } from './http.ts';

export function pipelineRoutes(store: JudgmentStore) {
  return {
    get: json(() => ({ finalScorePromptId: store.finalScorePromptId() }), 'Could not load the Pipeline'),
    put: json(async req => {
      const body = await readJson(req);
      const id = isObject(body) ? body.finalScorePromptId : undefined;
      if (id !== null && !Number.isSafeInteger(id)) throw new RequestError(400, 'Expected finalScorePromptId as a saved Prompt ID or null');
      if (id !== null) {
        const prompt = store.prompts().find(prompt => prompt.id === id);
        if (!prompt) throw new RequestError(400, 'Prompt not found. Save it on Judgment first.');
        const issues = finalScoreIssues(prompt);
        if (issues.length) throw new RequestError(400, `This Prompt cannot be the Final Score Prompt: ${issues.join(' ')}`);
      }
      store.setFinalScorePromptId(id as number | null);
      return { finalScorePromptId: id };
    }, 'Could not save the Pipeline'),
  };
}
