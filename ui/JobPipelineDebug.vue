<script setup lang="ts">
import type { JevFailure, PromptJudgment } from '../src/store/judgments.ts';
import type { PipelineAttemptOutcomes } from '../src/store/pipeline-attempts.ts';
import { fmtUtcTimestamp } from './format.ts';
import JudgmentDebugTable from './JudgmentDebugTable.vue';

type SourceDebug = { result: 'passed' | 'failed' | null; judgment: PromptJudgment | null; failure?: JevFailure | null };
export type PipelineDebug = {
  description: 'intake' | 'page' | null;
  intake: SourceDebug;
  page: SourceDebug;
  jobPage: { status: number; fetchedAt: string } | null;
  lastCheck?: { at: string | null; outcome: string | null; inconclusiveCount: number; streakStartedAt: string | null; final: boolean };
  finalScore: PromptJudgment | null;
  pipelineAttempt?: { startedAt: string; finishedAt: string | null; stopped: boolean; outcomes: PipelineAttemptOutcomes } | null;
};

const props = defineProps<{ debug: PipelineDebug; state: 'Unchecked' | 'Invalid' | null }>();
const resultText = ({ result, failure }: SourceDebug) =>
  `${result ?? 'not checked'}${failure ? ` · ${failure.reason} · ${fmtUtcTimestamp(failure.failedAt)}` : ''}`;
const sections = () => [
  { title: 'Intake description check', judgment: props.debug.intake.judgment },
  { title: 'Job Page check', judgment: props.debug.page.judgment },
  { title: 'Final Score Prompt', judgment: props.debug.finalScore },
].filter((section): section is { title: string; judgment: PromptJudgment } => section.judgment !== null);
</script>

<template>
  <div class="pipeline-debug">
    <div class="pipeline-debug-overview">
      <section v-if="debug.pipelineAttempt" class="pipeline-debug-attempt">
        <h3>Pipeline attempt · {{ debug.pipelineAttempt.finishedAt ? 'finished' : 'in progress' }}</h3>
        <p>Started {{ fmtUtcTimestamp(debug.pipelineAttempt.startedAt) }}</p>
        <p v-if="debug.pipelineAttempt.stopped" class="missing">Stopped by a Deal breaker; remains excluded until a complete non-stop attempt.</p>
        <ol class="pipeline-step-outcomes">
          <li v-for="(outcome, id) in debug.pipelineAttempt.outcomes" :key="id">
            <strong>{{ id }}</strong> · {{ outcome.status }}<span v-if="outcome.result !== undefined"> · {{ outcome.result ? 'yes' : 'no' }}</span>
            <span v-if="outcome.reason"> · {{ outcome.reason }}</span>
            <ul v-if="outcome.members?.length">
              <li v-for="member in outcome.members" :key="member.promptId">Prompt #{{ member.promptId }} · {{ member.status }}<span v-if="member.reused"> · reused</span><span v-if="member.result"> · Deal breaker No</span><span v-if="member.reason"> · {{ member.reason }}</span></li>
            </ul>
          </li>
        </ol>
      </section>
      <div>
        <h3>Intake details</h3>
        <dl>
          <dt>Description</dt>
          <dd>{{ debug.description === 'intake' ? 'Intake description' : debug.description === 'page' ? 'Job Page' : (state ?? 'Unchecked') }}</dd>
          <dt>Intake description</dt><dd>{{ resultText(debug.intake) }}</dd>
          <dt>Job Page</dt><dd>{{ resultText(debug.page) }}</dd>
          <dt>Job Page fetch</dt>
          <dd v-if="debug.jobPage">HTTP {{ debug.jobPage.status }} · fetched {{ fmtUtcTimestamp(debug.jobPage.fetchedAt) }}</dd>
          <dd v-else>No fetch recorded</dd>
          <template v-if="debug.lastCheck">
            <dt>Last live check</dt>
            <dd v-if="debug.lastCheck.at">{{ debug.lastCheck.outcome }} · {{ fmtUtcTimestamp(debug.lastCheck.at) }}</dd>
            <dd v-else>No live check recorded</dd>
            <dt>Inconclusive checks</dt><dd>{{ debug.lastCheck.inconclusiveCount }}</dd>
            <dt>Current streak</dt>
            <dd>{{ debug.lastCheck.streakStartedAt ? `${debug.lastCheck.inconclusiveCount ? 'Inconclusive' : 'Closed'} since ${fmtUtcTimestamp(debug.lastCheck.streakStartedAt)}` : '—' }}</dd>
            <dt>Final</dt><dd>{{ debug.lastCheck.final ? 'yes' : 'no' }}</dd>
          </template>
        </dl>
      </div>
    </div>
    <section v-for="section in sections()" :key="section.title">
      <h3>{{ section.title }}</h3>
      <JudgmentDebugTable :judgments="[section.judgment]" />
    </section>
    <p v-if="!debug.intake.judgment && !debug.page.judgment" class="missing">No Description Check Judgments for the current Description Check Prompt and inputs.</p>
  </div>
</template>
