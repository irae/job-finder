import { decodeJobId, encodeJobId } from '../jobs/job-id.ts';
import type { Jev } from '../judgment/jev.ts';
import type { Pipeline } from '../pipeline/worker.ts';
import type { JobStore } from '../store/jobs.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { isObject } from '../judgment/prompt.ts';
import { json, readJson, RequestError } from './http.ts';

export function postJudgeJob(jobs: JobStore, judgments: JudgmentStore, pipeline: Pipeline) {
  return json(async (req, { id = '' }: { id?: string }) => {
    const body = await readJson(req);
    if (!isObject(body)) throw new RequestError(400, 'Expected a JSON object');
    const mode = body.mode === undefined ? 'missing' : body.mode;
    if (mode !== 'missing' && mode !== 'stale') throw new RequestError(400, 'Expected mode to be missing or stale');
    const url = decodeJobId(id);
    const evidence = url ? judgments.evidence(url) : null;
    if (!evidence) throw new RequestError(404, 'Job not found');
    const outcome = await pipeline.runOne(encodeJobId(url)!);
    if (outcome === false) throw new RequestError(409, 'The Pipeline is disabled or unavailable. Configure it on /pipeline before retrying this Job.');
    if (outcome === 'pending') return { pending: true };
    if (outcome === 'interrupted') return { interrupted: true };
    const [stored] = jobs.list(url);
    const projection = (await judgments.triageProjections(true, url)).forJob(url, true);
    const job = { ...stored, ...projection.triage, judgments: projection.judgments };
    return { job, judgments: job.judgments, pipelineAttempt: jobs.pipelineAttempt(url) };
  }, 'Could not judge Job');
}
