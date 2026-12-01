import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { Prompt, Question } from '../../../src/judgment/prompt.ts';
import { DEFAULT_PIPELINE_YAML } from '../../../src/pipeline/definition.ts';
import { openDatabase } from '../../../src/store/database.ts';
import { PipelineStore, PipelineValidationError } from '../../../src/store/pipeline.ts';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function openTemp() {
  const dir = mkdtempSync(join(tmpdir(), 'job-finder-pipeline-'));
  dirs.push(dir);
  return { dir, db: openDatabase(dir) };
}

const yesNo: Question = { id: 1, kind: 'noul', instructions: 'Real job?', yes: '', no: '', dealBreaker: false, threshold: 0.5, criteria: [] };
const rating: Question = {
  id: 2, kind: 'score', instructions: 'Overall?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
  criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }],
};
const makePrompt = (id: number, overrides: Partial<Prompt> = {}): Prompt => ({
  id, title: `Prompt ${id}`, summary: '', context: '<Job>', questions: [yesNo],
  archived: false, enabled: false, created: '2026-01-01T00:00:00.000Z', edited: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('PipelineStore', () => {
  test('starts with the default YAML disabled and persists valid saves across reopen', () => {
    const { dir, db } = openTemp();
    const check = makePrompt(1, { title: 'Check', context: '<Job> <JobMetadata>' });
    const score = makePrompt(2, { title: 'Fit', context: '<Job>' });
    const final = makePrompt(3, { title: 'Final', context: '<Outlet>', questions: [rating] });
    const prompts = [check, score, final];

    const store = new PipelineStore(db);
    const initial = store.read();
    expect(initial.yaml).toBe(DEFAULT_PIPELINE_YAML);
    expect(initial.enabled).toBe(false);
    expect(initial.missingBindings.map(item => item.kind)).toEqual(['description-check', 'step', 'final-score']);
    expect(store.isEnabled()).toBe(false);
    expect(store.inUsePromptIds()).toEqual([]);

    const saved = store.save(DEFAULT_PIPELINE_YAML, { descriptionCheck: 1, finalScore: 3, steps: { scoring: [2] } }, prompts);
    expect(saved.enabled).toBe(true);
    expect(saved.missingBindings).toEqual([]);
    expect(store.isEnabled()).toBe(true);
    expect(store.descriptionCheckPromptId()).toBe(1);
    expect(store.finalScorePromptId()).toBe(3);
    expect(store.inUsePromptIds()).toEqual([2]);
    expect(store.roleOf(2)).toEqual({ role: 'ordinary', stepId: 'scoring' });
    db.close();

    const reopened = openDatabase(dir);
    try {
      const store2 = new PipelineStore(reopened);
      expect(store2.isEnabled()).toBe(true);
      expect(store2.inUsePromptIds()).toEqual([2]);
      expect(store2.descriptionCheckPromptId()).toBe(1);
      expect(store2.finalScorePromptId()).toBe(3);
    } finally { reopened.close(); }
  });

  test('retains the previous saved configuration when validation fails', () => {
    const { db } = openTemp();
    try {
      const check = makePrompt(1, { title: 'Check', context: '<Job>' });
      const score = makePrompt(2, { title: 'Fit', context: '<Job>' });
      const final = makePrompt(3, { title: 'Final', context: '<Outlet>', questions: [rating] });
      const prompts = [check, score, final];
      const store = new PipelineStore(db);
      store.save(DEFAULT_PIPELINE_YAML, { descriptionCheck: 1, finalScore: 3, steps: { scoring: [2] } }, prompts);

      expect(() => store.save('steps: []', { descriptionCheck: 1, finalScore: 3, steps: {} }, prompts)).toThrow(PipelineValidationError);
      expect(() => store.save(DEFAULT_PIPELINE_YAML, { descriptionCheck: 1, finalScore: 3, steps: { scoring: [2, 2] } }, prompts)).toThrow(PipelineValidationError);
      expect(store.isEnabled()).toBe(true);
      expect(store.inUsePromptIds()).toEqual([2]);
    } finally { db.close(); }
  });

  test('allows saving a valid YAML with missing bindings, disabling the Pipeline', () => {
    const { db } = openTemp();
    try {
      const check = makePrompt(1, { title: 'Check', context: '<Job>' });
      const store = new PipelineStore(db);
      const saved = store.save(DEFAULT_PIPELINE_YAML, { descriptionCheck: 1, finalScore: null, steps: { scoring: [] } }, [check]);
      expect(saved.enabled).toBe(false);
      expect(saved.descriptionCheckPromptId).toBe(1);
      expect(saved.finalScorePromptId).toBeNull();
      expect(saved.missingBindings.map(m => m.kind)).toEqual(['step', 'final-score']);
    } finally { db.close(); }
  });
});
