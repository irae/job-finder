import { isObject } from '../judgment/prompt.ts';
import type { Pipeline } from '../pipeline/worker.ts';
import type { DescriptionCounts } from '../store/description.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { PipelineValidationError } from '../store/pipeline.ts';
import { json, readJson, RequestError } from './http.ts';

export function pipelineRoutes(store: JudgmentStore, pipeline: Pick<Pipeline, 'configChanged'>, counts: () => DescriptionCounts) {
  const current = () => ({ ...store.pipelineConfig(), descriptionCounts: counts() });
  return {
    get: json(current, 'Could not load the Pipeline'),
    put: json(async req => {
      const body = await readJson(req);
      if (!isObject(body) || typeof body.yaml !== 'string' || !('bindings' in body) ||
          Object.keys(body).some(key => key !== 'yaml' && key !== 'bindings')) {
        throw new RequestError(400, 'Expected { yaml, bindings } for the Pipeline configuration.');
      }
      try {
        const { previous, current: saved } = store.savePipeline(body.yaml, body.bindings);
        pipeline.configChanged(previous, saved);
        return { ...saved, descriptionCounts: counts() };
      } catch (error) {
        if (error instanceof PipelineValidationError) {
          throw new RequestError(400, error.message, { errors: error.errors });
        }
        throw error;
      }
    }, 'Could not save the Pipeline'),
  };
}
