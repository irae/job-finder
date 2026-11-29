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
    const evidence = url ? judgments.evidence(url) : null;
    if (!evidence) throw new RequestError(404, 'Job not found');
    if (evidence.description.state === 'Unchecked') throw new RequestError(409, 'Unchecked: the Job has no checked description yet.');
    if (evidence.description.state === 'Invalid') throw new RequestError(409, 'Invalid: the Job has no usable description.');
    const report = await judgments.runSingle(url, evidence, mode, jev);
    if (!report.evaluated && !report.reused) {
      if (report.failures.length) {
        throw new RequestError(502, 'JEV could not answer any qualifying Prompts.', { failures: report.failures, problems: report.problems });
      }
      const reasons = [...new Set(report.problems.map(problem => problem.reason))];
      if (!report.missingFinalScorePrompt) {
        throw new RequestError(400, reasons.join(' ') || `No valid Prompts are ${mode === 'missing' ? 'Not judged' : 'Stale'} for this Job.`);
      }
    }
    const [stored] = jobs.list(url);
    const projection = (await judgments.triageProjections(true, url)).forJob(url, true);
    const job = { ...stored, ...projection.triage, judgments: projection.judgments };
    return { job, judgments: job.judgments, ...report };
  }, 'Could not judge Job');
}
