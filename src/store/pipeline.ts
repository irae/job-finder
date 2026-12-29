import type { DatabaseSync } from 'node:sqlite';
import type { Prompt } from '../judgment/prompt.ts';
import {
  boundOrdinaryPromptIds,
  boundPromptRole,
  DEFAULT_PIPELINE_YAML,
  emptyBindings,
  missingPipelineBindings,
  normalizeBindings,
  parsePipelineYaml,
  validatePipelineBindings,
  type MissingBinding,
  type NormalizedPipeline,
  type PipelineBindings,
  type PromptRole,
} from '../pipeline/definition.ts';

export class PipelineValidationError extends Error {
  errors: string[];

  constructor(errors: string[]) {
    super(errors[0] ?? 'Invalid Pipeline configuration.');
    this.errors = errors;
  }
}

export type PipelineSnapshot = {
  yaml: string;
  definition: NormalizedPipeline;
  bindings: PipelineBindings;
  enabled: boolean;
  missingBindings: MissingBinding[];
  descriptionCheckPromptId: number | null;
  finalScorePromptId: number | null;
  inUsePromptIds: number[];
  updatedAt: string;
};

type ConfigRow = { yaml: string; bindings: string; updated_at: string };

export class PipelineStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  read(): PipelineSnapshot {
    const row = this.db.prepare('SELECT yaml, bindings, updated_at FROM pipeline_config WHERE id = 1').get() as ConfigRow | undefined;
    if (!row) {
      const parsed = parsePipelineYaml(DEFAULT_PIPELINE_YAML);
      if (!parsed.ok) throw new Error(`Invalid default Pipeline YAML: ${parsed.errors.join(' ')}`);
      const bindings = emptyBindings(parsed.definition);
      return this.buildSnapshot(DEFAULT_PIPELINE_YAML, parsed.definition, bindings, '');
    }
    const current = parsePipelineYaml(row.yaml);
    const parsed = current.ok ? current : parsePipelineYaml(row.yaml, true);
    if (!parsed.ok) throw new Error(`Stored Pipeline YAML is invalid: ${parsed.errors.join(' ')}`);
    const rawBindings: unknown = JSON.parse(row.bindings);
    const normalized = normalizeBindings(parsed.definition, rawBindings);
    if (!normalized.ok) throw new Error(`Stored Pipeline bindings are invalid: ${normalized.errors.join(' ')}`);
    const snapshot = this.buildSnapshot(row.yaml, parsed.definition, normalized.bindings, row.updated_at);
    return current.ok ? snapshot : { ...snapshot, enabled: false };
  }

  save(yaml: string, rawBindings: unknown, prompts: Prompt[]): PipelineSnapshot {
    const parsed = parsePipelineYaml(yaml);
    if (!parsed.ok) throw new PipelineValidationError(parsed.errors);
    const normalized = normalizeBindings(parsed.definition, rawBindings);
    if (!normalized.ok) throw new PipelineValidationError(normalized.errors);
    const bindingErrors = validatePipelineBindings(parsed.definition, normalized.bindings, prompts);
    if (bindingErrors.length) throw new PipelineValidationError(bindingErrors);
    const updatedAt = new Date().toISOString();
    this.db.prepare(`INSERT INTO pipeline_config (id, yaml, bindings, updated_at) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET yaml = excluded.yaml, bindings = excluded.bindings, updated_at = excluded.updated_at`)
      .run(yaml, JSON.stringify(normalized.bindings), updatedAt);
    return this.buildSnapshot(yaml, parsed.definition, normalized.bindings, updatedAt);
  }

  isEnabled(): boolean { return this.read().enabled; }
  descriptionCheckPromptId(): number | null { return this.read().descriptionCheckPromptId; }
  finalScorePromptId(): number | null { return this.read().finalScorePromptId; }
  inUsePromptIds(): number[] { return this.read().inUsePromptIds; }
  roleOf(promptId: number): PromptRole | null {
    const { definition, bindings } = this.read();
    return boundPromptRole(definition, bindings, promptId);
  }

  private buildSnapshot(
    yaml: string,
    definition: NormalizedPipeline,
    bindings: PipelineBindings,
    updatedAt: string,
  ): PipelineSnapshot {
    const missingBindings = missingPipelineBindings(definition, bindings);
    return {
      yaml,
      definition,
      bindings,
      enabled: missingBindings.length === 0,
      missingBindings,
      descriptionCheckPromptId: bindings.descriptionCheck,
      finalScorePromptId: bindings.finalScore,
      inUsePromptIds: boundOrdinaryPromptIds(definition, bindings),
      updatedAt,
    };
  }
}
