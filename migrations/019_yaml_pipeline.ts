import type { DatabaseSync } from 'node:sqlite';
import { descriptionCheckIssues, finalScoreIssues, type Prompt } from '../src/judgment/prompt.ts';
import { DEFAULT_PIPELINE_YAML, ordinaryPromptIssues, type PipelineBindings } from '../src/pipeline/definition.ts';

function settingId(db: DatabaseSync, key: string): number | null {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return null;
  const parsed = Number(row.value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function up(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE pipeline_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      yaml TEXT NOT NULL,
      bindings TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const prompts = (db.prepare('SELECT definition FROM prompts ORDER BY id').all() as { definition: string }[])
    .map(row => JSON.parse(row.definition) as Partial<Prompt>)
    .filter((prompt): prompt is Prompt => typeof prompt.id === 'number' && typeof prompt.context === 'string' && Array.isArray(prompt.questions));
  const byId = new Map(prompts.map(prompt => [prompt.id, prompt]));

  const rawCheck = settingId(db, 'descriptionCheckPromptId');
  const checkPrompt = rawCheck !== null ? byId.get(rawCheck) : undefined;
  const descriptionCheck = checkPrompt && !descriptionCheckIssues(checkPrompt).length ? checkPrompt.id : null;

  const rawFinal = settingId(db, 'finalScorePromptId');
  const finalPrompt = rawFinal !== null && rawFinal !== descriptionCheck ? byId.get(rawFinal) : undefined;
  const finalScore = finalPrompt && !finalScoreIssues(finalPrompt).length ? finalPrompt.id : null;

  const scoring = prompts
    .filter(prompt => prompt.enabled && !prompt.archived && prompt.id !== descriptionCheck && prompt.id !== finalScore && !ordinaryPromptIssues(prompt).length)
    .map(prompt => prompt.id);

  const bindings: PipelineBindings = {
    descriptionCheck,
    finalScore,
    steps: { scoring },
  };

  db.prepare('INSERT INTO pipeline_config (id, yaml, bindings, updated_at) VALUES (1, ?, ?, ?)')
    .run(DEFAULT_PIPELINE_YAML, JSON.stringify(bindings), new Date().toISOString());
  db.exec(`DELETE FROM system_settings WHERE key IN ('descriptionCheckPromptId', 'finalScorePromptId')`);
}
