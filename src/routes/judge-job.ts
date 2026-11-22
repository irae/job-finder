import { decodeJobId } from '../jobs/job-id.ts';
import type { Jev } from '../judgment/jev.ts';
import type { JobStore } from '../store/jobs.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { isObject } from '../judgment/prompt.ts';
import { json, readJson, RequestError } from './http.ts';

export function postJudgeJob(jobs: JobStore, judgments: JudgmentStore, jev: Jev) {
  return json(async (req, { id = '' }: { id?: string }) => {
    const body = await readJson(req);
    if (!isObject(body)) throw new RequestError(400, 'Expected a JSON object');
    const mode = body.mode === undefined ? 'missing' : body.mode;
    if (mode !== 'missing' && mode !== 'stale') throw new RequestError(400, 'Expected mode to be missing or stale');
    const url = decodeJobId(id);
    const page = url ? judgments.description(url) : null;
    if (!page) throw new RequestError(404, 'Job not found');
    if (page.state === 'Not fetched') throw new RequestError(409, 'Not fetched: the Job has no Job Page yet.');
    if (page.state === 'Invalid') throw new RequestError(409, 'Invalid: the Job Page has no usable description.');
    const report = await judgments.runSingle(url, page, mode, jev);
    if (!report) throw new RequestError(400, `No valid Prompts in use are ${mode === 'missing' ? 'Not judged' : 'Stale'} for this Job.`);
    if (!report.evaluated && !report.reused) {
      throw new RequestError(502, 'JEV could not answer any qualifying Prompts.', { failures: report.failures });
    }
    const [stored] = jobs.list(url);
    const projection = judgments.triageProjections(true, url).forJob(url, true);
    const job = { ...stored, ...projection.triage, judgments: projection.judgments };
    return { job, judgments: job.judgments, ...report };
  }, 'Could not judge Job');
}
