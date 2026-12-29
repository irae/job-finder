import Router from 'find-my-way';
import { json } from './routes/http.ts';
import { postJudgeJob } from './routes/judge-job.ts';
import { postIntake } from './routes/intake.ts';
import { getJobPageBackfill } from './routes/job-pages.ts';
import { getJobCounts, getJobDetail, getJobs, putFlags } from './routes/jobs.ts';
import type { PageFetcher } from './jobpages/fetch.ts';
import type { JobPageStore } from './store/job-pages.ts';
import type { JobStore } from './store/jobs.ts';
import type { JudgmentStore } from './store/judgments.ts';
import type { Jev } from './judgment/jev.ts';
import { candidateRoutes } from './routes/candidate.ts';
import type { CandidateStore } from './store/candidate.ts';
import type { RunRunner } from './runs/runner.ts';
import { estimateRefreshRun, estimateRun, getRuns, startRefreshRun, startRun, stopRun, streamRuns } from './routes/runs.ts';
import type { RunStore } from './store/runs.ts';
import { pipelineRoutes } from './routes/pipeline.ts';
import type { Pipeline } from './pipeline/worker.ts';
import { judgmentRoutes, type ExampleJob } from './routes/judgment.ts';
import type { AgentHub } from './agent/hub.ts';
import { candidateFileRoutes } from './routes/candidate-files.ts';
import type { CandidateFiles } from './store/candidate-files.ts';
import type { ApplyAnswersStore } from './store/apply-answers.ts';
import { disconnectAgent, downloadAgentCandidateDocument, downloadAgentCandidateFile, getAgentAnswers, getAgentCandidateFiles, getAgentPending, postAgentAck, postAgentAnswers, postApply, postApplyBlocker, postApplyProof, postPair, postPairingToken, streamAgent } from './routes/agent.ts';
import { getAgentSkill, getAgentSkillFile } from './routes/agent-skill.ts';

export function createRouter(
  store: JobStore, pages: JobPageStore, judgments: JudgmentStore, candidates: CandidateStore, runs: RunStore, runner: RunRunner, jev: Jev,
  agent: AgentHub, files: CandidateFiles, worker: Pipeline, shutdown: AbortSignal, fetchPage: PageFetcher | undefined,
  examples: (() => ExampleJob[]) | undefined, showAllInArchive: boolean, logJudgmentAction: ((message: string) => void) | undefined, answers: ApplyAnswersStore,
) {
  const router = Router({
    maxParamLength: Infinity,
    defaultRoute: (_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    },
  });
  router.on('POST', '/api/intake', postIntake(store, worker));
  const judgment = judgmentRoutes(judgments, store, pages, jev, examples, logJudgmentAction, worker);
  router.on('GET', '/api/jobs', getJobs(store, judgments, showAllInArchive));
  router.on('GET', '/api/jobs/:id', getJobDetail(store, judgments, showAllInArchive));
  router.on('GET', '/api/jobs/counts', getJobCounts(judgments, showAllInArchive));
  router.on('GET', '/api/status', json(() => {
    const pipeline = judgments.pipelineConfig();
    return {
      environment: process.env.JOB_FINDER_ENV ?? 'local',
      promptsInUse: judgments.inUse().length,
      profileInUse: candidates.inUse('profile')?.title ?? null,
      totalJobs: store.count(),
      pipelineEnabled: pipeline.enabled,
      pipelineMissingBindings: pipeline.missingBindings.map(item => item.label),
    };
  }, 'Could not load status'));
  router.on('POST', '/api/jobs/:id/judge', postJudgeJob(store, judgments, worker));
  router.on('POST', '/api/jobs/:id/apply', postApply(store, judgments, agent));
  router.on('POST', '/api/jobs/:id/apply-proof', postApplyProof(store, agent));
  router.on('PUT', '/api/jobs/:id/flags', putFlags(store));
  const candidate = candidateRoutes(candidates);
  router.on('GET', '/api/candidate/documents', candidate.list);
  router.on('POST', '/api/candidate/documents', candidate.create);
  router.on('PUT', '/api/candidate/documents/:id', candidate.save);
  router.on('POST', '/api/candidate/documents/:id/use', candidate.use);
  router.on('POST', '/api/candidate/documents/:id/archive', candidate.archive);
  router.on('POST', '/api/candidate/documents/:id/restore', candidate.restore);
  const candidateFiles = candidateFileRoutes(files);
  router.on('GET', '/api/candidate/files', candidateFiles.list);
  router.on('POST', '/api/candidate/files', candidateFiles.upload);
  router.on('POST', '/api/candidate/files/replace', candidateFiles.replace);
  router.on('GET', '/api/candidate/files/:name', candidateFiles.open);
  router.on('DELETE', '/api/candidate/files/:name', candidateFiles.delete);
  router.on('GET', '/api/prompts', judgment.prompts);
  router.on('PUT', '/api/prompts/:id', judgment.save);
  const pipeline = pipelineRoutes(judgments, () => store.descriptionCounts());
  router.on('GET', '/api/pipeline', pipeline.get);
  router.on('PUT', '/api/pipeline', pipeline.put);
  router.on('GET', '/api/judgment/preview-jobs', judgment.previewJobs);
  router.on('POST', '/api/judgment/preview', judgment.preview);
  router.on('POST', '/api/judgment/preview-pipeline', judgment.previewPipeline);
  router.on('POST', '/api/judgment/preview/answer', judgment.previewAnswer);
  router.on('POST', '/api/judgment/starred-batch', judgment.starredBatch);
  router.on('POST', '/api/judgment/starred-batch/answer', judgment.starredBatchAnswer);
  router.on('GET', '/api/runs', getRuns(runs));
  router.on('GET', '/api/runs/estimate', estimateRun(runner));
  router.on('GET', '/api/runs/refresh/estimate', estimateRefreshRun(runner));
  router.on('POST', '/api/runs/start', startRun(runner));
  router.on('POST', '/api/runs/refresh/start', startRefreshRun(runner));
  router.on('POST', '/api/runs/stop', stopRun(runner));
  router.on('GET', '/api/runs/stream', streamRuns(runner));
  router.on('GET', '/api/agent/skill', getAgentSkill);
  router.on('GET', '/api/agent/skill/files/*', getAgentSkillFile);
  router.on('GET', '/api/agent/stream', streamAgent(agent));
  router.on('POST', '/api/agent/pairing-token', postPairingToken(agent));
  router.on('POST', '/api/agent/pair', postPair(agent));
  router.on('POST', '/api/agent/disconnect', disconnectAgent(agent));
  router.on('GET', '/api/agent/pending', getAgentPending(store, judgments, agent));
  router.on('POST', '/api/agent/jobs/:id/ack', postAgentAck(store, agent));
  router.on('POST', '/api/agent/jobs/:id/blocker', postApplyBlocker(store, agent));
  router.on('GET', '/api/agent/answers', getAgentAnswers(answers, agent));
  router.on('POST', '/api/agent/jobs/:id/answers', postAgentAnswers(store, answers, agent));
  router.on('GET', '/api/agent/candidate-files', getAgentCandidateFiles(candidates, files, agent));
  router.on('GET', '/api/agent/candidate-documents/:id', downloadAgentCandidateDocument(candidates, agent));
  router.on('GET', '/api/agent/candidate-files/download', downloadAgentCandidateFile(files, agent));
  router.on('GET', '/api/job-pages/backfill', getJobPageBackfill(pages, judgments, jev, shutdown, fetchPage));
  return router;
}
